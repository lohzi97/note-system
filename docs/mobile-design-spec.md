# Mobile design spec (phones, `< 768px`)

Status: **implemented** (commits `c75a683`…`3c7a3b3`, deployed as PWA v0.3.4; later polish in v0.3.5). v1 was synthesised 2026-12-19 from three independent reviews (IA/navigation, touch ergonomics, visual design) of the first Android build. Binding for the mobile implementation; the desktop layout (≥ 768px) must stay pixel-identical.

> **2026-12-21:** the pixel-identical desktop invariant applies to the mobile work. A later
> desktop-only feature — the collapsible left sidebar — intentionally changes the desktop tree:
> `App.tsx` wraps `Sidebar` + `NoteList` in `#left-sidebar` and the workspace header gains
> `left-sidebar-toggle`.

## 0. Why

Measured on the first build at 360×800 / 390×844: **406–431 px (51 %) of permanent chrome** before the first line of a note; the 160 px note strip shows 2 of 153 rows; **every control is 20–32 px** (floor is 44); no navigation stack (system back exits the app); the editor autofocuses and raises the keyboard on every note tap; Split stacks two 50 px scrollers; the 15-button toolbar fires commands on `pointerdown` (scroll-start formats text); there are zero `active:` states; the Android WebView ignores IME insets; light meta text is 2.6:1; dark borders vanish on OLED.

## 1. Navigation model

```
List (home) ──tap row──▶ Editor (pushed)
   │  back / system back ─▶ List (scroll preserved)
   ├─ scope row ─▶ Browse (pushed) ─▶ Settings (pushed)
   │                 └─ pick folder / Trash ─▶ back to List in that scope
   └─ search icon ─▶ inline search (same screen)
```

