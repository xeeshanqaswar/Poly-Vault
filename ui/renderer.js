'use strict';

/* global assetVault */

const state = {
  serverUrl: null,
  libsMeta: [],          // [{id,name,path,addedAt,missing}]
  libraries: [],         // full scans from /api/library (tree + assets)
  tagData: {},           // { absPath: string[] }
  metaData: {},          // { absPath: description }
  jobsByAsset: new Map(),// assetId -> latest job
  activeLibId: null,
  activeNode: null,      // { libId, rel } folder filter (= null for whole library / all)
  expanded: new Set(),   // `${libId}::${rel}` container keys
  activeTags: new Set(),
  selectedAssetId: null,
  detail: null,          // { kind:'asset'|'container'|'library', assetId?, libId?, rel? } | null
  search: '',
  online: false,
  unityUp: false,
  theme: null,
  centerMode: 'grid',    // 'grid' | 'graph'
  inspectorTab: 'info',  // 'info' | 'files' | 'graph'
  agentData: { agents: [], exports: [], mcp: null },
};

const $ = (sel) => document.querySelector(sel);

function el(tag, className, text, title) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  if (title) node.title = title;
  return node;
}

// Inline lucide.dev icons (stroke/fill via currentColor so themes just work).
const ICONS = {
  chevron: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  chevronsUp: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m17 11-5-5-5 5"/><path d="m17 18-5-5-5 5"/></svg>',
  folder: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  folderOpen: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>',
  folderPlus: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 10v6"/><path d="M9 13h6"/><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>',
  folders: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 17V7a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z"/><path d="M6 21h14a2 2 0 0 0 2-2v-5"/></svg>',
  cube: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.34-4.34"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  sparkles: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z"/><path d="M20 2v4"/><path d="M22 4h-4"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  tag: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/></svg>',
  plug: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/></svg>',
  package: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  packagePlus: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 16h6"/><path d="M19 13v6"/><path d="M21 10V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l2-1.14"/><path d="m7.5 4.27 9 5.15"/><path d="M3.29 7 12 12l8.71-5"/><path d="M12 22V12"/></svg>',
  image: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
  music: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  fileQuestion: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><circle cx="12" cy="17" r=".5" fill="currentColor"/><path d="M10 13a2 2 0 0 1 3.8-1c0 1-1.8 1.5-1.8 2.5"/></svg>',
  fileText: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/><line x1="10" x2="8" y1="9" y2="9"/></svg>',
  externalLink: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>',
  clock: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  alertTriangle: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" x2="12" y1="9" y2="13"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>',
  checkCircle: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  xCircle: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" x2="9" y1="9" y2="15"/><line x1="9" x2="15" y1="9" y2="15"/></svg>',
  panelRight: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/></svg>',
};

function iconSpan(name, cls) {
  const s = document.createElement('span');
  s.className = `icon ${cls || ''}`;
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || '';
  return s;
}

function iconBtn(cls, icon, label) {
  const b = el('button', cls);
  b.appendChild(iconSpan(icon, 'btn-icon'));
  if (label) b.appendChild(el('span', 'btn-label', label));
  return b;
}

let lastDataSig = null;

function fmtBytes(bytes) {
  if (bytes == null) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
}

function fmtDate(iso) {
  if (!iso) return '\u2014';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '\u2014';
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function getAssetSemanticIcon(asset) {
  if (!asset) return 'cube';
  const kinds = asset.kinds || [];
  const cat = (asset.category || asset.relPath || '').toLowerCase();
  if (kinds.includes('mesh') || cat.includes('3d') || cat.includes('mesh') || cat.includes('model') || cat.includes('prop')) return 'cube';
  if (kinds.includes('texture') || cat.includes('2d') || cat.includes('texture') || cat.includes('sprite')) return 'image';
  if (kinds.includes('audio') || cat.includes('audio') || cat.includes('sound') || cat.includes('music')) return 'music';
  if (kinds.includes('package') || cat.includes('package') || cat.includes('unitypackage')) return 'package';
  return 'cube';
}

function getAssetFormatLabel(asset) {
  if (!asset) return '';
  const files = asset.importables || [];
  if (files.length > 0) {
    const f = files[0];
    const p = typeof f === 'string' ? f : (f && (f.rel || f.path || f.name)) || '';
    const ext = p ? p.split('.').pop().toUpperCase() : '';
    if (ext && ext.length <= 4) return ext;
  }
  if (asset.kinds && asset.kinds.length > 0) return asset.kinds[0].toUpperCase();
  return '';
}

function createFallbackThumbnail(asset) {
  const box = el('div', 'no-image');
  const icon = iconSpan(getAssetSemanticIcon(asset), 'fallback-icon');
  box.appendChild(icon);
  const fmt = getAssetFormatLabel(asset);
  if (fmt) {
    box.appendChild(el('span', 'fallback-format', fmt));
  }
  return box;
}

const nodeKey = (libId, rel) => `${libId}::${rel}`;

function expandAllLibraries() {
  for (const lib of state.libraries) {
    state.expanded.add(`lib::${lib.id}`);
    const expandAll = (nodes) => {
      for (const node of nodes || []) {
        if (node.type === 'container') {
          state.expanded.add(nodeKey(lib.id, node.rel));
          expandAll(node.children);
        }
      }
    };
    expandAll(lib.tree);
  }
}

// ---------- theme ----------

// Exactly three themes: Default (brand warm dark), Dark (true near-black),
// Light (true light). The stored choice sticks; otherwise Default.
const THEMES = ['default', 'dark', 'light'];

function applyTheme(theme, persist) {
  if (!THEMES.includes(theme)) theme = 'default';
  state.theme = theme;
  document.documentElement.dataset.theme = theme;
  const sel = $('#theme-select');
  if (sel) sel.value = theme;
  if (persist) {
    try { localStorage.setItem('av.theme', theme); } catch (_) { /* private mode */ }
  }
}

function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('av.theme'); } catch (_) { /* private mode */ }
  applyTheme(saved || 'default', false);
}

// ---------- resizable panels & inspector toggle ----------

function toggleInspector(forceOpen) {
  const detail = $('#detail');
  const split = $('#split-right');
  const btn = $('#btn-toggle-inspector');
  if (!detail || !split) return;
  const isCollapsed = detail.classList.contains('collapsed');
  const shouldOpen = forceOpen !== undefined ? forceOpen : isCollapsed;

  if (shouldOpen) {
    detail.classList.remove('collapsed');
    split.classList.remove('collapsed');
    if (btn) btn.classList.add('active');
    try { localStorage.setItem('av.layout.detailCollapsed', 'false'); } catch (_) {}
  } else {
    detail.classList.add('collapsed');
    split.classList.add('collapsed');
    if (btn) btn.classList.remove('active');
    try { localStorage.setItem('av.layout.detailCollapsed', 'true'); } catch (_) {}
  }
}

function restoreLayout() {
  try {
    const sw = parseInt(localStorage.getItem('av.layout.sidebar'), 10);
    if (sw && sw >= 200) $('#sidebar').style.width = `${sw}px`;
    const dw = parseInt(localStorage.getItem('av.layout.detail'), 10);
    if (dw && dw >= 260) $('#detail').style.width = `${dw}px`;
    const detailCollapsed = localStorage.getItem('av.layout.detailCollapsed') === 'true';
    if (detailCollapsed) toggleInspector(false);
    else {
      const btn = $('#btn-toggle-inspector');
      if (btn) btn.classList.add('active');
    }
  } catch (_) { /* ignore */ }
}

