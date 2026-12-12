# Poly Vault — Reusable Component Inventory

**Milestone:** UI-0 / UI-1  
**Target:** Vanilla DOM Component System with CSS Custom Properties

---

## 1. Component Registry & Selectors

| Component | DOM Tag & Classes | Preserved Selectors / Contracts | States Supported |
|---|---|---|---|
| **Primary Action Button** | `button.pv-btn.primary` | `#btn-add-library`, `.toolbar-btn.primary` | Default, Hover, Active, Focus-visible, Disabled, Loading |
| **Secondary Button** | `button.pv-btn.secondary` | `#btn-update`, `#btn-tag-filter`, `.toolbar-btn` | Default, Hover, Active, Focus-visible, Disabled, Loading |
| **Ghost / Icon Button** | `button.pv-btn.ghost` | `#btn-collapse-all`, `.collapse-all`, `.close-btn` | Default, Hover, Active, Focus-visible, Disabled |
| **Destructive Button** | `button.pv-btn.danger` | `.lib-remove`, `.danger-btn` | Default, Hover, Active, Focus-visible, Disabled |
| **Search Input** | `.search-wrap > input#search` | `#search`, `.search-wrap`, `.search-glyph` | Default, Hover, Focused, Filled (clear `x` visible), Disabled |
| **Tag Popover** | `.filter-wrap > #tag-popover` | `#tag-popover`, `.popover`, `.pop-row`, `#filter-count` | Closed (hidden), Open, Keyboard navigated |
| **Theme Dropdown** | `select#theme-select` | `#theme-select`, `[data-theme='default|dark|light']` | Default, Hover, Focused |
| **Status Indicator** | `.status-pill` | `#server-dot`, `#server-state`, `#unity-dot`, `#unity-state` | Online/Connected, Connecting/Waiting, Offline/Error |
| **Sidebar Tree Row** | `.tree-row` | `.tree-row`, `.tree-name`, `.lib`, `.tree-expander` | Default, Hover, Selected, Expanded, Collapsed, Focused |
| **Splitter Bar** | `.splitter` | `.splitter`, `#split-left`, `#split-right` | Default, Hover, Active (dragging) |
| **Breadcrumb Bar** | `#breadcrumb` | `#breadcrumb`, `.crumb`, `.crumb-sep` | Default, Hover, Active, Truncated |
| **Asset Card** | `.card` | `.card`, `.card-name`, `.card-thumb`, `.card-badge` | Default, Hover, Selected, Focused, Queued, Imported, Failed |
| **Kind Pill** | `.kind-pill` | `.kind-pill`, `.kind-pills` | Default, Hover |
| **Import Button** | `button.import-btn` | `.import-btn`, `.done`, `.failed`, `.queued` | Default (Import), Queued, In-Flight, Done (Re-import), Failed (Retry) |
| **Cascade Toggle** | `.cascade-toggle` | `.cascade-toggle`, `#detail-content .cascade-toggle` | Active (checked), Inactive (unchecked), Disabled |
| **Tag Chip** | `.detail-tag` | `.detail-tag`, `#detail-content .detail-tags .detail-tag` | Default, Hover (shows remove `x`), Focused |
| **Tag Input** | `.tag-add-row input` | `#detail-content .tag-add-row input` | Default, Focus, Added |
| **Description Editor**| `.desc-editor` | `.desc-editor`, `.desc-editor textarea`, `.desc-editor button`| Viewing, Editing, Dirty, Saving, Saved |
| **Empty State** | `.empty-state` | `#empty-state`, `#sidebar-empty`, `#detail-nobody` | Illustrated icon, title, description, primary CTA |

---

## 2. Accessibility & Focus Requirements
- All interactive controls have visible focus rings (`outline: 2px solid var(--pv-accent); outline-offset: 2px`).
- Color contrast meets WCAG 2.2 AA (minimum 4.5:1 for body and control text).
- `tabindex="0"` applied to asset cards and tree rows for sequential keyboard traversal.
- `aria-label` applied to all icon-only buttons (`#btn-collapse-all`, close buttons, clear search).
