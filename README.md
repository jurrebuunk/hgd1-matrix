# hgd1-matrix

Matrix for buunk (`@name:buunk.org`) on the hgd1 k3s cluster, with
[Element Server Suite Community](https://github.com/element-hq/ess-helm)
(chart `matrix-stack`). Flux deploys `deploy/` from this repo; the platform
([hgd1-k8s](https://github.com/jurrebuunk/hgd1-k8s)) points Flux here
(`apps/matrix.yaml`) and owns the public routes. Live since 2026-12-02;
[PLAN.md](PLAN.md) holds the decisions and what's left.

| Part | What |
| --- | --- |
| `deploy/database.yaml` | Postgres `matrix-db`, 2 servers, databases `synapse` (collation C) and `mas`, backed up to S3 (`components/postgres` from hgd1-k8s) |
| `deploy/mas-role.sops.yaml` | Password of the Postgres role `mas` |
| `deploy/s3.sops.yaml` | S3 key of user `matrix`, owner of the bucket `matrix-media` (50G) |
| `deploy/release.yaml` | HelmRelease of ESS `matrix-stack` 26.11.4: Synapse (our image, S3 media), MAS (local accounts), Element Web, Element Admin; calls off |
| `deploy/cleanup.yaml` | Daily job that trims Synapse's local media cache (files are in S3) |
| `deploy/networkpolicy.yaml` | Who may connect: the public tunnel only to HAProxy, MAS and Element Web |
| `image/` | Synapse as ESS ships it, plus `synapse-s3-storage-provider`; CI publishes `ghcr.io/jurrebuunk/hgd1-matrix:<image/VERSION>` |
| `worker/matrix-well-known.js` | The Cloudflare Worker on `buunk.org/.well-known/matrix/*` |

## Names

| Host | What | Access |
| --- | --- | --- |
| `buunk.org/.well-known/matrix/*` | The worker: points clients and servers to `matrix.buunk.org:443` | Public |
| `matrix.buunk.org` | Synapse, including its admin API (admin token only) | Public |
| `chat.buunk.org` | Element Web | Public |
| `element-account.buunk.org` | MAS: login and account page, including its admin API (admin token only) | Public |
| `element-admin.buunk.org` | Element Admin (the page; it calls the admin APIs above from the browser) | WARP only |

The rest of `buunk.org` redirects to `https://jurrebuunk.com/` for now (a
Cloudflare Single Redirect that skips `/.well-known/matrix/`). A website on
the apex later must use a Worker **route** (`buunk.org/*`), not a Custom
Domain, or it takes over the `.well-known` route.

## Accounts

Accounts are local to Matrix (MAS); nobody can register themselves. On a
machine with the kubeconfig:

```sh
kubectl -n matrix exec -it deploy/ess-matrix-authentication-service -c matrix-authentication-service -- \
  mas-cli manage register-user <name> --display-name "<Name>"     # asks for the password
kubectl -n matrix exec -it deploy/ess-matrix-authentication-service -c matrix-authentication-service -- \
  mas-cli manage set-password <name>                              # reset
kubectl -n matrix exec deploy/ess-matrix-authentication-service -c matrix-authentication-service -- \
  mas-cli manage lock-user <name> --deactivate                    # remove
```

Usernames can't be renamed. People change their password on
<https://element-account.buunk.org/account>. There is no mail (SMTP), so no
password reset by email. `jurre` is an admin (`--admin`, and
`admin_users` in `release.yaml` for Synapse's admin API).

## Updating

**Synapse image:** set the base in `image/Dockerfile` to the Synapse version
of the chart (`helm show values oci://ghcr.io/element-hq/ess-helm/matrix-stack
--version <v> | grep -A8 '^synapse:' `, then `crane digest
oci.element.io/synapse:<tag>`), bump `image/VERSION` (`<synapse>-s3.<n>`),
push; CI refuses a version that already exists. Then pin the new tag@digest
in the release.

**Worker:** edit `worker/matrix-well-known.js` and upload it as the script
`matrix-well-known` (module `worker.js`): Cloudflare dashboard → Workers →
`matrix-well-known` → Edit code, or the API (`PUT
/accounts/<id>/workers/scripts/matrix-well-known`). Check:

```sh
curl -s https://buunk.org/.well-known/matrix/server   # {"m.server":"matrix.buunk.org:443"}
curl -s https://buunk.org/.well-known/matrix/client   # {"m.homeserver":{"base_url":"https://matrix.buunk.org"}}
```

## Secrets

Encrypted with sops for the cluster's age key and mine (`.sops.yaml`):

```sh
SOPS_AGE_KEY_CMD="ssh-to-age -private-key -i ~/.ssh/id_ed25519" sops deploy/s3.sops.yaml
```

New S3 key: `labctl s3 user rotate-keys matrix --out matrix.env`, put it in
`deploy/s3.sops.yaml`, delete the file.
