# NoteSy — Build Plan

Product name: **NoteSy** (Note + System/Sync), renamed from "Notes" on 2026-12-20 with the owner's icon; the repo, `@notes/*` package scope, `com.lohzi.notes` identifier and `notes` server/domain infrastructure keep their historical names.

Status: **v0.3 — Phases 0–5 complete; PWA v0.3.5 deployed, desktop 0.2.2 on the update feed** · 2026-12-20 · Owner: lohzi

**Changes in v0.2:** all open decisions closed (§3); Notion export analysed and import moved into Phase 1 (§9); native-build preflight added (§12); execution model for subagent orchestration added (§13); `.tmp/` git-ignored; repo initialised.

**Changes in v0.3:** current-state reconciliation after Phase 5 — backup sidecar (no CronJob), sudo -S stdin image import, Cloudflare/Origin CA facts marked done, preflight marked done, execution model updated with the emulator/production safety rule and ownership/concurrency conventions, roadmap outcomes and follow-ups, refreshed risks. History in the progress log below is unchanged.

**Progress log**

| Date | Phase | Result |
|---|---|---|
| 2026-12-19 | 0 · A0 scaffold | Accepted — install/lint/typecheck/test (45 tests)/build green; server `healthz`/`readyz` verified from the production bundle |
| 2026-12-19 | 0 · A2 Tauri shell | Accepted by config review (`tauri info`, JSON/TOML valid, 53 icons generated) — first compile, `tauri android init` and `tauri ios init` deferred until §12 preflight; production CSP allows `ipc:` |
| 2026-12-19 | 0 · A1 editor | Accepted — 59 tests, lint/typecheck/build green; in-browser check: split view, syntax highlighting, KaTeX, shiki, Mermaid, live typing → preview |
| 2026-12-19 | 0 · A2 compile | After the user's §12 preflight: `cargo check` of the Tauri shell passes (Rust 1.100.1, WebKitGTK 4.1 2.52.6) — 48.6 s clean |
| 2026-12-19 | 0 · Android project | `tauri android init` succeeded (NDK 28.2.13676358); `apps/web/src-tauri/gen/android` committed-ready; iOS init awaits the MacBook |
| 2026-12-19 | 1 · B2 importer | Accepted — 46 tests; real run: 153/153 pages written, 82/82 assets byte-identical, 80/80 image refs resolve, 6 csv skipped, 0 errors; idempotent re-run writes 0 |
| 2026-12-19 | 1 · B1 server | Accepted — 75 server + 42 protocol tests; full repo gate 193 tests green; production-bundle smoke on the real seed: `rebuild-index` 153 notes/82 assets with ids, bootstrap `serverRev 153`, PWA + SPA fallback, auth 401, asset `image/png` |
| 2026-12-19 | 1 · B3 infra | Accepted — image builds and runs as non-root with B1's server (`/readyz`, auth, `rebuild-index`), restic backup/restore round-trip locally, 10 k8s resources render and client-dry-run against the real cluster; runbooks written |
| 2026-12-19 | 1 · Cluster prep | Namespace `notes`, wildcard TLS copy `notes-tls`, sealed `notes-env` (token in `.env`), PVC/Service/Ingress/NetworkPolicies applied on Hetzner; Deployment + backup CronJob await image import and backup targets |
| 2026-12-19 | **Deployed v0.1.0** | Images `notes-server:v0.1.0`/`notes-backup:v0.1.0` imported into k3s (`sudo -S` via stdin); Deployment rolled out (hcloud volume bound); vault seeded (235 files) + `rebuild-index` 153/82 in the pod; **https://notes.lohzi.com** via Cloudflare (DNS A record + Access bypass done by owner): PWA 200, `/readyz` 200, bootstrap 401/153 notes, WebSocket auth 1.2 s · 153-change replay 2.5 s · idempotent put 2.8 s |
| 2026-12-19 | 2 · C1 + C2 | Accepted — full gate 288 tests (sync-engine 34 incl. 200-iteration property test, web 70), lint/typecheck/format/build green; orchestrator browser check of the real app: setup → 153 notes → split editor → search → Notion image fetched with auth and rendered; C2 toolbar/shortcuts/attachments verified by its own browser run |
| 2026-12-19 | 2 · C3 e2e | Accepted — Playwright 10/10 on the orchestrator's run (two browser contexts = two devices): A→B note 1.3 s incl. 800 ms debounce, rename 166 ms, delete 200 ms, restore 113 ms, offline→live 37 ms, conflict banner 52 ms + conflict copy verified via REST; web unit tests 71; one app fix (offline pending count) |
| 2026-12-19 | Backups | Blocked by a real cluster constraint: hcloud-CSI volumes are single-mount (`mount … Resource busy`), so a separate backup pod can never read the PVC → CronJob removed; redesign as a backup sidecar in the server pod (B3) with 443/22 egress; `notes-env` sealed with token + restic repo/password + S3 keys |
| 2026-12-19 | **Backups live** | v0.2.0 rolled out (real PWA + backup sidecar, 03:00 MYT); Hetzner Object Storage `notes-lohzi` (hel1) after the owner fixed the secret key; first snapshot `a4a8dd7f` in 16 s; restore drill from the orchestrator's machine: 422 files (13.1 MiB) in 13 s, 235 vault files match live, md5 spot-check identical |
| 2026-12-19 | 3 · D1 desktop | Accepted — `cargo check`, 93 web tests (+22), e2e 10/10; `tauri build` produced `Notes_0.1.0_amd64.deb` (10 MiB release) + AppImage; native window verified on the owner's display (Tauri default server `https://notes.lohzi.com`); token in OS keychain (`keyring` crate, Linux Secret Service), optional `~/Notes` mirror (off by default), manual build runbook for Linux/Windows/macOS/iOS/Android (`runbooks/build.md`) — no CI for app builds (owner's decision) |
| 2026-12-19 | Repo | Initial history: 13 atomic commits (scaffold → protocol → sync-engine → markdown → server → importer → web editor/sync/shell → desktop+Tauri → e2e → infra/runbooks → plan), 311 tests green at `check`, pushed to `git@github.com:lohzi97/note-system.git` (HEAD `d8937c7`); no private/ignored file tracked; GitHub CI removed by owner decision (local `pnpm check` gate instead) |
| 2026-12-19 | 5 · Dark mode | Accepted — System/Light/Dark toggle (sidebar footer, persisted, pre-paint inline script, `prefers-color-scheme`), semantic CSS tokens + Tailwind v4 `@custom-variant dark`, CodeMirror light/dark themes swapped via compartment (no remount), shiki `github-dark`, Mermaid dark theme with re-hydration, contrast ≥ 4.5:1 verified; setup/settings screens tokenised by orchestrator; Tauri CSP allows the inline theme script by sha256; 319 tests + e2e 10/10 |
| 2026-12-19 | 4 · Android | Accepted — universal debug APK built (4 ABIs), installed on `emulator-5554`; orchestrator entered the token via adb: **Live, 153 notes synced, editor + attach/camera toolbar working on the emulator**. Exposed a real cross-cutting bug: no CORS on `/api/*` for Tauri webview origins → fixed server-side (allow-list, preflight before auth, 7 tests), deployed v0.3.1; desktop builds were equally affected. Mobile UX: Browse bar/overlay, stacked panes, safe-area insets, sync-on-resume. `runbooks/build.md` is the complete Linux/Windows/macOS/iOS/Android guide incl. release signing + checklist |
| 2026-12-20 | 3b · Updater + tray | Accepted — Tauri updater (signing key at `~/.android/notes/`, pubkey committed), public `/updates` feed from the PVC (v0.3.2), `scripts/publish-updates.sh`, tray menu with sync status, close-to-tray, autostart, `runbooks/release.md`; 0.2.0 then **0.2.1** published (0.2.1 fixes WASM blocked by CSP in native builds — found by the owner on a real phone) |
| 2026-12-20 | **Mobile redesign** | Owner verdict on the first phone layout: "weird". Three independent reviews (IA, ergonomics, visual) → `docs/mobile-design-spec.md`; rebuilt in three tracks: screen-based List ↔ Editor with history-backed Back, FAB, inline search, Browse/Settings pushed, docked 44 px toolbar + sheets, no autofocus, IME insets; 44 px targets everywhere, contrast/dark fixes. Verified: 404 unit tests, **36 e2e** (desktop 10 · Pixel 7 13 · 360×800 13), emulator screenshots incl. real soft keyboard; desktop DOM unchanged. Deployed as PWA v0.3.4 (`c75a683`…`3c7a3b3`) |
| 2026-12-20 | Android theme bands | Native status/gesture bands + system-bar icons follow the in-app theme via a Tauri `theme` plugin (`a30ee29`) |
| 2026-12-20 | **Live migration** | Importer now moves custom Notion property blocks (`Archive:/Created:/…`) into frontmatter; applied to the live vault over the sync protocol: 22 notes, 0 conflicts, idempotent re-run = 0; verified all 131 untouched notes byte-identical to the seed (YAML-aware). Two tombstones (`Notes/JAV.md`, `Untitled.md`) are agent test notes created on the production-connected emulator — never part of the vault; they age out of Trash in 30 days. **Rule added:** emulator/production-connected testing must never create, edit or delete notes; mutations only against local servers |
| 2026-12-20 | **5 · History, wiki links, export, polish** | Accepted — server history/revision/export endpoints; History dialog (desktop modal / mobile sheet) with line diff, rendered preview and byte-identical restore; `[[wiki links]]` with resolution, create-on-click, `[[` autocomplete and Backlinks on both surfaces; Settings → Export vault (.zip); importer cleanup + live migration; PWA 192 icon, divider/helper polish. Gate: **496 unit tests, 39 e2e** (desktop 11 · Pixel 7 14 · 360×800 14). Deployed **v0.3.5** (PWA; history + export verified live); desktop **0.2.2** signed and published to the update feed (first in-app updater release); APK 0.2.2 built (`14b9974`) |
| 2026-12-20 | Docs + **rename to NoteSy** | All docs re-verified against code/cluster and `AGENTS.md` added (`b6c4357`); product renamed to **NoteSy** with the owner's icon across Tauri/Android/PWA (`159d44e`…`3982727`), PWA **v0.3.6** live; Debian package kept as `notes` via `scripts/fix-deb-package-name.sh` so installed debs upgrade cleanly (`878021f`); desktop **0.2.3** published (both Linux platforms); APK 0.2.3 built |
| 2026-12-20 | **Rebrand to NoteSy** | Product renamed "Notes" → **NoteSy** with the owner's teal book/network icon: Tauri `productName`, window title, tray tooltip/menu, desktop sidebar heading, Settings copy, Android launcher label and PWA manifest/`<title>`/icons (192/256/512, favicon, apple-touch-icon); desktop 0.2.3 bundles are `NoteSy_0.2.3_amd64.deb` / `NoteSy_0.2.3_amd64.AppImage`. Identifier `com.lohzi.notes`, `@notes/*` packages, `notes-server` images, namespace and `notes.lohzi.com` unchanged. PWA/server v0.3.5 and desktop 0.2.2 remain the last published releases |
| 2026-12-21 | Collapsible left sidebar | Desktop-only: `Sidebar` + `NoteList` wrapped in `#left-sidebar` (`App.tsx`) so the editor gets the full width when collapsed; toggle (`left-sidebar-toggle`) in the workspace header and the empty state, `Ctrl/Cmd+\`; preference persisted per device in `localStorage` under `note-system.left-sidebar-collapsed`. Unit + desktop e2e coverage |
| 2026-12-21 | **Note templates (phase 1)** | Core + desktop UI: templates are ordinary notes under a `_templates` folder segment (owner = prefix before it), resolved for their owner folder and descendants; `default: true` frontmatter in the template's own YAML marks the folder default (one per owner, nearest ancestor inherited). "+ New note" seeds the folder's default template body (not for notes created inside `_templates` or folder placeholders), empty non-template notes show a template picker row (apply template / New template), and template notes show a Template badge + Default template toggle. Templates are hidden from lists, folder counts and the search index while `_templates` folders show their own count. Unit + desktop e2e coverage. Mobile (phase 2): the editor overflow sheet gains `Apply template…` for empty non-template notes and a `Default template` toggle for template notes, a templates sheet lists the note folder's templates plus `New template`, Browse's "All notes" count excludes template notes, and the FAB fills new notes with the folder default (unit + mobile e2e scenario 15) |
| 2026-12-21 | **v0.3.7 deployed** | Collapsible left sidebar (desktop) + note templates (phase 1); gate **550 unit tests, 43 e2e** (desktop 13 · Pixel 7 15 · 360×800 15); images `notes-server:v0.3.7` / `notes-backup:v0.3.7` built locally and imported into k3s; kustomize tags bumped (`ddfcf62`) and `kubectl apply -k infra/k8s` rolled out (Recreate); `/healthz` and `/readyz` 200, PWA asset `index-wf8NOu4P.js` serves both test ids (`left-sidebar-toggle`, `template-picker`); update feed unchanged (desktop 0.2.3) |

## 1. Goal

Replace Notion with a self-hosted, local-first markdown note system:

- **Plain markdown files are the source of truth.** No proprietary database, no lock-in; the whole vault is a folder I can copy and walk away with.
- **Near-real-time sync (a few seconds)** across every device I use: Linux, Windows, macOS, Android, iOS, and any browser.
- **Offline-first.** Read and edit with no network; sync resumes automatically.
- **Markdown source editing + live preview.**
- **Version history + backups** so a bad edit or a dead disk never costs me notes.
- **Running cost ≈ $0 extra** (existing Hetzner k8s cluster + home server).

### Non-goals (binding for v1)

Databases/properties, tag management UI, real-time multi-user collaboration, public page sharing, end-to-end encryption. Tags live in frontmatter as plain text (the Notion import already preserves them) and can get a UI later.

### Success criteria for v1

| # | Criterion | How it's verified |
|---|-----------|-------------------|
| 1 | Edit on device A → visible on device B within 3 s, no manual refresh | Playwright e2e with two browser contexts; manual check desktop ↔ phone |
| 2 | Airplane-mode edit → reconnect → synced, nothing lost; concurrent edits → conflict copy, never silent overwrite | Sync-engine property tests + e2e |
| 3 | Server vault is a plain folder of `.md` files (+ assets) | `kubectl cp` the PVC and open it in any editor |
| 4 | Nightly backup lands off-site (current live target: Hetzner Object Storage; a second home-server copy is an optional follow-up); restore drill documented | Restore last night's snapshot into a local container |
| 5 | Usable on phone browser (PWA), Linux desktop app, Android APK | Install and daily-use for one week |
| 6 | All 153 Notion notes + 82 assets imported with every image link resolving | Importer report (§9) |

## 2. Two questions that shaped the design

### 2.1 Git as the sync backbone? No — history and backup only.

| Concern | Reality |
|---|---|
| History size | Not the real problem. Text deltas are tiny; a heavily edited 1,000-note vault is tens of MB per year. It only bloats if you commit every keystroke. |
| Real-time | Git has no server→client push. You would poll `fetch` every N seconds, so latency ≥ N. "A few seconds" means hammering the remote from every device. |
| Conflicts | A divergent edit stops automation on a merge/rebase conflict; a sync daemon must then guess. |
| Mobile | Git libraries on Android/iOS are second-class; every device carries a full `.git`; file watchers race with index locks. |

**Decision:** sync over HTTPS + WebSocket with a server-side revision log (§8). Git is never part of the sync path; the backup sidecar can additionally push a nightly vault snapshot to a private GitHub repo (`GIT_REPO`, history browsing only) — supported by `backup.sh` but not enabled in the live Secret today. Clients never touch Git.

### 2.2 Flutter or Tauri? → TypeScript + Tauri v2 (locked).

| | TypeScript + Tauri v2 | Flutter |
|---|---|---|
| Markdown editor quality | **CodeMirror 6** (what Obsidian is built on): markdown syntax, split preview, image paste, vim mode, deep plugin ecosystem | Thinner: `re_editor` for source, `markdown_widget`/`prism_markdown` for preview (`flutter_markdown` **discontinued April 2025**) |
| Web fallback | **Free** — the same Vite bundle is the PWA | Possible but multi-MB CanvasKit/Wasm payload, weaker mobile-web text input |
| Languages | TS everywhere; Rust only as thin shell glue | Dart everywhere |
| Mobile maturity | Tauri 2 mobile works but is the least-trodden path | Mature plugin ecosystem on pub.dev |
| Shared code with server | Protocol types, validation, and the **sync engine** shared 1:1 with the Node server | Would need a Dart server or a second language |
| Existing fluency | Node/pnpm present; Rust toolchain installed during preflight (§12) | Flutter toolchain already installed |

The editor is the product, the web target is the stated safety net and Tauri gives it for free, and the hard part (sync engine) becomes a pure-TypeScript module tested once and shipped everywhere. Accepted cost: younger mobile shell — mitigated by the Phase 0 spike and the web app being the floor.

## 3. Locked decisions

| # | Decision | Value |
|---|----------|-------|
| D1 | Stack | TypeScript everywhere; React 19 + Vite client; **Tauri v2** shells for desktop (Linux/Windows/macOS) and mobile (Android/iOS); same bundle served as a **PWA** at `https://notes.lohzi.com` |
| D2 | Hub | **Hetzner k8s**, `https://notes.lohzi.com` (Ingress + Cloudflare Origin CA TLS `notes-tls`; no cert-manager). Home server = optional second restic target (supported by `backup.sh`, not configured yet), warm standby later. P2P/Syncthing is *not* the sync backbone (both peers must be online; no always-on hub; iOS via third-party) |
| D3 | Auth | Single personal bearer token (`openssl rand -base64 48`), stored in a k8s `Secret`; clients keep it in the OS keychain (desktop Tauri) or `localStorage` (web and Android, behind TLS). No accounts, no signup endpoint |
| D4 | Sync | WebSocket revision-ordered change stream; LWW with **conflict copies, never auto-merge** (v1); optional nightly git snapshot on the server only (supported, not configured in the live Secret) |
| D5 | Editor | CodeMirror 6 source view + split/preview toggle; markdown-it + GFM, shiki, KaTeX, lazy Mermaid |
| D6 | Storage | Plain files are canonical. Assets referenced by relative paths; may live beside the page (Notion layout) or under `attachments/<yyyy>/<mm>/` for new uploads. SQLite on the server is a **rebuildable index** |
| D7 | iOS | Native build on the Intel MacBook (Xcode). Note: a free Apple ID signs apps for 7 days only; TestFlight needs the $99/yr programme. **PWA is the default iOS path**; native iOS only if weekly re-signing is acceptable |
| D8 | Notion import | Runs in Phase 1 as the seed of the vault (§9) |