- Screens are driven by a **route independent of `selectedId`**: `mobileScreen: 'list' | 'editor' | 'browse' | 'settings'` in `notes-store` (+ `openNote`, `closeEditor`, `openBrowse`, `closeBrowse`, `openSettings`, `closeSettings`). `init()` still pre-selects a note for desktop highlight, but **must not open the editor**.
- Every push writes a `history.pushState`; `popstate` pops one screen. Android system back already calls `webView.goBack()` when history exists; browser back must behave the same. Back at the list root leaves the app (normal).
- Sheets (overflow, attach, new folder, delete confirm, long-press menu) are not history entries; they close on Back **first** (listen for `popstate` while open, or push a sentinel entry and pop it on close — implementer's choice, documented).
- Trash is a **scope of List**, not a separate view. Settings is a pushed screen reached only from Browse.
- `viewMode` (`edit|split|preview`) is desktop state; on mobile the editor has its own `mobilePreview: boolean`. Never write `split` from a phone.

## 2. Screens

### 2.1 List (home)

```
┌──────────────────────────────────────────┐
│ All notes  ●                       [⌕]   │ 56 px app bar: scope title 20/28 semibold,
│ ┌──────────────────────────────────────┐ │ 8 px sync dot, search icon 44
│ │  Search notes                        │ │ 44 px pill, bg-control, visible when searching
│ └──────────────────────────────────────┘ │
│ ▤  Browse                          ›    │ 44 px scope row → Browse
├──────────────────────────────────────────┤
│ Ralph Loop                       9h ago  │ 64 px rows: title 16/22 semibold,
│ Archive: No Created: Jan 4, 2026 …       │ 1-line snippet 14/20 fg-muted, time 13/18
│ Review app_visibility_service     9h ago  │ dirty = small icon, not a colour-only dot
│ …                                        │
│                                   ╭────╮ │ FAB 56 px, right 16, bottom 16 + safe-area
│                                   │ +  │ │
└──────────────────────────────────────────┘
```

- Rows: title + one-line body snippet + relative time. **No path.** Tap → Editor. Long-press (450 ms, 10 px slop) **or** a 44 px `⋯` on the row → action sheet: Open · Rename · Move to folder · Delete (danger, last).
- Search: icon focuses an inline field; results update while typing and stay visible above the keyboard; back/clear closes. Pull-down at list top also opens it.
- Scope: title = "All notes" / folder name / "Trash". Trash rows show a 44 px Restore; tapping opens the editor read-only with Restore.
- FAB creates `Untitled.md` in the current scope (or root when in All notes / Trash → root), clears search, opens the Editor with the **title focused**. List `pb-24` so the FAB never hides the last row.
- Sync health: 8 px dot in the app bar (live green · syncing amber · offline grey · error red). Non-live states with impact (offline with pending edits, error, conflict) show **one** 44 px banner under the app bar with Retry/Dismiss; no footer status bar on mobile.
- Empty state: "No notes yet" + a 44 px primary "New note".

### 2.2 Editor (pushed, full-screen)

```
┌──────────────────────────────────────────┐
│ ‹   FVM (Flutter Version Mana…   ●  ◉  ⋯ │ 56 px app bar: back 44, title 17/22 (tap → rename),
│                                          │ sync dot, preview toggle 44, overflow 44
│ # Notes                                  │ body 16/26, px 16
│ ## Basic                                 │ single pane: MarkdownEditor (hideToolbar)
│ - https://fvm.app/                       │
├──────────────────────────────────────────┤
│  B   I   H1   •   ☐   🔗   📎   ⋯       │ 56 px dock: one row, 8 × 44, border-t
└──────────────────────────────────────────┘
```

- **No Split, no breadcrumb, no Delete button, no view-mode segment.** Preview toggle swaps the whole body for `MarkdownPreview` (mobile prose: padding 16, 16/26, h1 26/32, h2 21/28, h3 18/26) and hides the dock.
- Title: tap → inline input (17/22, `bg-control`, 2 px accent underline); Enter/blur commits, Escape reverts; rename errors as 13 px danger captions.
- Overflow `⋯` sheet (56 px rows): Rename · Move to folder… · Properties (path, created, updated, words) · History · then, only for an active note, one conditional row — `Apply template…` (`sheet-overflow-template`) on a non-template note whose body is empty (opens the templates sheet), or a `Default template` toggle (`sheet-overflow-default`, `aria-pressed` = `default: true` in the template's frontmatter) on a template note, which writes the flag and keeps the sheet open so the check mark updates in place · divider · Delete (danger). Delete uses an **in-app confirm sheet** (never `window.confirm` on mobile) and returns to List.
- Templates sheet (`sheet-templates`, title "Templates"): one 56 px row per active template that applies to the open note's folder (its own `_templates` folder first, then ancestors, title-sorted) — `sheet-template` with `data-template-id`, labelled with the template title and detail "Default" for the folder default; tapping a row closes the sheet and copies the template body into the note. With no templates a muted non-interactive 56 px row (`sheet-templates-empty`) reads "No templates for this folder yet.". The last row, `New template` (`sheet-templates-new`), closes the sheet and creates `Untitled.md` in `<folder>/_templates`, which then opens in the editor. None of these rows or sheets autofocus the editor.
- Dock (edit mode only): B · I · H1 · bullet list · task · Link · Attach · ⋯ More. **More sheet**: H2, H3, Strikethrough, Numbered list, Quote, Inline code, Code block, Math, Mermaid. `aria-pressed` = `bg-accent-soft text-accent-text`.
- **Never autofocus on opening an existing note** (desktop keeps its behaviour); a newly created note focuses the title, not the body. Editor focuses only on an explicit tap in the content.
- Back flushes pending edits, then pops.

### 2.3 Browse (pushed, full-screen sheet 200 ms slide-up)

```
┌──────────────────────────────────────────┐
│ ✕   Browse                         [+▤]  │ 56 px: close 44, title, New folder 44
│ FOLDERS                                  │ 13/18 fg-muted label
│ ▾ Notes                             153  │ 48 px rows, disclosure 44, counts 13 tabular
│   ▸ DD Interns                        3  │ selected = bg-selected text-accent-text
│   ▸ Prompts                          19  │
│ ──────────────────────────────────────── │
│ 🗑 Trash                              0  │
├──────────────────────────────────────────┤
│ ⚙ Settings                               │ 48 px, pinned bottom
└──────────────────────────────────────────┘
```

Choosing a folder/Trash/All notes pops back to List in that scope. New folder = sheet with a 44 px field + Create/Cancel. Settings appears **only** here. The theme toggle is **not** on List/Browse; it lives in Settings.

### 2.4 Settings (pushed)

Standard 56 px app bar with a back chevron (replace "Back to notes"). Cards (`mx-4 rounded-xl border border-line bg-pane`): **Appearance** → one 44 px segmented control System | Light | Dark (track `bg-control p-1`, active `bg-raised shadow-sm`; dark active `bg-line-strong`); **Connection** → Server URL, Token (44 px fields, 16 px), Test/Save 44 px, status line 13/18; desktop-only sections (mirror, autostart, updates, keychain) hidden unless `isDesktopTauri()`.

## 3. Interaction rules (phones)

1. **Targets:** every interactive hit box ≥ 44×44 CSS px (48 preferred), ≥ 8 px separation; icon buttons `h-11 w-11`; sheet rows `h-14`; list rows `min-h-16`.
2. **Feedback:** every control has an `active:` state (e.g. `active:bg-hover`, FAB `active:scale-95`); `-webkit-tap-highlight-color: transparent`; `touch-action: manipulation`; `hover:` rules only under `(hover: hover)` (Tailwind v4 does this for utilities — fix raw CSS such as `markdown.css` `a:hover`); nothing conveyed by `title`/hover only.
3. **Toolbar touch:** on `(pointer: coarse)` run commands on `pointerup` only if the pointer moved < 8 px; `pointerdown` may `preventDefault` to keep editor focus but must not format. Scrolling must never format text.
4. **Focus/keyboard:** no autofocus on note open; `interactive-widget=resizes-content` (exists); Android: pad the content by `WindowInsetsCompat.Type.ime()` in `MainActivity.kt` for WebView < 140 (or `windowSoftInputMode=adjustResize`); iOS/PWA fallback: on `visualViewport` resize set `--vvh` and scroll the caret into view (`EditorView.scrollIntoView`, `scrollMargins` bottom 96 px). A "Done" control or tapping outside the content dismisses the keyboard.
5. **CodeMirror attributes:** `spellcheck=false`, `autocorrect=off`, `autocapitalize=off`, `enterkeyhint=enter`, `aria-label`; editor font 16 px; `.cm-scroller { overscroll-behavior-y: contain; scroll-padding-bottom: 96px }`. All inputs ≥ 16 px below `md`.
6. **Scrolling:** `html, body { overscroll-behavior: none }`; list/preview/editor `overscroll-behavior: contain`; exactly one vertical scroller while typing; root `height: 100dvh`; bottom insets move from the status bar to the dock/FAB; drop bottom padding while the keyboard is open.
7. **Gestures:** long-press on note rows (450 ms, 10 px slop, `navigator.vibrate?.(10)`) opens the row sheet; cancel the click after a long-press. No swipe actions in v1.
8. **Banners:** at most one, one line, 44 px actions; conflict banners follow the same rule.

## 4. Visual system (mobile additions; existing tokens otherwise)

- Tokens: `--bg-selected` (light `#eef2ff`, dark `rgb(129 140 248 / .16)`), `--scrim` (light `rgb(15 23 42 / .32)`, dark `rgb(0 0 0 / .6)`), `--shadow-fab`, `--shadow-sheet`. Map to `@theme inline` (`bg-selected`, `bg-scrim`, `shadow-fab`, `shadow-sheet`).
- Contrast fixes (both themes, also improve desktop): light `--text-faint` → `#64748b` (4.76:1); dark `--border` → `#3f3f46` for visible hairlines; dark selected uses the tint, never `#1e1b4b` slabs; active segment lighter than its track; elevation app < pane < raised in both themes; FAB text ≥ 4.5:1.
- Type scale (mobile): app title 20/28 · note title 17/22 · row title 16/22 · body/editor/preview 16/26 · snippet 14/20 · meta 13/18 (`tabular-nums` for times) · buttons 15/20 · inputs 16. Nothing below 13 px.
- Motion: press/colour 150 ms; pushes and sheets 200 ms `cubic-bezier(.2,0,0,1)`; honour `prefers-reduced-motion`.
- `<meta name="theme-color">` for light (`#f8fafc`) and dark (`#09090b`) with `media="(prefers-color-scheme: …)"`, plus update on theme change.

## 5. Implementation plan & ownership

| Track | Owns | Scope |
|---|---|---|
| **M1 shell** | `apps/web/src/shell/mobile/**` (new: `MobileShell`, `MobileList`, `MobileAppBar`, `MobileBrowse`, `MobileSettings`, `Fab`, `Sheet`, `use-mobile-history`), `apps/web/src/shell/{Sidebar,NoteList,use-media-query}.ts(x)` (remove `max-md` hacks, extract `FolderTree`), `apps/web/src/notes/notes-store.ts` (route state), `apps/web/src/App.tsx`, `apps/web/src/index.css`, `apps/web/index.html` (metas), `apps/web/src/App.test.tsx`, unit tests | Sections 1, 2.1, 2.3, 2.4, 3.1–3.2, 3.7–3.8, 4 |
| **M2 editor** | `apps/web/src/editor/**` (new `MobileEditorToolbar` + More sheet, pointerup-with-slop, CodeMirror attributes/scrollMargins, focus rules, `hideToolbar`), `apps/web/src/preview/markdown.css` (mobile prose + hover guard), `apps/web/src/shell/NoteWorkspace.tsx` **mobile variant only** (app bar, overflow sheet, delete confirm sheet, preview toggle), `apps/web/src/state/SyncProvider.tsx` (visualViewport/keyboard state), `apps/web/src-tauri/gen/android/**` (IME insets), editor/preview tests | Sections 2.2, 3.3–3.6 |
| **M3 verification** | `apps/web/e2e/mobile.spec.ts` (Playwright `devices['Pixel 7']` + 360×800, `hasTouch`), fixes for issues found (coordinate with owners), screenshots for the report | Section 6 checklist |

Keep every existing `data-testid`; new ones: `mobile-app-bar`, `mobile-list`, `mobile-row-<id>`, `mobile-row-menu`, `fab-new-note`, `mobile-editor`, `mobile-back`, `mobile-preview-toggle`, `mobile-overflow`, `mobile-dock`, `mobile-dock-more`, `sheet-*`, `mobile-browse`, `mobile-settings`, `theme-segment`.

## 6. Acceptance criteria (testable at 390×844 and 360×800, touch)

1. List fills the viewport: top chrome ≤ 160 px; no status bar, Settings row, theme toggle or view-mode switch visible; ≥ 9 complete 64 px rows; FAB never covers the last row; no horizontal scroll at 320/360/390.
2. Tapping a row opens the Editor full-screen; List is not interactive; back (button, browser back, Android back) returns to List with identical `scrollTop`; Android back inside Editor/Browse/Settings never exits the app.
3. Editor shows exactly two chrome bands (56 px app bar + 56 px dock); no Split, breadcrumb or Delete button; with a 335 px keyboard open ≥ 55 % of the remaining height is body; caret visible with ≥ 16 px margin after focus/typing/resize; the dock's bottom edge equals the keyboard top.
4. Preview toggle swaps the whole body; dock hidden in preview; Back from preview returns to edit before leaving.
5. Opening an existing note never raises the keyboard; New note (FAB) does and focuses the title.
6. Every interactive element ≥ 44×44 with a pressed state; no `hover:`-only affordances; all inputs/contenteditable ≥ 16 px; editor has `spellcheck=false autocorrect=off autocapitalize=off`.
7. Scroll-start on the dock never changes note content; format commands keep focus in the editor.
8. Row long-press and `⋯` open a sheet with Rename / Move / Delete (≥ 56 px rows); Delete requires an in-app confirm and returns to List; Back closes sheets before screens.
9. Search filters while typing and results stay visible above the keyboard; back closes search without leaving List.
10. Browse is full-screen; choosing a folder returns to List in that scope; Trash lists only trashed notes with Restore; Settings only reachable from Browse; theme set only in Settings via a 44 px segmented control.
11. Contrast: body/meta ≥ 4.5:1 in both themes; split/divider lines ≥ 3:1; `<meta name="theme-color">` present for both schemes.
12. Desktop (≥ 768 px): DOM/classes of sidebar, list, workspace, settings unchanged; all existing unit tests and the desktop e2e suite (`notes.spec.ts`) stay green.

> 2026-12-21: criterion 12 scopes the mobile work; the collapsible left sidebar (`#left-sidebar`
> wrapper + workspace-header toggle, `Ctrl/Cmd+\`) is a deliberate later desktop-only change.
> The desktop workspace also gained a note-template picker row for empty notes, a Template badge
> and a Default template toggle on template notes (desktop-only in phase 1; the phone rows and the
> templates sheet are part of §2.2).

## 7. Out of scope (v1)

Image downscaling before upload, per-keystroke persistence debounce, swipe actions, bottom tab bar, iOS-specific verification (needs the MacBook), Split on tablets (revisit later).

## Verification log (M3, 2026-12-20)

Playwright projects in `apps/web/playwright.config.ts`: `desktop` (unchanged, runs `notes.spec.ts`),
`mobile` (Pixel 7 device profile + Chrome channel) and `mobile-small` (360×800, DSF 2, `isMobile`,
`hasTouch`). The two mobile projects run `e2e/mobile.spec.ts` only. `retries` stays `0`; all waits are
state-based (optionally settling CSS animations).

| Check | Result |
|---|---|
| `playwright test` (whole run) | desktop 10 passed · mobile 13 passed · mobile-small 13 passed |
| `@notes/web` unit tests | 25 files / 174 tests passed |
| `@notes/web` lint / typecheck | passed |
| Android debug build + emulator (Pixel_10 AVD, API 36, WebView 134) | passed, screenshots below |

For current counts (they grow with each phase) run `./scripts/pnpm.sh check` and
`./scripts/pnpm.sh --filter @notes/web test:e2e` instead of trusting the numbers above. At the
Phase 5 release the gate reported **496 unit tests, 39 e2e** (desktop 11 · mobile 14 ·
mobile-small 14); the Playwright projects are `desktop` (`notes.spec.ts`), `mobile` (Pixel 7)
and `mobile-small` (360×800), with `retries` 0.

Fixes made during verification:

- **Touch-target sweep** found the editor overflow sheet's divider exposed as `role="separator"` at
  1 px tall. It is now a decorative `aria-hidden` divider; the 44×44 floor applies to interactive
  controls.
- **Long-press closed its own sheet**: the synthetic click generated when the finger lifted landed
  on the freshly mounted scrim and dismissed the action sheet. `MobileList` now swallows exactly the
  next click in the capture phase and releases the guard on the next pointer/key interaction (or
  pointer cancel), so it cannot eat a later tap.
- **Safe-area insets on pushed screens**: Browse and Settings are `absolute inset-0` inside the
  shell root and therefore ignored its safe-area padding. They now apply
  `padding-top/left/right: env(safe-area-inset-*)` like the editor; the empty-editor fallback also
  carries the `mobile-editor` class.
- **History composition** (M1 `noteOverlay` vs M2 `mobileSheet`/`mobilePreview`): verified with
  browser Back one layer at a time — overflow sheet on top of preview closes only the sheet, then
  preview returns to edit, then the editor returns to the list; row action sheets and inline search
  close before the list; Settings → Browse → List pops one screen per Back and never leaves the app.
- **`html[data-keyboard='open']`**: verified on the emulator with a real soft keyboard — the dock's
  bottom edge equals the keyboard top, the caret stays visible with bottom clearance, the inline
  search field and results stay above the keyboard, and the FAB drops its safe-area offset and sits
  above the keyboard.

Android emulator evidence (installed with `adb install -r`, existing login preserved):

- `/tmp/m3-android-list.png`, `/tmp/m3-android-editor.png` (no keyboard on note open),
  `/tmp/m3-android-keyboard.png`, `/tmp/m3-android-overflow.png`, `/tmp/m3-android-browse.png`,
  `/tmp/m3-android-dark.png`, `/tmp/m3-android-landscape.png`.
- The AVD's Gboard runs in physical-keyboard mode (only its hardware-keyboard action pill shows,
  even with `show_ime_with_hard_keyboard=1`; `adb shell input text` also leaves that state
  unchanged). To exercise a real soft keyboard the run used a temporary 5-key IME APK built under
  `/tmp` (not committed), selected it for the keyboard screenshot, then restored Gboard and
  uninstalled it. `adb shell input text` was also exercised in the inline search field (non-persisted
  state) and results filtered above the keyboard.
- Landscape at 923 dp crosses the 768 px breakpoint and renders the desktop three-pane layout
  correctly; `accelerometer_rotation`/`user_rotation` were restored afterwards.
- `adb logcat -d` showed no app CSP, fatal, crash or console errors (only WebView startup and
  LatinIME library-load noise; Finsky ignored).
- Observation outside web ownership: on WebView 134 the activity pads the content view around the
  system bars, so the status-bar band keeps the window background (white) in dark mode. Fixing it
  means setting the window/content background for the resolved theme in `MainActivity.kt` or
  drawing edge-to-edge on WebView < 140.

Resolved after M3: system-bar bands and status/navigation icon colours now follow the in-app
theme through the Android `ThemePlugin.kt` (`plugin:theme|set_dark`, commit `c8978c7`), and
`MainActivity.kt` pads for IME insets on WebView < 140 with `adjustResize` in the manifest.

**2026-12-21 — note templates (mobile, phase 2).** The phone overflow sheet gained the
conditional `Apply template…` / `Default template` rows and the `sheet-templates` sheet
(`sheet-template` + `data-template-id`, `sheet-templates-new`, `sheet-templates-empty`); Browse's
"All notes" count excludes template notes. Verified with `@notes/web` unit tests (289 tests; phone
viewport: template rows only for empty non-template / template notes, the default toggle updating
in place, the FAB default fill, a new template created from the sheet), mobile e2e scenario 15 in
both mobile projects (a desktop device seeds the Projects default; the phone FAB fills a new note
with it and an emptied note applies a template), and Pixel 7 screenshots under
`/tmp/notes-templates-shots/` (overflow sheet with `Apply template…`, templates sheet with two
rows + `New template`, a template note's overflow with `Default template` pressed/unpressed, the
empty templates row). Gate: 550 unit tests; e2e desktop 13 · mobile 15 · mobile-small 15 (43
total; the desktop and mobile projects also pass when run alone).