function makeResizer(handle, target, { invert = false, min = 200, max = 620, saveKey }) {
  let dragging = false;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    document.body.classList.add('resizing');
    handle.classList.add('active');
    const startX = e.clientX;
    const startW = target.getBoundingClientRect().width;
    const onMove = (ev) => {
      if (!dragging) return;
      const dx = invert ? startX - ev.clientX : ev.clientX - startX;
      const w = Math.max(min, Math.min(max, startW + dx));
      target.style.width = `${w}px`;
    };
    const onUp = () => {
      dragging = false;
      document.body.classList.remove('resizing');
      handle.classList.remove('active');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try { localStorage.setItem(saveKey, target.style.width); } catch (_) { /* ignore */ }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
}

// ---------- boot ----------

async function init() {
  initTheme();
  restoreLayout();
  try {
    const info = await assetVault.getServerInfo();
    state.serverUrl = `http://${info.host}:${info.port}`;
  } catch (_) {
    setServerState(false);
    return;
  }
  state.libsMeta = (await assetVault.getState()).libraries || [];
  bindUi();
  schedule();
}

function setServerState(online) {
  state.online = online;
  $('#server-dot').className = `dot ${online ? 'online' : 'offline'}`;
  $('#server-state').textContent = online ? 'Bridge' : 'Bridge off';
  const serverWrap = $('.server-status');
  if (serverWrap) serverWrap.title = `Local Unity bridge server: ${online ? 'online' : 'offline'}`;
  const b = $('#btn-update');
  if (b) b.disabled = !online;
  renderUnityState();
}

// "Connected to a Unity project" = a Unity Editor plugin is actively polling
// the bridge (import-jobs every few seconds). True when a poll came in within
// ~15 s.
const UNITY_TIMEOUT_MS = 15000;

function renderUnityState() {
  const dot = $('#unity-dot');
  const label = $('#unity-state');
  if (!dot || !label) return;
  const connected = state.online && state.unityUp;
  dot.className = connected ? 'dot unity' : 'dot offline';
  label.textContent = connected ? 'Unity' : 'Unity off';
  const unityWrap = $('.unity-status');
  if (unityWrap) unityWrap.title = `Unity Editor project connection: ${connected ? 'connected' : 'not connected'}`;
}

async function pollUnityStatus() {
  if (!state.serverUrl) return;
  try {
    const res = await fetch(`${state.serverUrl}/api/status`);
    const json = await res.json();
    const seen = json.unitySeenAt || 0;
    const up = seen > 0 && Date.now() - seen < UNITY_TIMEOUT_MS;
    if (up !== state.unityUp) {
      state.unityUp = up;
      renderUnityState();
    }
  } catch (_) { /* bridge offline; status indicators unchanged */ }
}

// ---------- coding agents (MCP) ----------

function timeAgo(value) {
  const t = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(t)) return '';
  const secs = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (secs < 5) return 'just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

async function pollAgents() {
  if (!state.serverUrl) return;
  try {
    const res = await fetch(`${state.serverUrl}/api/agents`);
    const json = await res.json();
    if (!json.ok) return;
    state.agentData = json;
    renderAgentsBadge();
    const pop = $('#agents-popover');
    if (pop && !pop.classList.contains('hidden')) renderAgentsPopover();
  } catch (_) { /* bridge offline; panel keeps its last contents */ }
}

function renderAgentsBadge() {
  const connected = (state.agentData.agents || []).filter((a) => a.connected).length;
  const count = $('#agents-count');
  if (count) count.textContent = connected ? String(connected) : '';
  const btn = $('#btn-agents');
  if (btn) btn.classList.toggle('has-agents', connected > 0);
}

function renderAgentsPopover() {
  const pop = $('#agents-popover');
  if (!pop || pop.classList.contains('hidden')) return;
  pop.innerHTML = '';

  const agents = state.agentData.agents || [];
  const exports = state.agentData.exports || [];
  const mcp = state.agentData.mcp || {};
  const section = (title) => pop.appendChild(el('div', 'pop-section-title', title));

  section('Coding agents');
  if (!agents.length) {
    const empty = el('div', 'popover-empty');
    empty.appendChild(el('div', null, 'No agent connected yet. Point an MCP client at:'));
    empty.appendChild(el('div', 'mcp-hint', mcp.url || 'http://127.0.0.1:7100/mcp'));
    empty.appendChild(el('div', 'mcp-hint', `claude mcp add --transport http poly-vault ${mcp.url || 'http://127.0.0.1:7100/mcp'}`));
    pop.appendChild(empty);
  } else {
    for (const agent of agents) {
      const row = el('div', 'pop-row agent-row');
      row.appendChild(el('span', 'agent-dot' + (agent.connected ? ' on' : '')));
      const main = el('div', 'agent-main');
      const line = el('div', 'agent-name-line');
      line.appendChild(el('span', 'agent-name', agent.name || 'Unknown agent'));
      if (agent.version) line.appendChild(el('span', 'agent-ver', `v${agent.version}`));
      main.appendChild(line);
      const calls = `${agent.calls} call${agent.calls === 1 ? '' : 's'}`;
      const stateText = agent.connected ? 'connected' : `idle ${timeAgo(agent.lastSeenAt)}`;
      main.appendChild(el('div', 'agent-meta', `${calls} \u00b7 ${stateText}`));
      row.appendChild(main);
      pop.appendChild(row);
    }
  }

  section('Recent exports');
  if (!exports.length) {
    pop.appendChild(el('div', 'popover-empty', 'No agent exports yet \u2014 ask an agent to export an asset.'));
  } else {
    for (const exp of exports) {
      const row = el('div', 'pop-row export-row');
      const main = el('div', 'agent-main');
      const line = el('div', 'agent-name-line');
      line.appendChild(el('span', 'export-name', exp.assetName || 'asset'));
      line.appendChild(el('span', 'export-badge' + (exp.status === 'done' ? ' ok' : ''), exp.status || 'done'));
      main.appendChild(line);
      main.appendChild(el('div', 'export-dest', exp.destination || ''));
      const files = exp.copied || 0;
      const skipped = exp.skipped ? `, ${exp.skipped} skipped` : '';
      const who = exp.agent && exp.agent.name ? ` \u00b7 ${exp.agent.name}` : '';
      main.appendChild(el('div', 'export-meta', `${files} file${files === 1 ? '' : 's'}${skipped} \u00b7 ${timeAgo(exp.createdAt)}${who}`));
      row.appendChild(main);
      pop.appendChild(row);
    }
  }
}

function initAgentsPopover() {
  const btn = $('#btn-agents');
  const pop = $('#agents-popover');
  if (!btn || !pop) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = pop.classList.contains('hidden');
    pop.classList.toggle('hidden', !willOpen);
    if (willOpen) {
      const tagPop = $('#tag-popover');
      if (tagPop) tagPop.classList.add('hidden');
      renderAgentsPopover();
    }
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (e.target !== btn && !pop.contains(e.target)) pop.classList.add('hidden');
  });
}

async function schedule() {
  await refreshLibrary();
  await pollJobs();
  await pollUnityStatus();
  await pollAgents();
  renderUnityState();
  renderAgentsBadge();
  setInterval(pollJobs, 5000);
  setInterval(refreshLibrary, 20000);
  setInterval(pollUnityStatus, 5000);
  setInterval(pollAgents, 5000);
}

async function loadPeripherals() {
  const tagsRes = await fetch(`${state.serverUrl}/api/tags`);
  const tagsJson = await tagsRes.json();
  const tagData = tagsJson.ok ? tagsJson.tags || {} : {};
  const metaRes = await fetch(`${state.serverUrl}/api/meta`);
  const metaJson = await metaRes.json();
  const rawMeta = metaJson.ok ? metaJson.meta || {} : {};
  const metaMap = {};
  for (const k of Object.keys(rawMeta)) {
    const v = rawMeta[k];
    metaMap[k] = typeof v === 'string' ? v : (v && v.description) || '';
  }
  state.tagData = tagData;
  state.metaData = metaMap;
  await pollJobs();
}

async function refreshLibrary() {
  if (!state.serverUrl) return;
  try {
    const res = await fetch(`${state.serverUrl}/api/library`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || 'bad response');
    state.libraries = json.libraries || [];
    await loadPeripherals();

    // scannedAt / serverTime change on every polling round; ignore them.
    const cleanLibraries = state.libraries.map((l) => ({ ...l, scannedAt: undefined }));
    const sig = JSON.stringify([cleanLibraries, state.tagData, state.metaData]);
    const unchanged = sig === lastDataSig;
    lastDataSig = sig;

    if (state.expanded.size === 0) expandAllLibraries();

    setServerState(true);

    // Nothing about the library/tags/descriptions changed, so keep the DOM
    // untouched instead of rebuilding (prevents the constant visible refresh).
    if (unchanged) return;

    ensureSelection();
    renderAll();
  } catch (err) {
    setServerState(false);
  }
}

async function pollJobs() {
  if (!state.serverUrl) return;
  try {
    const res = await fetch(`${state.serverUrl}/api/import-jobs`);
    const json = await res.json();
    if (!json.ok) return;
    const map = new Map();
    for (const job of json.jobs || []) map.set(job.assetId, job);

    let changed = map.size !== state.jobsByAsset.size;
    if (!changed) {
      for (const [id, job] of map) {
        const prev = state.jobsByAsset.get(id);
        if (!prev || prev.status !== job.status || prev.updatedAt !== job.updatedAt) { changed = true; break; }
      }
    }
    if (!changed) return;

    state.jobsByAsset = map;
    renderGrid();
    renderDetail();
  } catch (_) {
    /* bridge offline; status indicators unchanged */
  }
  await pollUnityStatus();
}

function ensureSelection() {
  if (!state.selectedAssetId) return;
  if (!findAssetById(state.selectedAssetId)) {
    const all = allAssets();
    state.selectedAssetId = all.length ? all[0].id : null;
  }
}

function allAssets() {
  const out = [];
  for (const lib of state.libraries) {
    for (const a of lib.assets || []) out.push({ ...a, _libId: lib.id, _lib: lib.name });
  }
  return out;
}

function findAssetById(id) {
  for (const lib of state.libraries) {
    for (const a of lib.assets || []) {
      if (a.id === id) return { ...a, _libId: lib.id, _lib: lib.name };
    }
  }
  return null;
}

function findLibById(id) {
  return state.libraries.find((l) => l.id === id) || null;
}

function findTreeNode(node, rel) {
  if (!node) return null;
  if (node.rel === rel) return node;
  for (const c of (node.children || [])) {
    const hit = findTreeNode(c, rel);
    if (hit) return hit;
  }
  return null;
}

function containerByRel(lib, rel) {
  for (const t of lib.tree || []) {
    const hit = findTreeNode(t, rel);
    if (hit && hit.type === 'container') return hit;
  }
  return null;
}

function inSubtree(relPath, containerRel) {
  return relPath === containerRel || relPath.startsWith(containerRel + '/');
}

// assetsFiltered({ includeTags }) => array of asset-with-lib decorated objects
function assetsFiltered(includeTags) {
  const q = state.search.trim().toLowerCase();
  const base = [];

  for (const lib of state.libraries) {
    if (state.activeLibId && lib.id !== state.activeLibId) continue;
    for (const a of lib.assets || []) {
      const decorated = { ...a, _libId: lib.id, _lib: lib.name };

      if (state.activeNode && !inSubtree(a.relPath, state.activeNode.rel)) continue;

      if (includeTags && state.activeTags.size) {
        let ok = true;
        for (const t of state.activeTags) {
          if (!(a.tags || []).includes(t)) { ok = false; break; }
        }
        if (!ok) continue;
      }

      if (q) {
        const nameHit = a.name.toLowerCase().includes(q);
        const tagHit = (a.tags || []).some((t) => t.includes(q));
        const descHit = (state.metaData[a.folder] || '').toLowerCase().includes(q);
        const kindHit = (a.containedKinds || []).some((k) => k.toLowerCase().includes(q));
        const pipeHit = (a.renderPipelines || []).some((p) => p.toLowerCase().includes(q));
        const pkgDescHit = ((a.packageSummary && a.packageSummary.readmeExcerpt) || '').toLowerCase().includes(q);
        if (!nameHit && !tagHit && !descHit && !kindHit && !pipeHit && !pkgDescHit) continue;
      }

      base.push(decorated);
    }
  }
  base.sort((x, y) => x.name.localeCompare(y.name));
  return base;
}

