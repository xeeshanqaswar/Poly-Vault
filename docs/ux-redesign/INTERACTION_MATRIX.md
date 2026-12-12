# Poly Vault — Interaction Matrix & Keyboard Specifications

**Milestone:** UI-0 / UI-1 / UI-5  
**Coverage:** Mouse, Keyboard, Window Events, and Splitters

---

## 1. Keyboard Shortcut Map

| Key Combination | Scope / Context | Action | Behavior |
|---|---|---|---|
| `Ctrl+F` / `Cmd+F` | Global Window | Focus Search | Highlights the search input and selects existing text. |
| `Escape` | Search input active | Clear Search | Clears the search text and returns focus to the grid. |
| `Escape` | Tag popover open | Close Popover | Closes `#tag-popover` and restores focus to `#btn-tag-filter`. |
| `Escape` | Modal dialog open | Dismiss Dialog | Closes dialog without committing changes. |
| `ArrowDown` / `ArrowUp` | Sidebar Tree | Move Selection | Traverses previous / next visible tree rows. |
| `ArrowRight` | Sidebar Tree | Expand Node | Expands collapsed folder; moves to first child if expanded. |
| `ArrowLeft` | Sidebar Tree | Collapse Node | Collapses expanded folder; moves to parent if collapsed. |
| `ArrowDown` / `ArrowUp` / `ArrowLeft` / `ArrowRight` | Asset Grid | Grid Navigation | Navigates between asset cards in 2D space. |
| `Enter` / `Space` | Focused Card | Select Asset | Sets active asset and renders inspector details. |
| `Enter` | Focused Tree Row | Select Container | Navigates view to that container and updates grid. |
| `Tab` / `Shift+Tab` | Global Window | Tab Traversal | Cycles through: Search -> Filter -> Update -> Add Lib -> Theme -> Sidebar -> Grid -> Inspector. |

---

## 2. Mouse & Pointer Interactions

| Target | Gesture | Result |
|---|---|---|
| **Asset Card** | Single Click | Select asset, display metadata in inspector, highlight card. |
| **Asset Card** | Double Click | Open containing folder or trigger default preview action. |
| **Asset Card Import Button** | Click | Queues asset import to Unity without changing inspector view. |
| **Breadcrumb Crumb** | Click | Navigates back to clicked ancestor container or root library. |
| **Tree Row Expander** | Click | Toggles expansion of nested hierarchy without navigating. |
| **Tree Row Name** | Click | Selects folder/library, updates breadcrumbs and asset grid. |
| **Panel Splitter** | Pointer Down + Drag | Smoothly resizes adjacent panels with persisted widths. |
| **Tag Chip** | Click `x` | Removes tag from asset or container with immediate persistence. |
| **Cascade Toggle** | Click | Toggles folder cascade flag for bulk tag application. |
| **Theme Selector** | Change | Instantly switches CSS custom properties across DOM. |