## 4. Architecture

```mermaid
flowchart LR
  subgraph Devices
    W[Web PWA<br/>any browser]
    D[Desktop app<br/>Tauri: Linux / Windows / macOS]
    M[Mobile app<br/>Tauri: Android / iOS]
  end

  subgraph Hetzner k8s — notes.lohzi.com
    IN[Ingress + TLS<br/>Cloudflare Origin CA]
    SVC[notes-server<br/>Node 24 · TS · Hono · ws<br/>serves PWA + /api + /ws]
    PVC[(PVC<br/>vault/*.md · SQLite index · revision blobs)]
    BJ[backup sidecar<br/>restic 03:00 MYT]
    SVC --- PVC
    BJ -. read-only mount .-> PVC
    IN --> SVC
  end

  HS[Home server<br/>optional restic target]
  OS[(Hetzner Object Storage<br/>restic repository)]
  GH[(Private GitHub repo<br/>optional git snapshot)]

  W & D & M -- "HTTPS + WebSocket<br/>revision-ordered changes" --> IN
  BJ --> OS
  BJ -. optional .-> HS
  BJ -. optional .-> GH
```

**One server container** serves the static PWA, `/api/*` and `/ws` on the same origin — one TLS cert, one Deployment; the `backup` sidecar shares the pod so it can mount the single-attach hcloud volume read-only. In development the Vite server proxies `/api` and `/ws` to `localhost:8787`.

