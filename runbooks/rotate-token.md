# Rotate NOTES_TOKEN

The single bearer token lives in the `notes-env` Secret and is read by the
server at startup, so rotating it means updating the Secret and restarting the
Deployment. Every connected client is disconnected by the restart and must be
given the new token. Unsynced edits stay in each client's local store and replay
once the client has the new token.

The live `notes-env` Secret is **owned by the SealedSecret controller** from
`infra/k8s/21-sealed-secret-env.yaml` (see `runbooks/deploy.md` §3). Re-seal and
apply that file; a direct `kubectl patch` is not durable because a later
SealedSecret sync can overwrite the Secret.

## 1. Generate and re-seal the Secret

Keep every key that should remain. The live key set is `NOTES_TOKEN`,
`RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`; the optional home-server/git keys from
`infra/k8s/secret.example.yaml` are currently unset. The command below reads the
live Secret, replaces only `NOTES_TOKEN`, and pipes the result to `kubeseal`
without printing any secret values (run from the repo root, needs `python3`):

```bash
umask 077
NEW_TOKEN="$(openssl rand -base64 48)"   # 48 random bytes, base64-encoded

kubectl -n notes get secret notes-env -o json \
  | NEW_TOKEN="$NEW_TOKEN" python3 -c '
import base64, json, os, sys
secret = json.load(sys.stdin)
secret["apiVersion"] = "v1"
secret["kind"] = "Secret"
secret["metadata"] = {"name": "notes-env", "namespace": "notes"}
secret["type"] = "Opaque"
secret.pop("status", None)
secret["data"]["NOTES_TOKEN"] = base64.b64encode(os.environ["NEW_TOKEN"].encode()).decode()
json.dump(secret, sys.stdout)
' \
  | kubeseal --controller-namespace sealed-secrets --controller-name sealed-secrets -o yaml \
  > infra/k8s/21-sealed-secret-env.yaml
unset NEW_TOKEN

kubectl apply -f infra/k8s/21-sealed-secret-env.yaml
```

Wait for the controller to sync the Secret, then retrieve the new token when
configuring clients (do not paste it into docs or logs):

```bash
kubectl -n notes get secret notes-env -o jsonpath='{.data.NOTES_TOKEN}' | base64 -d; echo
```

If you do not have `python3`, regenerate the sealed file with all values from
`runbooks/deploy.md` §3 (the optional keys can stay omitted).

Do **not** use the one-line alternative below for the live Secret unless you
also re-seal afterwards; the SealedSecret controller owns `notes-env`:

```bash
kubectl -n notes patch secret notes-env --type merge \
  -p '{"stringData":{"NOTES_TOKEN":"<new-token>"}}'   # not durable under SealedSecret
```

## 2. Restart the server

```bash
kubectl -n notes rollout restart deployment/notes-server
kubectl -n notes rollout status deployment/notes-server --timeout=120s
```

`strategy: Recreate` means a short downtime while the old pod is replaced (the
backup sidecar restarts with it).

## 3. Verify and update clients

```bash
TOKEN="$(kubectl -n notes get secret notes-env -o jsonpath='{.data.NOTES_TOKEN}' | base64 -d)"
curl -sS -o /dev/null -w 'new token: %{http_code}\n' \
  -H "Authorization: Bearer ${TOKEN}" \
  https://notes.lohzi.com/api/v1/bootstrap
unset TOKEN
```

Expect 200; a request with the old token expects 401. Then update the token in
every client:

- Web PWA: Settings → Connection → Token (stored in `localStorage`).
- Desktop app (Linux/macOS/Windows): Settings → Connection → Token (stored in
  the OS keychain via `keyring`).
- Android app: Settings → Connection → Token (stored in `localStorage`; there
  is no Android keychain backend).
- Any other Tauri/browser client on the old token.

Reload/reconnect each client; unsynced local edits will replay after the new
token is saved.

Note: rotating `RESTIC_PASSWORD` or the object-storage keys is a different
procedure. Change the restic repository key first (`restic key passwd` against
the repository, or re-initialise/migrate), then re-seal `notes-env` with the new
values using the same pattern as above; never leave the controller's sealed file
out of sync with the live Secret.
