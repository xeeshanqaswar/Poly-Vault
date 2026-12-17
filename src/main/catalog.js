'use strict';

const path = require('path');
const { hashString } = require('./library');

// Turns scanned library trees into a pack catalog for agents:
//   pack     a product folder (one store asset, one sound library, ...)
//   subpack  a member of a collection bundle (e.g. one Sonniss GDC library)
//   subasset a folder inside a pack that the scanner also found (Demo, Animation)
// Category folders (3D/Vehicles, Audio/Sound FX) are not catalog entries.

const KINDS = ['3d-model', '2d-sprite', 'animation', 'audio', 'vfx', 'shader', 'ui', 'tool', 'game-kit', 'texture', 'mixed', 'other'];
const LEVELS = ['pack', 'subpack', 'subasset'];
const ART_STYLES = ['low-poly', 'pixel-art', 'voxel', 'toon', 'cartoon', 'stylized', 'hand-painted', 'anime', 'realistic'];

const PACK_NAME_RE = /\b(pack|bundle|library|kit|collection v|vol\.?|volume|edition)\b|\.com\b|\d/i;
const GENERIC_FOLDER_RE = /^(demo|demos|example|examples|sample|samples|scenes?|prefabs?|models?|meshes|textures?|materials?|animations?|anims?|audio|sounds?|sfx|music|scripts?|sprites?|art|assets|resources|editor|documentation|docs|fbx|obj|source|sources|character|characters|props|environment|ui|wav|mp3|ogg|\d+ ?khz.*|.*\d+bit.*)$/i;

const TOP_KIND = [
  [/^2d$/i, '2d-sprite'],
  [/^3d$/i, '3d-model'],
  [/^anim/i, 'animation'],
  [/^(audio|sound|music|sfx)/i, 'audio'],
  [/^vfx|^effects?$|^particles?$/i, 'vfx'],
  [/^ui$|^gui$|^hud$/i, 'ui'],
  [/^tools?$|^editor/i, 'tool'],
  [/^game ?systems?$|^systems?$|^scripts?$/i, 'tool'],
  [/^game ?kits?$|^templates?$|^kits?$/i, 'game-kit'],
  [/^textures?$|^materials?$/i, 'texture'],
];

function shortId(libId, rel) {
  return `${hashString(`${libId}|${rel}`)}`;
}

function isPackLikeName(name) {
  return PACK_NAME_RE.test(name);
}

function hasGenericChild(node) {
  return (node.children || []).some((c) => GENERIC_FOLDER_RE.test(c.name));
}

function countAssets(node) {
  if (node.type === 'asset') return 1;
  return (node.children || []).reduce((n, c) => n + countAssets(c), 0);
}

function kindFor(categoryPath, kindCounts) {
  const segs = (categoryPath || '').split('/').filter(Boolean);
  if (segs.length && /shader/i.test(segs.join('/'))) return 'shader';
  for (const seg of segs.slice(0, 1)) {
    for (const [re, kind] of TOP_KIND) if (re.test(seg)) return kind;
  }
  const kc = kindCounts || {};
  const total = Object.values(kc).reduce((a, b) => a + b, 0);
  if (!total) return 'other';
  const top = Object.entries(kc).sort((a, b) => b[1] - a[1])[0][0];
  if ((kc[top] || 0) / total < 0.6) return 'mixed';
  return { mesh: '3d-model', audio: 'audio', texture: 'texture', script: 'tool', unitypackage: 'mixed' }[top] || 'other';
}

/**
 * @param {object} lib  scanned library from scanLibrary()
 * @returns {Array<object>} catalog nodes (no metadata yet)
 */
