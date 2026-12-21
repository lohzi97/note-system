# AGENTS.md — operating manual for AI agents

This repository is `/home/lohzi/Projects/note-system`, the home of **NoteSy** (Note + System/Sync;
the desktop/Tauri product name, formerly "Notes"). Read this file before editing anything.
It is the short, factual guide to what the project is, how to work in it without hurting the
owner, and where the authoritative details live. When this file disagrees with code/config, the
code/config wins — fix the doc in the same change.

The product name is only the display name: the repository, `@notes/*` package scope, identifier
`com.lohzi.notes`, `notes-server`/`notes-backup` images, Kubernetes namespace and
`notes.lohzi.com` domain keep the historical `notes` name.

## 0. Non-negotiables

- **Plain markdown files are canonical.** The vault on the `notes-data` PVC (`/data/vault`) is
  the product; SQLite (`/data/db/app.db`) and revision blobs (`/data/blobs`) are rebuildable
  server state. Any server change must keep `notes-server rebuild-index` able to reconstruct the
  index from the vault.
- **Never auto-merge conflicting edits.** A stale `put` becomes a conflict copy
  (`<name> (conflict <YYYY-MM-DD HH-mm>).md`); server content is kept. Do not add merge logic.
- **Desktop is unchanged by mobile work.** At >= 768 px the sidebar/list/workspace/settings DOM and
  classes must stay identical; phone changes are gated behind the mobile branches/media queries.
  The mobile spec is `docs/mobile-design-spec.md` (implemented; keep its verification log).
- **No CI.** `.github/` does not exist and app builds are manual. The gate is
  `./scripts/pnpm.sh check` (lint, typecheck, test, build, format:check) plus the Playwright e2e
  suite: `./scripts/pnpm.sh --filter @notes/web test:e2e`.
- **Secrets and private data:** never read, print, copy or commit `.env` or `.tmp/` (see §4).
- **Production is read-only for testing** unless the task is explicitly an authorized production
  operation. See §4.2.
- **Never run git write commands** (add, commit, amend, tag, push, reset, checkout, restore,
  clean, rebase, branch deletion) unless the user explicitly asks. In this project the
  orchestrator commits and pushes on the owner's behalf; agents leave changes in the worktree.
- **Do not print note contents or secrets in reports.** Use counts, paths, IDs and hashes.

## 1. Repo map

| Path | What it is |
|---|---|
| `apps/web` | Vite + React client = PWA = Tauri frontend. Dexie/IndexedDB store behind `NoteStore`; `src-tauri/` is the Tauri v2 shell (desktop + committed `gen/android`; no `gen/apple` yet). |
| `apps/server` | Node 24 + Hono + `ws` sync server (`src/app.ts`, `src/notes-service.ts`, `src/index.ts`). Serves the built PWA, `/api/v1/*`, `/ws`, and the public `/updates/*` feed. |
| `packages/protocol` | zod schemas and TS types for REST/WS. |
| `packages/sync-engine` | pure TS reconciliation, debounce, backoff, conflict logic. |
| `packages/markdown` | markdown-it pipeline: GFM, shiki, KaTeX, lazy Mermaid, wiki-link extraction. |
| `tools/notion-import` | `start` (`src/cli.ts`): Notion export → vault; `apply` (`src/apply-live.ts`): property-line cleanup against a live server, dry-run default. |
| `infra/k8s` | Kustomize base: namespace, deployment (server + backup sidecar), PVC, service, ingress, networkpolicy. `notes-env` is NOT in the kustomization. |
| `infra/backups` | `backup.sh`, `backup-loop.sh`, `restore.sh`, Dockerfile for the `notes-backup` sidecar/helper image. |
| `scripts/pnpm.sh` | Pinned pnpm (11.28.5) wrapper with writable store/cache/state under `/tmp/note-system-pnpm` (or `PNPM_SANDBOX_DIR`). |
| `scripts/publish-updates.sh` | Stages and optionally pushes the Desktop update feed (`--dry-run` default, `--push`). |
| `runbooks/` | deploy, upgrade, seed-vault, restore, rotate-token, build, release. |
| `docs/` | `mobile-design-spec.md` (spec + verification log). |
| `PLAN.md` | Design decisions, progress log, current roadmap/preflight/risks. |

## 2. Environment & tools

### 2.1 pnpm (always through the wrapper unless told otherwise)