**Why the hub is on Hetzner:** "changes appear within seconds, wherever I am" needs an always-reachable endpoint with TLS already handled by the cluster ingress. The home server is the planned second restic target and later warm standby.

## 5. Tech stack

| Layer | Choice |
|---|---|
| Monorepo | pnpm workspaces (pnpm 11.28.5 via `scripts/pnpm.sh`), TypeScript 5.x strict, ESLint 9 flat config, Prettier (markdown excluded), Vitest, Playwright |
| Client UI | React 19 + Vite, Zustand, Tailwind v4; PWA manifest + service worker (`vite-plugin-pwa`) |
| Editor | CodeMirror 6 (`@codemirror/lang-markdown`, autocomplete, search, commands) built directly |
| Preview | `markdown-it` (+ GFM tables/strikethrough/task lists), `shiki`, `katex`, `mermaid` lazy-loaded; shared in `packages/markdown` |
| Native shell | Tauri v2 — plugins `sql`, `store`, `fs`, `dialog`, `opener`; desktop-only `updater`, `process`, `autostart`; inlined Android `theme` plugin (Kotlin `ThemePlugin`) for system bars; desktop token in the OS keychain via `keyring` |
| Client storage | Dexie/IndexedDB on every target (web, desktop, Android) behind one `NoteStore` interface; the server SQLite file is only the rebuildable index |
| Search | MiniSearch (client-side over the synced vault; ≈150 notes today, fine to ~10k) |
| Server | Node 24 + TypeScript, **Hono** + `ws`, `better-sqlite3`, `zod`, `pino`; single replica (single writer keeps SQLite + PVC simple) |
| Shared packages | `packages/protocol` (zod schemas/types), `packages/sync-engine` (pure TS), `packages/markdown` (render pipeline) |
| Infra | Docker multi-stage image; Kustomize manifests (Namespace, Deployment with backup sidecar, PVC, Ingress, NetworkPolicy); Secret sealed once with kubeseal (outside Kustomize); local `pnpm check`; optional Healthchecks.io dead-man ping |