// ---------- render ----------

function setCenterMode(mode) {
  state.centerMode = mode === 'graph' ? 'graph' : 'grid';
  document.querySelectorAll('#mode-grid, #mode-graph').forEach((btn) => {
    const active = btn.dataset.mode === state.centerMode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  renderMainPane();
}

function renderMainPane() {
  const gridWrap = $('#grid-wrap');
  const graphWrap = $('#graph-wrap');
  if (gridWrap) gridWrap.classList.toggle('hidden', state.centerMode === 'graph');
  if (graphWrap) graphWrap.classList.toggle('hidden', state.centerMode !== 'graph');
  if (state.centerMode === 'graph') renderGraphView();
  else renderGrid();
}

function refresh() {
  renderSidebar();
  renderViewHead();
  renderMainPane();
  renderDetail();
}

function renderAll() {
  window.__pvRenders = (window.__pvRenders || 0) + 1; // dev/diag metric
  renderSidebar();
  renderViewHead();
  renderMainPane();
  renderDetail();
}

function renderSidebar() {
  const list = $('#lib-list');
  list.innerHTML = '';
  const libs = state.libsMeta.length ? state.libsMeta : state.libraries.map((l) => ({ id: l.id, name: l.name, path: l.path }));
  $('#sidebar-empty').style.display = libs.length ? 'none' : 'block';

  for (const lib of libs) {
    const scan = state.libraries.find((l) => l.id === lib.id);
    const total = scan ? scan.totalAssets : 0;
    const isOpen = state.expanded.has(`lib::${lib.id}`);
    const item = el('div', 'lib' + (isOpen ? ' open' : ''));

    const head = el('div', 'lib-head');
    const chev = iconSpan('chevron');
    chev.classList.add('chevron');
    head.appendChild(chev);
    head.appendChild(el('span', 'name', lib.name));
    head.appendChild(el('span', 'count', `${total || ''}`));
    if (lib.missing) head.appendChild(el('span', 'missing', 'path missing'));
    const rem = el('button', 'remove', null, 'Remove library');
    rem.setAttribute('aria-label', `Remove library ${lib.name}`);
    rem.appendChild(iconSpan('x'));
    rem.addEventListener('click', async (e) => {
      e.stopPropagation();
      await assetVault.removeLibrary(lib.id);
      state.activeLibId = null;
      state.activeNode = null;
      state.detail = null;
      state.libsMeta = (await assetVault.getState()).libraries || [];
      await refreshLibrary();
    });
    head.appendChild(rem);
    head.addEventListener('click', () => {
      const k = `lib::${lib.id}`;
      const opening = !state.expanded.has(k);
      if (opening) {
        state.expanded.add(k);
        state.activeLibId = lib.id;
        state.activeNode = null;
        state.selectedAssetId = null;
        state.detail = { kind: 'library', libId: lib.id };
      } else {
        state.expanded.delete(k);
        if (state.activeLibId === lib.id) {
          state.activeLibId = null;
          state.activeNode = null;
          state.detail = null;
        }
      }
      refresh();
    });
    item.appendChild(head);

    const wrap = el('div', 'lib-cats');
    if (scan) {
      const rows = el('div', 'tree');
      for (const node of scan.tree || []) renderTreeRow(node, lib.id, rows, 0);
      wrap.appendChild(rows);
    } else {
      wrap.appendChild(el('div', 'empty-hint', lib.missing ? 'folder not found' : 'scanning\u2026'));
    }
    item.appendChild(wrap);
    list.appendChild(item);
  }
}

function renderTreeRow(node, libId, parent, depth) {
  const key = nodeKey(libId, node.rel);
  const expanded = node.type === 'container' && state.expanded.has(key);
  const selected = isNodeSelected(libId, node.rel) || (node.type === 'asset' && node.asset.id === state.selectedAssetId);
  const row = el('div', 'tree-row'
    + (node.type === 'asset' ? ' asset-row' : '')
    + (expanded ? ' open' : '')
    + (selected ? ' selected' : ''));
  row.style.paddingLeft = `calc(10px + ${depth} * 20px)`;
  row.tabIndex = 0;
  row.setAttribute('role', 'treeitem');
  row.setAttribute('aria-expanded', node.type === 'container' ? String(expanded) : null);
  row.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      row.click();
    }
  });

  if (node.type === 'container') {
    const caret = el('button', 'tree-caret', null, 'Expand / collapse');
    caret.setAttribute('aria-label', `Expand / collapse ${node.name}`);
    caret.appendChild(iconSpan('chevron', 'caret-chevron'));
    caret.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleContainer(key);
    });
    row.appendChild(caret);
    const fi = iconSpan(expanded ? 'folderOpen' : 'folder');
    fi.classList.add('tree-icon');
    row.appendChild(fi);
    row.appendChild(el('span', 'tree-name', node.name));
    row.appendChild(el('span', 'tree-count', String(node.count)));
    row.addEventListener('click', () => {
      state.activeLibId = libId;
      state.activeNode = { libId, rel: node.rel };
      state.selectedAssetId = null;
      state.detail = { kind: 'container', libId, rel: node.rel };
      refresh();
    });
  } else {
    const spacer = el('span', 'tree-caret spacer', '');
    spacer.setAttribute('aria-hidden', 'true');
    row.appendChild(spacer);
    const assetIcon = node.asset ? getAssetSemanticIcon(node.asset) : 'cube';
    const ci = iconSpan(assetIcon);
    ci.classList.add('tree-icon', 'asset-icon');
    row.appendChild(ci);
    row.appendChild(el('span', 'tree-name', node.name));
    row.addEventListener('click', () => {
      state.activeLibId = libId;
      state.activeNode = { libId, rel: node.rel };
      state.selectedAssetId = node.asset.id;
      state.detail = { kind: 'asset', libId, assetId: node.asset.id };
      refresh();
    });
  }
  parent.appendChild(row);

  if (node.type === 'container' && state.expanded.has(key)) {
    for (const child of node.children || []) renderTreeRow(child, libId, parent, depth + 1);
  }
}

function toggleContainer(key) {
  if (state.expanded.has(key)) state.expanded.delete(key);
  else state.expanded.add(key);
  renderSidebar();
}

function isNodeSelected(libId, rel) {
  if (!state.activeNode) return false;
  return state.activeNode.libId === libId && state.activeNode.rel === rel;
}

// ---------- view header ----------

function renderViewHead() {
  const bc = $('#breadcrumb');
  bc.innerHTML = '';
  const stats = el('span', 'stats', '');

  if (!state.activeLibId && !state.activeNode) {
    bc.appendChild(el('span', 'crumb current', 'All libraries'));
    stats.textContent = `${countVisible()} assets`;
  } else {
    const libId = state.activeNode ? state.activeNode.libId : state.activeLibId;
    const scan = findLibById(libId);
    const libName = scan ? scan.name : (state.libsMeta.find((m) => m.id === libId) || {}).name || 'Library';

    const libCrumb = el('span', 'crumb' + (state.activeNode ? '' : ' current'), libName);
    libCrumb.addEventListener('click', () => {
      state.activeLibId = libId;
      state.activeNode = null;
      state.selectedAssetId = null;
      state.detail = { kind: 'library', libId };
      refresh();
    });
    bc.appendChild(libCrumb);

    if (state.activeNode) {
      const parts = state.activeNode.rel.split('/').filter(Boolean);
      let acc = '';
      for (let i = 0; i < parts.length; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        const isLast = i === parts.length - 1;
        bc.appendChild(el('span', 'crumb-sep', '\u203A'));
        const seg = el('span', 'crumb' + (isLast ? ' current' : ''), parts[i]);
        if (!isLast) {
          seg.addEventListener('click', () => {
            state.activeNode = { libId, rel: acc };
            state.selectedAssetId = null;
            state.detail = { kind: 'container', libId, rel: acc };
            refresh();
          });
        }
        bc.appendChild(seg);
      }
    }
    stats.textContent = `${countVisible()} of ${scan ? scan.totalAssets : 0} assets`;
  }
  bc.appendChild(stats);

  renderTagFilter();
  renderFilterBadge();
  renderTagPopover();
}

function countVisible() {
  return assetsFiltered(true).length;
}

function allTagsInView() {
  const set = new Set();
  for (const a of assetsFiltered(false)) {
    for (const t of a.tags || []) set.add(t);
  }
  return Array.from(set).sort();
}

function toggleTag(t) {
  if (state.activeTags.has(t)) state.activeTags.delete(t);
  else state.activeTags.add(t);
  renderViewHead();
  renderGrid();
  renderDetail();
}

function renderTagFilter() {
  const bar = $('#tag-filter');
  bar.innerHTML = '';
  const tags = allTagsInView();
  if (!tags.length && state.activeTags.size === 0) return;

  bar.appendChild(el('span', 'label', 'Filter:'));
  const capped = tags.slice(0, 60);
  for (const t of capped) {
    const chip = el('span', 'tag-chip' + (state.activeTags.has(t) ? ' active' : ''), t);
    chip.addEventListener('click', () => toggleTag(t));
    bar.appendChild(chip);
  }
  if (state.activeTags.size) {
    const clear = el('span', 'tag-chip clear-all', `clear (${state.activeTags.size})`);
    clear.addEventListener('click', () => {
      state.activeTags.clear();
      renderViewHead();
      renderGrid();
      renderDetail();
    });
    bar.appendChild(clear);
  }
}

