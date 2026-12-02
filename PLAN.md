# Plan

Matrix for buunk on the hgd1 k3s cluster: user IDs like `@jurre:buunk.org`,
with [Element Server Suite Community](https://github.com/element-hq/ess-helm)
(chart `matrix-stack`) deployed by Flux from this repo. Written on
2026-12-02, before anything was built. Work starts when I say so, one step at
a time.

## Decisions

Settled; change them here first, not in passing.

| Topic | Decision | Why |
| --- | --- | --- |
| Server name | `buunk.org` | User IDs `@name:buunk.org`. **Can never change** after the first install (it means a new database). |
| Apex | `buunk.org` stays free for a future website | Only `/.well-known/matrix/*` is used by Matrix, served by a Cloudflare Worker |
| Distribution | ESS Community, chart `matrix-stack` 26.11.4 | Element's official chart; AGPLv3, no support |
| Logins | Local MAS accounts with passwords, created by hand (`mas-cli`) | Keycloak/OIDC dropped: Element sells SSO as Pro and doesn't document it for Community. Separate Matrix users are fine. |
| Registration | Off | Accounts only by hand |
| Hub | **Not** listed on `hub.buunk.org` | First get it running |
| Calls | Off (`matrixRTC.enabled: false`) | Element Call/LiveKit needs UDP/TCP media ports; Cloudflare Tunnel can't carry them, and opening a WAN port is against the tunnel-only setup |
| Media | S3 bucket via `synapse-s3-storage-provider` | Files go in S3, never `local-path` (build-an-app rule 3); the PVC is only a cache |
| Postgres | One CloudNativePG cluster `matrix-db`, 2 servers, databases `synapse` and `mas` | One cluster per app (add-a-database); never the chart's Postgres |
| Public routing | `hgd1-apps` tunnel routes straight to Services, by hostname and path | Same as every public app (public-access): no public ingress controller |
| Repo | `jurrebuunk/hgd1-matrix` (this one), `apps/matrix.yaml` in hgd1-k8s points Flux at it | Apps live in their own repo; this one also builds an image |

## Names

| Host | What | Access |
| --- | --- | --- |
| `buunk.org/.well-known/matrix/*` | Worker `matrix-well-known` | Public |
| `buunk.org` (everything else) | 302 to `https://jurrebuunk.com/` (temporary) | Public |
| `matrix.buunk.org` | Synapse (client + federation API), `/_synapse/admin` blocked | Public |
| `chat.buunk.org` | Element Web | Public |
| `element-account.buunk.org` | MAS (login, account page), `/api/admin` blocked | Public |
| `element-admin.buunk.org` | Element Admin | Internal (WARP) |
| — | Postgres, `mas-cli`, Synapse/HAProxy metrics | Management only (`kubectl` on vnet `hgd1-admin`) |
| — | LiveKit/RTC ports | Not at all (calls off) |

Single-level names only: Cloudflare's free certificate covers `*.buunk.org`,
not `*.element.buunk.org`.

## What the chart creates

Rendered with `helm template` (26.11.4, values as in step 2), so the tunnel
routes below match it:

| Workload | Image | Service:port |
| --- | --- | --- |
| Synapse (StatefulSet `ess-synapse-main`, 1 pod) + PVC `ess-synapse-media` | `oci.element.io/synapse:v1.166.0` | — |
| HAProxy in front of Synapse | `haproxy:3.4.8-alpine` | `ess-synapse:8008` |
| MAS | `oci.element.io/matrix-authentication-service:1.30.0` | `ess-matrix-authentication-service:8080` |
| Element Web | `oci.element.io/element-web:v1.12.36` | `ess-element-web:80` |
| Element Admin | `oci.element.io/element-admin:0.1.20` | `ess-element-admin:8080` |
| Jobs: init secrets, config check, deployment markers | `ghcr.io/element-hq/ess-helm/matrix-tools:0.10.9` | — |

The chart's Ingress for `matrix.buunk.org` sends
`/_matrix/client/{api/v1,r0,v3,unstable}/{login,refresh,logout}` to MAS and
the rest of `/_matrix` and `/_synapse` to `ess-synapse:8008`. The tunnel must
do the same.

Checked: ESS's Synapse image has **no** S3 provider (no `boto3`,
no `synapse_s3_storage_provider`), so this repo builds one.