## 6. Data model

Canonical unit is a **note = one markdown file**. Folders are real folders.

```
/data/vault/                              # the product: plain files
  IT/FVM (Flutter Version Management).md
  Projects/note-system.md
  IT/FVM (Flutter Version Management)/Untitled.png   # imported asset, beside its page
  attachments/2026/12/<uuid>.png                     # new uploads
/data/db/app.db                           # index only — rebuildable: `notes-server rebuild-index`
/data/blobs/<sha256>                      # content-addressed revision history
```

**Frontmatter (optional, human-editable; written by the importer and the app):**

```yaml
---
title: FVM (Flutter Version Management)   # defaults to filename
created: 2025-01-24T13:36:00+08:00
updated: 2026-03-09T11:25:00+08:00
tags: [IT, flutter]
source: notion
---
```

**Server index (`notes` table):** `id` (uuid, stable across renames/moves), `path`, `title`, `rev` (server-assigned monotonic), `hash` (sha256 of file bytes), `size`, `created_at`, `updated_at`, `deleted_at` (tombstone; a 30-day purge is implemented as the manual `notes-server purge` CLI and is not scheduled in the Deployment). Plus `revisions(note_id, rev, hash, size, changed_at)`, `changes(seq, rev, note_id, kind)` (the ordered feed clients replay), `assets(path, hash, size, mime)`.