function renderFilterBadge() {
  const c = $('#filter-count');
  if (!c) return;
  c.textContent = state.activeTags.size ? String(state.activeTags.size) : '';
}

function renderTagPopover() {
  const pop = $('#tag-popover');
  if (!pop || pop.classList.contains('hidden')) return;
  pop.innerHTML = '';
  const tags = allTagsInView();
  if (!tags.length) {
    pop.appendChild(el('div', 'popover-empty', 'No tags yet \u2014 add tags from any item\u2019s details.'));
    return;
  }
  const visible = assetsFiltered(false);
  const tagCounts = new Map();
  for (const a of visible) {
    for (const t of a.tags || []) {
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }

  const sortedTags = tags.slice().sort((a, b) => {
    const diff = (tagCounts.get(b) || 0) - (tagCounts.get(a) || 0);
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  let filterQuery = '';
  const rowsContainer = el('div', 'pop-rows-wrap');

  const renderRows = () => {
    rowsContainer.innerHTML = '';
    const q = filterQuery.trim().toLowerCase();
    const matching = q ? sortedTags.filter((t) => t.toLowerCase().includes(q)) : sortedTags;
    if (!matching.length) {
      rowsContainer.appendChild(el('div', 'popover-empty', 'No matching tags.'));
      return;
    }
    for (const t of matching) {
      const count = tagCounts.get(t) || 0;
      const row = el('button', 'pop-row' + (state.activeTags.has(t) ? ' on' : ''), '');
      const check = el('span', 'pop-check', state.activeTags.has(t) ? '\u2713' : '');
      const name = el('span', 'pop-tag', t);
      const cnt = el('span', 'pop-count', String(count));
      row.append(check, name, cnt);
      row.addEventListener('click', () => {
        toggleTag(t);
        renderFilterBadge();
        renderTagPopover();
      });
      rowsContainer.appendChild(row);
    }
  };

  if (tags.length > 8) {
    const searchWrap = el('div', 'pop-search-wrap');
    const searchInput = el('input', 'pop-search');
    searchInput.type = 'text';
    searchInput.placeholder = 'Filter tags\u2026';
    searchInput.addEventListener('input', (e) => {
      filterQuery = e.target.value;
      renderRows();
    });
    searchInput.addEventListener('click', (e) => e.stopPropagation());
    searchWrap.appendChild(searchInput);
    pop.appendChild(searchWrap);
  }

  renderRows();
  pop.appendChild(rowsContainer);

  if (state.activeTags.size) {
    const clear = el('button', 'pop-row pop-clear', '');
    clear.textContent = `Clear filters (${state.activeTags.size})`;
    clear.addEventListener('click', () => {
      state.activeTags.clear();
      renderViewHead();
      renderGrid();
      renderDetail();
      renderFilterBadge();
      renderTagPopover();
    });
    pop.appendChild(clear);
  }
}
window.renderTagPopover = renderTagPopover;

function initTagPopover() {
  const btn = $('#btn-tag-filter');
  const pop = $('#tag-popover');
  if (!btn || !pop) return;
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = pop.classList.contains('hidden');
    pop.classList.toggle('hidden', !willOpen);
    if (willOpen) {
      const agentsPop = $('#agents-popover');
      if (agentsPop) agentsPop.classList.add('hidden');
      renderTagPopover();
    }
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (e.target !== btn && !pop.contains(e.target)) pop.classList.add('hidden');
  });
}

// ---------- grid ----------

function previewUrl(path) {
  return path ? `${state.serverUrl}/api/preview?path=${encodeURIComponent(path)}` : null;
}

function jobForAsset(asset) {
  return state.jobsByAsset.get(asset.id);
}

let currentGridToken = 0;

function renderGridEmptyState(container) {
  container.innerHTML = '';
  const wrap = el('div', 'empty-state-card');
  if (!state.libsMeta.length) {
    wrap.appendChild(iconSpan('package', 'empty-state-icon'));
    wrap.appendChild(el('div', 'empty-state-title', 'No libraries added'));
    wrap.appendChild(el('p', 'empty-state-desc', 'Add a folder containing 3D models, textures, or audio to start browsing.'));
    const btn = el('button', 'toolbar-btn primary', 'Add Library');
    btn.insertBefore(iconSpan('plus', 'btn-icon'), btn.firstChild);
    btn.addEventListener('click', () => $('#btn-add-library').click());
    wrap.appendChild(btn);
  } else if (state.search.trim() || state.activeTags.size > 0) {
    wrap.appendChild(iconSpan('search', 'empty-state-icon'));
    wrap.appendChild(el('div', 'empty-state-title', 'No matching assets'));
    const reason = state.search.trim() && state.activeTags.size > 0
      ? `No assets match "${state.search}" with the selected tag filters.`
      : state.search.trim()
        ? `No assets match "${state.search}".`
        : 'No assets match the selected tag filters.';
    wrap.appendChild(el('p', 'empty-state-desc', reason));
    const btn = el('button', 'toolbar-btn', 'Clear filters');
    btn.addEventListener('click', () => {
      state.search = '';
      $('#search').value = '';
      const clearBtn = $('#search-clear');
      if (clearBtn) clearBtn.classList.add('hidden');
      state.activeTags.clear();
      renderAll();
    });
    wrap.appendChild(btn);
  } else {
    wrap.appendChild(iconSpan('folder', 'empty-state-icon'));
    wrap.appendChild(el('div', 'empty-state-title', 'This folder is empty'));
    wrap.appendChild(el('p', 'empty-state-desc', 'No supported assets were found in this folder or category.'));
  }
  container.appendChild(wrap);
}

function createCard(a, i) {
  const card = el('div', 'card' + (a.id === state.selectedAssetId ? ' selected' : ''));
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-label', a.name);
  card.dataset.assetId = a.id;
  card.style.animationDelay = `${Math.min((i % 12) * 16, 180)}ms`;
  const thumb = el('div', 'thumb');
  const url = previewUrl(a.preview && a.preview.path);
  if (url) {
    const img = el('img');
    img.src = url;
    img.loading = 'lazy';
    img.draggable = false;
    img.addEventListener('load', () => img.classList.add('loaded'));
    if (img.complete) img.classList.add('loaded');
    img.addEventListener('error', () => {
      img.replaceWith(createFallbackThumbnail(a));
    });
    thumb.appendChild(img);
  } else {
    thumb.appendChild(createFallbackThumbnail(a));
  }

  const badges = el('div', 'badges');
  const job = jobForAsset(a);
  if (job) {
    if (job.status === 'done') badges.appendChild(el('span', 'badge job-done', 'imported'));
    else if (job.status === 'failed') badges.appendChild(el('span', 'badge job-failed', 'failed'));
    else badges.appendChild(el('span', `badge job-${job.status}`, job.status === 'processing' ? 'importing' : 'queued'));
  } else if (a.importable) {
    badges.appendChild(el('span', 'badge importable', 'importable'));
  } else if (a.kinds && a.kinds.length) {
    badges.appendChild(el('span', 'badge', a.kinds.join(' \u00B7 ')));
  }
  thumb.appendChild(badges);
  card.appendChild(thumb);

  const body = el('div', 'card-body');
  body.appendChild(el('div', 'card-name', a.name));
  body.appendChild(el('div', 'card-meta', `${a.category || a.relPath} \u00B7 ${fmtBytes(a.sizeBytes)}`));
  if (a.tags && a.tags.length) {
    const tags = el('div', 'card-tags');
    for (const t of a.tags.slice(0, 3)) tags.appendChild(el('span', 'card-tag', t));
    if (a.tags.length > 3) tags.appendChild(el('span', 'card-tag', `+${a.tags.length - 3}`));
    body.appendChild(tags);
  }
  card.appendChild(body);

  card.addEventListener('click', () => {
    state.selectedAssetId = a.id;
    state.detail = { kind: 'asset', libId: a._libId, assetId: a.id };
    document.querySelectorAll('.card.selected').forEach((c) => c.classList.remove('selected'));
    card.classList.add('selected');
    renderDetail();
  });

  card.addEventListener('dblclick', () => {
    toggleInspector(true);
    if (a.folder) {
      assetVault.openInExplorer(a.folder);
    }
  });

  return card;
}

function renderGrid() {
  const grid = $('#grid');
  const assets = assetsFiltered(true);
  grid.innerHTML = '';
  const empty = $('#empty-state');
  if (!assets.length) {
    empty.classList.add('visible');
    renderGridEmptyState(empty);
    return;
  }
  empty.classList.remove('visible');
  empty.innerHTML = '';

  const token = ++currentGridToken;
  const CHUNK_SIZE = 60;
  const firstBatch = assets.slice(0, CHUNK_SIZE);
  for (let i = 0; i < firstBatch.length; i++) {
    grid.appendChild(createCard(firstBatch[i], i));
  }

  if (assets.length > CHUNK_SIZE) {
    let cursor = CHUNK_SIZE;
    function renderNextChunk() {
      if (token !== currentGridToken) return;
      const end = Math.min(cursor + CHUNK_SIZE, assets.length);
      const frag = document.createDocumentFragment();
      for (let i = cursor; i < end; i++) {
        frag.appendChild(createCard(assets[i], i));
      }
      grid.appendChild(frag);
      cursor = end;
      if (cursor < assets.length) {
        requestAnimationFrame(renderNextChunk);
      }
    }
    requestAnimationFrame(renderNextChunk);
  }
}

function currentGraphRootId() {
  const target = detailTarget();
  if (target) {
    if (target.kind === 'asset') return `asset:${target.asset.id}`;
    if (target.kind === 'container') return `dir:${target.scan.id}:${target.node.rel}`;
    if (target.kind === 'library') return `lib:${target.scan.id}`;
  }
  if (state.activeNode) return `dir:${state.activeNode.libId}:${state.activeNode.rel}`;
  if (state.activeLibId) return `lib:${state.activeLibId}`;
  return state.libraries.length ? `lib:${state.libraries[0].id}` : null;
}

function handleGraphNodeClick(node) {
  if (!node || !node.id) return;
  if (node.type === 'asset' && node.assetId) {
    state.selectedAssetId = node.assetId;
    state.detail = { kind: 'asset', assetId: node.assetId };
    refresh();
    return;
  }
  if (node.type === 'container' && node.libId && node.rel) {
    state.activeLibId = node.libId;
    state.activeNode = { libId: node.libId, rel: node.rel };
    state.selectedAssetId = null;
    state.detail = { kind: 'container', libId: node.libId, rel: node.rel };
    refresh();
    return;
  }
  if (node.type === 'library' && node.libId) {
    state.activeLibId = node.libId;
    state.activeNode = null;
    state.selectedAssetId = null;
    state.detail = { kind: 'library', libId: node.libId };
    refresh();
    return;
  }
  if (node.type === 'tag' && node.name) {
    state.activeTags.clear();
    state.activeTags.add(node.name);
    setCenterMode('grid');
    refresh();
  }
}

function buildRadialGraphSvg(traversal, { width = 620, height = 380, maxRing = 12 } = {}) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'graph-svg');

  const rootId = traversal.root;
  const nodes = traversal.nodes || [];
  const rootNode = nodes.find((n) => n.id === rootId) || nodes[0];
  if (!rootNode) return svg;

  const others = nodes.filter((n) => n.id !== rootNode.id).slice(0, maxRing);
  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.min(width * 0.36, 220);
  const ry = Math.min(height * 0.36, 140);

  const pos = new Map();
  pos.set(rootNode.id, { x: cx, y: cy });
  others.forEach((n, idx) => {
    const angle = (idx / Math.max(1, others.length)) * Math.PI * 2 - Math.PI / 2;
    pos.set(n.id, { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
  });

  const colorOf = (type) => {
    if (type === 'asset') return '#E8793B';
    if (type === 'tag') return '#38BDF8';
    if (type === 'kind') return '#60A5FA';
    if (type === 'pipeline') return '#FBBF24';
    if (type === 'category' || type === 'container') return '#A78BFA';
    return '#38B26D';
  };

  for (const e of traversal.edges || []) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) continue;
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', a.x.toFixed(1));
    line.setAttribute('y1', a.y.toFixed(1));
    line.setAttribute('x2', b.x.toFixed(1));
    line.setAttribute('y2', b.y.toFixed(1));
    line.setAttribute('stroke', e.type === 'RELATED_TO' ? '#38B26D' : '#E8793B');
    line.setAttribute('stroke-opacity', e.type === 'RELATED_TO' ? '0.65' : '0.45');
    line.setAttribute('stroke-width', e.type === 'RELATED_TO' ? '2' : '1.4');
    svg.appendChild(line);
  }

  const drawNode = (n, isRoot) => {
    const p = pos.get(n.id);
    if (!p) return;
    const g = document.createElementNS(ns, 'g');
    g.setAttribute('class', 'graph-node');

    const label = String(n.name || n.id).slice(0, isRoot ? 20 : 15);
    const bw = Math.max(88, label.length * 7.2 + 22);
    const bh = isRoot ? 38 : 28;
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', (p.x - bw / 2).toFixed(1));
    rect.setAttribute('y', (p.y - bh / 2).toFixed(1));
    rect.setAttribute('width', bw.toFixed(1));
    rect.setAttribute('height', String(bh));
    rect.setAttribute('rx', '8');
    rect.setAttribute('fill', isRoot ? '#29313D' : '#202630');
    rect.setAttribute('stroke', colorOf(n.type));
    rect.setAttribute('stroke-width', isRoot ? '2.2' : '1.3');

    const txt = document.createElementNS(ns, 'text');
    txt.setAttribute('x', p.x.toFixed(1));
    txt.setAttribute('y', (p.y + (isRoot ? -2 : 4)).toFixed(1));
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('fill', '#F0F2F5');
    txt.setAttribute('font-size', isRoot ? '12' : '11');
    txt.setAttribute('font-weight', isRoot ? '600' : '500');
    txt.textContent = label;
    g.append(rect, txt);

    if (isRoot) {
      const sub = document.createElementNS(ns, 'text');
      sub.setAttribute('x', p.x.toFixed(1));
      sub.setAttribute('y', (p.y + 12).toFixed(1));
      sub.setAttribute('text-anchor', 'middle');
      sub.setAttribute('fill', '#A6B2C0');
      sub.setAttribute('font-size', '9.5');
      sub.textContent = String(n.type || '');
      g.appendChild(sub);
    }

    g.addEventListener('click', () => handleGraphNodeClick(n));
    svg.appendChild(g);
  };

  others.forEach((n) => drawNode(n, false));
  drawNode(rootNode, true);
  return svg;
}

