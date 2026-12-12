# Poly Vault — Baseline Audit & Feature Preservation Specification
**Milestone:** UI-0 Baseline Capture & Design Audit  
**Date:** November 2026  
**Repository:** `https://github.com/xeeshanqaswar/Poly-Vault`  
**Application Architecture:** Electron desktop application (Node.js main process, context-isolated preload, vanilla web UI renderer, local HTTP bridge on `127.0.0.1:7100`, Unity 6 Editor package).

---

## 1. Codebase & Stack Verification

As mandated by the non-negotiable guardrails, an inspection of the actual repository codebase was conducted prior to making any design changes:
- **Stack Reality:** Despite any external references to Rust, the actual production implementation of Poly Vault is built with **Electron + Node.js** (main process in `src/main/index.js`, bridge in `src/main/bridgeServer.js`, scanner in `src/main/library.js`, stores in `src/main/store.js`, preload bridge in `src/preload.js`, and vanilla CSS/JS SPA in `ui/index.html`, `ui/style.css`, and `ui/renderer.js`).
- **No Rust/Cargo manifests exist** in the repository; the application runs via Electron, tested via `tests/smoke.js` and `tests/e2e.js`.
- **UI Framework:** Zero external UI frameworks (no React, Vue, Svelte, Tailwind, or Bootstrap). Clean, dependency-free vanilla DOM with `document.createElement`, CSS Custom Properties, and bundled fonts (`Inter` woff2).
- **Communication:** Context-isolated `window.assetVault` IPC surface communicating with Electron main process, supplemented by REST API calls to the local bridge on `127.0.0.1:7100` (`/api/library`, `/api/tags`, `/api/meta`, `/api/import-jobs`, `/api/update`, `/api/unity/status`).

---

## 2. Baseline Visual Audit & Captured Surfaces

Actual high-resolution native screenshots were captured at multiple window viewports and states:
- `docs/ux-redesign/screenshots/baseline/baseline-1440x900-default.png` (Large viewport, 4-column grid)
- `docs/ux-redesign/screenshots/baseline/baseline-1280x800-default.png` (Standard desktop viewport, 3-column grid)
- `docs/ux-redesign/screenshots/baseline/baseline-1024x720-default.png` (Compact viewport, squeezed 1-column grid)
- `docs/ux-redesign/screenshots/baseline/baseline-empty-library.png` (Zero libraries first-run state)
- `docs/ux-redesign/screenshots/baseline/baseline-asset-selected.png` (Asset selected, inspector open)
- `docs/ux-redesign/screenshots/baseline/baseline-folder-selected.png` (Container folder selected, cascade tag toggle visible)
- `docs/ux-redesign/screenshots/baseline/baseline-tag-popover.png` (Tag filter popover active)
- `docs/ux-redesign/screenshots/baseline/baseline-theme-dark.png` (Dark theme mode)
- `docs/ux-redesign/screenshots/baseline/baseline-theme-light.png` (Light theme mode)

---

## 3. Comprehensive Baseline Inventory

