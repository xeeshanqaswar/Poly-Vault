# Poly Vault — Screen Specifications & Responsive Layout

**Milestone:** UI-0 / UI-2 / UI-3 / UI-4  
**Primary Window:** Three-Pane Desktop Asset Management Workspace

---

## 1. Application Chrome & Three-Pane Shell

### 1.1 Top Application Toolbar (52px fixed height)
- **Left Zone:**
  - Poly Vault brand mark (24px height mark, refined vector presentation, sharp in dark & light themes).
  - Version indicator / title tooltip.
- **Center Zone:**
  - Search input with leading search icon, placeholder "Search assets...", and keyboard shortcut hint badge (`Ctrl+F`).
  - Clear (`X`) button when search query is present.
  - Tag filter button with tag icon, active filter count badge, and dropdown popover trigger.
- **Right Zone:**
  - Refresh action (`#btn-update`) with explicit scope tooltip and animated refresh icon during scan.
  - Primary Add Library action (`#btn-add-library`) with folder-plus icon.
  - Theme toggle/selector (`#theme-select`) supporting Default, Dark, and Light themes.
  - Unity Bridge indicator: Icon + text ("Bridge: Ready" / "Bridge: Offline").
  - Unity Editor indicator: Icon + text ("Unity: Connected" / "Unity: Waiting").

### 1.2 Left Navigation Sidebar (Default: 260px, min 200px, max 480px)
- **Header:**
  - Uppercase "LIBRARIES" section title.
  - "Collapse all" action with chevron-up icon.
- **Tree Area:**
  - Scrollable container for registered asset libraries.
  - Library node: folder icon, library title, asset count pill, and safe context/overflow menu for library unregistration (preventing accidental deletions).
  - Nested directories: 16px progressive indentation, expand/collapse chevron, folder icon (outline/open), and folder name.
  - Selection state: full-width subtle highlight with amber indicator bar.
- **Empty State:**
  - Clean, encouraging first-run banner ("Your asset library starts here", primary "Add Library" button, and documentation link instead of raw terminal code blocks).

### 1.3 Main Asset Browser (Flexible center pane)
- **View Header:**
  - Breadcrumbs path with chevron separators, linking back to parent containers or the library root.
  - Current container title and total asset counter (`X of Y assets`).
  - Active tag filter chips with one-click dismiss (`x`).
- **Asset Grid:**
  - Responsive CSS Grid (`repeat(auto-fill, minmax(210px, 1fr))`) with 16px gap.
  - Independent scrolling.
  - Empty state with clear context message when search yields no matches ("No matching assets found") with a "Clear search / filters" action.

### 1.4 Right Details Inspector (Default: 320px, min 260px, max 520px)
- **Header:**
  - Large semantic icon badge for the selected object.
  - Full object title with text-overflow ellipsis and tooltip.
  - Subtitle with category path and file summary.
- **Preview Container:**
  - Uniform 4:3 or 16:9 presentation container.
  - Real asset preview (contain, aspect-ratio preserved, checkerboard for transparency).
  - High-fidelity category fallback icon when no thumbnail is present.
- **Grouped Metadata Sections:**
  - *Overview:* Created date, modified date, total file count, total size on disk.
  - *Detected Kinds:* Semantic kind pills (Mesh, Texture, Audio, Material).
  - *Unity Pipeline:* Stateful "Import to Unity" action button, queue state, and completion feedback.
  - *Tags:* Chip cloud with remove buttons, add tag input, and container cascade toggle switch.
  - *Description:* Markdown-friendly description textarea with explicit edit/save states.
  - *File Actions:* "Open folder in Explorer" button.

---

## 2. Responsive Behavior & Breakpoints

| Breakpoint | Window Width | Layout Adaptations |
|---|---|---|
| **Large Viewport** | >= 1440px | 3-pane layout, 4 to 6 asset columns in grid, spacious inspector, complete metadata visibility. |
| **Standard Viewport** | 1200px – 1439px | 3-pane layout, 3 to 4 asset columns, standard inspector width (300px), compact status text. |
| **Compact Viewport** | 1000px – 1199px | Sidebar narrows to 220px, grid maintains 2 to 3 columns, inspector can toggle/collapse to icon rail or overlay. |
| **Narrow Viewport** | < 1000px | Sidebar collapses to expandable drawer or narrow icons; inspector collapses by default, opening only when asset is explicitly double-clicked or inspected. Minimum window width enforced at 860px. |