```sh
./scripts/pnpm.sh install
./scripts/pnpm.sh check
./scripts/pnpm.sh dev        # API server :8787
./scripts/pnpm.sh dev:web    # Vite :5173
```

- The wrapper runs `npx --yes pnpm@11.28.5`. For dependency commands the store flags must come
  before the subcommand and `--filter` after it:
  `./scripts/pnpm.sh add --filter @notes/web <dep>` (ordering rule from the script comment).
- Arbitrary script: `./scripts/pnpm.sh --filter @notes/web test:e2e` (or `./scripts/pnpm.sh check`).
- Do not use global installs. Node is 24.x; Docker is available; use `/tmp` for scratch.
- `tauri.conf.json` calls `pnpm build` / `pnpm dev` directly from `PATH` during Tauri builds;
  verify `pnpm --version` is 11.28.5 (the sandbox `pnpm` is) when building the shell.

### 2.2 Server env and CLI

`apps/server/src/config.ts` reads:

| Env | Default | Notes |
|---|---|---|
| `NOTES_TOKEN` | required | single bearer token; required for the server, not for CLI commands |
| `NOTES_DATA_DIR` | `./data` | holds `vault/`, `db/app.db`, `blobs/`, `updates/` |
| `NOTES_STATIC_DIR` | unset | directory containing built PWA (`apps/web/dist`); resolved to absolute |
| `PORT` | `8787` | |
| `HOST` | `0.0.0.0` | |
| `LOG_LEVEL` | `info` | `fatal|error|warn|info|debug|trace|silent` |

CLI: `node apps/server/dist/index.js` (start), `... rebuild-index`, `... purge` (manual 30-day
tombstone purge). Routes: `/healthz`, `/readyz`, `/api/v1/*` (Bearer required; CORS reflects only
Tauri webview origins, preflight before auth), `/ws` (first frame `{t:"auth",token}`), public
`/updates/*` (feed from `$NOTES_DATA_DIR/updates`), then SPA fallback for everything else.
Assets are ≤ 25 MB, MIME-validated. `/api/v1/export` returns a zip of the vault.

### 2.3 Rust / Tauri / desktop

- Rust is not on the default `PATH`; export:
  ```sh
  export PATH="$HOME/.cargo/bin:$PATH"
  export CARGO_HOME=/tmp/notes-cargo
  export CARGO_TARGET_DIR=/tmp/notes-target
  export XDG_CACHE_HOME=/tmp/notes-cache
  ```
  The Tauri binary lands at `/tmp/notes-target/release/notes-app` when `CARGO_TARGET_DIR` is set.
- Tauri CLI 2.13.1 lives in `apps/web/node_modules/.bin/tauri`; from the root use
  `pnpm --filter @notes/web tauri ...`. Linux build prerequisites (WebKitGTK 4.1, libdbus, etc.)
  and signing variables are in `runbooks/build.md` / `runbooks/release.md`.
- **Long builds** (Rust/Tauri, Gradle, e2e) can take minutes: run them as managed background
  jobs and collect the output later. Never append `&` to a command in a one-shot shell; do not
  busy-poll.
- **Desktop smoke on the owner's display** (only when a display exists; the app's default hub is
  production, so point it at a local server before mutating anything):
  ```sh
  DISPLAY=:0 XDG_DATA_HOME=/tmp/notes-smoke-data \
    XDG_CONFIG_HOME=/tmp/notes-smoke-config XDG_CACHE_HOME=/tmp/notes-cache \
    timeout 30 /tmp/notes-target/release/notes-app > /tmp/notes-smoke.log 2>&1
  grep -iE 'tray|update|error' /tmp/notes-smoke.log | head
  ```

### 2.4 Android

```sh
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
export JAVA_HOME="$HOME/.sdkman/candidates/java/17.0.19-tem"
export PATH="$HOME/.cargo/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
export GRADLE_OPTS="-Xmx2g"
```

- SDK Platform 36, Build-Tools 36.0.0, NDK 28.2.13676358; JDK 17+ is required by Gradle.
- Debug build: `pnpm --filter @notes/web tauri android build --apk --debug` (universal APK at
  `gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk`). Add
  `--target aarch64` on disk-constrained machines → `apk/arm64/debug/app-arm64-debug.apk`.
