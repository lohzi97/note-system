# Personal Note System — Build Plan

Status: **v0.2 — decisions locked, being executed** · 2026-12-19 · Owner: lohzi

**Changes in v0.2:** all open decisions closed (§3); Notion export analysed and import moved into Phase 1 (§9); native-build preflight added (§12); execution model for subagent orchestration added (§13); `.tmp/` git-ignored; repo initialised.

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
| 4 | Nightly backup lands in two places; restore drill documented | Restore last night's snapshot into a local container |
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

**Decision:** sync over HTTPS + WebSocket with a server-side revision log (§8). Git is used *only* by the server, nightly: one commit per day pushed to a private GitHub repo as a browsable offsite history. Clients never touch Git.

### 2.2 Flutter or Tauri? → TypeScript + Tauri v2 (locked).

| | TypeScript + Tauri v2 | Flutter |
|---|---|---|
| Markdown editor quality | **CodeMirror 6** (what Obsidian is built on): markdown syntax, split preview, image paste, vim mode, deep plugin ecosystem | Thinner: `re_editor` for source, `markdown_widget`/`prism_markdown` for preview (`flutter_markdown` **discontinued April 2025**) |
| Web fallback | **Free** — the same Vite bundle is the PWA | Possible but multi-MB CanvasKit/Wasm payload, weaker mobile-web text input |
| Languages | TS everywhere; Rust only as thin shell glue | Dart everywhere |
| Mobile maturity | Tauri 2 mobile works but is the least-trodden path | Mature plugin ecosystem on pub.dev |
| Shared code with server | Protocol types, validation, and the **sync engine** shared 1:1 with the Node server | Would need a Dart server or a second language |
| Existing fluency | Node/pnpm present; Rust toolchain must be installed (§12) | Flutter toolchain already installed |

The editor is the product, the web target is the stated safety net and Tauri gives it for free, and the hard part (sync engine) becomes a pure-TypeScript module tested once and shipped everywhere. Accepted cost: younger mobile shell — mitigated by the Phase 0 spike and the web app being the floor.

## 3. Locked decisions

