# Rotate NOTES_TOKEN

The single bearer token lives in the `notes-env` Secret and is read by the
server at startup, so rotating it means updating the Secret and restarting the
Deployment. Every connected client is disconnected by the restart and must be
given the new token.

## 1. Generate and patch the Secret

```bash
umask 077
NEW_TOKEN="$(openssl rand -base64 48)"
printf '%s' "$NEW_TOKEN" > /tmp/notes-token

kubectl -n notes patch secret notes-env --type merge \
  -p "{\"stringData\":{\"NOTES_TOKEN\":\"$(cat /tmp/notes-token)\"}}"
```

This patches only `NOTES_TOKEN`; the restic/git keys in the same Secret are
left untouched.

If the Secret is managed as a SealedSecret, instead re-seal it with the new
token (see `runbooks/deploy.md` step 3) and apply the regenerated
`infra/k8s/21-sealed-secret-env.yaml`, so a later re-apply of the sealed file
does not restore the old token.

## 2. Restart the server

```bash
kubectl -n notes rollout restart deployment/notes-server
kubectl -n notes rollout status deployment/notes-server --timeout=120s
```

`strategy: Recreate` means a short downtime while the old pod is replaced.

## 3. Verify

```bash
curl -sS -o /dev/null -w 'new token: %{http_code}\n' \
  -H "Authorization: Bearer $(cat /tmp/notes-token)" \
  https://notes.lohzi.com/api/v1/bootstrap
```

Expect 200. A request with the old token expects 401. Then update the token in
every client: web PWA settings (localStorage) and the Tauri apps (OS keychain).
Remove the temporary file:

```bash
shred -u /tmp/notes-token
```

Note: rotating `RESTIC_PASSWORD` or the object-storage keys is a different
procedure (re-initialise/migrate the restic repository); patch those keys in
`notes-env` the same way and update the sealed file.