function buildHierarchy(lib) {
  const out = [];

  const addEntry = (entry) => {
    out.push(entry);
    return entry;
  };

  const fromAsset = (node, level, categoryPath, parent, rootPack) => {
    const id = shortId(lib.id, node.rel);
    const entry = addEntry({
      id,
      fullId: node.asset.id,
      libraryId: lib.id,
      level,
      isCollection: false,
      parentPackId: parent ? parent.id : null,
      packId: rootPack ? rootPack.id : id,
      name: node.name,
      rel: node.rel,
      folder: node.path,
      categoryPath,
      folderCategory: node.asset.category,
      asset: node.asset,
      sizeBytes: node.sizeBytes || 0,
      fileCount: node.fileCount || 0,
      kindCounts: node.kindCounts || {},
      archives: node.asset.archives || [],
      children: [],
    });
    if (parent) parent.children.push(id);
    return entry;
  };

  const collectArchives = (node, set = new Set()) => {
    if (node.type === 'asset') for (const a of node.asset.archives || []) set.add(a);
    for (const c of node.children || []) collectArchives(c, set);
    return set;
  };

  const fromContainer = (node, level, categoryPath, parent, rootPack, isCollection) => {
    const id = shortId(lib.id, node.rel);
    const parentRel = node.rel.includes('/') ? node.rel.slice(0, node.rel.lastIndexOf('/')) : '';
    const entry = addEntry({
      id,
      fullId: `${lib.id}:${hashString(node.rel)}`,
      libraryId: lib.id,
      level,
      isCollection,
      parentPackId: parent ? parent.id : null,
      packId: rootPack ? rootPack.id : id,
      name: node.name,
      rel: node.rel,
      folder: node.path,
      categoryPath,
      folderCategory: parentRel,
      asset: null,
      sizeBytes: node.sizeBytes || 0,
      fileCount: node.fileCount || 0,
      kindCounts: node.kindCounts || {},
      archives: Array.from(collectArchives(node)).sort(),
      children: [],
    });
    if (parent) parent.children.push(id);
    return entry;
  };

  // Everything under a pack folder belongs to that pack.
  const nest = (nodes, categoryPath, parent, rootPack, collectionParent) => {
    for (const node of nodes) {
      const level = collectionParent ? 'subpack' : 'subasset';
      if (node.type === 'asset') {
        fromAsset(node, level, categoryPath, parent, rootPack);
      } else if (collectionParent) {
        const sub = fromContainer(node, 'subpack', categoryPath, parent, rootPack, false);
        nest(node.children || [], categoryPath, sub, rootPack, false);
      } else {
        nest(node.children || [], categoryPath, parent, rootPack, false);
      }
    }
  };

  const walk = (nodes, categoryPath, depth) => {
    const hasAssetSibling = nodes.some((n) => n.type === 'asset');
    for (const node of nodes) {
      if (node.type === 'asset') {
        fromAsset(node, 'pack', categoryPath, null, null);
        continue;
      }
      const isCategory = depth === 1 || (!hasAssetSibling && !isPackLikeName(node.name) && !hasGenericChild(node));
      if (isCategory) {
        walk(node.children || [], node.rel, depth + 1);
        continue;
      }
      const directChildren = (node.children || []).length;
      const isCollection = /bundle|collection/i.test(node.name) && directChildren >= 5 && countAssets(node) >= 5;
      const pack = fromContainer(node, 'pack', categoryPath, null, null, isCollection);
      nest(node.children || [], categoryPath, pack, pack, isCollection);
    }
  };

  walk(lib.tree || [], '', 1);
  return out;
}

const STORE_PIPELINE = [
  ['URP', /\b(urp|universal render pipeline|universal rp|lwrp)\b/i],
  ['HDRP', /\b(hdrp|high definition render pipeline|high definition rp)\b/i],
  ['Built-in', /\b(built-?in render pipeline|built-?in rp|birp|standard render pipeline|built-?in pipeline)\b/i],
];

function pipelinesFromText(text) {
  const found = [];
  for (const [name, re] of STORE_PIPELINE) if (re.test(text || '')) found.push(name);
  return found;
}

function versionsFromText(text) {
  const out = new Set();
  const re = /\bunity\s*(?:version\s*)?(20[12]\d(?:\.\d+)?|6(?:\.\d+)?|6000(?:\.\d+)?)\s*(\+|or (?:newer|higher|later)|and (?:above|newer|up))?/gi;
  let m;
  while ((m = re.exec(text || ''))) {
    let v = m[1];
    if (/^6(\.\d+)?$/.test(v) && !/^6000/.test(v)) v = `6000${v.slice(1) ? `.${v.split('.')[1]}` : ''}`;
    out.add(`${v}${m[2] ? '+' : ''}`);
    if (out.size >= 4) break;
  }
  return Array.from(out);
}

