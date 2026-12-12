# Poly Vault — Design System Specification
**Milestone:** UI-0 / UI-1  
**Aesthetic:** Dark Graphite & Slate with Warm Amber-Orange Accent (Desktop Productivity Tool)

---

## 1. Design Philosophy

Poly Vault is an offline-first desktop tool for 3D and 2D game asset management. It is designed to be:
- **Professional & Calm:** Neutral surfaces that allow asset previews to be the visual hero.
- **Efficient & Dense:** Information-rich without clutter; optimized for browsing thousands of assets.
- **Predictable & Desktop-First:** Strict desktop conventions, visible focus states, standard keyboard navigation, and zero frivolous animations.
- **Zero Heavy Glows:** No purple gradients, neon glowing borders, or translucent blur overlays that degrade rendering performance and visual clarity.

---

## 2. Color Palette & Semantic Tokens

### 2.1 Dark Theme (Graphite / Slate) — Default & Dark Mode

```css
:root, :root[data-theme='dark'] {
  /* Surfaces */
  --pv-canvas: #11151A;          /* App shell background behind panels */
  --pv-sidebar: #171C22;         /* Left navigation sidebar */
  --pv-workspace: #1B2027;       /* Main asset grid workspace */
  --pv-surface-card: #20262F;    /* Asset cards, popovers, inspector blocks */
  --pv-surface-hover: #2B333E;   /* Interactive hover state */
  --pv-surface-active: #323C49;  /* Pressed / selected state */
  --pv-surface-sunken: #14181E;  /* Inputs, code blocks, sunken areas */

  /* Borders & Dividers */
  --pv-border-subtle: #29313C;   /* Structural grid & card borders */
  --pv-border-strong: #3D4856;   /* Splitters, active inputs, focused items */
  --pv-divider: #222933;         /* Internal section dividers */

  /* Text & Content */
  --pv-text-primary: #F0F2F4;    /* Primary headers, asset titles, active labels */
  --pv-text-secondary: #ADB7C2;  /* Metadata, subtitles, tree items */
  --pv-text-muted: #728090;      /* Placeholders, hints, disabled labels */
  --pv-text-inverse: #11151A;    /* Text on bright accent buttons */

  /* Brand & Accents */
  --pv-accent: #E8793B;          /* Warm amber-orange primary brand accent */
  --pv-accent-hover: #F28C52;    /* Button & action hover */
  --pv-accent-active: #D9692A;   /* Pressed accent button */
  --pv-accent-soft: rgba(232, 121, 59, 0.14); /* Selection tints, pill backdrops */
  --pv-accent-border: rgba(232, 121, 59, 0.35);

  /* Status Colors (Restrained) */
  --pv-status-success: #38B26D;  /* Unity connected, import completed */
  --pv-status-success-soft: rgba(56, 178, 109, 0.12);
  --pv-status-warning: #E5A124;  /* Waiting for Unity, queued */
  --pv-status-warning-soft: rgba(229, 161, 36, 0.12);
  --pv-status-danger: #E05252;   /* Errors, unregister library, import failed */
  --pv-status-danger-soft: rgba(224, 82, 82, 0.12);

  /* Legacy Bridge Compatibility */
  --accent: var(--pv-accent);
  --bg: var(--pv-canvas);
  --text: var(--pv-text-primary);
  --border: var(--pv-border-subtle);
  --scheme: dark;
}
```

### 2.2 Light Theme (Clean Studio Light)

