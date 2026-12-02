# hgd1-matrix

Matrix for buunk (`@name:buunk.org`) on the hgd1 k3s cluster, with
[Element Server Suite Community](https://github.com/element-hq/ess-helm)
(chart `matrix-stack`). Flux deploys `deploy/` from this repo; the platform
([hgd1-k8s](https://github.com/jurrebuunk/hgd1-k8s)) points Flux here
(`apps/matrix.yaml`) and owns the public routes. Being built: see
[PLAN.md](PLAN.md) for the decisions and what's left.

| Part | What |
| --- | --- |
| `deploy/database.yaml` | Postgres `matrix-db`, 2 servers, databases `synapse` (collation C) and `mas`, backed up to S3 (`components/postgres` from hgd1-k8s) |
| `deploy/mas-role.sops.yaml` | Password of the Postgres role `mas` |
| `deploy/s3.sops.yaml` | S3 key of user `matrix`, owner of the bucket `matrix-media` (50G) |
| `image/` | Synapse as ESS ships it, plus `synapse-s3-storage-provider`; CI publishes `ghcr.io/jurrebuunk/hgd1-matrix:<image/VERSION>` |
| `worker/matrix-well-known.js` | The Cloudflare Worker on `buunk.org/.well-known/matrix/*` |

## Names

| Host | What | Access |
| --- | --- | --- |
| `buunk.org/.well-known/matrix/*` | The worker: points clients and servers to `matrix.buunk.org:443` | Public |
| `matrix.buunk.org` | Synapse (`/_synapse/admin` blocked) | Public |
| `chat.buunk.org` | Element Web | Public |
| `element-account.buunk.org` | MAS: login and account page (`/api/admin` blocked) | Public |
| `element-admin.buunk.org` | Element Admin | WARP only |

The rest of `buunk.org` redirects to `https://jurrebuunk.com/` for now (a
Cloudflare Single Redirect that skips `/.well-known/matrix/`). A website on
the apex later must use a Worker **route** (`buunk.org/*`), not a Custom
Domain, or it takes over the `.well-known` route.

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