- Edit `apps/web/src-tauri/gen/android` with care: `tauri android init` overwrites generated
  files, and `MainActivity.kt`, `ThemePlugin.kt`, `build.gradle.kts` (release signing) contain
  hand-maintained logic documented in `runbooks/build.md`. `keystore.properties` is ignored and
  must stay outside the repo.
- Device/emulator is `emulator-5554` by default (`adb devices` to confirm). The app's setup card
  prefills `https://notes.lohzi.com`; **change it to a local server for any write test** (from
  the emulator, host loopback is `http://10.0.2.2:<port>`; debug builds allow cleartext HTTP,
  release builds are HTTPS-only). See §4.2.
- Android specifics live in `runbooks/build.md` ("Known Android notes"): WebView < 140 pads
  native safe-area/IME insets, `ThemePlugin.kt` makes system bars follow the in-app theme, and
  Export vault on Android tells users to use the web app at `notes.lohzi.com`.

### 2.5 Local seeded server + headless Chrome pattern

Work against `/tmp`, never against production data:

```sh
rm -rf /tmp/notes-smoke && mkdir -p /tmp/notes-smoke/vault
cp -a /tmp/notion-vault-seed/. /tmp/notes-smoke/vault/   # if the seed is present; otherwise use a small fixture
NOTES_DATA_DIR=/tmp/notes-smoke node apps/server/dist/index.js rebuild-index
NOTES_TOKEN=smoke-token NOTES_DATA_DIR=/tmp/notes-smoke \
  NOTES_STATIC_DIR=apps/web/dist PORT=8788 node apps/server/dist/index.js   # background job
curl -sS http://127.0.0.1:8788/readyz
```

Open `http://127.0.0.1:8788/` with `/usr/bin/google-chrome --headless=new --remote-debugging-port=9222`
(or drive it with Playwright/CDP), enter `http://127.0.0.1:8788` + token `smoke-token` in the
setup card, and screenshot/inspect. `PORT=8788` avoids colliding with the Playwright server on
8787. `apps/server/dist` and `apps/web/dist` must be built first (`./scripts/pnpm.sh build`).

### 2.6 Tests

- Unit/integration: Vitest (colocated `*.test.ts(x)` beside sources; jsdom for web). Total gate as
  of 2026-12-21: **550 unit tests**. Re-run `./scripts/pnpm.sh check`; do not trust a stale count.
- E2E: Playwright in `apps/web/e2e`, projects in `apps/web/playwright.config.ts`:
  - `desktop` → `notes.spec.ts` (13 scenarios)
  - `mobile` → `mobile.spec.ts` with `devices['Pixel 7']` + Chrome (15)
  - `mobile-small` → `mobile.spec.ts` at 360×800, DSF 2, `isMobile`, `hasTouch` (15)
  - 43 total as of 2026-12-21; `retries: 0`, `workers: 1`, `serviceWorkers: 'block'`, Chrome channel.
  - The config starts the production server bundle on 127.0.0.1:8787 with a per-run
    `/tmp/notes-e2e-<pid>` data dir and Vite on 127.0.0.1:5173; build `apps/server` first. Run:
    `./scripts/pnpm.sh --filter @notes/web test:e2e` (single project:
    `./scripts/pnpm.sh --filter @notes/web exec playwright test --project=mobile`).
- Markdown is excluded from Prettier (`.prettierignore` has `*.md`), so `format:check` does not
  validate prose; keep docs consistent manually and still run the gate after code edits.

## 3. Conventions

### 3.1 TypeScript, formatting, lint

- `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`,
  `exactOptionalPropertyTypes`, `verbatimModuleSyntax`, `isolatedModules`, `noEmit`. Match the
  existing style; avoid `any`, unchecked casts, and non-null assertions where a narrow check fits.
- Prettier: width 100, single quotes, trailing commas, semicolons. Run `prettier --write` only on
  files you own (`./scripts/pnpm.sh exec prettier --write <owned paths>`), never a whole-repo
  rewrite from a subagent. ESLint 9 flat config: `@eslint/js` + typescript-eslint recommended,
  react-hooks rules for `apps/web`.
- UI: React 19, Zustand stores, Tailwind v4 semantic tokens (`bg-pane`, `text-fg`, `border-line`,
  `--accent-*`); no ad-hoc colours. Use existing components/patterns before adding abstractions.
- Server: Hono + zod validated config; never log tokens (`logger.ts` redacts `authorization` and
  `token`).