async function renderGraphView() {
  const host = $('#graph-canvas');
  if (!host) return;
  host.innerHTML = '';

  const rootId = currentGraphRootId();
  if (!rootId || !state.serverUrl) {
    host.appendChild(el('div', 'empty-state-card', 'Add a library or select an asset to explore the Knowledge Graph.'));
    return;
  }

  const bar = el('div', 'graph-toolbar');
  bar.appendChild(el('span', 'graph-toolbar-label', `Neighborhood of ${rootId}`));
  const rebuildBtn = el('button', 'toolbar-btn', 'Rebuild Graph');
  rebuildBtn.addEventListener('click', async () => {
    rebuildBtn.disabled = true;
    await fetch(`${state.serverUrl}/api/ai/rebuild`, { method: 'POST' });
    renderGraphView();
  });
  bar.appendChild(rebuildBtn);
  host.appendChild(bar);

  const svgHost = el('div', 'graph-svg-host', 'Loading graph\u2026');
  host.appendChild(svgHost);

  try {
    const res = await fetch(`${state.serverUrl}/api/ai/traverse?id=${encodeURIComponent(rootId)}&depth=2&limit=18`);
    const json = await res.json();
    svgHost.innerHTML = '';
    if (!json.ok) {
      svgHost.textContent = json.error || 'Node not indexed yet.';
      return;
    }
    svgHost.appendChild(buildRadialGraphSvg(json, { width: 680, height: 420, maxRing: 14 }));
  } catch (_) {
    svgHost.textContent = 'Bridge unavailable.';
  }
}

// ---------- detail ----------

function detailTarget() {
  if (state.detail && state.detail.kind === 'asset') {
    const a = findAssetById(state.detail.assetId);
    if (a) return { kind: 'asset', asset: a, label: 'Asset' };
  }
  if (state.detail && state.detail.kind === 'container') {
    const scan = findLibById(state.detail.libId);
    const node = scan && containerByRel(scan, state.detail.rel);
    if (scan && node) return { kind: 'container', node, scan, label: 'Folder' };
  }
  if (state.detail && state.detail.kind === 'library') {
    const scan = findLibById(state.detail.libId);
    if (scan) {
      const meta = state.libsMeta.find((m) => m.id === scan.id);
      return { kind: 'library', scan, addedAt: meta && meta.addedAt, label: 'Library' };
    }
  }
  const a = findAssetById(state.selectedAssetId);
  if (a) return { kind: 'asset', asset: a, label: 'Asset' };
  return null;
}

function renderDetail() {
  const nobody = $('#detail-nobody');
  const content = $('#detail-content');
  const tabs = $('#inspector-tabs');
  const target = detailTarget();

  if (!target) {
    nobody.style.display = 'block';
    content.classList.add('hidden');
    if (tabs) tabs.classList.add('hidden');
    $('#detail-title').textContent = 'Details';
    return;
  }
  nobody.style.display = 'none';
  content.classList.remove('hidden');
  if (tabs) {
    tabs.classList.remove('hidden');
    tabs.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.itab === state.inspectorTab);
    });
  }
  $('#detail-title').textContent = target.label;
  content.dataset.view = target.kind;
  content.innerHTML = '';

  if (state.inspectorTab === 'files') {
    renderInspectorFilesTab(content, target);
    return;
  }
  if (state.inspectorTab === 'graph') {
    renderInspectorGraphTab(content, target);
    return;
  }

  if (target.kind === 'asset') renderAssetDetail(content, target.asset);
  else if (target.kind === 'container') renderContainerDetail(content, target);
  else renderLibraryDetail(content, target);
}

