# NoteSy

NoteSy (Note + System/Sync) is a personal, local-first markdown note system. Plain `.md` files on
a Hetzner Cloud volume are the source of truth; every device syncs over HTTPS + WebSocket through
`https://notes.lohzi.com`.
Design and history live in [PLAN.md](./PLAN.md); the operating manual for AI agents is
[AGENTS.md](./AGENTS.md).

## What it is

- **Vault:** plain markdown files and assets under `/data/vault` on the `notes-data` PVC. The
  SQLite index and content-addressed revision blobs are rebuildable server state, never the
  source of truth.
- **Sync:** a single Node 24 / Hono + `ws` server (`apps/server`) with one bearer token,
  revision-ordered changes, offline-first clients, and conflict copies instead of auto-merges.
- **Clients:** one Vite + React bundle is the PWA at `https://notes.lohzi.com`, the frontend of
  the Tauri v2 desktop app (Linux/Windows/macOS), and the Tauri Android app. iOS defaults to the
  PWA.
- **Features:** CodeMirror 6 editor with split preview, version history (diff + restore),
  `[[wiki links]]` + backlinks, attachments, Settings → Export vault (zip), dark mode.
- **Backup:** a `backup` sidecar in the server pod runs restic at 03:00 `Asia/Kuala_Lumpur` to
  Hetzner Object Storage (`notes-lohzi`, hel1), retention 30 daily / 12 monthly.

## Quick start (development)

Requires Node 24 and pnpm 11.28.5. Run pnpm through the wrapper — it keeps pnpm's store, cache
and state in a writable temp directory and pins the version:

```sh
./scripts/pnpm.sh install
./scripts/pnpm.sh check        # lint + typecheck + test + build + format:check
./scripts/pnpm.sh dev          # API server on :8787
./scripts/pnpm.sh dev:web      # Vite client on :5173 (proxies /api and /ws to :8787)
```

Targeted checks: `./scripts/pnpm.sh --filter @notes/web test`, and the Playwright suite with
`./scripts/pnpm.sh --filter @notes/web test:e2e` (needs a built server and Chrome; projects
`desktop`, `mobile`, `mobile-small`). There is no GitHub Actions CI: `./scripts/pnpm.sh check`
plus the e2e suite is the gate before pushing.

## Where things live

| Path | What it is |
|---|---|
| `apps/web` | Vite/React client = PWA = Tauri frontend; Dexie/IndexedDB store; `src-tauri/` holds the Tauri shell (desktop + `gen/android`) |
| `apps/server` | Hono + `ws` sync server; serves the PWA, `/api/v1/*`, `/ws` and the public `/updates/*` feed |
| `packages/protocol` | zod schemas and TS types shared by server and clients |
| `packages/sync-engine` | pure TypeScript sync/reconciliation/backoff/conflict logic |
| `packages/markdown` | markdown-it render pipeline (GFM, shiki, KaTeX, Mermaid, wiki links) |
| `tools/notion-import` | one-time Notion export converter (`start`) and live property-line migration (`apply`) |
| `infra/k8s`, `infra/backups` | Kustomize manifests for the pod (server + backup sidecar); restic/backup scripts |
| `runbooks/` | deploy, upgrade, seed, restore drill, token rotation, desktop/Android builds, desktop releases |
| `docs/` | [mobile design spec](./docs/mobile-design-spec.md) and verification log |
| `scripts/` | `pnpm.sh` wrapper; `publish-updates.sh` for the desktop update feed |

## Deploy and release

- **Server / PWA:** routine releases follow [runbooks/upgrade.md](./runbooks/upgrade.md); full
  first-time setup (namespace, sealed `notes-env`, TLS, Cloudflare, seed) is in
  [runbooks/deploy.md](./runbooks/deploy.md). Images are built locally and imported into the k3s
  node with `docker save | ssh devhetzner "sudo -S -p '' k3s ctr images import -"` (sudo password
  on stdin), then both tags are bumped in `infra/k8s/kustomization.yaml` and applied with
  `kubectl apply -k infra/k8s`.
- **Seed and restore:** [runbooks/seed-vault.md](./runbooks/seed-vault.md),
  [runbooks/restore.md](./runbooks/restore.md) (monthly drill), manual backup
  `kubectl -n notes exec deploy/notes-server -c backup -- /usr/local/bin/backup.sh`.
- **Token rotation:** [runbooks/rotate-token.md](./runbooks/rotate-token.md) — the live
  `notes-env` Secret is owned by the SealedSecret controller, so re-seal rather than patch.
- **Desktop and Android builds:** [runbooks/build.md](./runbooks/build.md) (signing, Android
  prerequisites, known Android notes, release checklist).
- **Desktop auto-updates:** [runbooks/release.md](./runbooks/release.md). Installed apps poll
  `https://notes.lohzi.com/updates/latest.json`; artifacts live under `/data/updates/<version>/`
  on the PVC. Builds from `0.1.0` predate the updater and **cannot auto-update** — install
  `>= 0.2.1` manually once. The signing key is at `~/.android/notes/notes-updater.key` (`.pub`
  beside it); back it up, never commit it.

## Security notes

- Never commit `.env`, `.env.*` or `.tmp/` — the former holds local credentials, the latter is
  the private Notion export. Both are git-ignored; never copy them into images, docs or reports.
- `NOTES_TOKEN` lives in the local `.env` and in the cluster's sealed `notes-env` Secret. Desktop
  apps keep it in the OS keychain; web/Android keep it in `localStorage` behind TLS. Never paste
  it into docs, tests, logs or shell arguments.
- The restic repository passphrase and object-storage keys are sealed in `notes-env`. Keep the
  restic password in a password manager: without it the snapshots cannot be restored.
- The desktop updater signing key (`~/.android/notes/notes-updater.key`) is private and backed
  up outside the repo; only its public key is committed in `tauri.conf.json`. Losing it means
  installed apps can never auto-update again.
- `/updates/*` is public by design (manifest + signed installers, no vault data). Everything
  else in `/api/*` requires the bearer token; CORS reflects only the Tauri webview origins.

## Agents

Read [AGENTS.md](./AGENTS.md) before editing anything: it covers the non-negotiables, repo map,
environment setup (pnpm wrapper, Rust/Tauri and Android env, smoke patterns), conventions, the
emulator/production safety rule, and the operations index.