| # | Decision | Value |
|---|----------|-------|
| D1 | Stack | TypeScript everywhere; React 19 + Vite client; **Tauri v2** shells for desktop (Linux/Windows/macOS) and mobile (Android/iOS); same bundle served as a **PWA** at `https://notes.lohzi.com` |
| D2 | Hub | **Hetzner k8s**, `https://notes.lohzi.com` (Ingress + cert-manager). Home server = restic backup target now, warm standby later. P2P/Syncthing is *not* the sync backbone (both peers must be online; no always-on hub; iOS via third-party) |
| D3 | Auth | Single personal bearer token (`openssl rand -base64 48`), stored in a k8s `Secret`; clients keep it in the OS keychain (Tauri) or `localStorage` (web, behind TLS). No accounts, no signup endpoint |
| D4 | Sync | WebSocket revision-ordered change stream; LWW with **conflict copies, never auto-merge** (v1); Git nightly on the server only |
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
    IN[Ingress + TLS<br/>cert-manager]
    SVC[notes-server<br/>Node 24 · TS · Hono · ws<br/>serves PWA + /api + /ws]
    PVC[(PVC<br/>vault/*.md · SQLite index · revision blobs)]
    BJ[restic CronJob<br/>nightly]
    SVC --- PVC
    IN --> SVC
  end

  HS[Home server<br/>restic repository]
  OS[(Object storage<br/>restic repository)]
  GH[(Private GitHub repo<br/>nightly git push)]

  W & D & M -- "HTTPS + WebSocket<br/>revision-ordered changes" --> IN
  BJ --> HS
  BJ --> OS
  BJ --> GH
```

**One container** serves the static PWA, `/api/*` and `/ws` on the same origin — no CORS, one TLS cert, one Deployment. In development the Vite server proxies `/api` and `/ws` to `localhost:8787`.

**Why the hub is on Hetzner:** "changes appear within seconds, wherever I am" needs an always-reachable endpoint with TLS already handled by the cluster ingress. The home server still earns its keep as a backup target and later warm standby.

## 5. Tech stack

| Layer | Choice |
|---|---|
| Monorepo | pnpm workspaces (pnpm 11.28.5 via `scripts/pnpm.sh`), TypeScript 5.x strict, ESLint 9 flat config, Prettier (markdown excluded), Vitest, Playwright |
| Client UI | React 19 + Vite, Zustand, Tailwind v4; PWA manifest + service worker (`vite-plugin-pwa`) |
| Editor | CodeMirror 6 (`@codemirror/lang-markdown`, autocomplete, search, commands) built directly |
| Preview | `markdown-it` (+ GFM tables/strikethrough/task lists), `shiki`, `katex`, `mermaid` lazy-loaded; shared in `packages/markdown` |
| Native shell | Tauri v2 — plugins `sql` (SQLite), `store`, `fs`, `dialog`, `opener`; `stronghold` (token) and `updater` added in Phase 3 |
| Client storage | Desktop/mobile: SQLite via `tauri-plugin-sql`; Web: IndexedDB via Dexie; behind one `NoteStore` interface |
| Search | MiniSearch (client-side over the synced vault; ≈150 notes today, fine to ~10k) |
| Server | Node 24 + TypeScript, **Hono** + `ws`, `better-sqlite3`, `zod`, `pino`; single replica (single writer keeps SQLite + PVC simple) |
| Shared packages | `packages/protocol` (zod schemas/types), `packages/sync-engine` (pure TS), `packages/markdown` (render pipeline) |
| Infra | Docker multi-stage image; Kustomize manifests (Namespace, Deployment, PVC, Secret, Ingress, NetworkPolicy, restic CronJob); local `pnpm check`; Healthchecks.io dead-man ping |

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

**Server index (`notes` table):** `id` (uuid, stable across renames/moves), `path`, `title`, `rev` (server-assigned monotonic), `hash` (sha256 of file bytes), `size`, `created_at`, `updated_at`, `deleted_at` (tombstone; never hard-deleted until a 30-day purge job). Plus `revisions(note_id, rev, hash, size, changed_at)`, `changes(seq, rev, note_id, kind)` (the ordered feed clients replay), `assets(path, hash, size, mime)`.

**Client local store:** same fields plus `base_rev` (revision an edit started from), `dirty` (unpushed), and one `cursor` (last server rev seen).

**Path rules:** POSIX relative paths, NFC-normalised, no `..`, max 255 bytes per segment; server rejects anything else. Renames keep the `id`.

## 7. Conflict and history policy

- **Never auto-merge, never overwrite in v1.** If a `put` carries `baseRev != current rev` and different content, the server writes the client text to `<name> (conflict <YYYY-MM-DD HH-mm>).md` (new `id`, same folder), keeps the server version, returns both. Client shows a "Conflict copy created" banner. Browsing two files is a 10-second human task; a wrong auto-merge is a data-loss bug. (`diff3` / CRDT can be layered later because the stored form stays plain markdown.)
- **Every accepted write is recoverable.** Each `put` stores a content-addressed blob; re-saving identical content costs nothing. Revisions older than 90 days compact to daily (first/last kept).
- **Deletes are tombstones** for 30 days (trash UI), then purged; blobs keep the content for another 30 days.

## 8. Sync protocol

```
Auth:  REST → Authorization: Bearer <token>
       WS   → first frame within 5 s: { t:"auth", token }  (browsers cannot set WS headers; keeps tokens out of URLs/logs)

GET  /api/v1/bootstrap?since=<rev>   → { serverRev, notes:[...], tombstones:[...], assets:[...] }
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

**Verification (passed 2026-12-19):** 153 in → 153 out; all 82 assets byte-identical (sha256); 80/80 image references resolve; 6 CSVs listed as skipped; re-run writes 0; 235 files in `/tmp/notion-vault-seed`.

**Seeding the server:** the importer writes into the vault directory the local server uses in tests; for Hetzner, `kubectl cp` (or `kubectl exec -i … tar x`) the folder into the pod's PVC — documented in `runbooks/seed-vault.md`.

## 10. Hosting, backups, security

**Hetzner k8s (`infra/k8s/`, facts verified on the cluster 2026-12-19):** k3s on one node (`hummingfleet`, 157.180.94.154), `ingressClassName: nginx` (ingress-nginx), Sealed Secrets controller, two default StorageClasses so the vault `PVC` names `hcloud-volumes` explicitly (10 Gi RWO); `Namespace notes`; `Deployment` (1 replica, `strategy: Recreate`, `NOTES_TOKEN`, `NOTES_DATA_DIR=/data`, `NOTES_STATIC_DIR=/app/public`); `NetworkPolicy` ingress-only on 8787; secrets as a `SealedSecret` (`notes-env`) generated at deploy time with `kubeseal`. Probes: `/healthz` (liveness), `/readyz` (PVC writable + DB open). Image delivery mirrors glencourt-mc: `docker save notes-server:<tag> | ssh devhetzner "sudo k3s ctr images import -"` with `imagePullPolicy: IfNotPresent`.

**Cloudflare (mirrors glencourt-mc, per its handoff doc):** the zone has a proxied wildcard `*.lohzi.com` CNAME → Cloudflare Tunnel (other apps) **and** a wildcard Access app enforcing email OTP. `notes.lohzi.com` therefore needs **two dashboard actions by the owner**: (1) DNS → proxied A record `notes` → `157.180.94.154` (an exact record overrides the wildcard tunnel); (2) Zero Trust → Access → Applications → self-hosted `notes-bypass`, exact hostname `notes.lohzi.com`, one policy **Bypass → Everyone** (the app's bearer token is the only auth layer; an OTP wall would break the PWA, API, WebSocket and Tauri clients). TLS: copy the wildcard Cloudflare Origin CA secret `glencourt-mc-tls` into `notes` as `notes-tls` (valid to 2041), zone SSL mode already Full (strict). Ingress annotations `proxy-read-timeout: "95"` / `proxy-send-timeout: "95"` stay under Cloudflare's 100 s edge timeout; the client pings every 30 s. Real client IPs are already restored cluster-wide (`CF-Connecting-IP`).

**Deploy:** runbook `runbooks/deploy.md` — orchestrator runs `kubectl apply -k infra/k8s` (kubeconfig `~/.kube/config-hetzner-dev`), copies the TLS secret, seals and applies `notes-env`, seeds the vault, checks `/readyz` directly against the origin (`curl -k --resolve notes.lohzi.com:443:157.180.94.154`). The image import needs root on the node: `sudo -S` fed from stdin (never in argv/env/logs).

**Backups (3-2-1):** nightly `restic` CronJob snapshots `vault/ db/ blobs/` → object storage **and** the home server over SSH (encrypted, deduplicated; retention 30 daily / 12 monthly); weekly PVC snapshot; nightly `git push` of the vault to a private repo (history browsing, not restore); monthly restore drill into a local container documented in `runbooks/restore.md`.

**Security:** TLS only; no signup; one bearer token; ingress rate limiting; MIME + size validation for uploads; path rules from §6 enforced server-side; restic repos encrypted; secrets never in the repo; pino redacts `Authorization` and tokens.

## 11. Repository layout

```
note-system/
├── apps/
│   ├── web/                     # Vite + React client = PWA = Tauri frontend
│   │   └── src-tauri/           # Tauri v2 shell (desktop + mobile targets)
│   └── server/                  # Hono + ws sync server; serves apps/web/dist
├── packages/
│   ├── protocol/                # zod schemas + TS types for REST/WS
│   ├── sync-engine/             # pure TS: reconciliation, debounce, backoff, conflicts
│   └── markdown/                # markdown-it pipeline (GFM, shiki, katex, mermaid)
├── infra/
│   ├── k8s/                     # Kustomize base (namespace, deployment, pvc, ingress, cronjob)
│   └── backups/                 # restic scripts + CronJob
├── tools/notion-import/         # §9
├── scripts/pnpm.sh              # pnpm with writable store dirs (sandbox/CI friendly)
├── runbooks/                    # deploy, seed-vault, restore, rotate-token
├── .gitignore                   # ignores .tmp/ (Notion export), secrets, build output
├── PLAN.md
└── package.json · pnpm-workspace.yaml · tsconfig.base.json
```

## 12. Preflight (user-run, outside my sandbox)

My sandbox cannot write `~/.cargo` or run `apt`. These are one-time commands for your terminal; nothing in Phases 0–2 needs them, Phases 3–4 do:

```bash
# 1. Rust toolchain (Tauri's build backend)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y

# 2. pnpm on your PATH (Tauri's beforeDevCommand/beforeBuildCommand call `pnpm dev` / `pnpm build`)
npm install -g pnpm@11.28.5

# 3. Tauri native dependencies on Ubuntu 24.04 (webkit2gtk-4.1 runtime is installed; the -dev headers are not)
sudo apt install -y build-essential libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev \
  libayatana-appindicator3-dev librsvg2-dev patchelf libxdo-dev

# 4. Android Rust targets (NDK 28.2.13676358 and JAVA_HOME via sdkman are already in place)
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android

# 5. Generate the mobile projects (Linux can do Android; iOS needs the MacBook)
cd apps/web && ANDROID_HOME=$HOME/Android/Sdk NDK_HOME=$HOME/Android/Sdk/ndk/28.2.13676358 pnpm tauri android init

# 6. DNS: notes.lohzi.com → Hetzner ingress IP; confirm an IngressClass and cert-manager ClusterIssuer exist
kubectl get ingressclass && kubectl get clusterissuer

# 7. Optional: make the Hetzner kubeconfig available to me so I can deploy instead of you
```

MacBook (Intel): Xcode from the App Store; `xcode-select --install`; `rustup` as above (macOS targets are default). iOS simulator works on Intel; device installs need the 7-day free provisioning noted in D7.

## 13. Execution model (how the build is orchestrated)

I am the orchestrator; implementation is delegated to subagents with this fixed configuration:

- **Preset** `sera` · **Provider** `deepseek-official` · **Model** `deepseek-flash` · **Reasoning effort** `max`
- **1–3 subagents per phase**, run in parallel only when their **file-ownership allowlists are disjoint**; dependencies between them are explicit in the brief (e.g. "the scaffold already provides X").
- Every brief is self-contained: goal, relevant plan sections, files owned, conventions, forbidden actions (never touch `.tmp/` except the importer; never commit; never install global tools), verification commands with expected output, and a report format (changed files · verification output · deviations · open questions).
- **Gates are mine:** after each phase I review `git diff`, run the exit criteria myself (`scripts/pnpm.sh install/lint/typecheck/test/build`, Docker integration tests, Playwright), and either accept or send a fix-forward message to the same subagent. A phase is "done" only when its exit criteria pass on my run, not the subagent's claim.
- Environment facts baked into every brief: pnpm via `scripts/pnpm.sh`; `npm_config_cache=/tmp/npm-cache`; Docker available; **no Rust/WebKitGTK-dev/kubeconfig**; Node 24.

## 14. Roadmap

Estimates assume focused evenings/weekends. MVP = Phases 0–2.

| Phase | Subagents (file ownership) | Scope | Exit criteria (run by orchestrator) |
|---|---|---|---|
| **0 — Scaffold & spikes** ✅ | **A0** scaffold → **A1** editor (`apps/web/src/{editor,preview}`, `packages/markdown`) ∥ **A2** Tauri shell (`apps/web/src-tauri`) | Monorepo with lint/typecheck/test green. A1: CM6 editor component + split preview with GFM/code/math/Mermaid. A2: Tauri v2 configured for all 5 targets, `pnpm tauri info` captured; native run deferred to preflight | `install`, `lint`, `typecheck`, `test`, `build` pass from a clean clone; visual check of the editor in a browser |
| **1 — Server, import, infra** (4–6 d) | **B1** protocol + server + tests (`packages/protocol`, `apps/server`) ∥ **B2** importer (`tools/notion-import`) ∥ **B3** Dockerfile + k8s + restic + runbooks (`infra/*`, `runbooks/*`) | Bootstrap REST, WS auth/put/ack/conflict/change, assets, SQLite index + blobs, atomic writes, tombstones, `rebuild-index`, static serving. Importer per §9. Single image; manifests | Vitest integration: two WS clients, `put` → `change` < 1 s; pod kill → reconnect + replay; conflict copy created; idempotent re-put same rev; **import report 153/153, 89/89 image refs resolve**; image builds and passes `/readyz` in Docker; `kubectl kustomize infra/k8s` renders |
| **2 — Web client MVP** (1.5–2 wk) | **C1** app shell + stores + sync wiring (`apps/web/src/{app,notes,sync,settings,state}`, `packages/sync-engine`) ∥ **C2** editor integration + attachments (`apps/web/src/{editor,preview,attachments}`, `packages/markdown`) → **C3** Playwright e2e (`apps/web/e2e`) | Folder tree, note list, CRUD/move/trash, CM6 + split preview, autosave + debounce, Dexie store, offline banner, reconnect, conflict banner, MiniSearch, settings (URL + token), PWA | Two-context e2e: edit → visible ≤ 3 s; offline edit → reconnect → synced; concurrent edit → conflict copy; randomized 200-iteration engine test: no lost writes; Lighthouse installable |
| **3 — Desktop shells** (1 wk, needs §12) | **D1** (`apps/web/src-tauri`, desktop CI) | Linux/Windows/macOS builds; SQLite store; keychain token; one-way folder mirror (`~/Notes`); auto-update; tray | CI produces `.deb`/AppImage + Windows/macOS installers; mirror reflects server within seconds; upgrade from previous release works |
| **4 — Mobile shells** (1 wk, needs §12; iOS needs Mac) | **E1** (`apps/web/src/{mobile,attachments}`, android/ios gen) | Tauri Android/iOS; SQLite + secure storage; camera/gallery uploads; sync on foreground; responsive layout | APK on a real device: offline phone edit → desktop shows it ≤ 3 s after reconnect; iOS simulator build on the MacBook |
| **5 — History, links, polish** (1 wk) | **F1** history + wiki-links (`apps/web/src/{history,links}`, `apps/server`) → **F2** polish (themes, shortcuts, export zip) | Revision viewer + diff + restore; `[[wiki links]]` + backlinks; **dark mode** (System/Light/Dark: app chrome, CodeMirror theme, shiki `github-dark`, Mermaid dark; requested by owner, deferred 2026-12-19); importer cleanup of custom Notion property lines → frontmatter; keyboard shortcuts; export-vault-as-zip | Restore a revision end-to-end; links resolve both ways; export re-imports cleanly |
| **6 — Later / optional** | — | Home-server warm standby + failover runbook; E2EE at rest (age/libsodium); Syncthing as an extra backup channel; tags UI; multi-user/sharing | — |

**Totals:** MVP ≈ 3–4 weeks part-time; all native platforms ≈ 7–9 weeks part-time.

## 15. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| You become the SRE (backups, TLS, upgrades, disk full) | Outage or silent data loss | Single small service; dead-man's ping; restic with retention; **monthly restore drill**; PVC alert at 70 % |
| Tauri mobile is less mature than desktop | Phase 4 slips | Phase 0 spike; PWA is an accepted floor; Flutter plan B leaves server/engine untouched |
| Linux WebKitGTK quirks | Desktop UX | Verify in spike after preflight; Tauri 3's CEF runtime is a future option; Windows/macOS unaffected |
| Intel MacBook ages out (macOS Tahoe is the last Intel release; future Xcode may require Apple Silicon) | No native iOS builds | iOS defaults to the PWA (D7); native iOS is a bonus, not a dependency |
| Free iOS provisioning expires every 7 days | Annoyance | PWA on iOS; or the $99/yr programme only if native iOS proves worth it |
| Scope creep (tags, databases, sharing) | Never ship | Non-goals are binding for v1; frontmatter keeps the door open |
| Sync edge cases lose an edit | Trust gone | Never delete on conflict; tombstones; property-based engine tests; revision blobs make every accepted write recoverable |
| Hub unreachable | No cross-device sync | Clients remain fully offline-functional; home-server standby in Phase 6 |
| No kubeconfig in the build sandbox | Deploy needs a manual step | Runbook-driven `kubectl apply`; or grant a context later |

## 16. References

- Obsidian Sync pricing for context: Standard $4/mo, Plus $8/mo billed annually — [obsidian.md/sync](https://obsidian.md/sync)
- `flutter_markdown` discontinued April 2025 — [flutter/flutter#162966](https://github.com/flutter/flutter/issues/162966); replacements [`prism_markdown`](https://pub.dev/packages/prism_markdown), [`markdown_widget`](https://pub.dev/packages/markdown_widget)
- Tauri v2 state (2.12 in Sep 2026; v3 with pluggable runtimes in progress; mobile the minority path) — [tbd tauri patterns](https://github.com/jlevy/tbd/blob/main/packages/tbd/docs/guidelines/tauri-app-development-patterns.md), [Tauri webview/version-skew notes](https://hysenlabs.com/projects/tauri-apps-tauri)
- CodeMirror 6 markdown editor stacks to evaluate in the spike — [pd-markdown-editor](https://github.com/LaoChen1994/pd-markdown-editor), [@xcan-cloud/markdown](https://www.npmjs.com/package/@xcan-cloud/markdown)
- Syncthing on iOS via third-party (Möbius Sync) — [dev.to comparison](https://dev.to/alichherawalla/how-to-sync-files-clipboard-and-passwords-between-phone-and-computer-without-a-cloud-2026-26ff)