## Memory

k3s VMs have 4 GB each; the workers had ~2 GB free by requests on
2026-12-02 (hosts: hv01 76 %, hv02 50 %, hv03 73 %).

| Part | Expected |
| --- | --- |
| Synapse + HAProxy | 300–600 MB (1.5 GB+ when joining huge public rooms: don't, at first) |
| MAS | ~80 MB |
| Postgres, 2 servers | ~400 MB |
| Element Web + Admin | ~40 MB |
| **Total** | **~0.8–1.2 GB** |

Set requests/limits on every part (Synapse: request 512Mi, limit 1536Mi).
If it gets tight: grow `hgd1-k8w01/02` to 6 GB in `nix-hgd1-cluster`
(`inventory.nix`), hv02 has the most room.

## Layout of this repo

```
README.md
PLAN.md
image/                 # Synapse + synapse-s3-storage-provider
  Dockerfile           #   FROM oci.element.io/synapse:<pinned>; pip install the provider
  VERSION              #   e.g. 1.166.0-s3.1, never overwritten
.github/workflows/image.yml   # same as hgd1-cloudreve: publish ghcr.io/jurrebuunk/hgd1-matrix:<VERSION>
deploy/
  kustomization.yaml   # namespace matrix; components postgres, egress/default, egress/s3
  namespace.yaml
  database.yaml        # CNPG Cluster matrix-db + Database mas + managed role mas
  helmrepository.yaml  # OCI oci://ghcr.io/element-hq/ess-helm
  release.yaml         # HelmRelease matrix-stack 26.11.4, values below
  s3.sops.yaml         # S3 key of user matrix (bucket matrix-media)
  mas-role.sops.yaml   # password of the Postgres role mas
  cleanup.yaml         # CronJob that trims the local media cache
worker/
  matrix-well-known.js # the Cloudflare Worker's source
```

## Step 1: Groundwork

Everything ESS needs, before ESS itself.

- [x] **Repo.** Create `jurrebuunk/hgd1-matrix` on GitHub (public, like
      hgd1-cypht). I run `gh repo create` myself if the auto mode blocks it.
- [x] **Worker.** Put the source in `worker/`, then update `matrix-well-known`.
      Serve exactly what ESS's own `wellKnownDelegation` would render:
      - `/server` → `{"m.server": "matrix.buunk.org:443"}`, so federation
        goes over 443 through the tunnel and there is no port 8448.
      - `/client` → `{"m.homeserver": {"base_url": "https://matrix.buunk.org"}}`,
        with no `vector.im` identity server.
      - `/support` → `{}`.
      - Every response is `Content-Type: application/json` with
        `Access-Control-Allow-Origin: *`.
      The route `buunk.org/.well-known/matrix/*` stays.
- [x] **Apex** (done 2026-12-02):
      - Proxied `AAAA buunk.org 100::`, which makes the route fire.
      - Single Redirect `buunk.org` → `https://jurrebuunk.com/` (302), except
        `/.well-known/matrix/`.
      - Future website: use a **route** (`buunk.org/*`), not a Workers
        Custom Domain. A custom domain would beat the `.well-known` route.
- [x] **S3.** Bucket `matrix-media`, user `matrix`, with a quota (cluster
      docs: Create an S3 user). Put the key in `deploy/s3.sops.yaml`.
- [x] **Image.** Build `image/`:
      - `FROM oci.element.io/synapse:v1.166.0` + `pip install synapse-s3-storage-provider`.
      - CI publishes `ghcr.io/jurrebuunk/hgd1-matrix:1.166.0-s3.1`.
      - Check that `python -c "import s3_storage_provider"` works in the image.
- [x] **Database.** `deploy/database.yaml`:
      - `Cluster matrix-db` with `instances: 2`.
      - `bootstrap.initdb`: database `synapse`, owner `synapse`,
        `localeCollate: C`, `localeCType: C`, `encoding: UTF8`. Synapse
        refuses any other collation.
      - `managed.roles` `mas`, with its password from `mas-role.sops.yaml`.
      - A CNPG `Database` `mas` owned by `mas`.
      - Also check that `components/postgres` doesn't override the locale.
- [x] **Flux.** In hgd1-k8s, add `apps/matrix.yaml`, a copy of
      `apps/cypht.yaml` with `include` of `components`. In this step only
      namespace, database and secrets go in `deploy/`; no ESS yet.
- [x] **Done when:**
      - `kubectl -n matrix get cluster matrix-db` is healthy with 2 ready,
        and the first backup is in S3.
      - The image is on GHCR.
      - `curl https://buunk.org/.well-known/matrix/server` gives
        `matrix.buunk.org:443` as JSON.
      - `curl -I https://buunk.org/` gives a 302 to jurrebuunk.com.

## Step 2: Install ESS

Step 1 finished on 2026-12-02:
- `matrix-db` is healthy with 2 servers on k8w01 and k8w02. `synapse` and
  `mas` both have collation C, and the first backup completed.
- The image `ghcr.io/jurrebuunk/hgd1-matrix:1.166.0-s3.1` is public.
- The worker is live.

- [x] **Release.** `deploy/release.yaml`, HelmRelease `matrix-stack`
      26.11.4. Main values:
      ```yaml
      serverName: buunk.org
      wellKnownDelegation: { enabled: false }   # the Worker serves it
      matrixRTC: { enabled: false }
      postgres: { enabled: false }
      ingress: { className: internal }           # see "Internal path" below
      synapse:
        ingress: { host: matrix.buunk.org }
        image: { registry: ghcr.io, repository: jurrebuunk/hgd1-matrix, tag: 1.166.0-s3.1, digest: sha256:56a68c4b43132d393f775be2e9cab1280a69d8ec495bd0a191b8d4344a1074d2 }  # key names: check helm show values
        postgres: { host: matrix-db-rw, user: synapse, database: synapse, sslMode: require,
                    password: { secret: matrix-db-app, secretKey: password } }
        media: { maxUploadSize: 90M, storage: { size: 5Gi } }   # cache only; Cloudflare caps requests at 100 MB
        additional: { s3.yaml: { config: <media_storage_providers, keys via configSecret> } }
      matrixAuthenticationService:
        ingress: { host: element-account.buunk.org }
        postgres: { host: matrix-db-rw, user: mas, database: mas, sslMode: require,
                    password: { secret: matrix-mas-role, secretKey: password } }
      elementWeb: { ingress: { host: chat.buunk.org } }
      elementAdmin: { ingress: { host: element-admin.buunk.org } }
      ```
      - Check every key against `helm show values` before using it.
      - MAS config with `{{ }}` templates needs `templateInlineConfig: false`
        or a Secret (`configSecret`).
- [x] **S3 provider.** Configure it as follows:
      - `store_local: true`, `store_remote: true`, `store_synchronous: true`,
        so an upload is in S3 before Synapse answers.
      - Endpoint `https://s3.lan.buunk.org`, region `us-east-1`, path-style.
      - `deploy/cleanup.yaml` runs daily and deletes cached files older
        than 7 days from the PVC. It uses pod affinity to the Synapse pod,
        since `local-path` is per node. Synapse fetches missing files back
        from S3.
- [x] **Network.** Use the components `egress/default` (federation needs the
      internet) and `egress/s3`. Pods get no access to the site.
- [x] **Public routes** in hgd1-k8s `infrastructure/cloudflared/config.yaml`,
      in this order:
      ```yaml
      - hostname: matrix.buunk.org
        path: ^/_synapse/admin(/.*)?$
        service: http_status:404
      - hostname: matrix.buunk.org
        path: ^/_matrix/client/(api/v1|r0|v3|unstable)/(login|refresh|logout)
        service: http://ess-matrix-authentication-service.matrix.svc.cluster.local:8080
      - hostname: matrix.buunk.org
        service: http://ess-synapse.matrix.svc.cluster.local:8008
      - hostname: element-account.buunk.org
        path: ^/api/admin(/.*)?$
        service: http_status:404
      - hostname: element-account.buunk.org
        service: http://ess-matrix-authentication-service.matrix.svc.cluster.local:8080
      - hostname: chat.buunk.org
        service: http://ess-element-web.matrix.svc.cluster.local:80
      ```
      Plus proxied CNAMEs `matrix`, `chat` and `element-account` to the
      `hgd1-apps` tunnel (one per name; the zone has MX records).
- [ ] **Internal path.** (`element-admin.buunk.org` works over WARP; its admin API access is open, see below.) ESS's own Ingresses use class `internal` (Traefik
      over WARP), with a `letsencrypt` certificate. Then:
      - Add a hostname route `element-admin.buunk.org` on `hgd1-internal`,
        with no DNS record (publish-an-internal-app).
      - Element Admin calls `/_synapse/admin` on `matrix.` and `/api/admin`
        on `element-account.`, which are blocked publicly.
        - **To test:** do hostname routes for `matrix.` and
          `element-account.` on `hgd1-internal` win over their public
          records for WARP users?
        - If yes, that's the internal way in.
        - If not, do admin work through
          `kubectl port-forward svc/ess-matrix-authentication-service 8080`
          and Synapse's admin API, and leave Element Admin for later.