| Surface / Area | Current Behavior | Existing Code Location | UX Problem | Proposed Redesign | Regression Risk | Verification Method |
|---|---|---|---|---|---|---|
| **Window & Chrome** | Translucent floating bento panels with ambient radial purple/amber gradient blobs (`--glow-a`, `--glow-b`, `--glow-c`). | `ui/style.css:12-90`, `ui/index.html:12-46` | "Gaming launcher" / "crypto dashboard" visual noise; distracting ambient glow interferes with asset color evaluation. | Transition to professional dark graphite/slate (`#11151A` canvas, `#171C22` sidebar, `#1B2027` workspace) with subtle 1px dividers (`#343D48`). | Low (CSS token change). | Visual screenshot comparison & `getComputedStyle` check. |
| **Top Toolbar** | Pill-shaped inputs and buttons, oversized logo, raw status text (`bridge: online`, `unity: unknown`). | `ui/index.html:13-46`, `ui/style.css:108-250` | Too much visual weight on the toolbar; logo looks uncontained; status indicators rely on colored dots and verbose strings. | Streamlined 52px desktop toolbar; unified brand mark; search with clear icon/shortcut hint; compact icon-supported status pills; consistent button hierarchy. | Low. Must keep `#btn-update`, `#btn-tag-filter`, `#btn-add-library`, `#theme-select`, `#server-dot`, `#unity-dot`. | `tests/e2e.js` diag checks. |
| **Theme Selector** | Native `<select id="theme-select">` with custom dropdown arrow styling. | `ui/index.html:32-36`, `ui/renderer.js:1540-1555` | Clunky dropdown styling in the top bar; light mode has poor contrast and a black logo box badge. | Cohesive theme selector with sun/moon icon; refine Default (warm dark), Dark (graphite/slate), and Light (crisp studio) tokens. | Low. Must support `default`, `dark`, `light` values on `dataset.theme`. | Diag check `theme:light` & `theme:dark`. |
| **Left Sidebar Header** | `LIBRARIES` text with pill `^ Collapse all`. | `ui/index.html:50-53`, `ui/style.css:262-284` | Lacks an integrated `+ Add Library` quick action in the sidebar head; `Collapse all` is a pill button. | Clean sidebar header with uppercase section label, compact add library action, and clean collapse/expand icon button. | Low. Must keep `#btn-collapse-all` and `#lib-list`. | Automated selector test. |
| **Sidebar Tree** | Nested folder rows with 16px indentation, count badges, and an immediate `x` delete button on the library row. | `ui/renderer.js:300-475`, `ui/style.css:285-365` | Destructive removal `x` button is too close to normal clicking; asset icons are all cubes regardless of asset kind; tree row hover contrast is harsh. | Semantic icons (folder, open folder, 3D mesh, texture/2D, audio); hover action for library unregistration via context menu / clean action; proper tooltip on truncated names. | Medium. Must preserve `.tree-row`, `.tree-name`, `.lib`, and click handlers. | E2E `selectRel:3d` & `selectRel:Furniture`. |
| **Empty Library State** | Raw `<pre>` monospace ASCII directory diagram inside the left sidebar. | `ui/index.html:55-66`, `ui/style.css:350-380` | Technical overload for first-time creators; empty main grid is almost completely blank without guidance or action. | Clean empty state in main workspace ("Your asset library starts here", primary "Add Library" button, brief secondary guidance). | Low. Must preserve `#sidebar-empty` and `#empty-state`. | Check empty boot in `tools/capture-screens.js`. |
| **Asset Grid Shell** | CSS auto-fill grid (`minmax(200px, 1fr)`), 12px card gap, floating container. | `ui/index.html:76-78`, `ui/style.css:410-440` | Squeezes down to 1 column at 1024px width; gap between cards is inconsistent; card heights fluctuate if titles wrap. | Stable responsive grid (min 200px, preferred 220–240px); consistent card aspect ratios (4:3); smooth transitions; responsive inspector collapsing at <1100px. | Low. Must preserve `#grid`, `.card`, `.card-name`. | E2E card counting and selection tests. |
| **Asset Cards** | Floating dark card with giant orange `IMPORTABLE` badge, large first-letter placeholder (e.g. "G") on missing previews. | `ui/renderer.js:767-880`, `ui/style.css:441-520` | Giant badge covers preview image; letter fallback looks like a bug; hover state causes excessive card lift; preview image stretches or letterboxes poorly. | Restrained card styling: 4:3 preview area with `object-fit: contain`, checkerboard transparency, semantic category icon fallback (never giant letters), subtle status badge in footer or corner, clean 2-line title clamp. | Medium. Card structure and click behavior must be preserved. | E2E `selectFirstCard`, `selectCard:Pack`. |
| **Breadcrumbs & View Header** | Breadcrumb row with `>` text separators and `X of Y assets` counter. | `ui/index.html:72-75`, `ui/renderer.js:480-530`, `ui/style.css:390-410` | Separators look plain; long paths can overflow and clip controls; tag filter pills look cluttered. | Polished breadcrumb bar with chevron icons, truncated path middle with full tooltip, active filter indicator pill. | Low. Must preserve `#breadcrumb`, `.crumb`. | E2E breadcrumb back navigation test. |
| **Search Input** | Search field in top bar with debounce (150ms). | `ui/index.html:18-26`, `ui/renderer.js:535-570` | Unclear scope (users may not realize if search is scoped to current folder or library); clear button is absent or small. | Standardized search input with search icon, keyboard shortcut hint (`Ctrl+F`), clear button (`X`), and scope badge or placeholder clarification. | Low. Preserve `#search` input listener. | Verify search typing & filtering. |
| **Tag Filter Popover** | Dropdown floating popover with tag list, checkboxes, and counts. | `ui/index.html:20-25`, `ui/renderer.js:575-680` | Clunky popover styling; lacks search within tags; checkbox alignment is irregular. | Polished popover panel with header, tag list with semantic chips/checkboxes, clear/select-all actions, keyboard navigation (`Esc` dismiss). | Low. Must preserve `#btn-tag-filter`, `#tag-popover`, `.pop-row`, `#filter-count`. | E2E `tagpop` / `tagpopoff`. |
| **Scoped Update/Refresh** | Single `Update` button in toolbar with text spinner (`Scanning...`, `Fetching descriptions...`). | `ui/index.html:27-30`, `ui/renderer.js:1445-1510` | Context scope is ambiguous (is it updating the whole library, current folder, or selected asset?); status string can wrap or clip. | Context-aware refresh control with clear tooltip stating scope; smooth spinner; non-intrusive status toast or badge. | Medium. Must preserve `#btn-update`, `#update-status`. | Smoke & E2E update tests. |
| **Inspector Header** | Object title with type pill. Folder shows giant letter tile ("F"). | `ui/renderer.js:1050-1200`, `ui/style.css:600-660` | Letter tile "F" is jarring and non-standard; long titles overflow panel; action buttons lack clear hierarchy. | Clean inspector header with semantic icon badge, truncated title with full name on hover, object type subtitle, and collapsible panel toggle. | Low. Must preserve `#detail-content h2`, `#detail-content[data-view]`. | E2E detail checks. |
| **Inspector Preview** | Full-width image preview. | `ui/renderer.js:1100-1150`, `ui/style.css:665-700` | Sizing jumps depending on image aspect ratio; transparency lacks checkerboard. | Uniform preview container (16:9 or 4:3) with centered contain, subtle checkerboard backdrop for PNGs, clean file format fallback. | Low. | Visual verification. |
| **Inspector Metadata** | Two-column key/value table (`CREATED`, `MODIFIED`, `FILES`, `SIZE`, `IMPORTABLE`). | `ui/renderer.js:1150-1220`, `ui/style.css:705-750` | Uppercase labels are visually harsh; metadata lacks logical grouping; raw byte values need clean formatting. | Grouped metadata sections (Overview, File Details, Classification); consistent typographic hierarchy. | Low. Must preserve `.meta-row`. | E2E `metaRows >= 5`. |
| **Tag & Description Editing** | Inline inputs: `add a tag...` with `+`, cascade toggle for folders, description textarea with `Save` button. | `ui/renderer.js:1270-1360`, `ui/style.css:780-870` | Description edit state is abrupt; cascade toggle styling looks like a button rather than a toggle switch/pill; feedback on save is minimal. | Polished tag chip system with remove (`x`) button, clear input field, explicit cascade switch with explanatory tooltip, auto-resizing description editor with explicit dirty/saved states. | Medium. Must preserve `#detail-content .tag-add-row input`, `#detail-content .cascade-toggle`, `.desc-editor`. | E2E tag and description tests. |
| **Unity Connection & Import** | Top status indicator `unity: connected`/`unity: not connected`. Inspector has `Import to Unity` button. | `ui/renderer.js:196-225, 1230-1260`, `ui/style.css:215-240, 750-780` | Status only shows generic text and colored dot; import button states (Queued, Importing, Done, Failed) need cleaner visual treatment and iconography. | Meaningful connection indicator with plug icon and tooltip; stateful import button (Normal, Queued, In-Flight progress, Succeeded, Retry) with clear messaging; cancellation affordance. | Medium. Must preserve `.import-btn`, `.importable-file`, `#unity-state`, `#unity-dot`. | E2E import job lifecycle check. |
| **Panel Splitters & Resizing** | Vertical divider bars (`#split-left`, `#split-right`) with 4px hit area. | `ui/index.html:69, 82`, `ui/renderer.js:1560-1610`, `ui/style.css:875-910` | Hard to grab; no visual highlight on hover/drag; narrow windows break when panels are too wide. | Dividers with 1px visible line and 8px invisible grab target; active highlight during drag; responsive auto-collapse for inspector on narrow screens; persisted widths. | Low. Must preserve `.splitter`, `#split-left`, `#split-right`. | E2E splitter count and width checks. |

