# Deploy notes.lohzi.com

Target: the `hummingfleet` k3s cluster (single node, 157.180.94.154), namespace
`notes`, ingress class `nginx` (ingress-nginx), TLS via Cloudflare Origin CA,
zone SSL mode **Full (strict)**.

Prerequisites on the machine running the deploy: `kubectl` (use
`--kubeconfig ~/.kube/config-hetzner-dev` or export `KUBECONFIG`), `docker`,
`kubeseal`, and SSH access to the node via the `devhetzner` alias.

Cluster facts this runbook relies on:

- The wildcard Cloudflare Origin CA certificate (SANs `*.lohzi.com`, `lohzi.com`,
  `glencourt-mc.lohzi.com`; valid to 2041) already exists as the TLS secret
  `glencourt-mc-tls` in namespace `glencourt-mc`. It covers `notes.lohzi.com`.
- The `hcloud-volumes` StorageClass is the vault's storage (glencourt-mc's
  main data PVC uses it too). `local-path` volumes are on the node disk and
  covered by Hetzner server backups; `hcloud-volumes` are not, which is why the
  nightly restic backup sidecar in the server pod is the backup.
- The `notes-data` PVC is a block device that can only be mounted by one pod.
  The backup therefore runs as a `backup` sidecar container in the same
  `notes-server` pod (shared volume, mounted read-only), not as a CronJob pod.
- Sealed Secrets (`sealed-secrets` namespace) is installed, `kubeseal` is at
  `/usr/local/bin/kubeseal`.
- The notes-env Secret is **not** part of `kubectl apply -k` (see
  `infra/k8s/kustomization.yaml`), so routine applies never reset the token.
- `notes-env` is owned by the `SealedSecret` controller from
  `infra/k8s/21-sealed-secret-env.yaml` (see step 3).

## 1. Build and import the images

Build both images from the repository root at a fresh tag. The currently
deployed tag is in `infra/k8s/kustomization.yaml` (`v0.3.5` at the time of
writing); bump it for every release rather than reusing a cached tag.

```bash
TAG=v0.3.5

docker build -f apps/server/Dockerfile -t "notes-server:${TAG}" .
docker build -t "notes-backup:${TAG}" infra/backups
```