async function renderInspectorFilesTab(content, target) {
  if (target.kind !== 'asset') {
    content.appendChild(el('div', 'empty-hint', 'Select an asset to inspect its files and package contents.'));
    return;
  }
  const asset = target.asset;
  content.appendChild(el('h2', '', asset.name));
  content.appendChild(el('div', 'sub', 'Safe file inspection via Poly Vault (supports folders and .unitypackage contents)'));

  const listWrap = el('div', 'inspector-files-list', 'Loading files\u2026');
  const previewWrap = el('div');
  content.append(listWrap, previewWrap);

  try {
    const res = await fetch(`${state.serverUrl}/api/ai/files?id=${encodeURIComponent(asset.id)}`);
    const json = await res.json();
    listWrap.innerHTML = '';
    if (!json.ok || !(json.files || []).length) {
      listWrap.textContent = 'No files found.';
      return;
    }
    for (const f of json.files.slice(0, 200)) {
      const row = el('div', 'inspector-file-row' + (f.readable ? ' readable' : ''));
      row.appendChild(el('span', 'inspector-file-rel', f.rel));
      row.appendChild(el('span', 'kind-pill', f.readable ? 'READ' : (f.kind || 'file')));
      if (f.readable) {
        row.addEventListener('click', async () => {
          previewWrap.innerHTML = '';
          const pre = el('pre', 'inspector-file-code', 'Loading\u2026');
          previewWrap.appendChild(pre);
          const r = await fetch(`${state.serverUrl}/api/ai/read?id=${encodeURIComponent(asset.id)}&file=${encodeURIComponent(f.rel)}`);
          const fj = await r.json();
          pre.textContent = fj.ok ? fj.content : (fj.error || 'Could not read file');
        });
      }
      listWrap.appendChild(row);
    }
  } catch (_) {
    listWrap.textContent = 'Failed to load file listing.';
  }
}

async function renderInspectorGraphTab(content, target) {
  const nodeId = target.kind === 'asset'
    ? `asset:${target.asset.id}`
    : target.kind === 'container'
      ? `dir:${target.scan.id}:${target.node.rel}`
      : `lib:${target.scan.id}`;
  const title = target.kind === 'asset' ? target.asset.name : target.kind === 'container' ? target.node.name : target.scan.name;
  content.appendChild(el('h2', '', title));

  const copyBtn = el('button', 'toolbar-btn', `Copy MCP ID (${nodeId})`);
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(nodeId);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => { copyBtn.textContent = `Copy MCP ID (${nodeId})`; }, 1500);
    } catch (_) {}
  });
  content.appendChild(copyBtn);

  const svgBox = el('div', 'graph-svg-host inspector-graph-box', 'Loading neighborhood graph\u2026');
  content.appendChild(svgBox);

  const relatedHost = el('div', 'related-list');
  content.appendChild(relatedHost);

  try {
    const travRes = await fetch(`${state.serverUrl}/api/ai/traverse?id=${encodeURIComponent(nodeId)}&depth=1&limit=10`);
    const trav = await travRes.json();
    svgBox.innerHTML = '';
    if (trav.ok) {
      svgBox.appendChild(buildRadialGraphSvg(trav, { width: 320, height: 210, maxRing: 8 }));
    } else {
      svgBox.textContent = trav.error || 'Not indexed yet';
    }

    if (target.kind === 'asset') {
      const relRes = await fetch(`${state.serverUrl}/api/ai/related?id=${encodeURIComponent(nodeId)}&limit=6`);
      const relJson = await relRes.json();
      if (relJson.ok && (relJson.related || []).length) {
        relatedHost.appendChild(el('div', 'detail-section-title', 'Related assets'));
        for (const r of relJson.related) {
          const pill = el('button', 'related-pill', r.name);
          pill.addEventListener('click', () => {
            state.selectedAssetId = r.assetId;
            state.detail = { kind: 'asset', assetId: r.assetId };
            refresh();
          });
          relatedHost.appendChild(pill);
        }
      }
    }
  } catch (_) {
    svgBox.textContent = 'Knowledge graph unavailable.';
  }
}

function buildMetaGrid(rows) {
  const grid = el('div', 'meta-grid');
  for (const [label, value] of rows) {
    const r = el('div', 'meta-row');
    r.appendChild(el('span', 'meta-label', label));
    r.appendChild(el('span', 'meta-value', value || '\u2014'));
    grid.appendChild(r);
  }
  return grid;
}

function buildKindPills(kindCounts) {
  const wrap = el('div', 'kind-pills');
  for (const k of Object.keys(kindCounts || {}).sort()) {
    wrap.appendChild(el('span', 'kind-pill', `${k}${kindCounts[k] > 1 ? ` \u00D7${kindCounts[k]}` : ''}`));
  }
  return wrap;
}

function collectAssetPaths(node, out = []) {
  if (node.type === 'asset') out.push(node.path);
  else for (const c of (node.children || [])) collectAssetPaths(c, out);
  return out;
}

// Every tag currently in the app — useful for the suggestion dropdown.
function globalTagSet() {
  const set = new Set();
  for (const lib of state.libraries) for (const t of lib.tags || []) set.add(t);
  for (const k in state.tagData) for (const t of state.tagData[k] || []) set.add(t);
  return Array.from(set).sort();
}