### 3.2 Commits, ownership and concurrency

- Conventional Commits, atomic and scoped: `feat(web): ...`, `fix(tauri): ...`,
  `docs(plan): ...`, `chore(infra): ...`, `test(web): ...`. The orchestrator writes commits; agents
  do not.
- Disjoint file ownership per agent is the rule. Stay inside your allowlist; if you must touch a
  shared/adjacent file, coordinate through the orchestrator instead of editing it.
- Only one agent touches `pnpm-lock.yaml` at a time (dependency changes must be serialized).
  Do not run two Tauri/Gradle builds against the same target/cache dirs concurrently.
- For docs-only changes, ignore unrelated dirty worktree files and never revert them. Check
  `git status --short` and `git diff -- <your files>` before reporting.

### 3.3 Tests and `data-testid`

- Add/adjust unit tests with the implementation (Vitest, colocated). E2E scenarios are
  acceptance tests: keep them deterministic, state-based (no unbounded sleeps), retries stay 0.
- Keep every existing `data-testid`. Names are kebab-case and surface-prefixed: `mobile-*`,
  `sheet-*`, `mobile-app-bar`, `mobile-list`, `mobile-row-<id>`, `mobile-row-menu`, `fab-new-note`,
  `mobile-editor`, `mobile-back`, `mobile-preview-toggle`, `mobile-overflow`, `mobile-dock`,
  `mobile-dock-more`, `mobile-browse`, `mobile-settings`, `theme-segment`, plus `settings-*`,
  `history-*`, etc. New tests should use stable test ids/roles, not CSS classes.
- Mobile work: re-read `docs/mobile-design-spec.md` (targets >= 44 px, touch feedback, no
  autofocus on note open, IME/safe-area rules, 768 px boundary). Verify desktop DOM stays
  unchanged and run the desktop e2e project as well as mobile projects.

## 4. Secrets & safety

### 4.1 Never read/print secrets

- `.env` (local credentials) and `.tmp/` (private Notion export) are git-ignored and off-limits
  unless the user explicitly directs otherwise; never copy them into images, docs, tests,
  commits or reports. Never enumerate their contents.
- `NOTES_TOKEN`: lives in `.env` locally and in the cluster's sealed `notes-env` Secret; clients
  store it in the OS keychain (desktop) or `localStorage` (web/Android). Use a synthetic token
  (`smoke-token`/`notes-e2e-token`) for local tests. Retrieve a real token only for an
  authorized operation and never print it; `kubectl -n notes get secret notes-env -o jsonpath=...`
  is read-only, but keep output out of logs/reports.
- `RESTIC_PASSWORD` and `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` are sealed in `notes-env`;
  snapshots are unreadable without the passphrase. Never commit plaintext.
- Desktop updater signing key: `~/.android/notes/notes-updater.key` (mode 0600) + `.pub`. Only the
  public key is in `tauri.conf.json`; never copy the private key into the repo. Losing it stops
  in-app updates for existing installs.
- When fetching or using secret material, keep it out of argv/env/logs where avoidable; use
  stdin/files with `umask 077`, unset variables afterward, and prefer `shred -u` for temp files.

### 4.2 Emulator / production rule

- A device, emulator or browser pointed at `https://notes.lohzi.com` (or using a production token)
  is **read-only for testing**: navigate, open, search, screenshot, inspect only. Do not create,
  edit, rename, upload or delete notes, folders or attachments there — not even "test" notes.
  Two agent test notes became production tombstones (`Notes/JAV.md`, `Untitled.md`) on
  2026-12-20.
- All mutation tests run against a local server (`/tmp/notes-smoke` pattern above, Playwright's
  own temp data dir, or the component/integration test harness). On Android, switch the server
  URL to the local host before writing.
- If a test accidentally writes to production, stop, do not attempt cleanup, and report the
  path/count and what changed to the orchestrator immediately.

### 4.3 Git and operations

- Never run destructive git commands, never commit/amend/tag/push, never delete untracked or
  tmp data belonging to the owner. Read-only git (`status`, `diff`, `log`, `show`) is fine.