**Client local store:** same fields plus `base_rev` (revision an edit started from), `dirty` (unpushed), and one `cursor` (last server rev seen).

**Path rules:** POSIX relative paths, NFC-normalised, no `..`, max 255 bytes per segment; server rejects anything else. Renames keep the `id`.

## 7. Conflict and history policy

- **Never auto-merge, never overwrite in v1.** If a `put` carries `baseRev != current rev` and different content, the server writes the client text to `<name> (conflict <YYYY-MM-DD HH-mm>).md` (new `id`, same folder), keeps the server version, returns both. Client shows a "Conflict copy created" banner. Browsing two files is a 10-second human task; a wrong auto-merge is a data-loss bug. (`diff3` / CRDT can be layered later because the stored form stays plain markdown.)
- **Every accepted write is recoverable.** Each `put` stores a content-addressed blob; re-saving identical content costs nothing. Revisions are retained (no automatic compaction yet; blobs are not garbage-collected).
- **Deletes are tombstones** for 30 days and can be restored from Trash; older tombstones are removed only by the manual `notes-server purge` CLI (not scheduled) and there is no empty-trash UI yet.

## 8. Sync protocol

```
Auth:  REST → Authorization: Bearer <token>
       WS   → first frame within 5 s: { t:"auth", token }  (browsers cannot set WS headers; keeps tokens out of URLs/logs)
CORS:  /api/* reflects only the Tauri webview origins (tauri://localhost,
       http(s)://tauri.localhost, capacitor://localhost); preflight runs before auth

GET  /api/v1/bootstrap?since=<rev>   → { serverRev, notes:[...], tombstones:[...], assets:[...] }
GET  /api/v1/health                   → { status, version }
GET  /api/v1/notes/:id/history        → note + revision list
GET  /api/v1/notes/:id/revisions/:rev → one revision's content
GET  /api/v1/export                   → application/zip attachment (vault files)
WS   /ws                              (subscribe after auth with { t:"sub", since:<rev> })
  C→S  { t:"put", note:{ id, path, content, baseRev, hash } }
  S→C  { t:"ack", id, rev, hash }
        { t:"conflict", id, rev, serverNote, conflict:{ id, path } }
        { t:"change", note }          (strictly rev-ordered; tombstones included)
        { t:"asset", asset }
        { t:"resync" }                (since is older than the retained feed → call bootstrap)
  C↔S  { t:"ping" } / { t:"pong" }   (30 s; drop after 2 misses)
POST /api/v1/assets                   (multipart ≤ 25 MB, MIME-validated) → { id, path, hash }
GET  /api/v1/assets/<path>            (served from vault, immutable by hash query → cacheable)
```

**Flow:** keystroke → local store write (`dirty`, `baseRev`) → **800 ms debounce** (also flush on note switch / blur / unload) → `put` → server writes atomically (`tmp` + `rename`), records revision, fans out `change` → other clients update the list; if the note is open and clean they hot-swap content preserving the cursor; if dirty they leave it and its own `put` will conflict. Reconnect uses exponential backoff (1 s → 30 s, jitter) and replays `since = cursor`. Typical end-to-end latency **< 1 s**, worst case ~3 s.

**Version history UI** (Phase 5) lists revisions, diffs, and restores a blob as a new `put`.
Implemented: the desktop dialog / mobile sheet shows a line diff, rendered preview and restores the selected revision as a new edit; `[[wiki links]]` with backlinks and Settings → Export vault are also live.

## 9. Notion import (`tools/notion-import`, runs in Phase 1)

**Export facts** (`.tmp/53aaca19-…_ExportBlock-…`, 13 MB, 241 files; verified by the importer): 153 `.md` pages under `Notes/<Area>/<Sub>/`, every filename suffixed ` <32-hex-id>.md`, 82 assets beside their pages (76 png + 4 jpg + 1 pdf + 1 sh), 6 CSV database indexes, **80 real relative image refs** (67 percent-encoded, all resolving) + 9 code-sample placeholders that merely look like links, 4 relative non-image links (2 → skipped csv, 1 pdf, 1 sh), **0 internal `.md` links, 0 `Untitled` titles, 0 filename collisions**. Header format (131 of 153 pages):

```
# <Title>

Created time: January 24, 2025 1:36 PM
Last edited time: March 9, 2026 11:25 AM
Tags: IT, flutter
```

11 pages add `Web Resources: …`; 22 pages have no standard Notion metadata (custom `Archive`/`Date` blocks or none) and keep their whole body with the title from the filename.

**Import rules:**

1. Walk every `.md`; parse the header block (`# Title`, blank line, then `Created time` / `Last edited time` / `Tags` / `Web Resources` in any order) → frontmatter `title/created/updated/tags/web_resources` (ISO 8601, `+08:00`) + `source: notion`; other `Key: value` lines in a recognised header go to a `properties` map; body = everything after the header. No `id` is emitted — the server assigns it on first index.
2. Output filename = sanitised title with the id suffix stripped; on a name collision keep the suffix for the colliding pages. `Untitled <id>.md` → `Untitled <first 8 hex of id>`.
3. Copy non-markdown assets unchanged, preserving the folder structure, so the 89 image links keep resolving with no rewriting.
4. Rewrite any internal `.md` links to the new filenames; report anything unresolved. Links to skipped CSVs are reported separately, not as errors. Code fences, inline code and template placeholders are never treated as links.
5. **Skip the CSVs** (they are database indexes of pages already imported); list them in the report.
6. Idempotent and `--dry-run`-able; report: pages read/written/skipped, assets copied, links rewritten/unresolved, collisions.
7. Leading custom `Key: value` property blocks in the body (for example `Archive: No`, `Created: …`, `Date: …`) are moved into frontmatter `properties`; `Created`/`Last edited`/`Date` are mapped to the `created`/`updated` frontmatter fields. The same cleanup can be applied to an existing live vault with the importer's `apply` tool (`--source <seed-dir>`, dry-run by default; `--apply` sends `put` messages over the WebSocket only for notes whose path exists in the seed, so it is idempotent and reports conflicts).