- [x] **First user.**
      `kubectl -n matrix exec deploy/ess-matrix-authentication-service -- mas-cli manage register-user`
      creates `jurre` as admin. Others are made the same way later.
- [x] **Docs.** Update the following:
      - hgd1-k8s `docs/reference/routes.md` and `hosted-applications.md`.
      - The README here.
      - Close the item in hgd1-k8s PLAN.md.
- [ ] **Done when:**
      - federationtester.matrix.org is green for `buunk.org`.
      - I log in as `@jurre:buunk.org` with Element X (phone, without WARP)
        and on `chat.buunk.org`.
      - I join a room on matrix.org and send messages both ways.
      - An uploaded image shows up in `labctl s3 bucket show matrix-media`.
      - A Synapse pod restart loses nothing.

## Step 2 result (2026-12-02)

What was done and checked:
- ESS is installed. All pods run at about 0.5 GB in total.
- federationtester.matrix.org is green for `buunk.org`.
- Public endpoints answer correctly; `/_synapse/admin` and `/api/admin` give 404.
- Login as `@jurre:buunk.org` works through the public route.
- An uploaded image lands in `matrix-media`, and it downloads again after
  its local copy was deleted.
- The cleanup job runs on Synapse's node.

Deviations from the plan:
- **S3 key:** the chart's schema forbids `valueFrom` in `extraEnv`, so the
  whole provider config, key included, is a sops Secret loaded with
  `configSecret`.
