# Changelog

All notable changes to **Poly Vault** are documented here. Format follows
[Keep a Changelog](https://keepachangelog.com) and this project adheres to
[Semantic Versioning](https://semver.org).

## [Unreleased]

## [0.5.0] — 2026-12-17

Complete migration from Electron/Node.js to a pure **Tauri 2 + Rust** desktop application across Windows, Linux, and macOS, alongside the UX/UI modernization.

### Added

- **Pure Rust + Tauri 2 runtime across all platforms** — Windows (`NSIS`), Linux (`.AppImage`, `.deb`), and macOS (`arm64` + `x64` `.dmg`, `.zip`) now ship exclusively on Tauri 2 + Rust (`src-tauri/`), eliminating Electron, `package.json`, `node_modules`, and all Node.js scripts.
- **Rust integration test parity** — expanded `src-tauri/src/bridge.rs` tests to cover metadata round-trips, bulk tag cascade apply, scoped `/api/update`, `/api/enrichment`, preview caching headers (`If-None-Match` + `If-Modified-Since` 304), containment guards, MCP exports, and re-import job lifecycles.
- **Design tokens & theme system** — centralized token architecture in `ui/style.css` supporting Default, Dark, and Light themes. Applied dark graphite/slate palette (`#0F1216` canvas, `#181D24` surface) with warm amber-orange accent (`#E8793B`), eliminating legacy purple ambient glows and decorative blur overlays.
- **Semantic Lucide SVG icons** — integrated lightweight SVG icon system for library headers, folder trees, toolbar actions, status pills, and empty states.
- **Asset card 4:3 preview & fallback badges** — 4:3 preview container with subtle transparency checkerboard pattern, semantic Lucide category icons (`cube`, `image`, `music`, `package`), and file format badges (`PNG`, `FBX`, `OBJ`, `WAV`) replacing raw single-letter fallbacks.
- **Collapsible details inspector** — toggleable right inspector panel via view-header toggle button (`#btn-toggle-inspector`) and inspector-header collapse button (`#btn-collapse-detail`), persisted in `localStorage` (`av.layout.detailCollapsed`).
- **Structured empty states** — contextual empty states for zero libraries registered (with primary Add Library button), zero search/tag filter matches (with Clear Filters action), and empty folder selections.
- **Double-click to reveal** — double-clicking an asset card automatically expands the inspector if collapsed and reveals the asset directory in the native file explorer.

### Changed

- **Bundle identifier updated for macOS** — updated `src-tauri/tauri.conf.json` identifier from `com.polyvault.app` to `com.polyvault.desktop` to satisfy macOS `.app` bundle tooling.
- **Combined toolbar status & spacing** — merged Bridge and Unity indicators into a single compact `.status-pill`, added clean search-to-Tags spacing (`gap: 8px`), suppressed native duplicate search-cancel icons, and ensured responsive layout down to 1024×720.
- **Standardized typography & spacing** — strict 4px spacing scale and Inter sans-serif typography hierarchy across toolbar, sidebar, asset grid, metadata inspector, and dialogs.
- **Card grid layout & clamping** — 2-line title clamping with uniform `min-height: 35px;` and top-right status badges with subtle backdrop blur (`imported`: green, `queued`: amber, `failed`: red, `importable`: accent orange).
- **Details inspector polish** — container and library headers display semantic folder/package badges instead of raw single-letter blocks; metadata grid formatted with high-contrast labels and `word-break: break-all;` on paths.
- **Scrollbar & overflow control** — custom 6px scrollbars with hover indicators; strict `overflow-x: hidden;` across sidebar, main grid, and inspector preventing accidental horizontal scrollbar triggers.
- **Accessibility & reduced motion** — added `prefers-reduced-motion` media queries disabling transitions for sensitive users, enhanced `:focus-visible` keyboard rings, and responsive compaction down to 1024×720 viewports.

### Removed

- **Electron & Node.js runtime removed** — removed `src/`, `package.json`, `package-lock.json`, `electron-builder.yml`, `build/`, `tests/*.js`, and `tools/*.js`.

## [0.4.3] — 2026-11-18

### Added

- **Coding-agent access over MCP** — Poly Vault now serves a local
  [MCP](https://modelcontextprotocol.io) Streamable HTTP endpoint at
  `POST /mcp` on the existing `127.0.0.1:7100` bridge, so Claude Code, Codex,
  Cursor and any other MCP client can browse the library and export assets
  straight into the project folder they are working in. Tools:
  `poly_vault_list_libraries`, `poly_vault_search_assets`,
  `poly_vault_get_asset`, `poly_vault_export_asset`, `poly_vault_list_exports`.
- **Agents panel** — a toolbar **Agents** button with a connected-count badge
  and a popover listing connected sessions (name, version, calls, last seen)
  and recent exports, polled from `GET /api/agents` every 5 s.
- **Export log** — every agent export is recorded in
  `asset-vault-exports.json` (capped at 200) with asset, destination, file
  counts, bytes and the requesting agent.
- **Guarded exports** — destinations are absolute project folders only; drive
  roots, protected system folders, registered libraries and the asset's own
  folder are refused. Exports copy importable files (falling back to the whole
  asset folder), support `subfolder`, `flatten` and `overwrite`, and cap at
  2000 files / 2 GB.
- **Rust port parity** — the experimental Tauri build implements the same MCP
  tools, guards, session tracking and `/api/agents` route, covered by unit and
  HTTP tests.

### Changed

- **Packaging always starts clean** — every `pack`/`dist` script now wipes
  `dist/` first (`tools/clean-dist.js`), so a new installer can never ship
  alongside a stale blockmap or an old `win-unpacked` folder.

### Fixed

- **Agents and Tags popovers were layered under the asset grid.** The toolbar's
  `backdrop-filter` creates a stacking context, so the popover could not rise
  above the cards and clicks landed on the grid behind it. The toolbar now owns
  an explicit stacking layer, popovers use an opaque `--bg-pop` surface (no more
  cards bleeding through), and the e2e probe asserts the panel is the topmost
  element at its centre.
- **Failed Unity imports could not be retried and showed as imported.** The
  Unity importer reported success even when zero files were copied, and both
  bridges hid `failed` jobs from the Unity queue alongside `done` jobs. Failed
  imports now report the real reason, stay in Unity's "Pending imports" list
  with a **Retry** button, and package callbacks match jobs by package name so
  an unrelated completed import cannot close someone else's job. `POST
  /api/unity/import-jobs/{id}/retry` resets a job to `pending` in both the
  Electron and Rust bridges.

## [0.4.2] — 2026-11-07

Performance optimizations and UI usability enhancements across the Electron renderer, library scanner, and bridge server.

### Added

- **Keyboard navigation in asset grid** — navigate between cards with Arrow keys (`Left`, `Right`, `Up`, `Down`), `Home`, `End`, and select with `Enter` / `Space`. Cards include accessible `:focus-visible` outline rings.
- **Global search shortcuts** — press `/` or `Ctrl+F` / `Cmd+F` anywhere to focus and select search; press `Escape` to clear search or dismiss popovers.
- **Tag popover search & frequency sorting** — tags in the popover are sorted by usage frequency and then alphabetically, with an inline search filter when more than 8 tags exist.
- **Smooth thumbnail transitions** — preview images fade in smoothly on load, preventing layout shift and thumbnail popping.

### Changed

- **Chunked grid rendering** — large libraries render in batches of 60 cards per animation frame (`requestAnimationFrame`) instead of freezing the main thread on full-DOM rebuilds.
- **Scanner syscall optimization** — cached file size and kind classification in `scanDirectory`, cutting `fs.statSync` syscalls in half across all scans.
- **Bridge server job pruning** — `state.jobs` automatically prunes terminal jobs past the latest 200 items, keeping memory and JSON persistence bounded.

## [0.4.1] — 2026-11-07

Lifecycle tracking for package imports, active re-import / retry actions in the desktop UI, and bridge in-flight processing status.

### Added

- **Re-import and retry actions** — assets in `done` or `failed` state can now be re-imported or retried directly from the desktop inspector with active `Re-import to Unity` / `Retry import to Unity` buttons instead of remaining permanently disabled.
- **Cancel in-flight imports** — added a `Cancel import request` button in the desktop detail panel for pending or processing import jobs.
- **Bridge processing state** — HTTP bridge supports `/api/unity/import-jobs/:id/processing` to reflect active in-flight import status.

### Fixed

- **Unity package import lifecycle** — Unity Editor plugin hooks `AssetDatabase.importPackageCompleted`, `AssetDatabase.importPackageCancelled`, and `AssetDatabase.importPackageFailed` using `[InitializeOnLoad]`, avoiding premature job completion before package import dialogs finish.
- **Preview caching** — `/api/preview` now answers with `Cache-Control: private, max-age=3600`, a weak `ETag` and `Last-Modified`, and returns `304 Not Modified` for `If-None-Match` / `If-Modified-Since`. Previously every grid re-render re-streamed each visible thumbnail from disk (`no-store`, no validator), so filtering, tag changes and search re-read the same images repeatedly.
- **Search debounce** — the toolbar search box waits 120 ms before re-rendering the grid instead of rebuilding it on every keystroke.

## [0.4.0] — 2026-09-26

Automatic enrichment + a bento UI refresh. New assets now describe and tag
themselves from the Unity Asset Store, and "Update" re-checks exactly what you
have selected.

### Added

- **Automatic store enrichment** — every newly discovered asset is looked up in
  the Unity Asset Store automatically (in the main process, throttled and
  deduplicated). The description is saved and tags are derived from the store
  name, category, and description text, so new assets arrive pre-described and
  pre-tagged. The manual "Fetch from store" button is gone.
- **Update** button (replaces "Rescan") — re-scans and re-enriches with scope
  matching the current selection: an asset updates just that asset, a folder
  updates its subtree, a library updates its whole library, and with nothing
  selected everything is updated. A progress bubble reports
  `Fetching descriptions… n/total` while the queue drains.
- **Cascading tag editor** — assets, folders, and libraries all get the same tag
  editor: existing tags as removable chips, inline suggestions from tags already
  in the app, and a "Cascade to n items inside" toggle that is on by default for
  folders and libraries so one assignment tags the whole subtree. Folders and
  libraries additionally list the tags their contents already use (filterable).
- **Collapse all** button on the sidebar — collapses every library and folder
  tree at once.
- **Open folder** button in the details panel — jumps to a library, folder, or
  asset's directory in the OS file explorer.
- **Bridge endpoints** — `POST /api/update` (scoped re-scan + forced store
  re-check), `GET /api/enrichment` (queue status), and `POST /api/tags/apply`
  (one request for a whole cascade).
- **`ASSETVAULT_NO_ENRICH=1`** env hook to disable store lookups (used by the
  end-to-end test).

### Changed

- **Descriptions are edited in place** — an empty description opens straight into
  an editable textarea; a description that was found in the store shows as text
  with a quiet "Edit" action, and saving shows a confirmation. Descriptions you
  write by hand are never overwritten by a later store lookup that finds nothing.
- **"Import files"** lists only the `.unitypackage` files in an asset, by name,
  instead of every file with its type and size.
- **Details footer** no longer prints the absolute path; the full-width
  **Open folder** button is the only action there.
- **Bento UI refresh** — the three-column layout is now a grid of rounded
  cards on soft ambient radial gradients: hairline 1px borders (white/10 on
  dark, black/10 on light) replace the heavy drop shadows, spacing is aligned
  to a consistent 8px scale, and containers use a rounded-xl corner radius.
- **lucide.dev icons** — all inline glyphs (tree carets, folder/box rows,
  toolbar actions, tag removal, open-folder, collapse-all, description editor)
  now come from the lucide icon set and inherit `currentColor`.
- **Inter typography** — the bundled font family switched from Montserrat to
  Inter (offline woff2, weights 300–700) with tighter letter-spacing on
  headings, breadcrumbs, and card titles.

### Fixed

- A failed **Update** no longer clears its own error message instantly; the
  reason stays visible for a few seconds.
- Folder and library details again show the tags their contents already use
  (aggregated, muted `inside (n)` chips that filter the grid).

## [0.3.0] — 2026-09-20

Rebrand + polish release. "Asset Vault" is now **Poly Vault**.

### Added

- **Rebrand** — new product name, logo, and app icons (`build/icon.ico|png|icns`).
  Existing libraries, tags, and descriptions are migrated automatically on
  first launch.
- **Three themes** — Default (brand dark), Dark (true near-black), and a new
  readable Light theme, switchable from the toolbar and remembered per user.
- **Montserrat typography** — the font family is bundled offline with the app
  (no network fetch), weights 300–700. *(Replaced by Inter in the 0.4 bento
  refresh.)*
- **Tag filtering** — a Tags dropdown in the toolbar lists every tag with its
  asset count; selecting tags AND-filters the grid, mirrored by live chips and
  an active-filter badge.
- **Live Unity connection indicator** — top-right chip shows
  *unity: connected* while the Unity Editor plugin is actively polling the
  bridge.
- **Horizontal wordmark** — taller, crisper toolbar logo (overrides the square
  mark), with a dark chip behind it on the Light theme.
- **Automated release builds** — GitHub Actions workflow builds Windows, Linux,
  and macOS installers on `v*` tags and uploads them as artifacts.

### Changed

- **No-refresh card selection** — clicking an asset card only highlights it and
  updates the details panel; the grid is no longer rebuilt, eliminating the
  flicker and repeated entrance animations.
- **Diff-skip refresh** — the renderer skips repaints entirely when a rescan
  returns unchanged data (jobs / libraries).
- **Menu bar removed** — the default File/Edit/View/Window menu no longer
  appears (`Menu.setApplicationMenu(null)`).
- Top-left brand is now the horizontal logo image only; text removed.

### Fixed

- Light-theme contrast for readable text and controls.
- Blurry, small toolbar logo (crisper 640 px-tall asset, larger display size).
- ICO generation now produces a classic multi-size BMP ICO accepted by
  electron-builder (was rejected as an invalid ICO).

## [0.2.0] — earlier

Initial "Asset Vault" releases: library scanner, preview cards, tree browser,
detail panel, tags & descriptions, Unity 6 bridge plugin with basic job queue,
Windows installer packaging, smoke/e2e test harness.

---

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/)
and this project adheres to [Semantic Versioning](https://semver.org).
Versions before 0.3.0 shipped under the product name "Asset Vault".