# Restore drill and disaster recovery

Run the **drill monthly**. A backup is only real after a restore has been
rehearsed. The `backup` sidecar container in the `notes-server` pod (scheduled
by `infra/backups/backup-loop.sh` at 03:00 `Asia/Kuala_Lumpur`) writes restic
snapshots to: object storage (`RESTIC_REPOSITORY`) and, when configured, the
home server over SFTP (`RESTIC_REPOSITORY_HOME`). There is no separate CronJob
pod: the hcloud volume can only be mounted by one pod, so the backup shares the
server pod's read-only `/data` mount. Both repositories hold snapshots of
`/data/vault`, `/data/db` and `/data/blobs` with retention 30 daily / 12 monthly.
The live `notes-env` currently configures only the object-storage repository
(Hetzner Object Storage `notes-lohzi`, hel1); the home-server copy and the git
snapshot (`GIT_REPO`) are supported but not enabled.

The `infra/backups/restore.sh` script works with the same image and environment
as `backup.sh`. Snapshot paths are absolute, so data lands under
`<target>/data/{vault,db,blobs}`.

## 1. Monthly drill (local, no cluster changes)

Use the locally built backup image and the same
repository credentials as the `notes-env` Secret. For the SFTP repository add
`-e HOME_SSH_KEY` and `-e SSH_KNOWN_HOSTS` as well.

```bash
docker build -t notes-backup:test infra/backups
docker build -f apps/server/Dockerfile -t notes-server:test .

rm -rf /tmp/notes-restore && mkdir -p /tmp/notes-restore

docker run --rm \
  -e RESTIC_REPOSITORY='s3:https://hel1.your-objectstorage.com/notes-lohzi' \
  -e RESTIC_PASSWORD='<restic passphrase>' \
  -e AWS_ACCESS_KEY_ID='<key>' \
  -e AWS_SECRET_ACCESS_KEY='<secret>' \
  -v /tmp/notes-restore:/restore \
  notes-backup:test \
  /usr/local/bin/restore.sh latest /restore
```

To restore a specific snapshot, list them and pass the short id:

```bash
docker run --rm -e RESTIC_REPOSITORY=... -e RESTIC_PASSWORD=... \
  notes-backup:test restic snapshots
docker run --rm ... notes-backup:test \
  /usr/local/bin/restore.sh --snapshot <id> /restore
```

### What to check

```bash
ls /tmp/notes-restore/data                        # vault, db, blobs
find /tmp/notes-restore/data/vault -name '*.md' | wc -l            # seed is 153; newer notes may add more
find /tmp/notes-restore/data/vault -type f ! -name '*.md' | wc -l  # seed is 82 assets; attachments add more
du -sh /tmp/notes-restore/data
```

- Snapshot timestamp is last night (03:00 Asia/Kuala_Lumpur); `restic snapshots`
  shows the retention (30 daily / 12 monthly) and `restic check` is clean.
- Open two or three notes: frontmatter present, body intact, and an embedded
  image file exists next to its note.
- Boot the restored data with a throwaway server container and hit `/readyz`:

```bash
docker run --rm -d --name notes-restore-drill -p 18787:8787 \
  -e NOTES_TOKEN=drill-token -v /tmp/notes-restore/data:/data notes-server:test
sleep 2
curl -sS -o /dev/null -w '%{http_code}\n' http://localhost:18787/readyz   # 200
curl -sS -H 'Authorization: Bearer drill-token' http://localhost:18787/api/v1/bootstrap | head -c 200; echo
docker stop notes-restore-drill
```

- Clean up (`rm -rf /tmp/notes-restore`) and note the drill date/result.

## 2. Restore into the cluster PVC (disaster recovery)

1. Scale the server down so the SQLite writer is stopped (and the RWO volume is
   free for the helper pod; the backup sidecar stops with the pod, so backups
   pause during the restore):

```bash
kubectl -n notes scale deployment/notes-server --replicas=0
kubectl -n notes wait --for=delete pod -l app=notes-server --timeout=120s
```

2. Restore the chosen snapshot locally (section 1), e.g. to `/tmp/notes-restore`.

3. Start a helper pod that mounts the `notes-data` PVC. Use the release tag
   currently in `infra/k8s/kustomization.yaml` (`v0.3.5` at the time of
   writing); the node has no `notes-server:latest` image:

```bash
cat <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: notes-restore-helper
  namespace: notes
spec:
  restartPolicy: Never
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
  containers:
    - name: helper
      image: notes-server:v0.3.5
      imagePullPolicy: IfNotPresent
      command: ["sleep", "3600"]
      volumeMounts:
        - name: data
          mountPath: /data
  volumes:
    - name: data
      persistentVolumeClaim:
        claimName: notes-data
EOF
kubectl -n notes wait --for=condition=Ready pod/notes-restore-helper --timeout=120s
```

4. Replace the PVC contents with the restored data:

```bash
kubectl -n notes exec notes-restore-helper -- sh -c 'rm -rf /data/vault /data/db /data/blobs'
kubectl -n notes cp /tmp/notes-restore/data/vault/. notes-restore-helper:/data/vault/
kubectl -n notes cp /tmp/notes-restore/data/db/.    notes-restore-helper:/data/db/
kubectl -n notes cp /tmp/notes-restore/data/blobs/. notes-restore-helper:/data/blobs/
kubectl -n notes delete pod notes-restore-helper
```

`db/` is optional (the index is rebuilt from the vault below); `blobs/` carries
the revision history. If only the vault is recoverable, copy `vault/` alone and
let `rebuild-index` recreate the index.

5. Bring the server back and rebuild the index:

```bash
kubectl -n notes scale deployment/notes-server --replicas=1
kubectl -n notes rollout status deployment/notes-server --timeout=120s
kubectl -n notes exec deploy/notes-server -c server -- node dist/index.js rebuild-index
```

6. Verify:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://notes.lohzi.com/readyz   # 200
TOKEN=$(kubectl -n notes get secret notes-env -o jsonpath='{.data.NOTES_TOKEN}' | base64 -d)
curl -sS -H "Authorization: Bearer ${TOKEN}" https://notes.lohzi.com/api/v1/bootstrap \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print("notes:", len(d.get("notes", [])), "assets:", len(d.get("assets", [])))'
```

Open the PWA and spot-check a note with an image. Clients with a cursor newer
than the restored feed will receive `resync` and fall back to bootstrap.
Then remove `/tmp/notes-restore`.
