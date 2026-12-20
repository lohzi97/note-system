# Seed the vault from the Notion export

One-time first seed of the `notes-data` PVC with the vault converted by
`tools/notion-import`. The seed directory is a plain folder of markdown and
assets; the server's SQLite index is rebuilt from it afterwards.

## 1. Produce the converted vault

`.tmp/` holds the private Notion export (git-ignored, never copied into images).

```bash
./scripts/pnpm.sh --filter @notes/notion-import start -- \
  .tmp/<export-dir> /tmp/notion-vault-seed
```

The importer also moves leading custom Notion property blocks (`Archive: …`,
`Created: …`, `Date: …`) out of the page body and into frontmatter
`properties` (mapping the date keys to `created`/`updated`), so the seed has no
stray property lines above the content. `--dry-run` and `--report <file>` are
available; the JSON report has the authoritative counts.

Use the importer's own report for the authoritative numbers (pages read/written,
assets copied, links rewritten/unresolved, collisions). Independent count check:

```bash
find /tmp/notion-vault-seed -name '*.md' | wc -l            # 153
find /tmp/notion-vault-seed -type f ! -name '*.md' | wc -l  # 82 assets (CSVs skipped)
```

## 2. Copy the vault into the running pod

```bash
POD=$(kubectl -n notes get pod -l app=notes-server -o jsonpath='{.items[0].metadata.name}')
kubectl -n notes exec "$POD" -c server -- mkdir -p /data/vault
kubectl -n notes cp -c server /tmp/notion-vault-seed/. "$POD":/data/vault/
```

`kubectl cp` needs `tar` inside the container; `node:24-bookworm-slim` has it.
The container's `node` user (uid 1000) owns the extracted files.

## 3. Rebuild the index

```bash
kubectl -n notes exec "$POD" -c server -- node dist/index.js rebuild-index
```

Do this before anyone starts editing (the index is rebuildable from the vault
at any time; no data lives only in SQLite).

## 4. Verify with an authenticated bootstrap

```bash
TOKEN=$(kubectl -n notes get secret notes-env -o jsonpath='{.data.NOTES_TOKEN}' | base64 -d)
curl -sS -H "Authorization: Bearer ${TOKEN}" https://notes.lohzi.com/api/v1/bootstrap \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print("notes:", len(d.get("notes", [])), "assets:", len(d.get("assets", [])), "serverRev:", d.get("serverRev"))'
```

Expect `notes: 153 assets: 82` and a non-zero `serverRev`. A request without the
token must return 401. Then open `https://notes.lohzi.com`, enter the same token
in the web app's settings, and spot-check a note that contains an image.

## 5. Applying importer cleanups to an existing live vault

The property-line cleanup is also available as `apply` for a vault that is
already running. It matches notes by path against the seed directory, computes
the cleanup, and sends `put` messages over the sync WebSocket only for notes
whose path exists in the seed. **Dry run is the default**; `--apply` performs
the writes, and conflicts are reported without being forced.

The token is read from the environment only (never from `.env`), so load it
privately without echoing it:

```bash
export NOTES_URL="https://notes.lohzi.com"
export NOTES_TOKEN="$(kubectl -n notes get secret notes-env -o jsonpath='{.data.NOTES_TOKEN}' | base64 -d)"

# default: dry run, prints the paths that would change
./scripts/pnpm.sh --filter @notes/notion-import run apply -- \
  --source /tmp/notion-vault-seed

# write the changes (idempotent; a second run reports zero changes)
./scripts/pnpm.sh --filter @notes/notion-import run apply -- \
  --source /tmp/notion-vault-seed --apply

unset NOTES_TOKEN
```

The 2026-12-20 live migration changed 22 notes with 0 conflicts and left the
other 131 notes byte-identical.