- `sudo -S` image import (owner/authorized operator only; do not run without explicit task):
  ```sh
  read -rs SUDO_PASS
  ( printf '%s\n' "$SUDO_PASS"; docker save "notes-server:<tag>" ) |
    ssh devhetzner "sudo -S -p '' k3s ctr images import -"
  unset SUDO_PASS
  ```
  The password is the first line of stdin, never argv, env, or logs. Both `notes-server` and
  `notes-backup` images are imported and both kustomize tags bumped together; `imagePullPolicy`
  is `IfNotPresent`.
- Do not run builds, deploys, kubectl writes, Docker pushes or production migrations unless the
  task requires it. Read-only `kubectl --kubeconfig ~/.kube/config-hetzner-dev get ...` is allowed
  for verification. Never edit the cluster from a docs/test task.

### 4.4 Reporting

- Report only counts, paths, commit hashes and command outcomes — no note bodies, tokens,
  passwords, ciphertexts or private URLs. Say what you verified and what you could not verify.
- Do not leave background jobs or local servers running when you finish; kill/collect them.

## 5. Operations runbooks index

- **Deploy / upgrade server+PWA:** `runbooks/upgrade.md` (routine) and `runbooks/deploy.md`
  (first-time/checklist). Flow: build both images → `docker save` + `sudo -S` stdin import →
  bump both `newTag` values in `infra/k8s/kustomization.yaml` → `kubectl kustomize infra/k8s |
  grep 'image:'` → `kubectl apply -k infra/k8s` → `kubectl -n notes rollout status
  deployment/notes-server --timeout=180s` → verify `/healthz`, `/readyz`, PWA. Use kubeconfig
  `~/.kube/config-hetzner-dev`. Both containers restart together (`strategy: Recreate`).
- **Seed vault:** `runbooks/seed-vault.md` — importer converts `.tmp/<export>` into
  `/tmp/notion-vault-seed` (153 notes/82 assets), `kubectl cp` into the pod, `rebuild-index`,
  verify bootstrap. Live property-line migration: `runbooks/seed-vault.md` §5 (`apply`, dry-run
  default; `NOTES_TOKEN`/`NOTES_URL` from env, never `.env`).
- **Backups / restore drill:** `runbooks/restore.md` (run monthly). Manual backup:
  `kubectl -n notes exec deploy/notes-server -c backup -- /usr/local/bin/backup.sh`; logs:
  `kubectl -n notes logs deploy/notes-server -c backup -f`. Backup sidecar (not a CronJob) runs
  at 03:00 `Asia/Kuala_Lumpur` to Hetzner Object Storage; retention 30 daily / 12 monthly.
- **Rotate token:** `runbooks/rotate-token.md` — re-seal `notes-env` (controller-owned) and
  `kubectl apply -f infra/k8s/21-sealed-secret-env.yaml`, restart the Deployment, update clients.
- **Desktop release:** `runbooks/release.md` — bump `tauri.conf.json`, `apps/web/package.json`,
  `apps/web/src-tauri/Cargo.toml`; `./scripts/pnpm.sh check`; signed Tauri build with
  `TAURI_SIGNING_PRIVATE_KEY=~/.android/notes/notes-updater.key` and empty password;
  bundles are named `NoteSy_<v>_amd64.deb` / `NoteSy_<v>_amd64.AppImage` (the publish script
  picks them by version, not by product name);
  after a Linux `tauri build` run `scripts/fix-deb-package-name.sh <NoteSy_<v>_amd64.deb>` —
  Tauri kebab-cases `productName` (`NoteSy` → `note-sy`), so the script rewrites `Package: notes`
  and re-signs the `.deb` (a package rename breaks upgrades of installed `notes` packages);
  `scripts/publish-updates.sh --version <v> --from <bundle> --out /tmp/notes-updates --dry-run`
  then `--push`; verify `https://notes.lohzi.com/updates/latest.json`. `0.1.0` cannot auto-update;
  one manual install of `>= 0.2.1` is required.
- **Desktop/Android builds:** `runbooks/build.md` (Linux/Windows/macOS/iOS/Android sections,
  Android signing, known Android notes, release checklist). Artifacts: desktop under
  `apps/web/src-tauri/target/release/bundle/` (or `$CARGO_TARGET_DIR/release/bundle/`), Android
  under `apps/web/src-tauri/gen/android/app/build/outputs/apk/`.
- **PWA:** <https://notes.lohzi.com> is served by the same server container from `/app/public`;
  the update feed is public at `/updates/*` (no token).

## 6. Current state snapshot (2026-12-21)