const STYLE_RULES = [
  ['pixel-art', /\bpixel[- ]?art\b|\b(8|16|32)[- ]?bit\b|\bpixel\b/i],
  ['voxel', /\bvoxel/i],
  ['low-poly', /\blow[- ]?poly\b|\blowpoly\b|\bpolyperfect\b|\bflat[- ]shad/i],
  ['toon', /\btoon\b|\bcel[- ]?shad/i],
  ['hand-painted', /\bhand[- ]?painted\b/i],
  ['anime', /\banime\b/i],
  ['cartoon', /\bcartoon/i],
  ['stylized', /\bstyli[sz]ed\b|\bcasual\b|\bcute\b|\bhyper[- ]?casual\b/i],
  ['realistic', /\brealistic\b|\bphoto[- ]?real|\bphotoscan|\bpbr\b|\bscanned\b|\bhigh[- ]?quality\b/i],
];

function styleFrom(text) {
  for (const [style, re] of STYLE_RULES) if (re.test(text || '')) return style;
  return null;
}

function firstSentences(text, max = 200) {
  const clean = String(text || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '));
  if (stop > max * 0.5) return cut.slice(0, stop + 1);
  return `${cut.slice(0, cut.lastIndexOf(' ') > max * 0.6 ? cut.lastIndexOf(' ') : max).trim()}…`;
}

function manifestSummary(m) {
  if (!m) return '';
  const c = m.counts || {};
  const parts = [];
  const add = (n, label) => { if (n) parts.push(`${n.toLocaleString('en-US')} ${label}`); };
  add(c.prefab, 'prefabs');
  add(c.mesh, 'meshes');
  add(c.animation, 'animations');
  add(c.audio, 'audio files');
  add(c.texture, 'textures');
  add(c.script, 'scripts');
  add(c.scene, 'scenes');
  if (!parts.length) add(m.fileCount, 'files');
  let s = parts.slice(0, 4).join(', ');
  if (m.pipelines && m.pipelines.length) s += `; ${m.pipelines.join('/')}`;
  return s;
}

const MOBILE_RE = /\bmobile\b|\bandroid\b|\bios\b|\bhyper[- ]?casual\b/i;

/**
 * Adds metadata and derived attributes to hierarchy nodes.
 *
 * @param {Array<object>} nodes          from buildHierarchy
 * @param {object} ctx
 * @param {(absPath:string)=>object|null} ctx.metaOf   store meta record
 * @param {(absPath:string)=>string[]} ctx.tagsOf
 * @param {(id:string)=>object|null} ctx.manifestOf    content-index summary
 * @param {(absPath:string)=>boolean} [ctx.isFavorite]
 */
function enrich(nodes, ctx) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    // Store descriptions are looked up by folder name, so only packs can trust
    // them; a "Character" demo folder must not borrow another product's page.
    const meta = n.level === 'pack' ? ctx.metaOf(n.folder) : null;
    const desc = meta && meta.description ? meta.description : '';
    const man = ctx.manifestOf ? ctx.manifestOf(n) : null;
    const tags = ctx.tagsOf(n.folder) || [];
    const parent = n.parentPackId ? byId.get(n.parentPackId) : null;

    const attrs = {};
    if (desc) attrs.summary = { value: firstSentences(desc), source: 'store' };
    else if (man && manifestSummary(man)) attrs.summary = { value: manifestSummary(man), source: 'manifest' };
    else attrs.summary = { value: parent ? `Part of ${parent.name}` : `${n.name} (${n.categoryPath || 'uncategorised'})`, source: 'inferred' };

    const storePipes = pipelinesFromText(desc);
    if (storePipes.length) attrs.pipeline = { value: storePipes, source: 'store' };
    else if (man && man.pipelines && man.pipelines.length) attrs.pipeline = { value: man.pipelines, source: 'manifest' };
    else if (man && !man.srpAssets && ((man.counts.material || 0) + (man.counts.shader || 0)) > 0) {
      // Materials with no URP/HDRP folder, package or Shader Graph anywhere in
      // the pack: almost always made for the Built-in pipeline.
      attrs.pipeline = { value: ['Built-in'], source: 'inferred' };
    }

    const storeVers = versionsFromText(desc);
    if (storeVers.length) attrs.unityVersions = { value: storeVers, source: 'store' };
    else if (man && man.unityVersions && man.unityVersions.length) attrs.unityVersions = { value: man.unityVersions, source: 'manifest' };

    const storeStyle = styleFrom(desc);
    const inferredStyle = styleFrom(`${n.name} ${n.packName || ''} ${tags.join(' ')} ${parent ? parent.name : ''}`);
    if (storeStyle) attrs.artStyle = { value: storeStyle, source: 'store' };
    else if (inferredStyle) attrs.artStyle = { value: inferredStyle, source: 'inferred' };

    if (MOBILE_RE.test(desc)) attrs.mobileReady = { value: true, source: 'store' };
    else if (man && man.mobileHints) attrs.mobileReady = { value: true, source: 'manifest' };
    else if (attrs.artStyle && ['low-poly', 'pixel-art', 'voxel'].includes(attrs.artStyle.value)) {
      attrs.mobileReady = { value: true, source: 'inferred' };
    }

    if (man && man.publisher) attrs.publisher = { value: man.publisher, source: 'manifest' };
    if (meta && meta.url) attrs.storeUrl = { value: meta.url, source: meta.urlManual ? 'user' : 'store' };

    n.description = desc;
    n.descFound = !!desc;
    n.tags = tags;
    n.attrs = attrs;
    n.manifest = man;
    n.kind = kindFor(n.categoryPath, n.kindCounts);
    n.favorite = ctx.isFavorite ? !!ctx.isFavorite(n.folder) : false;
    n.preview = n.asset && n.asset.preview ? n.asset.preview.path : null;
  }
  for (const n of nodes) {
    if (!n.preview && n.children.length) {
      const child = n.children.map((id) => byId.get(id)).find((c) => c && c.preview);
      if (child) n.preview = child.preview;
    }
  }
  return nodes;
}