// Adds/removes tags on any number of absolute paths in one request (used by
// the tag editor so a folder/library assignment cascades to its assets).
async function applyTagsBulk(paths, add, remove) {
  if (!paths.length) return false;
  try {
    const res = await fetch(`${state.serverUrl}/api/tags/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths, add: add || [], remove: remove || [] }),
    });
    const json = await res.json();
    if (!json.ok) return false;
    const tagsRes = await fetch(`${state.serverUrl}/api/tags`);
    const tagsJson = await tagsRes.json();
    if (tagsJson.ok) state.tagData = tagsJson.tags || {};
    return true;
  } catch (_) {
    return false;
  }
}

function buildTagEditor(target) {
  const wrap = el('div', 'detail-tags');
  const chipsWrap = el('div', 'tag-chips');
  const insideWrap = el('div', 'tag-inside');
  const actionsWrap = el('div', 'tag-actions');
  const row = el('div', 'tag-add-row');
  const input = el('input');
  input.type = 'text';
  input.placeholder = 'add a tag\u2026';
  const box = el('div', 'tag-suggest');
  let cascade = target.canCascade; // folders/libraries cascade to descendants by default

  const cur = () => state.tagData[target.path] || [];

  const apply = async ({ add, remove }) => {
    const paths = cascade ? [target.path, ...target.assetPaths] : [target.path];
    const ok = await applyTagsBulk(paths, add, remove);
    renderChips();
    renderSuggest();
    refresh();
    return ok;
  };

  // Tags used by the items inside a folder/library. They belong to the
  // descendants, so they are shown (and filterable) but not editable here.
  const renderInside = () => {
    insideWrap.innerHTML = '';
    const own = new Set(cur());
    const inside = Array.from(new Set(target.insideTags || [])).filter((t) => !own.has(t));
    if (!inside.length) return;
    const shown = inside.slice(0, 12);
    insideWrap.appendChild(el('span', 'tag-inside-label', `inside (${inside.length})`));
    for (const t of shown) {
      const chip = el('span', `detail-tag inside${state.activeTags.has(t) ? ' active' : ''}`, t);
      chip.title = `Filter by "${t}"`;
      chip.addEventListener('click', () => toggleTag(t));
      insideWrap.appendChild(chip);
    }
    if (inside.length > shown.length) {
      insideWrap.appendChild(el('span', 'tag-inside-more', `+${inside.length - shown.length} more`));
    }
  };

  const renderChips = () => {
    chipsWrap.innerHTML = '';
    for (const t of cur()) {
      const chip = el('span', 'detail-tag' + (state.activeTags.has(t) ? ' active' : ''), t);
      chip.addEventListener('click', () => toggleTag(t));
      const rm = el('button', '', null, `remove tag "${t}"`);
      rm.setAttribute('aria-label', `Remove tag "${t}"`);
      rm.appendChild(iconSpan('x'));
      rm.addEventListener('click', (e) => {
        e.stopPropagation();
        apply({ remove: [t] });
      });
      chip.appendChild(rm);
      chipsWrap.appendChild(chip);
    }
    renderInside();
  };

  const renderActions = () => {
    actionsWrap.innerHTML = '';
    if (target.canCascade && target.assetPaths.length) {
      const tgl = el('button', 'cascade-toggle' + (cascade ? ' on' : ''),
        `Cascade to ${target.assetPaths.length} items inside`);
      tgl.title = cascade
        ? 'Tagging applies to this item and everything inside it'
        : 'Tagging applies only to this item';
      tgl.addEventListener('click', () => {
        cascade = !cascade;
        renderActions();
      });
      actionsWrap.appendChild(tgl);
    }
  };

  const renderSuggest = () => {
    box.innerHTML = '';
    const q = input.value.trim().toLowerCase();
    if (!q) return;
    const own = new Set(cur());
    const matches = globalTagSet().filter((t) => t.includes(q) && !own.has(t)).slice(0, 8);
    if (!matches.length) return;
    for (const m of matches) {
      const item = el('button', 'tag-suggest-item', m);
      item.addEventListener('click', () => {
        doAdd(m);
      });
      box.appendChild(item);
    }
  };

  const doAdd = (v) => {
    const name = String(v).trim().toLowerCase();
    if (!name) return;
    if (!cur().includes(name)) apply({ add: [name] });
    input.value = '';
    renderSuggest();
  };

  input.addEventListener('input', renderSuggest);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doAdd(input.value);
    }
  });
  const add = el('button', '', null, 'Add tag');
  add.setAttribute('aria-label', 'Add tag');
  add.appendChild(iconSpan('plus', 'btn-icon'));
  add.addEventListener('click', () => {
    add.blur();
    doAdd(input.value);
  });
  row.appendChild(input);
  row.appendChild(add);

  wrap.appendChild(chipsWrap);
  wrap.appendChild(insideWrap);
  wrap.appendChild(actionsWrap);
  wrap.appendChild(row);
  wrap.appendChild(box);
  renderChips();
  renderActions();
  return wrap;
}

function buildDescriptionEditor(targetPath) {
  const wrap = el('div', 'desc-editor');
  const head = el('div', 'desc-head');
  head.appendChild(el('div', 'detail-section-title', 'Description'));

  const actions = el('div', 'desc-actions');
  const editBtn = iconBtn('desc-btn', 'pencil', 'Edit');
  const doneBtn = iconBtn('desc-btn primary', 'check', 'Save');
  actions.appendChild(editBtn);
  actions.appendChild(doneBtn);
  head.appendChild(actions);
  wrap.appendChild(head);

  const view = el('div', 'desc-view');
  const ta = el('textarea', 'desc-input');
  ta.placeholder = 'Add a description\u2026';
  const status = el('div', 'desc-status', '');

  const text = () => state.metaData[targetPath] || '';
  // An empty description opens straight into edit mode so filling it in is
  // the obvious first step (enrichment happens in the main process).
  let editing = !text();

  const applyMode = () => {
    if (editing) {
      view.classList.add('hidden');
      ta.classList.remove('hidden');
      doneBtn.classList.remove('hidden');
      editBtn.classList.add('hidden');
      ta.focus();
    } else {
      ta.classList.add('hidden');
      doneBtn.classList.add('hidden');
      editBtn.classList.remove('hidden');
      const t = text();
      if (t) view.textContent = t;
      else view.innerHTML = '<span class="desc-placeholder">No description yet\u2026</span>';
      view.classList.remove('hidden');
    }
  };

  const setStatus = (msg, ok) => {
    status.textContent = msg || '';
    status.classList.toggle('ok', !!ok);
    status.classList.toggle('bad', ok === false);
  };

  const save = async () => {
    const current = text();
    const next = ta.value.trim();
    if (next === current) {
      editing = false;
      applyMode();
      setStatus('');
      return;
    }
    setStatus('saving\u2026');
    const ok = await putMeta(targetPath, next);
    editing = false;
    applyMode();
    setStatus(ok ? 'saved' : 'error saving', ok);
  };

  editBtn.addEventListener('click', () => {
    editBtn.blur();
    ta.value = text();
    editing = true;
    applyMode();
  });
  doneBtn.addEventListener('click', () => {
    doneBtn.blur();
    save();
  });
  ta.addEventListener('blur', () => { if (editing) save(); });
  ta.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      ta.blur();
    }
  });

  wrap.appendChild(view);
  wrap.appendChild(ta);
  wrap.appendChild(status);
  applyMode();
  return wrap;
}

function pathFooter(p) {
  const f = el('div', 'path-footer');
  const open = iconBtn('open-path-btn', 'folderOpen', 'Open folder');
  open.title = `Open "${p}" in your file explorer`;
  open.addEventListener('click', async (e) => {
    e.preventDefault();
    open.disabled = true;
    try {
      const res = await assetVault.openInExplorer(p);
      if (!res || !res.ok) open.title = (res && res.error) || 'Could not open folder';
    } finally {
      setTimeout(() => { open.disabled = false; }, 800);
    }
  });
  f.appendChild(open);
  return f;
}

function renderAssetDetail(content, asset) {
  const box = el('div', 'preview');
  const url = previewUrl(asset.preview && asset.preview.path);
  if (url) {
    const img = el('img');
    img.src = url;
    img.draggable = false;
    img.addEventListener('error', () => {
      box.innerHTML = '';
      box.appendChild(createFallbackThumbnail(asset));
    });
    box.appendChild(img);
  } else {
    box.appendChild(createFallbackThumbnail(asset));
  }
  content.appendChild(box);

  content.appendChild(el('h2', '', asset.name));
  content.appendChild(el('div', 'sub', `${asset.category || asset.relPath} \u00B7 ${asset.fileCount} files \u00B7 ${fmtBytes(asset.sizeBytes)}`));

  content.appendChild(buildMetaGrid([
    ['Created', fmtDate(asset.created)],
    ['Modified', fmtDate(asset.updated)],
    ['Files', String(asset.fileCount || 0)],
    ['Size', fmtBytes(asset.sizeBytes)],
    ['Importable', asset.importable ? 'yes' : 'no'],
  ]));

  if (asset.kinds && asset.kinds.length) {
    content.appendChild(el('div', 'detail-section-title', 'Detected types'));
    const pills = el('div', 'kind-pills');
    for (const k of asset.kinds) pills.appendChild(el('span', 'kind-pill', k));
    content.appendChild(pills);
  }

  if ((asset.containedKinds && asset.containedKinds.length) || (asset.renderPipelines && asset.renderPipelines.length)) {
    content.appendChild(el('div', 'detail-section-title', 'Package contents'));
    const pills = el('div', 'kind-pills');
    for (const p of asset.renderPipelines || []) pills.appendChild(el('span', 'kind-pill', p));
    const counts = asset.containedKindCounts || {};
    for (const k of asset.containedKinds || []) {
      const c = counts[k];
      pills.appendChild(el('span', 'kind-pill', c ? `${k} \u00D7${c}` : k));
    }
    content.appendChild(pills);
  }

  const job = jobForAsset(asset);
  const btn = el('button', 'import-btn', 'Import to Unity', 'Send this asset to the Unity Editor');
  if (!asset.importable) {
    btn.disabled = true;
    btn.title = 'Nothing importable found in this asset folder';
    btn.textContent = 'Nothing importable';
  }
  if (job) {
    if (job.status === 'done') {
      btn.classList.add('done');
      btn.textContent = 'Re-import to Unity';
      btn.title = 'Re-send this asset to the Unity Editor';
      btn.disabled = !asset.importable;
    } else if (job.status === 'failed') {
      btn.classList.add('failed');
      btn.textContent = 'Retry import to Unity';
      btn.title = 'Retry sending this asset to the Unity Editor';
      btn.disabled = !asset.importable;
    } else if (job.status === 'processing') {
      btn.classList.add('queued');
      btn.textContent = 'Importing in Unity...';
      btn.disabled = true;
    } else {
      btn.classList.add('queued');
      btn.textContent = 'Queued - waiting for Unity';
      btn.disabled = true;
    }
  }
  btn.addEventListener('click', () => sendImportJob(asset));
  content.appendChild(btn);

  if (job && (job.status === 'pending' || job.status === 'processing')) {
    const cancelBtn = el('button', 'job-cancel-btn', 'Cancel import request', 'Cancel this in-flight import request');
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      cancelBtn.textContent = 'Cancelling...';
      await cancelImportJob(job.id);
    });
    content.appendChild(cancelBtn);
  }

  if (job && job.status !== 'pending') {
    const js = el('div', `job-state ${job.status === 'done' ? 'done' : job.status === 'failed' ? 'failed' : 'queued'}`);
    js.textContent = job.status === 'done'
      ? `Imported ${new Date(job.updatedAt).toLocaleTimeString()}`
      : job.status === 'failed'
        ? `Failed: ${job.note || 'unknown reason'}`
        : `Importing since ${new Date(job.updatedAt).toLocaleTimeString()}`;
    content.appendChild(js);
  }

  const pkgs = (asset.importables || []).filter((f) => (f.kind || '').toLowerCase() === 'unitypackage');
  if (pkgs.length) {
    content.appendChild(el('div', 'detail-section-title', 'Import files'));
    const list = el('ul', 'file-list');
    for (const f of pkgs) list.appendChild(el('li', 'importable-file', f.name));
    content.appendChild(list);
  }

  content.appendChild(el('div', 'detail-section-title', 'Tags'));
  content.appendChild(buildTagEditor({
    path: asset.folder,
    name: asset.name,
    assetPaths: [],
    canCascade: false,
  }));

  content.appendChild(buildDescriptionEditor(asset.folder));

  content.appendChild(pathFooter(asset.folder));
}

function renderContainerDetail(content, { node, scan }) {
  const head = el('div', 'detail-head');
  const glyph = el('div', 'folder-glyph');
  glyph.appendChild(iconSpan('folder', 'glyph-icon'));
  head.appendChild(glyph);
  const tb = el('div', 'detail-title-block');
  tb.appendChild(el('h2', '', node.name));
  tb.appendChild(el('div', 'sub', node.rel));
  head.appendChild(tb);
  content.appendChild(head);

  content.appendChild(buildMetaGrid([
    ['Created', fmtDate(node.created)],
    ['Modified', fmtDate(node.updated)],
    ['Assets', String(node.assetCount || 0)],
    ['Files', String(node.fileCount || 0)],
    ['Size', fmtBytes(node.sizeBytes)],
  ]));

  if (node.kindCounts && Object.keys(node.kindCounts).length) {
    content.appendChild(el('div', 'detail-section-title', 'Detected asset types'));
    content.appendChild(buildKindPills(node.kindCounts));
  }

  content.appendChild(el('div', 'detail-section-title', 'Tags'));
  content.appendChild(buildTagEditor({
    path: node.path,
    name: node.name,
    assetPaths: collectAssetPaths(node),
    canCascade: true,
    insideTags: node.tags,
  }));

  content.appendChild(buildDescriptionEditor(node.path));

  content.appendChild(pathFooter(node.path));
}

function renderLibraryDetail(content, { scan, addedAt }) {
  const head = el('div', 'detail-head');
  const glyph = el('div', 'folder-glyph');
  glyph.appendChild(iconSpan('package', 'glyph-icon'));
  head.appendChild(glyph);
  const tb = el('div', 'detail-title-block');
  tb.appendChild(el('h2', '', scan.name));
  tb.appendChild(el('div', 'sub', scan.path));
  head.appendChild(tb);
  content.appendChild(head);

  content.appendChild(buildMetaGrid([
    ['Added', fmtDate(addedAt)],
    ['Last scan', fmtDate(scan.scannedAt)],
    ['Assets', String(scan.assetCount || 0)],
    ['Files', String(scan.fileCount || 0)],
    ['Size', fmtBytes(scan.sizeBytes)],
  ]));

  if (scan.kindCounts && Object.keys(scan.kindCounts).length) {
    content.appendChild(el('div', 'detail-section-title', 'Detected asset types'));
    content.appendChild(buildKindPills(scan.kindCounts));
  }

  content.appendChild(el('div', 'detail-section-title', 'Tags'));
  content.appendChild(buildTagEditor({
    path: scan.path,
    name: scan.name,
    assetPaths: (scan.assets || []).map((a) => a.folder),
    canCascade: true,
    insideTags: scan.tags,
  }));

  content.appendChild(buildDescriptionEditor(scan.path));

  content.appendChild(pathFooter(scan.path));
}

async function putMeta(targetPath, description) {
  try {
    const res = await fetch(`${state.serverUrl}/api/meta`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: targetPath, description }),
    });
    const json = await res.json();
    if (!json.ok) return false;
    state.metaData[json.path] = json.description || '';
    return true;
  } catch (_) {
    return false;
  }
}

async function sendImportJob(asset) {
  if (!state.serverUrl) return;
  const payload = {
    assetId: asset.id,
    assetName: asset.name,
    category: asset.category,
    libraryName: asset.libraryName || asset._lib || 'Default',
    assetFolder: asset.folder,
    tags: asset.tags || [],
    importables: asset.importables,
  };
  const res = await fetch(`${state.serverUrl}/api/import-job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const json = await res.json();
  if (json.ok) {
    state.jobsByAsset.set(asset.id, json.job);
    renderDetail();
    renderGrid();
  }
}

async function cancelImportJob(jobId) {
  if (!state.serverUrl || !jobId) return;
  try {
    await fetch(`${state.serverUrl}/api/unity/import-jobs/${jobId}/failed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'cancelled by user in Poly Vault' }),
    });
    await pollJobs();
  } catch (_) {}
}

// ---------- update (rescan + enrich) ----------

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchEnrichStatus() {
  try {
    const res = await fetch(`${state.serverUrl}/api/enrichment`);
    const json = await res.json();
    return json.ok ? json.status : null;
  } catch (_) {
    return null;
  }
}

// "Update" is scoped to the current selection: an asset updates just that
// asset, a folder updates its subtree, a library updates its whole library,
// and otherwise everything is scanned. New/missing descriptions are fetched
// from the Unity Asset Store in the main process and tags are derived on top.
async function runUpdate() {
  if (!state.serverUrl) return;
  const btn = $('#btn-update');
  const statusEl = $('#update-status');
  if (!btn || btn.disabled || !statusEl) return;
  btn.disabled = true;
  btn.classList.add('loading');
  statusEl.classList.remove('hidden');
  const setStatus = (msg) => { statusEl.textContent = msg || ''; };
  const clearStatus = () => {
    btn.disabled = false;
    btn.classList.remove('loading');
    statusEl.classList.add('hidden');
    statusEl.textContent = '';
  };

  let scope = { type: 'all' };
  if (state.detail && state.detail.kind === 'asset') {
    const a = findAssetById(state.detail.assetId);
    if (a) scope = { type: 'asset', libId: a._libId, rel: a.relPath };
  } else if (state.activeNode) {
    scope = { type: 'container', libId: state.activeNode.libId, rel: state.activeNode.rel };
  } else if (state.activeLibId !== null) {
    scope = { type: 'library', libId: state.activeLibId };
  }

  setStatus('Scanning\u2026');
  try {
    const res = await fetch(`${state.serverUrl}/api/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope }),
    });
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || 'update failed');
    if (json.libraries) state.libraries = json.libraries;
    await loadPeripherals();
    expandAllLibraries();
    renderAll();

    // Watch the main-process enrichment queue until it drains.
    const started = Date.now();
    let status = json.status;
    while (true) {
      if (!status || status.state !== 'fetching') break;
      const finished = status.done + status.active;
      const total = finished + status.pending;
      setStatus(total ? `Fetching descriptions\u2026 ${finished}/${total}` : 'Fetching descriptions\u2026');
      if (Date.now() - started > 600000) break; // give up waiting after 10 minutes
      await sleep(900);
      status = await fetchEnrichStatus();
    }
  } catch (err) {
    btn.disabled = false;
    btn.classList.remove('loading');
    statusEl.classList.remove('hidden');
    setStatus(`Update failed: ${(err && err.message) || 'unknown error'}`);
    await refreshLibrary();
    setTimeout(clearStatus, 6000);
    return;
  }
  clearStatus();
  await refreshLibrary();
}