Import both images into the k3s node's containerd. `sudo` on `devhetzner` reads
its password with `-S` from the first line of stdin, so feed it from a secret
variable (a password manager or the owner's local `.env`), never from argv, an
environment passed over SSH, or logs; unset it afterwards:

```bash
read -rs SUDO_PASS   # or load it privately; never echo it
( printf '%s\n' "$SUDO_PASS"; docker save "notes-server:${TAG}" ) |
  ssh devhetzner "sudo -S -p '' k3s ctr images import -"
( printf '%s\n' "$SUDO_PASS"; docker save "notes-backup:${TAG}" ) |
  ssh devhetzner "sudo -S -p '' k3s ctr images import -"
unset SUDO_PASS
```

Point the kustomize `images:` transformer at those tags in
`infra/k8s/kustomization.yaml` (`newTag` for both `notes-server` and
`notes-backup`), then check the render. The Deployment sets
`imagePullPolicy: IfNotPresent` so the node's imported image is used; a new pod
created from the bumped tag resolves it locally.

```bash
kubectl kustomize infra/k8s | grep 'image:'
```

## 2. Namespace

```bash
kubectl apply -f infra/k8s/namespace.yaml
```

## 3. Secret `notes-env` (sealed with kubeseal)

The live `notes-env` Secret is owned by the sealed-secrets controller from
`infra/k8s/21-sealed-secret-env.yaml` (applied once with
`kubectl apply -f infra/k8s/21-sealed-secret-env.yaml`). The committed file is
sealed with the cluster's controller key and currently carries the live key
set: `NOTES_TOKEN`, `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`,
`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`. The Secret is intentionally not
in `infra/k8s/kustomization.yaml`, so `kubectl apply -k` never resets it.

`infra/k8s/secret.example.yaml` documents the optional backup keys
(`RESTIC_REPOSITORY_HOME`, `HOME_SSH_KEY`, `SSH_KNOWN_HOSTS`,
`HEALTHCHECK_URL`, `GIT_REPO`, `GIT_DEPLOY_KEY`, `AWS_DEFAULT_REGION`); none is
set in the live Secret today. The server only needs `NOTES_TOKEN`; the backup
sidecar needs `RESTIC_REPOSITORY` and `RESTIC_PASSWORD` and skips the steps or
modes whose optional keys are unset.

To create the Secret on a new cluster, or to change its values (see
`runbooks/rotate-token.md`), regenerate the sealed file with **every key that
should remain**: the SealedSecret replaces the Secret, so omitting a key drops
it. Use `--from-file` for multiline values (SSH keys, known_hosts) and
`--from-literal` for single-line ones; never commit the plaintext:

```bash
kubectl create secret generic notes-env -n notes \
  --from-literal=NOTES_TOKEN="$(openssl rand -base64 48)" \
  --from-literal=RESTIC_REPOSITORY='s3:https://hel1.your-objectstorage.com/notes-lohzi' \
  --from-literal=RESTIC_PASSWORD='<restic passphrase>' \
  --from-literal=AWS_ACCESS_KEY_ID='<key>' \
  --from-literal=AWS_SECRET_ACCESS_KEY='<secret>' \
  --dry-run=client -o json \
  | kubeseal --controller-namespace sealed-secrets --controller-name sealed-secrets -o yaml \
  > infra/k8s/21-sealed-secret-env.yaml

kubectl apply -f infra/k8s/21-sealed-secret-env.yaml
```

Never commit the plaintext values; the sealed file is safe to commit because it
is encrypted with the cluster's controller key. Never apply a file sealed from
placeholder values.

The example above seals the five live keys and leaves the optional ones out.
Add optional keys with `--from-literal` / `--from-file` only if they are
configured; for the home-server SSH keys build `SSH_KNOWN_HOSTS` with
`ssh-keyscan -t ed25519 <home-host> github.com > /tmp/known_hosts` and pass it
with `--from-file=SSH_KNOWN_HOSTS=/tmp/known_hosts` (never commit that file).
A direct `kubectl create secret generic` without `kubeseal` is only
safe when the SealedSecret is not used; because the controller owns the live
`notes-env`, a later SealedSecret sync can overwrite a directly patched Secret.

Retrieve the token for clients:

```bash
kubectl -n notes get secret notes-env -o jsonpath='{.data.NOTES_TOKEN}' | base64 -d; echo
```

## 4. TLS secret `notes-tls` (copy the wildcard Origin CA certificate)

The notes Ingress references `notes-tls`. Copy the existing wildcard cert from
`glencourt-mc-tls` (no `jq` needed). This is already in place on the live
cluster; repeat it only if the wildcard certificate is rotated or the namespace
is rebuilt:

```bash
kubectl -n glencourt-mc get secret glencourt-mc-tls -o jsonpath='{.data.tls\.crt}' | base64 -d > /tmp/notes-origin.crt
kubectl -n glencourt-mc get secret glencourt-mc-tls -o jsonpath='{.data.tls\.key}' | base64 -d > /tmp/notes-origin.key
chmod 600 /tmp/notes-origin.key

kubectl -n notes create secret tls notes-tls \
  --cert=/tmp/notes-origin.crt --key=/tmp/notes-origin.key \
  --dry-run=client -o yaml | kubectl apply -f -

shred -u /tmp/notes-origin.crt /tmp/notes-origin.key
```

Verify:

```bash
kubectl -n notes get secret notes-tls -o jsonpath='{.data.tls\.crt}' | base64 -d \
  | openssl x509 -noout -subject -dates -ext subjectAltName
```

Expect `CN = CloudFlare Origin Certificate`, `DNS:*.lohzi.com`, expiry 2041
(verified 2026-12-20). If
the wildcard cert is ever rotated in `glencourt-mc`, repeat this step. (To use a
fresh per-host certificate instead, create it in Cloudflare: SSL/TLS → Origin
Server → Create Certificate for `notes.lohzi.com`; the secret must then be named
`notes-tls` too. No cert-manager annotation is used, matching glencourt-mc.)

## 5. Cloudflare (zone owner checks)

The two owner actions below are **done** and verified 2026-12-20 (`/healthz` and
`/readyz` return 200 directly, with no Access redirect). This section is the
setup checklist if the zone/hostname is ever rebuilt and the troubleshooting
reference for 302/521 responses. Routine deploys need no Cloudflare changes.

- **SSL/TLS mode** must stay **Full (strict)** - the Origin CA cert is only
  trusted by Cloudflare's edge.
- **DNS**: the zone's `*.lohzi.com` wildcard is a proxied CNAME to the
  Cloudflare Tunnel on the Mint VM; an exact record overrides it. Verify in
  Cloudflare DNS that an exact **proxied A** record `notes` → `157.180.94.154`
  exists (the same pattern as `glencourt-mc`). Without the exact record
  `notes.lohzi.com` still resolves to Cloudflare edge IPs via the wildcard but
  routes to the tunnel, not to this cluster.
- **Access**: the zone has a wildcard self-hosted Access app with email OTP,
  which without an exception would answer with a 302 to
  `lohzi.cloudflareaccess.com`. The notes app has its own bearer-token auth and
  its API/WebSocket clients (PWA requests, Tauri apps) cannot pass an Access
  login, so the **Bypass** application for the exact hostname
  `notes.lohzi.com` exists (Zero Trust → Access → Applications → self-hosted
  application, policy action Bypass, include Everyone) - mirroring
  `glencourt-mc-bypass`. If `/readyz` or API calls redirect to Access, add or
  repair it.
- No Cloudflare Tunnel is needed for notes. Cloudflare proxies WebSockets
  natively; the client pings every 30 s (the ingress timeout is 95 s, just
  under Cloudflare's 100 s HTTP edge timeout).

## 6. Apply the manifests

```bash
kubectl apply -k infra/k8s
kubectl -n notes rollout status deployment/notes-server --timeout=120s
kubectl -n notes get pods,svc,ingress,pvc
```

The Deployment uses `strategy: Recreate` (single SQLite writer), so a rollout
stops the old pod before starting the new one. The pod runs two containers:
`server` and `backup` (the sidecar runs `backup-loop.sh`, scheduled at 03:00
`Asia/Kuala_Lumpur`). Any pod template change - including an image tag bump or
the backup schedule - triggers that Recreate restart.

## 7. Verify

Locally through a port-forward (independent of Cloudflare):

```bash
kubectl -n notes port-forward svc/notes-server 18787:8787 &
sleep 2
curl -sS -o /dev/null -w 'healthz %{http_code}\n' http://localhost:18787/healthz   # 200
curl -sS -o /dev/null -w 'readyz  %{http_code}\n' http://localhost:18787/readyz    # 200
curl -sS -o /dev/null -w 'pwa     %{http_code}\n' http://localhost:18787/           # 200
kill %1
```

Through Cloudflare (after the DNS exact record and Access Bypass are in place):

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://notes.lohzi.com/healthz   # 200
curl -sS -o /dev/null -w '%{http_code}\n' https://notes.lohzi.com/readyz    # 200
```

If these return 302 to `cloudflareaccess.com`, the Access Bypass application is
missing; if they return 521/522, the exact DNS A record points at the wrong
origin.

## 8. First-time seed and backup check

Seed the vault and rebuild the index - see `runbooks/seed-vault.md`.

The backup runs as the `backup` sidecar container of the `notes-server` pod
(`backup-loop.sh` sleeps until the next 03:00 `Asia/Kuala_Lumpur` and then runs
`backup.sh`). The live `notes-env` currently configures only the object-storage
repository; the home-server SFTP copy and git snapshot are optional and unset.
Run one backup right now without waiting:

```bash
kubectl -n notes exec deploy/notes-server -c backup -- /usr/local/bin/backup.sh
```

Follow the sidecar's scheduler/backup logs:

```bash
kubectl -n notes logs deploy/notes-server -c backup -f
```

Expect `backup complete` (and a skipped HEALTHCHECK ping if `HEALTHCHECK_URL`
is unset). A template change to the Deployment (image tag, env, resources)
restarts the pod via `Recreate`, so the sidecar's next scheduled run recalculates
from the new pod's start time. Then do the restore drill in
`runbooks/restore.md`.