---

## 4. Functional Preservation Checklist

All of the following capabilities are verified active in the baseline and will be tested continuously throughout all milestones:
- [x] Multi-library registration via `assetVault.addLibrary()` and `assetVault.removeLibrary()`.
- [x] Hierarchical container/folder scanning and tree view navigation.
- [x] Asset categorization (3D mesh, 2D texture, Audio, Container, Package).
- [x] Live local bridge HTTP server on `127.0.0.1:7100` (`/api/library`, `/api/tags`, `/api/meta`, `/api/import-jobs`).
- [x] Debounced search filtering across asset names, categories, and tags.
- [x] Tag filtering popover with multi-select and active filter counts.
- [x] Asset metadata inspection (file count, size, modified dates, formats).
- [x] Folder metadata aggregation (total assets, descendant files, total size).
- [x] Inline tag addition, chip removal, and deduplication.
- [x] Container cascade tagging (applying tags to all descendant assets).
- [x] Description viewing, editing, and persistent saving via `/api/meta`.
- [x] One-click Unity import job creation and queue monitoring.
- [x] In-flight import job cancellation via `/api/unity/import-jobs/:id/failed`.
- [x] Unity Editor polling detection and live connection status.
- [x] Scoped update/rescan (asset, container, library, or all).
- [x] Unity Asset Store enrichment queue monitoring.
- [x] Three theme options (`default`, `dark`, `light`) persisted in `localStorage`.
- [x] Resizable splitters with persisted widths.
- [x] Explorer/Finder folder opening via `assetVault.openPath()`.