// ---------- bindings ----------

function bindUi() {
  const withIcon = (id, name) => {
    const b = document.getElementById(id);
    if (b && typeof b.insertBefore === 'function') b.insertBefore(iconSpan(name, 'btn-icon'), b.firstChild);
  };
  withIcon('btn-tag-filter', 'tag');
  withIcon('btn-agents', 'plug');
  withIcon('btn-update', 'refresh');
  withIcon('btn-add-library', 'plus');
  withIcon('btn-collapse-all', 'chevronsUp');
  const sw = document.querySelector('.search-input-wrap') || document.querySelector('.search-wrap');
  if (sw && typeof sw.insertBefore === 'function') sw.insertBefore(iconSpan('search', 'search-glyph'), sw.firstChild);
  $('#btn-add-library').addEventListener('click', async () => {
    state.libsMeta = (await assetVault.addLibrary()).libraries || [];
    await refreshLibrary();
  });
  $('#btn-update').addEventListener('click', runUpdate);
  $('#btn-collapse-all').addEventListener('click', () => {
    state.expanded.clear();
    if (state.activeLibId !== null) {
      state.activeLibId = null;
      state.activeNode = null;
      state.selectedAssetId = null;
      state.detail = null;
    }
    refresh();
  });
  const searchInput = $('#search');
  const searchClear = $('#search-clear');
  if (searchClear) {
    searchClear.appendChild(iconSpan('x', 'clear-icon'));
    searchClear.addEventListener('click', () => {
      state.search = '';
      searchInput.value = '';
      searchClear.classList.add('hidden');
      searchInput.focus();
      renderGrid();
      renderViewHead();
    });
  }

  let searchTimer = 0;
  searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    if (searchClear) {
      if (state.search.length > 0) searchClear.classList.remove('hidden');
      else searchClear.classList.add('hidden');
    }
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      renderGrid();
      renderViewHead();
    }, 120);
  });
  $('#theme-select').addEventListener('change', (e) => {
    applyTheme(e.target.value, true);
  });

  const btnToggleInspector = $('#btn-toggle-inspector');
  if (btnToggleInspector) {
    btnToggleInspector.appendChild(iconSpan('panelRight', 'toggle-icon'));
    btnToggleInspector.addEventListener('click', () => toggleInspector());
  }

  const btnCollapseDetail = $('#btn-collapse-detail');
  if (btnCollapseDetail) {
    btnCollapseDetail.appendChild(iconSpan('x', 'collapse-icon'));
    btnCollapseDetail.addEventListener('click', () => toggleInspector(false));
  }

  const btnSidebarAddLib = $('#btn-sidebar-add-lib');
  if (btnSidebarAddLib) {
    btnSidebarAddLib.insertBefore(iconSpan('plus', 'btn-icon'), btnSidebarAddLib.firstChild);
    btnSidebarAddLib.addEventListener('click', () => $('#btn-add-library').click());
  }

  document.querySelectorAll('#mode-grid, #mode-graph').forEach((btn) => {
    btn.addEventListener('click', () => setCenterMode(btn.dataset.mode));
  });
  document.querySelectorAll('#inspector-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.inspectorTab = btn.dataset.itab || 'info';
      renderDetail();
    });
  });

  const grid = $('#grid');
  grid.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    if (!active || !active.classList.contains('card')) return;
    const cards = Array.from(grid.querySelectorAll('.card'));
    const idx = cards.indexOf(active);
    if (idx === -1) return;

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      active.click();
      return;
    }

    let nextIdx = -1;
    if (e.key === 'ArrowRight') {
      nextIdx = idx + 1;
    } else if (e.key === 'ArrowLeft') {
      nextIdx = idx - 1;
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      let cols = 1;
      if (cards.length > 1) {
        const top0 = cards[0].offsetTop;
        while (cols < cards.length && cards[cols].offsetTop === top0) cols++;
      }
      nextIdx = e.key === 'ArrowDown' ? idx + cols : idx - cols;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = cards.length - 1;
    }

    if (nextIdx >= 0 && nextIdx < cards.length) {
      e.preventDefault();
      cards[nextIdx].focus();
      cards[nextIdx].click();
    }
  });

  window.addEventListener('keydown', (e) => {
    const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement && document.activeElement.tagName) || (document.activeElement && document.activeElement.isContentEditable);

    if ((e.key === '/' && !isInput) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
      return;
    }

    if (e.key === 'Escape') {
      const pop = $('#tag-popover');
      if (pop && !pop.classList.contains('hidden')) {
        pop.classList.add('hidden');
        return;
      }
      const agentsPop = $('#agents-popover');
      if (agentsPop && !agentsPop.classList.contains('hidden')) {
        agentsPop.classList.add('hidden');
        return;
      }
      if (document.activeElement === searchInput) {
        if (state.search) {
          state.search = '';
          searchInput.value = '';
          if (searchClear) searchClear.classList.add('hidden');
          renderGrid();
          renderViewHead();
        } else {
          searchInput.blur();
        }
      }
    }
  });

  initTagPopover();
  initAgentsPopover();
  makeResizer($('#split-left'), $('#sidebar'), { min: 200, max: 520, saveKey: 'av.layout.sidebar' });
  makeResizer($('#split-right'), $('#detail'), { invert: true, min: 260, max: 620, saveKey: 'av.layout.detail' });
}

init().catch((err) => {
  setServerState(false);
  console.error('init failed', err);
});