- Repo: 55 commits on local `main`; `origin/main` is at `045c28e`, so the v0.3.7 release commits
  `2feabdb` (collapsible left sidebar), `a079478` (note templates) and `ddfcf62` (infra image
  tags) are not pushed; no GitHub Actions/CI; Node 24, pnpm 11.28.5.
- **PWA/server:** v0.3.7 deployed and live (`https://notes.lohzi.com/healthz` and `/readyz` 200);
  collapsible left sidebar and note templates present in the served bundle
  (`assets/index-wf8NOu4P.js`); history/restore, wiki links/backlinks, export, dark mode verified
  live. Image tags `notes-server:v0.3.7` / `notes-backup:v0.3.7` in `infra/k8s/kustomization.yaml`.
- **Desktop:** 0.2.2 signed on the feed (`/updates/latest.json` version 0.2.2; platforms
  `linux-x86_64` and `linux-x86_64-deb` today); `0.1.0` builds cannot auto-update.
- **Android:** 0.2.2 universal debug APK built (4 ABIs); **no release-signed APK yet**; Android
  uses `localStorage` for the token and uses the theme plugin described in
  `runbooks/build.md`.
- **iOS:** PWA is the default path; native `tauri ios init`/build has not run (needs the MacBook).
- **Cluster:** k3s `hummingfleet` (single node, 157.180.94.154), namespace `notes`, PVC
  `notes-data` 10Gi `hcloud-volumes` RWO, Deployment 1 replica / Recreate with `server` +
  `backup` sidecar, Ingress `notes.lohzi.com` (nginx; `notes-tls` wildcard Origin CA valid to
  2041), `notes-env` SealedSecret-owned (token, restic repo/password, S3 keys only),
  NetworkPolicy default-deny + 8787 ingress + DNS/443/22 egress. Backup sidecar: 03:00
  `Asia/Kuala_Lumpur` to Hetzner Object Storage `notes-lohzi` (hel1); optional home-server SFTP
  copy, git snapshot and Healthchecks ping are unset.
- **Tests:** last gate 550 unit tests; 43 e2e (desktop 13, mobile 15, mobile-small 15). Re-run
  `./scripts/pnpm.sh check` and the e2e command before relying on these numbers.
- **Other facts:** `notes-env` is outside `kubectl apply -k`; `notes-data` is single-mount, so
  backup must stay a sidecar; no weekly PVC snapshot, no scheduled purge, no ingress rate
  limiting, blobs are not GC'd.

## 7. Known limitations / follow-ups

- Native iOS build (MacBook; free provisioning expires every 7 days); PWA remains default.
- Second restic copy to the home server (`RESTIC_REPOSITORY_HOME`), nightly git snapshot
  (`GIT_REPO`) and Healthchecks ping (`HEALTHCHECK_URL`) are supported by `backup.sh` but not
  configured in the live Secret.
- Release-signed Android APK (keystore/keystore.properties/signing steps exist in
  `runbooks/build.md`; only debug APKs have been built).
- `[[Note#heading]]` anchors are not resolved (wiki links handle paths, titles and basenames).
- History dialog does not auto-refresh after a restore ack; reopen it to see the new revision.
- No empty-trash UI; `notes-server purge` is manual/unscheduled and blobs are never pruned.
- Disk hygiene: watch `~/.gradle`, `~/.android`, Docker images and `/tmp/notes-*` scratch dirs;
  use `CARGO_TARGET_DIR=/tmp/notes-target`, `XDG_CACHE_HOME=/tmp/notes-cache`, `GRADLE_OPTS=-Xmx2g`
  and `--target aarch64` for phone-only APKs. Do not delete the owner's caches without asking.
- No CI; no ingress rate limiting; no automated alerts (PVC usage is watched manually).

## 8. Quick checklist for a fresh agent

1. Read this file, `PLAN.md` (current-state §1, §10–§15), and the runbook for the area.
2. Check `git status --short`; do not touch unrelated changes.
3. Make the smallest change in your allowlist; add/adjust tests.
4. Run targeted tests, then `./scripts/pnpm.sh check` (and e2e if UI/sync changed).
5. Keep docs/runbooks consistent with the code; update `AGENTS.md` only if project-wide facts
   changed.
6. Report changed files, verification commands and results, ambiguities/assumptions, and any
   remaining risks or unverified facts.