// Folders that get their own content manifest: every pack except collection
// bundles (whose members are indexed one by one) plus collection members.
function contentUnits(nodes) {
  return nodes
    .filter((n) => (n.level === 'pack' && !n.isCollection) || n.level === 'subpack')
    .map((n) => ({ id: n.id, libraryId: n.libraryId, rel: n.rel, folder: n.folder }));
}

function attrValue(n, key) {
  return n.attrs && n.attrs[key] ? n.attrs[key].value : null;
}

function compact(n, extraFields = []) {
  const out = {
    id: n.id,
    name: n.name,
    categoryPath: n.categoryPath,
    kind: n.kind,
    tags: n.tags.slice(0, 12),
    style: attrValue(n, 'artStyle'),
    pipeline: attrValue(n, 'pipeline'),
    unityVersions: attrValue(n, 'unityVersions'),
    sizeMB: Math.round((n.sizeBytes / 1048576) * 10) / 10,
    archive: n.archives.length ? n.archives.map((a) => a.slice(1)).join(';') : 'folder',
    summary: attrValue(n, 'summary'),
    previewPath: n.preview,
  };
  if (n.level !== 'pack') {
    out.level = n.level;
    out.parentPackId = n.parentPackId;
  }
  if (n.isCollection) {
    out.isCollection = true;
    out.subpackCount = n.children.length;
  }
  for (const f of extraFields) {
    switch (f) {
      case 'description': out.description = n.description; break;
      case 'folder': out.folder = n.folder; break;
      case 'libraryId': out.libraryId = n.libraryId; break;
      case 'level': out.level = n.level; out.parentPackId = n.parentPackId; break;
      case 'attrs': out.attrs = n.attrs; break;
      case 'storeUrl': out.storeUrl = attrValue(n, 'storeUrl'); break;
      case 'publisher': out.publisher = attrValue(n, 'publisher'); break;
      case 'mobileReady': out.mobileReady = attrValue(n, 'mobileReady'); break;
      case 'counts': out.counts = n.manifest ? n.manifest.counts : null; out.fileCount = n.manifest ? n.manifest.fileCount : n.fileCount; break;
      case 'children': out.children = n.children; break;
      case 'favorite': out.favorite = n.favorite; break;
      case 'fullId': out.fullId = n.fullId; break;
      default: break;
    }
  }
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (v === null || v === undefined || (Array.isArray(v) && !v.length) || v === '') delete out[k];
  }
  return out;
}

module.exports = {
  KINDS,
  LEVELS,
  ART_STYLES,
  buildHierarchy,
  contentUnits,
  enrich,
  compact,
  attrValue,
  shortId,
  kindFor,
  pipelinesFromText,
  versionsFromText,
  styleFrom,
  firstSentences,
  manifestSummary,
};