**Verification (passed 2026-12-19):** 153 in → 153 out; all 82 assets byte-identical (sha256); 80/80 image references resolve; 6 CSVs listed as skipped; re-run writes 0; 235 files in `/tmp/notion-vault-seed`. **Live property-line migration (2026-12-20):** 22 notes updated over the sync protocol, 0 conflicts, idempotent re-run = 0; all 131 untouched notes byte-identical to the seed.

**Seeding the server:** the importer writes into the vault directory the local server uses in tests; for Hetzner, `kubectl cp` (or `kubectl exec -i … tar x`) the folder into the pod's PVC — documented in `runbooks/seed-vault.md` (including the live `apply` flow).

## 10. Hosting, backups, security

**Hetzner k8s (`infra/k8s/`, facts verified on the cluster 2026-12-20):** k3s on one node (`hummingfleet`, 157.180.94.154; k3s v1.36.2), `ingressClassName: nginx` (ingress-nginx), Sealed Secrets controller, two default StorageClasses so the vault `PVC` (`notes-data`, 10 Gi RWO, `hcloud-volumes`, bound) names its class explicitly; `Namespace notes`; `Deployment` `notes-server` (1 replica, `strategy: Recreate`, containers `server` + `backup`, images `notes-server:v0.3.5` / `notes-backup:v0.3.5`, `imagePullPolicy: IfNotPresent`, `NOTES_TOKEN` from `notes-env`, `NOTES_DATA_DIR=/data`, `NOTES_STATIC_DIR=/app/public`, `PORT=8787`, `LOG_LEVEL=info`); `NetworkPolicy` default-deny all ingress/egress, ingress on 8787 only from ingress-nginx, egress DNS + 443/22; the `notes-env` Secret is owned by the `SealedSecret` controller (keys today: `NOTES_TOKEN`, `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) and is deliberately not part of the kustomization. Probes: `/healthz` (liveness), `/readyz` (PVC writable + DB open). Image delivery mirrors glencourt-mc: local build, then `docker save <image>:<tag>` piped to `ssh devhetzner` where `sudo -S -p '' k3s ctr images import -` reads the sudo password as the first line of stdin (never in argv/env/logs); both tags then bump together in `infra/k8s/kustomization.yaml`.

**Cloudflare (mirrors glencourt-mc, per its handoff doc):** the zone has a proxied wildcard `*.lohzi.com` CNAME → Cloudflare Tunnel (other apps) **and** a wildcard Access app enforcing email OTP. For `notes.lohzi.com` both owner actions are **done** (verified 2026-12-20: `/healthz` and `/readyz` return 200): (1) DNS → exact proxied A record `notes` → `157.180.94.154` (an exact record overrides the wildcard tunnel); (2) Zero Trust → Access → Applications → self-hosted `notes-bypass`, exact hostname `notes.lohzi.com`, one policy **Bypass → Everyone** (the app's bearer token is the only auth layer; an OTP wall would break the PWA, API, WebSocket and Tauri clients). TLS: the wildcard Cloudflare Origin CA secret `glencourt-mc-tls` was copied into `notes` as `notes-tls` (SANs `*.lohzi.com`, `lohzi.com`, `glencourt-mc.lohzi.com`; valid to 2041), zone SSL mode Full (strict), no cert-manager. Ingress annotations `proxy-read-timeout: "95"` / `proxy-send-timeout: "95"` stay under Cloudflare's 100 s edge timeout; the client pings every 30 s. Real client IPs are restored cluster-wide (`CF-Connecting-IP`).

**Deploy:** routine releases follow `runbooks/upgrade.md` — build both images, import them with the `sudo -S` stdin pattern above, bump both kustomize tags, `kubectl apply -k infra/k8s` (kubeconfig `~/.kube/config-hetzner-dev`), watch `rollout status`, verify `/healthz`, `/readyz` and the PWA. First-time setup (namespace, sealed `notes-env`, `notes-tls` copy, Cloudflare, seed) is in `runbooks/deploy.md`; `notes-env` and `notes-tls` are outside Kustomize so routine applies never reset them.

**Backups:** the `backup` sidecar container in the `notes-server` pod runs `backup-loop.sh` at 03:00 `Asia/Kuala_Lumpur` and snapshots `/data/vault`, `/data/db`, `/data/blobs` with restic to Hetzner Object Storage `notes-lohzi` (hel1), encrypted/deduplicated, retention 30 daily / 12 monthly (the hcloud volume is single-mount, so a separate CronJob pod cannot read the PVC). `backup.sh` also supports a second restic repository on the home server over SFTP (`RESTIC_REPOSITORY_HOME`), a nightly `git push` of the vault (`GIT_REPO`, history browsing only) and a Healthchecks.io ping (`HEALTHCHECK_URL`), but **none of those optional keys is configured in the live Secret yet**. There is no weekly PVC snapshot. Manual run: `kubectl -n notes exec deploy/notes-server -c backup -- /usr/local/bin/backup.sh`; restore drill and disaster-recovery steps are in `runbooks/restore.md` (run monthly).

**Security:** TLS only; no signup; one bearer token; CORS allow-list for the Tauri webview origins; MIME + size (25 MB) validation for uploads; path rules from §6 enforced server-side; restic repos encrypted; secrets never in the repo; pino redacts `Authorization` and tokens. No ingress rate limiting is configured. `/updates/*` is intentionally public (manifest + signed installers only, no vault data).

## 11. Repository layout

```
note-system/
├── apps/
│   ├── web/                     # Vite + React client = PWA = Tauri frontend (Dexie store)
│   │   └── src-tauri/           # Tauri v2 shell (desktop + Android; iOS gen awaits the MacBook)
│   └── server/                  # Hono + ws sync server; serves apps/web/dist
├── packages/
│   ├── protocol/                # zod schemas + TS types for REST/WS
│   ├── sync-engine/             # pure TS: reconciliation, debounce, backoff, conflicts
│   └── markdown/                # markdown-it pipeline (GFM, shiki, katex, mermaid)
├── infra/
│   ├── k8s/                     # Kustomize base (namespace, deployment + backup sidecar, pvc, ingress, networkpolicy)
│   └── backups/                 # restic scripts + backup-loop.sh (backup sidecar image)
├── tools/notion-import/         # §9: `start` (convert) and `apply` (live property-line migration)
├── scripts/pnpm.sh              # pnpm with writable store dirs (sandbox/CI friendly)
├── scripts/publish-updates.sh   # desktop update feed staging/push
├── runbooks/                    # deploy, upgrade, seed-vault, restore, rotate-token, build, release
├── docs/mobile-design-spec.md   # mobile design spec + verification log
├── AGENTS.md                    # operating manual for AI agents
├── .gitignore                   # ignores .tmp/ (Notion export), secrets, build output
├── PLAN.md
└── package.json · pnpm-workspace.yaml · tsconfig.base.json
```

## 12. Preflight (user-run, outside my sandbox)

Status 2026-12-20: **done on the build machine** for Rust, native libs, Android init and DNS/TLS; `kubectl` access is available (`~/.kube/config-hetzner-dev`); only native iOS waits on the MacBook. Kept for reference when bringing up a new machine.

```bash
# 1. ✅ Rust toolchain (Tauri's build backend)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y

# 2. ✅ pnpm on your PATH (Tauri's beforeDevCommand/beforeBuildCommand call `pnpm dev` / `pnpm build`)
npm install -g pnpm@11.28.5

# 3. ✅ Tauri native dependencies on Ubuntu 24.04 (plus libdbus-1-dev for the keyring backend)
sudo apt install -y build-essential libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev libdbus-1-dev

# 4. ✅ Android Rust targets (NDK 28.2.13676358 and JAVA_HOME via sdkman are already in place)
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android

# 5. ✅ Generate the Android project (Linux can do Android; iOS init still needs the MacBook)
cd apps/web && ANDROID_HOME=$HOME/Android/Sdk NDK_HOME=$HOME/Android/Sdk/ndk/28.2.13676358 pnpm tauri android init

# 6. ✅ DNS/TLS: proxied A record notes → 157.180.94.154, Access Bypass app, notes-tls copied
#    from glencourt-mc-tls (Cloudflare Origin CA; no cert-manager is used)
kubectl get ingressclass

# 7. ✅ Hetzner kubeconfig available at ~/.kube/config-hetzner-dev for the deploy runbooks
```

MacBook (Intel) — **pending**: Xcode from the App Store; `xcode-select --install`; `rustup` as above (macOS targets are default). iOS simulator works on Intel; device installs need the 7-day free provisioning noted in D7, and `pnpm --filter @notes/web tauri ios init` has not been run yet (the PWA remains the default iPhone path).

## 13. Execution model (how the build is orchestrated)

I am the orchestrator; implementation is delegated to subagents with this fixed configuration:

- **Preset** `sera` · **Provider** `deepseek-official` · **Model** `deepseek-flash` · **Reasoning effort** `max`
- **1–3 subagents per phase**, run in parallel only when their **file-ownership allowlists are disjoint**; dependencies between them are explicit in the brief (e.g. "the scaffold already provides X").
- Every brief is self-contained: goal, relevant plan sections, files owned, conventions, forbidden actions (never read `.env`/`.tmp/`; never commit; never install global tools; never run builds/deploys unless asked), verification commands with expected output, and a report format (changed files · verification output · deviations · open questions).
- **Ownership and concurrency actually used:** each agent edits only its allowlisted files/dirs; only one agent touches `pnpm-lock.yaml` at a time (dependency changes are serialized); `prettier --write` runs only on owned paths (never a repo-wide rewrite from a subagent); shared/adjacent files are coordinated through the orchestrator; long Rust/Tauri/Gradle builds run as background jobs, not `&` in one-shot shells.
- **Gates are mine:** after each phase I review `git diff`, run the exit criteria myself (`./scripts/pnpm.sh check`, Docker integration tests, Playwright), and either accept or send a fix-forward message to the same subagent. A phase is "done" only when its exit criteria pass on my run, not the subagent's claim.
- **Emulator/production safety rule:** a device, emulator or browser pointed at `https://notes.lohzi.com` is read-only for testing — navigate, open, search and screenshot only. Never create, edit, rename, upload or delete notes there, not even "test" notes; two such notes were left as tombstones in production (`Notes/JAV.md`, `Untitled.md`) on 2026-12-20. All mutation tests run against a local seeded server (`/tmp/notes-smoke`) or Playwright's own temp data dir; when testing the Android app, use a local `NOTES_URL`/server for anything that writes.
- Environment facts baked into every brief: pnpm via `./scripts/pnpm.sh`; Node 24; Docker available; Rust/Tauri env (`PATH=~/.cargo/bin`, `CARGO_HOME=/tmp/notes-cargo`, `CARGO_TARGET_DIR=/tmp/notes-target`, `XDG_CACHE_HOME=/tmp/notes-cache`); Android env (`ANDROID_HOME`, `NDK_HOME=…/ndk/28.2.13676358`, `JAVA_HOME=~/.sdkman/candidates/java/17.0.19-tem`, `GRADLE_OPTS=-Xmx2g`); kubeconfig at `~/.kube/config-hetzner-dev`; no CI — local `check` is the gate.

## 14. Roadmap

| Phase | Status | Outcome |
|---|---|---|
| **0 — Scaffold & spikes** | ✅ Done | pnpm workspace, editor/preview, Tauri shell for 5 targets, Android project; check green |
| **1 — Server, import, infra** | ✅ Done | Hono + ws sync server, 153/153 importer with 82 assets, Kustomize + restic; deployed v0.1.0 |
| **2 — Web client MVP** | ✅ Done | CRUD/trash/move, CM6 + preview, Dexie store, PWA, offline/reconnect, conflict copies, e2e |
| **3 — Desktop shells** | ✅ Done | Linux/Windows/macOS build docs, OS keychain token, `~/Notes` mirror, tray + auto-updater; 0.2.2 on the feed |
| **4 — Mobile shells** | ✅ Done (Android; iOS open) | Android debug APK, mobile redesign (List ↔ Editor, 44 px targets, IME/theme), sync-on-resume; iOS stays PWA by default |
| **5 — History, links, polish** | ✅ Done | History/diff/restore, `[[wiki links]]` + backlinks, export vault, dark mode, importer property cleanup; v0.3.5 deployed |
| **6 — Later / optional** | Open | Optional follow-ups below |

**Optional follow-ups (not required for v1):**

- Native iOS build on the MacBook (`tauri ios init`, 7-day free provisioning; the PWA remains the default iPhone path).
- Second restic copy to the home server (`RESTIC_REPOSITORY_HOME`/SFTP is supported by `backup.sh`; not configured in `notes-env` today).
- Release-signed Android APK (only the 0.2.2 debug APK has been built; keystore steps in `runbooks/build.md`).
- `[[Note#heading]]` links (current resolution handles paths, titles and basenames; headings/anchors are not parsed).
- History dialog refresh after a restore ack (reopen the dialog to see the new revision).
- Empty-trash UI (Trash can restore; `notes-server purge` is manual and unscheduled; blobs are not GC'd).
- Disk-hygiene tips for build caches (Rust target, Gradle, Android SDK/NDK, `/tmp` scratch dirs; see `AGENTS.md`).
- Optional backup extras: nightly git snapshot (`GIT_REPO`) and Healthchecks.io ping (`HEALTHCHECK_URL`); no ingress rate limiting yet.

**Totals:** MVP ≈ 3–4 weeks part-time; all native platforms ≈ 7–9 weeks part-time. Phases 0–5 shipped on 2026-12-19/20; only the optional items above remain.

## 15. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| You become the SRE (backups, TLS, upgrades, disk full) | Outage or silent data loss | Single small service; restic with retention; **monthly restore drill**; watch PVC/disk usage (no alert configured yet; Healthchecks ping is optional and unset) |
| Tauri mobile is less mature than desktop | Android/iOS build or plugin breakage on upgrades | Pinned Tauri/CLI versions; PWA is the accepted floor; Flutter plan B leaves server/engine untouched |
| Linux WebKitGTK quirks | Desktop UX | Verified on the target machine; Tauri 3's CEF runtime is a future option; Windows/macOS unaffected |
| Disk usage of build caches (Rust `target/`, Gradle, Android SDK/NDK, Docker images, `/tmp` dirs) | Disk full slows or breaks builds; pressure on the node/host | Use `CARGO_TARGET_DIR=/tmp/notes-target`, `XDG_CACHE_HOME=/tmp/notes-cache`, `GRADLE_OPTS=-Xmx2g`; build phone APKs with `--target aarch64`; prune scratch caches and old images when needed |
| Agents or tests on the production-connected emulator mutate the live vault | Stray test notes/tombstones in production | Production-connected devices/browsers are read-only for tests; mutations only against local seeded servers or Playwright's temp data dir (§13); check git/notes before reporting |
| Intel MacBook ages out (macOS Tahoe is the last Intel release; future Xcode may require Apple Silicon) | No native iOS builds | iOS defaults to the PWA (D7); native iOS is a bonus, not a dependency |
| Free iOS provisioning expires every 7 days | Annoyance | PWA on iOS; or the $99/yr programme only if native iOS proves worth it |
| Scope creep (tags, databases, sharing) | Never ship | Non-goals are binding for v1; frontmatter keeps the door open |
| Sync edge cases lose an edit | Trust gone | Never delete on conflict; tombstones; property-based engine tests; revision blobs make every accepted write recoverable |
| Hub unreachable | No cross-device sync | Clients remain fully offline-functional; home-server standby in Phase 6 |
| Only one backup target is configured (object storage) | Loss of that bucket/account loses both copies | Enable the supported home-server restic copy; keep the monthly restore drill and retention checks |

## 16. References

- Obsidian Sync pricing for context: Standard $4/mo, Plus $8/mo billed annually — [obsidian.md/sync](https://obsidian.md/sync)
- `flutter_markdown` discontinued April 2025 — [flutter/flutter#162966](https://github.com/flutter/flutter/issues/162966); replacements [`prism_markdown`](https://pub.dev/packages/prism_markdown), [`markdown_widget`](https://pub.dev/packages/markdown_widget)
- Tauri v2 state (2.12 in Sep 2026; v3 with pluggable runtimes in progress; mobile the minority path) — [tbd tauri patterns](https://github.com/jlevy/tbd/blob/main/packages/tbd/docs/guidelines/tauri-app-development-patterns.md), [Tauri webview/version-skew notes](https://hysenlabs.com/projects/tauri-apps-tauri)
- CodeMirror 6 markdown editor stacks to evaluate in the spike — [pd-markdown-editor](https://github.com/LaoChen1994/pd-markdown-editor), [@xcan-cloud/markdown](https://www.npmjs.com/package/@xcan-cloud/markdown)
- Syncthing on iOS via third-party (Möbius Sync) — [dev.to comparison](https://dev.to/alichherawalla/how-to-sync-files-clipboard-and-passwords-between-phone-and-computer-without-a-cloud-2026-26ff)