- **Path-style S3:** set through `AWS_CONFIG_FILE`, a mounted ConfigMap.
- **Network policies:** the ingress policy is like Brainstem's. The
  namespace also needs `egress/kube-api`, for ESS's jobs.

Still open:
- [ ] Log in with Element X (phone, without WARP) and on `chat.buunk.org`.
  Check that MAS's "add an email" prompt doesn't block anything (no SMTP).
- [ ] Join a room on matrix.org and send messages both ways.
- [ ] **Element Admin needs the admin APIs**, which are blocked publicly. A
  split-horizon route on `hgd1-internal` for `matrix.` and
  `element-account.` would put everyone on WARP through the tunnel, where
  Gateway rule 2100 blocks anyone without an allow rule. So, pick one:
  - (a) Open the admin APIs publicly. They only accept admin tokens.
  - (b) Use `mas-cli` and `kubectl port-forward` only, and remove
    Element Admin.
  - (c) Split horizon plus Gateway allow rules for Matrix users on WARP.

## Risks to watch

- **Federation through Cloudflare.**
  - Browser Integrity Check is on for the zone, while Bot Fight Mode is
    off and there are no WAF rules.
  - If the federation tester or other servers get 403, add a WAF skip rule
    for `matrix.buunk.org` paths `/_matrix/federation` and `/_matrix/key`.
- **Upload limit.** Cloudflare's free plan caps a request at 100 MB, so
  Synapse is set to 90M.
- **Synapse is one pod with a PVC on one node.** If that node is down, Matrix
  is down until it comes back or the PVC is recreated empty. That's fine,
  since the PVC is only a cache.
- **Big rooms.** Joining large federated rooms costs RAM and database space
  fast.
- **Community support only.** Updates mean bumping the chart version (and
  the image's base) by hand.

## Later, not now

- Calls (Element Call): a UDP/TCP port forward on OPNsense to a NodePort, or
  a TURN host outside the network.
- Listing on `hub.buunk.org`.
- Backups of media beyond S3 itself (the bucket is on Ceph, three copies).
- Bridges (Hookshot is off).
