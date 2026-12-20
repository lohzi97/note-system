# Upgrade a release

The Deployment runs one replica with `strategy: Recreate` (single SQLite
writer), so every upgrade has a brief downtime window: the old pod terminates,
then the new pod starts and becomes ready. The pod contains two containers
(`server` and the `backup` sidecar), so both images share the same tag bump
and the same restart. WebSocket clients retry with
backoff and replay from their cursor; unsynced edits stay in the client store.
Avoid upgrading in the middle of an editing session.

## 1. Build and import the images

Same as `runbooks/deploy.md` step 1. Build a fresh tag for both images (the
currently deployed tag is `v0.3.5` in `infra/k8s/kustomization.yaml`), then
import them into the k3s node. The sudo password is the first line of stdin for
`sudo -S`; never put it in argv/env/logs and unset it afterwards:

```bash
TAG=v0.3.5   # or the next release tag
docker build -f apps/server/Dockerfile -t "notes-server:${TAG}" .
docker build -t "notes-backup:${TAG}" infra/backups

read -rs SUDO_PASS   # or load it privately; never echo it
( printf '%s\n' "$SUDO_PASS"; docker save "notes-server:${TAG}" ) |
  ssh devhetzner "sudo -S -p '' k3s ctr images import -"
( printf '%s\n' "$SUDO_PASS"; docker save "notes-backup:${TAG}" ) |
  ssh devhetzner "sudo -S -p '' k3s ctr images import -"
unset SUDO_PASS
```

The Deployment uses `imagePullPolicy: IfNotPresent`, so the imported images are
used without a registry.

## 2. Bump the kustomize image tags

Edit `infra/k8s/kustomization.yaml` and bump **both** images together (they
are the two containers of the same pod):

```yaml
images:
  - name: notes-server
    newTag: v0.3.5
  - name: notes-backup
    newTag: v0.3.5
```

Review what will change:

```bash
kubectl kustomize infra/k8s | grep 'image:'
```

`kubectl apply -k` does not touch the `notes-env` Secret (owned by the
SealedSecret controller), the `notes-tls` Secret, or the `notes-data` PVC.

## 3. Apply and watch the rollout

```bash
kubectl apply -k infra/k8s
kubectl -n notes rollout status deployment/notes-server --timeout=180s
kubectl -n notes get pods -o wide
```

The rollout replaces the old pod; expect the readiness probe to take a few
seconds while the server opens the SQLite index. No manual DB migration step
exists: the SQLite index is rebuildable, and if a release changes the index
format follow its release notes (worst case:
`kubectl -n notes exec deploy/notes-server -c server -- node dist/index.js rebuild-index`).

## 4. Verify

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://notes.lohzi.com/readyz   # 200
curl -sS -o /dev/null -w '%{http_code}\n' https://notes.lohzi.com/healthz  # 200
kubectl -n notes logs deployment/notes-server -c server --tail=50
kubectl -n notes logs deployment/notes-server -c backup --tail=20   # scheduler started
```

Check the web app loads and edits sync from a second device.

## Rollback

Re-apply the previous tag (edit `newTag` back and `kubectl apply -k infra/k8s`),
or undo the last Deployment revision:

```bash
kubectl -n notes rollout undo deployment/notes-server
kubectl -n notes rollout status deployment/notes-server
```

The vault files are plain markdown on the PVC, so a rollback of the server
image never touches note content. Both containers ship in the same pod
template, so rolling back the Deployment reverts the server and backup images
together; the backup sidecar's schedule recalculates from the new pod's start.