```css
:root[data-theme='light'] {
  /* Surfaces */
  --pv-canvas: #F0F2F5;
  --pv-sidebar: #E8ECF0;
  --pv-workspace: #FFFFFF;
  --pv-surface-card: #FFFFFF;
  --pv-surface-hover: #F1F4F7;
  --pv-surface-active: #E4E8EE;
  --pv-surface-sunken: #F4F6F8;

  /* Borders & Dividers */
  --pv-border-subtle: #D8DFE6;
  --pv-border-strong: #BCC7D3;
  --pv-divider: #E2E7ED;

  /* Text & Content */
  --pv-text-primary: #1C242C;
  --pv-text-secondary: #536270;
  --pv-text-muted: #8090A0;
  --pv-text-inverse: #FFFFFF;

  /* Brand & Accents */
  --pv-accent: #D96525;          /* Slightly deeper amber-orange for light contrast */
  --pv-accent-hover: #E37435;
  --pv-accent-active: #C45517;
  --pv-accent-soft: rgba(217, 101, 37, 0.10);
  --pv-accent-border: rgba(217, 101, 37, 0.30);

  /* Status Colors */
  --pv-status-success: #268F55;
  --pv-status-success-soft: rgba(38, 143, 85, 0.12);
  --pv-status-warning: #BF7B15;
  --pv-status-warning-soft: rgba(191, 123, 21, 0.12);
  --pv-status-danger: #C83B3B;
  --pv-status-danger-soft: rgba(200, 59, 59, 0.12);

  /* Legacy Bridge Compatibility */
  --accent: var(--pv-accent);
  --bg: var(--pv-canvas);
  --text: var(--pv-text-primary);
  --border: var(--pv-border-subtle);
  --scheme: light;
}
```

---

## 3. Typography Scale

Poly Vault uses the locally bundled `Inter` typeface. Line heights and weights are strictly regimented:

| Token | Font Size | Line Height | Weight | Usage |
|---|---|---|---|---|
| `--font-page-title` | 20px | 26px | 600 (Semibold) | Main view title, library root title |
| `--font-section-title` | 14px | 20px | 600 (Semibold) | Sidebar header, inspector sections, popover titles |
| `--font-card-title` | 13px | 18px | 500 (Medium) | Asset card name (2-line clamp) |
| `--font-body` | 13px | 18px | 400 (Regular) | Primary text, descriptions, tree row labels |
| `--font-control` | 13px | 18px | 500 (Medium) | Buttons, input values, dropdown items |
| `--font-metadata` | 12px | 16px | 400 (Regular) | Card dimensions, file sizes, inspector key/value |
| `--font-micro` | 11px | 14px | 500 (Medium) | Kind pills, status indicators, badges |

---

## 4. Spacing Scale

Based on an exact 4-pixel grid system:
- `4px`: Micro gap (icon to text, tight badges)
- `8px`: Standard compact gap (button internal padding, input padding, chip margin)
- `12px`: Medium spacing (between toolbar buttons, card metadata padding)
- `16px`: Standard layout padding (inspector container, tree indent step, card grid gap)
- `20px`: Relaxed padding (dialog interiors, inspector header padding)
- `24px`: Section spacing (between inspector blocks, empty state margins)
- `32px`: Major structural separation

---

## 5. Geometry & Sizing Tokens

- **Toolbar Height:** 52px
- **Sidebar Width:** 260px (default, user-resizable from 200px to 480px)
- **Inspector Width:** 320px (default, user-resizable from 260px to 520px)
- **Primary Buttons:** Height 34px, padding 0 14px, radius 6px
- **Compact Buttons:** Height 28px, padding 0 10px, radius 5px
- **Inputs & Search:** Height 34px, padding 0 10px, radius 6px
- **Asset Cards:**
  - Minimum width: 190px
  - Preferred width: 220px
  - Border radius: 8px
  - Preview aspect ratio: 4:3 (centered contain)
- **Splitters:** Visible border 1px, hit grab target 8px with `col-resize` cursor
- **Dialogs & Overlays:** Radius 10px, subtle shadow `0 12px 36px rgba(0,0,0,0.4)`

---

## 6. Icon Component System

All icons are standardized Lucide SVGs (stroke width: 1.8px, crisp 16x16px or 18x18px):
- Consistent baseline alignment using flexbox.
- Colored via `currentColor` so all icons inherit text and interactive states automatically.
- No blurry raster images or conflicting outline/filled icon weights.
