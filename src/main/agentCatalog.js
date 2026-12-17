'use strict';

const path = require('path');
const crypto = require('crypto');
const catalog = require('./catalog');
const search = require('./search');
const { TYPES } = require('./contentIndex');

// Agent view of every library: the pack catalog with metadata, a ranked
// search index over it, and content search over indexed file paths. Rebuilt
// only when the scan, metadata or content index changes.

const PAGE_BYTES = 25000;
const TYPE_WEIGHT = {
  prefab: 1, mesh: 0.9, animation: 0.9, audio: 1, scene: 0.8, script: 0.9, data: 0.8,
  shader: 0.6, material: 0.5, texture: 0.35, video: 0.4, font: 0.3, plugin: 0.2, doc: 0.2, archive: 0.3, other: 0.3,
};
const MAX_LIST_LIMIT = 200;
const CONTENT_WORDS_PER_PACK = 300;
const CONTENT_WORD_TYPES = new Set(['prefab', 'mesh', 'animation', 'audio', 'scene', 'material', 'script', 'texture', 'data'].map((t) => TYPES.indexOf(t)));
const VERSION_SUFFIX = /\s*(\(pack\)|\bv?\d+(\.\d+){1,3}[a-z]?\b|\(\d{1,2} \w{3} \d{4}\)|\bversion \d.*|\bfor unity\b|\bunity\b|\s(asset )?pack$)/gi;

class CatalogError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code || 'invalid_request';
  }
}

function shortName(name) {
  let s = name.replace(VERSION_SUFFIX, '').replace(/\s[-–—]\s[^-–—]*\bby\b.*$/i, '').replace(/\s{2,}/g, ' ').replace(/[\s\-–—:]+$/, '').trim();
  if (s.length > 42) s = `${s.slice(0, 40).replace(/\s+\S*$/, '')}…`;
  return s || name;
}

function innerPath(p) {
  const i = p.lastIndexOf('::');
  return i === -1 ? p : p.slice(i + 2);
}

function outerArchive(p) {
  const i = p.indexOf('::');
  return i === -1 ? null : path.basename(p.slice(0, i));
}

function encodeCursor(offset, key) {
  return Buffer.from(JSON.stringify({ o: offset, k: key })).toString('base64url');
}

function decodeCursor(cursor, key) {
  if (!cursor) return 0;
  try {
    const c = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (c.k !== key) throw new Error('mismatch');
    return Math.max(0, Number(c.o) || 0);
  } catch (_) {
    throw new CatalogError('cursor does not belong to this query; repeat the call without cursor');
  }
}

function queryKey(args) {
  const copy = { ...args };
  delete copy.cursor;
  return crypto.createHash('sha1').update(JSON.stringify(copy)).digest('hex').slice(0, 12);
}

/** Takes items from `offset` until `limit` or the byte budget is reached. */
function page(items, offset, limit, key, budget = PAGE_BYTES) {
  const out = [];
  let bytes = 0;
  let i = offset;
  for (; i < items.length && out.length < limit; i += 1) {
    const size = JSON.stringify(items[i]).length + 1;
    if (out.length && bytes + size > budget) break;
    out.push(items[i]);
    bytes += size;
  }
  return { items: out, nextCursor: i < items.length ? encodeCursor(i, key) : null };
}

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function createAgentCatalog({ scanAll, getMeta, getTags, getFavorites, getContentIndex }) {
  let cached = null;

  function fingerprint(libs, metaView, tagView) {
    const h = crypto.createHash('sha1');
    for (const lib of libs) {
      h.update(`${lib.id}|${lib.path}|`);
      for (const a of lib.assets || []) h.update(`${a.id}:${a.sizeBytes}:${a.fileCount};`);
    }
    let metaLen = 0;
    for (const v of Object.values(metaView)) metaLen += ((v && v.description) || '').length + ((v && v.url) || '').length;
    h.update(`m${Object.keys(metaView).length}:${metaLen}|t${JSON.stringify(tagView).length}|f${JSON.stringify(getFavorites()).length}`);
    const ci = getContentIndex();
    h.update(`c${ci ? ci.generation() : 0}`);
    return h.digest('hex');
  }

  function contentWordsFor(ci, unitIds) {
    const counts = new Map();
    for (const id of unitIds) {
      const m = ci.readManifest(id);
      if (!m) continue;
      for (const [p, , t] of m.files) {
        if (!CONTENT_WORD_TYPES.has(t)) continue;
        const leaf = innerPath(p);
        const base = leaf.slice(leaf.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
        for (const w of search.words(base)) {
          if (w.length < 3 || /^\d+$/.test(w)) continue;
          counts.set(w, (counts.get(w) || 0) + 1);
        }
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, CONTENT_WORDS_PER_PACK)
      .map(([w]) => w)
      .join(' ');
  }

  function build() {
    const libs = scanAll();
    const metaView = getMeta();
    const tagView = getTags();
    const sig = fingerprint(libs, metaView, tagView);
    if (cached && cached.sig === sig) return cached;

    const ci = getContentIndex();
    const favs = getFavorites();
    const nodes = [];
    for (const lib of libs) nodes.push(...catalog.buildHierarchy(lib));

    // Five-character ids; extend the rare collision.
    const used = new Map();
    for (const n of nodes) {
      let id = n.id.padStart(5, '0').slice(-5);
      while (used.has(id)) id = `${id}${n.id.slice(0, 1)}${used.size % 10}`;
      used.set(id, n);
      n.longId = n.id;
      n.id = id;
    }
    const byLong = new Map(nodes.map((n) => [n.longId, n]));
    for (const n of nodes) {
      if (n.parentPackId) n.parentPackId = byLong.get(n.parentPackId).id;
      if (n.packId) n.packId = byLong.get(n.packId).id;
      n.children = n.children.map((c) => byLong.get(c).id);
    }
    const byId = new Map(nodes.map((n) => [n.id, n]));

    // Content summaries: packs and sub-packs have their own; collections sum
    // their members; sub-assets reuse their pack's.
    const summaryOf = (n) => (ci ? ci.summaryOf(n.longId) : null);
    const aggregate = (list) => {
      const parts = list.filter(Boolean);
      if (!parts.length) return null;
      const out = { fileCount: 0, totalBytes: 0, counts: {}, pipelines: new Set(), unityVersions: new Set(), demoScenes: [], publisher: null, mobileHints: false };
      for (const s of parts) {
        out.fileCount += s.fileCount;
        out.totalBytes += s.totalBytes;
        for (const [k, v] of Object.entries(s.counts)) out.counts[k] = (out.counts[k] || 0) + v;
        for (const p of s.pipelines) out.pipelines.add(p);
        for (const v of s.unityVersions) out.unityVersions.add(v);
        out.mobileHints = out.mobileHints || s.mobileHints;
        out.srpAssets = (out.srpAssets || 0) + (s.srpAssets || 0);
        out.publisher = out.publisher || s.publisher;
      }
      out.pipelines = Array.from(out.pipelines).sort();
      out.unityVersions = Array.from(out.unityVersions).sort();
      return out;
    };

    catalog.enrich(nodes, {
      metaOf: (abs) => metaView[path.resolve(abs)] || null,
      tagsOf: (abs) => {
        const t = tagView[path.resolve(abs)];
        return Array.isArray(t) ? t : [];
      },
      isFavorite: (abs) => !!favs[path.resolve(abs)],
      manifestOf: (n) => {
        if (n.isCollection) return aggregate(n.children.map((c) => summaryOf(byId.get(c))));
        if (n.level === 'subasset') return null;
        return summaryOf(n);
      },
    });

    const unitIdsOf = (n) => {
      if (n.isCollection) return n.children.map((c) => byId.get(c).longId);
      if (n.level === 'subasset') return [];
      return [n.longId];
    };
    const docs = nodes.map((n) => ({
      id: n.id,
      node: n,
      fields: {
        name: n.level === 'subasset' ? `${n.name}` : n.name,
        category: `${n.categoryPath} ${n.kind}`,
        tags: `${n.tags.join(' ')} ${catalog.attrValue(n, 'artStyle') || ''} ${(catalog.attrValue(n, 'pipeline') || []).join(' ')}`,
        description: n.description,
        contents: ci ? contentWordsFor(ci, unitIdsOf(n)) : '',
      },
    }));
    const index = search.buildIndex(docs);

    cached = { sig, libs, nodes, byId, byLong, index, builtAt: new Date().toISOString() };
    return cached;
  }

  function resolve(id) {
    const c = build();
    const key = String(id || '').trim();
    if (c.byId.has(key)) return c.byId.get(key);
    for (const n of c.nodes) {
      if (n.fullId === key || n.longId === key || (n.asset && n.asset.id === key)) return n;
    }
    const lower = key.toLowerCase();
    const named = c.nodes.filter((n) => n.name.toLowerCase() === lower);
    if (named.length === 1) return named[0];
    throw new CatalogError(`unknown asset id: ${id}`, 'not_found');
  }

  function filterNodes(nodes, f = {}) {
    const level = f.level || 'pack';
    const tags = (Array.isArray(f.tags) ? f.tags : f.tag ? [f.tag] : []).map((t) => String(t).toLowerCase());
    const cat = f.category ? String(f.category).toLowerCase() : null;
    const name = f.nameContains ? String(f.nameContains).toLowerCase() : null;
    const want = (v) => (v === undefined || v === null || v === '' ? null : String(v).toLowerCase());
    const kind = want(f.kind);
    const style = want(f.style);
    const pipeline = want(f.pipeline);
    const archive = want(f.archive);
    const unity = want(f.unityVersion);
    return nodes.filter((n) => {
      if (level !== 'any' && n.level !== level) return false;
      if (f.libraryId && n.libraryId !== f.libraryId) return false;
      if (f.parentPackId && n.parentPackId !== f.parentPackId && n.packId !== f.parentPackId) return false;
      if (cat && !n.categoryPath.toLowerCase().startsWith(cat) && !(n.folderCategory || '').toLowerCase().startsWith(cat)) return false;
      if (kind && n.kind !== kind) return false;
      if (name && !n.name.toLowerCase().includes(name)) return false;
      if (tags.length && !tags.every((t) => n.tags.includes(t))) return false;
      if (style && (catalog.attrValue(n, 'artStyle') || '') !== style) return false;
      if (pipeline && !(catalog.attrValue(n, 'pipeline') || []).some((p) => p.toLowerCase() === pipeline)) return false;
      if (unity && !(catalog.attrValue(n, 'unityVersions') || []).some((v) => v.toLowerCase().startsWith(unity))) return false;
      if (archive) {
        const a = n.archives.length ? n.archives.map((x) => x.slice(1)) : ['folder'];
        if (!a.includes(archive.replace(/^\./, ''))) return false;
      }
      if (f.mobileReady === true && !catalog.attrValue(n, 'mobileReady')) return false;
      if (f.hasDescription === true && !n.descFound) return false;
      if (f.hasDescription === false && n.descFound) return false;
      if (f.favorite === true && !n.favorite) return false;
      const mb = n.sizeBytes / 1048576;
      if (f.minSizeMB !== undefined && mb < Number(f.minSizeMB)) return false;
      if (f.maxSizeMB !== undefined && mb > Number(f.maxSizeMB)) return false;
      return true;
    });
  }

  function listAssets(args = {}) {
    const c = build();
    let nodes = filterNodes(c.nodes, args);
    const sort = args.sort || 'category';
    if (sort === 'name') nodes = nodes.slice().sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'size') nodes = nodes.slice().sort((a, b) => b.sizeBytes - a.sizeBytes);
    else nodes = nodes.slice().sort((a, b) => a.categoryPath.localeCompare(b.categoryPath) || a.name.localeCompare(b.name));
    const key = queryKey({ t: 'list', ...args });
    const limit = Math.min(Math.max(1, Number(args.limit) || 100), MAX_LIST_LIMIT);
    const items = nodes.map((n) => catalog.compact(n, args.fields || []));
    const p = page(items, decodeCursor(args.cursor, key), limit, key);
    return { total: nodes.length, returned: p.items.length, items: p.items, nextCursor: p.nextCursor };
  }

  function searchAssets(args = {}) {
    const c = build();
    if (!args.query || !String(args.query).trim()) return listAssets(args);
    const mode = args.mode === 'broad' || args.mode === 'semantic' ? 'broad' : 'keyword';
    const allowed = new Set(filterNodes(c.nodes, { level: 'any', ...args, level: args.level || 'any' }).map((n) => n.id));
    let results = search.search(c.index, args.query, { mode }).filter((r) => allowed.has(r.doc.id));
    if (!args.level) {
      // Prefer packs: a sub-asset is only listed when its pack did not match.
      const packHit = new Set(results.filter((r) => r.doc.node.level === 'pack').map((r) => r.doc.id));
      results = results.filter((r) => r.doc.node.level === 'pack' || !packHit.has(r.doc.node.packId));
    }
    const key = queryKey({ t: 'search', ...args });
    const limit = Math.min(Math.max(1, Number(args.limit) || 25), MAX_LIST_LIMIT);
    const items = results.map((r) => ({ ...catalog.compact(r.doc.node, args.fields || []), score: Math.round(r.score * 10) / 10, why: r.reasons.join('; ') }));
    const p = page(items, decodeCursor(args.cursor, key), limit, key);
    return {
      query: args.query,
      mode,
      total: results.length,
      returned: p.items.length,
      items: p.items,
      nextCursor: p.nextCursor,
    };
  }

  let pathVocab = null;
  function contentVocab(ci) {
    if (pathVocab && pathVocab.gen === ci.generation()) return pathVocab.set;
    const set = new Set();
    for (const u of ci.allFiles().units) {
      for (const w of u.words) for (const t of w.split(' ')) if (t && t !== '|' && t.length >= 3) set.add(t);
    }
    pathVocab = { gen: ci.generation(), set };
    return set;
  }

  function contentHits(query, args = {}) {
    const c = build();
    const ci = getContentIndex();
    if (!ci) throw new CatalogError('content index is not available');
    const mode = args.mode === 'broad' || args.mode === 'semantic' ? 'broad' : 'keyword';
    let allow = null;
    const scoped = args.packIds || args.libraryId || args.category || args.kind;
    if (scoped) {
      const packs = args.packIds && args.packIds.length
        ? args.packIds.map((id) => resolve(id))
        : filterNodes(c.nodes, { libraryId: args.libraryId, category: args.category, kind: args.kind, level: 'pack' });
      allow = new Set();
      for (const p of packs) {
        if (p.isCollection) for (const ch of p.children) allow.add(c.byId.get(ch).longId);
        else allow.add(c.byId.get(p.packId).longId);
        if (p.level === 'subpack') allow.add(p.longId);
      }
    }
    const typeFilter = args.fileTypes && args.fileTypes.length
      ? new Set(args.fileTypes.map((t) => TYPES.indexOf(String(t).toLowerCase())).filter((i) => i >= 0))
      : null;
    return search.searchPaths(ci.allFiles().units, query, { mode, allow, typeFilter, vocab: contentVocab(ci) });
  }

  // Ranks packs by their matching files: distinct file names count (not 40
  // texture variants of one model), prefabs and meshes outweigh textures, and
  // a pack matching more of the asked-for words ranks higher.
  function groupHits(hits, filesPerPack) {
    const c = build();
    const groups = new Map();
    for (const h of hits) {
      const node = c.byLong.get(h.unit);
      if (!node) continue;
      let g = groups.get(node.id);
      if (!g) {
        g = { node, matches: 0, names: new Set(), vars: new Set(), top: [], files: [] };
        groups.set(node.id, g);
      }
      g.matches += 1;
      const leaf = innerPath(h.path);
      const name = leaf.slice(leaf.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '').toLowerCase();
      for (const v of h.vars.trim().split(' ')) if (v) g.vars.add(v);
      if (g.names.has(name)) continue;
      g.names.add(name);
      const weighted = h.score * (TYPE_WEIGHT[TYPES[h.type]] || 0.3);
      if (g.top.length < 5) g.top.push(weighted);
      if (g.files.length < filesPerPack) g.files.push(h);
    }
    // A word found in few packs ("lut") says more than one found in many ("color").
    const df = new Map();
    for (const g of groups.values()) for (const v of g.vars) df.set(v, (df.get(v) || 0) + 1);
    const total = groups.size || 1;
    const idf = (v) => Math.log(1 + total / (df.get(v) || 1));
    const idfAll = Array.from(df.keys()).reduce((a, v) => a + idf(v), 0) || 1;
    for (const g of groups.values()) {
      const base = g.top.reduce((a, b) => a + b, 0);
      const cover = Array.from(g.vars).reduce((a, v) => a + idf(v), 0) / idfAll;
      g.score = base * (1 + 0.15 * Math.log2(1 + g.names.size)) * (0.3 + 1.7 * cover);
      g.files.sort((a, b) => (TYPE_WEIGHT[TYPES[b.type]] || 0.3) * b.score - (TYPE_WEIGHT[TYPES[a.type]] || 0.3) * a.score);
    }
    return Array.from(groups.values()).sort((a, b) => b.score - a.score || b.matches - a.matches);
  }

  function fileOut(h) {
    const out = { path: innerPath(h.path), type: TYPES[h.type], kb: Math.max(1, Math.round(h.size / 1024)) };
    const arc = outerArchive(h.path);
    if (arc) out.archive = arc;
    return out;
  }

  function searchContents(args = {}) {
    if (!args.query || !String(args.query).trim()) throw new CatalogError('query is required');
    const filesPerPack = Math.min(Math.max(1, Number(args.filesPerPack) || 5), 50);
    const { concepts, hits } = contentHits(args.query, args);
    const groups = groupHits(hits, filesPerPack);
    const key = queryKey({ t: 'contents', ...args });
    const limit = Math.min(Math.max(1, Number(args.limit) || 15), 100);
    const items = groups.map((g) => {
      const n = g.node.level === 'subpack' ? g.node : g.node;
      return {
        id: n.id,
        name: n.name,
        categoryPath: n.categoryPath,
        level: n.level === 'pack' ? undefined : n.level,
        matches: g.matches,
        files: g.files.map(fileOut),
      };
    });
    const p = page(items, decodeCursor(args.cursor, key), limit, key);
    const ci = getContentIndex();
    return {
      query: args.query,
      expandedTo: concepts.map((cn) => Array.from(cn.variants.keys()).slice(0, 6).join('|')),
      totalFiles: hits.length,
      totalPacks: groups.length,
      returned: p.items.length,
      packs: p.items,
      nextCursor: p.nextCursor,
      index: ci ? { indexedPacks: ci.status().indexedPacks, running: ci.status().running } : null,
    };
  }

  function manifestFiles(n) {
    const ci = getContentIndex();
    if (!ci) return [];
    const c = build();
    if (n.isCollection) {
      const out = [];
      for (const chId of n.children) {
        const ch = c.byId.get(chId);
        const m = ci.readManifest(ch.longId);
        if (m) for (const f of m.files) out.push([`${ch.name}/${f[0]}`, f[1], f[2]]);
      }
      return out;
    }
    if (n.level === 'subasset') {
      const pack = c.byId.get(n.packId);
      const holder = pack.isCollection ? c.byId.get(n.parentPackId) : pack;
      let unit = holder;
      while (unit && unit.level === 'subasset') unit = c.byId.get(unit.parentPackId);
      const m = unit ? ci.readManifest(unit.longId) : null;
      if (!m) return [];
      const prefix = path.relative(unit.folder, n.folder).split(path.sep).join('/');
      return m.files.filter((f) => f[0].startsWith(`${prefix}/`));
    }
    const m = ci.readManifest(n.longId);
    return m ? m.files : [];
  }

  const TYPE_ORDER = ['prefab', 'scene', 'mesh', 'animation', 'audio', 'script', 'material', 'shader', 'texture', 'data', 'plugin', 'video', 'font', 'doc', 'archive', 'other'];

  function getPackManifest(args = {}) {
    const n = resolve(args.assetId || args.id);
    const c = build();
    const s = n.manifest;
    let files = manifestFiles(n);
    if (args.fileTypes && args.fileTypes.length) {
      const allow = new Set(args.fileTypes.map((t) => TYPES.indexOf(String(t).toLowerCase())));
      files = files.filter((f) => allow.has(f[2]));
    }
    if (args.pathContains) {
      const needle = String(args.pathContains).toLowerCase();
      files = files.filter((f) => f[0].toLowerCase().includes(needle));
    }
    files = files.slice().sort((a, b) => TYPE_ORDER.indexOf(TYPES[a[2]]) - TYPE_ORDER.indexOf(TYPES[b[2]]) || a[0].localeCompare(b[0]));
    const key = queryKey({ t: 'manifest', ...args });
    const limit = Math.min(Math.max(1, Number(args.limit) || 150), 500);
    const rows = files.map((f) => {
      const arc = outerArchive(f[0]);
      return arc ? [innerPath(f[0]), TYPES[f[2]], Math.max(1, Math.round(f[1] / 1024)), arc] : [innerPath(f[0]), TYPES[f[2]], Math.max(1, Math.round(f[1] / 1024))];
    });
    const p = page(rows, decodeCursor(args.cursor, key), limit, key, 20000);
    const out = {
      ...catalog.compact(n, ['level', 'attrs', 'publisher', 'storeUrl', 'folder']),
      indexed: !!s,
      contents: s ? {
        fileCount: s.fileCount,
        sizeMB: Math.round(((s.totalBytes || 0) / 1048576) * 10) / 10,
        counts: s.counts,
        pipelines: s.pipelines,
        pipelineEvidence: s.pipelineEvidence
          ? Object.fromEntries(Object.entries(s.pipelineEvidence).map(([k, v]) => [k, { files: v.count, example: innerPath(v.example) }]))
          : undefined,
        unityVersions: s.unityVersions,
        publisher: s.publisher || undefined,
        storeTitle: s.storeTitle || undefined,
        storeVersion: s.storeVersion || undefined,
        demoScenes: (s.demoScenes || []).map(innerPath),
        largestFiles: (s.largestFiles || []).map((l) => ({ path: innerPath(l.path), sizeMB: l.sizeMB })),
        archives: s.archives,
      } : null,
      files: p.items,
      filesTotal: files.length,
      fileColumns: ['path', 'type', 'kb', 'archive?'],
      nextCursor: p.nextCursor,
    };
    if (n.children.length) {
      out.children = n.children.slice(0, 300).map((id) => {
        const ch = c.byId.get(id);
        return `${ch.id} ${ch.name}`;
      });
    }
    if (!s && n.level !== 'subasset') out.note = 'Contents are not indexed yet; the indexer runs in the background.';
    return out;
  }

  function getAssets(args = {}) {
    const ids = Array.isArray(args.ids) ? args.ids.slice(0, 100) : [];
    if (!ids.length) throw new CatalogError('ids must be a non-empty array');
    const fields = args.fields && args.fields.length ? args.fields : ['level', 'attrs', 'counts', 'publisher', 'storeUrl', 'folder', 'children', 'favorite'];
    const items = [];
    const missing = [];
    for (const id of ids) {
      try {
        const n = resolve(id);
        const out = catalog.compact(n, fields);
        if (out.description && !args.fullDescription) out.description = out.description.slice(0, 1500);
        items.push(out);
      } catch (_) {
        missing.push(id);
      }
    }
    return { items, missing: missing.length ? missing : undefined };
  }

  function findForNeeds(args = {}) {
    const needs = (Array.isArray(args.needs) ? args.needs : []).map((s) => String(s).trim()).filter(Boolean);
    if (!needs.length) throw new CatalogError('needs must be a non-empty array of short descriptions');
    const c = build();
    const perNeed = Math.min(Math.max(1, Number(args.perNeed) || 3), 10);
    const filesPerPack = Math.min(Math.max(0, args.filesPerPack === undefined ? 3 : Number(args.filesPerPack)), 10);
    const mode = args.mode === 'broad' || args.mode === 'semantic' ? 'broad' : 'keyword';
    const allowed = new Set(filterNodes(c.nodes, { libraryId: args.libraryId, category: args.category, kind: args.kind, level: 'any' }).map((n) => n.id));
    const results = needs.map((need) => {
      const meta = search.search(c.index, need, { mode }).filter((r) => allowed.has(r.doc.id));
      const packScore = new Map();
      const why = new Map();
      const topMeta = meta.length ? meta[0].score : 1;
      for (const r of meta.slice(0, 40)) {
        const n = r.doc.node;
        const target = n.level === 'pack' ? n : c.byId.get(n.level === 'subpack' ? n.id : n.packId);
        const s = (r.score / topMeta) * (0.4 + 0.6 * r.coverage);
        if ((packScore.get(target.id) || 0) < s) {
          packScore.set(target.id, s);
          why.set(target.id, r.reasons.join('; '));
        }
      }
      let groups = [];
      try {
        groups = groupHits(contentHits(need, { mode, libraryId: args.libraryId, category: args.category, kind: args.kind }).hits, Math.max(filesPerPack, 1));
      } catch (_) { /* no content index */ }
      const topContent = groups.length ? groups[0].score : 1;
      const fileMap = new Map();
      for (const g of groups.slice(0, 40)) {
        const target = g.node;
        if (!allowed.has(target.id)) continue;
        const s = g.score / topContent;
        packScore.set(target.id, (packScore.get(target.id) || 0) + s);
        fileMap.set(target.id, g);
      }
      const ranked = Array.from(packScore.entries()).sort((a, b) => b[1] - a[1]).slice(0, perNeed);
      return {
        need,
        packs: ranked.map(([id, score]) => {
          const n = c.byId.get(id);
          const g = fileMap.get(id);
          const reasons = [];
          if (why.has(id)) reasons.push(`metadata: ${why.get(id)}`);
          if (g) reasons.push(`${g.matches} matching file${g.matches === 1 ? '' : 's'}`);
          const out = {
            id: n.id,
            name: n.name,
            categoryPath: n.categoryPath,
            score: Math.round(score * 100) / 100,
            style: catalog.attrValue(n, 'artStyle') || undefined,
            pipeline: catalog.attrValue(n, 'pipeline') || undefined,
            sizeMB: Math.round((n.sizeBytes / 1048576) * 10) / 10,
            why: reasons.join('; '),
          };
          if (n.level !== 'pack') out.level = n.level;
          if (g && filesPerPack) out.files = g.files.slice(0, filesPerPack).map((h) => innerPath(h.path));
          return out;
        }),
      };
    });
    const key = queryKey({ t: 'needs', ...args });
    const p = page(results, decodeCursor(args.cursor, key), needs.length, key);
    return { needs: p.items, nextCursor: p.nextCursor };
  }

  function overview(args = {}) {
    const c = build();
    const libs = args.libraryId ? c.libs.filter((l) => l.id === args.libraryId) : c.libs;
    if (args.libraryId && !libs.length) throw new CatalogError(`unknown libraryId: ${args.libraryId}`, 'not_found');
    const ci = getContentIndex();
    return {
      libraries: libs.map((lib) => {
        const nodes = c.nodes.filter((n) => n.libraryId === lib.id);
        const packs = nodes.filter((n) => n.level === 'pack');
        const facet = (fn) => {
          const out = {};
          for (const n of packs) for (const v of [].concat(fn(n) || [])) out[v] = (out[v] || 0) + 1;
          return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
        };
        const tagFacet = facet((n) => n.tags);
        const groups = new Map();
        for (const n of packs.slice().sort((a, b) => a.name.localeCompare(b.name))) {
          const cat = n.categoryPath || '(root)';
          if (!groups.has(cat)) groups.set(cat, { n: 0, mb: 0, packs: [] });
          const g = groups.get(cat);
          g.n += 1;
          g.mb += n.sizeBytes / 1048576;
          g.packs.push(n.isCollection ? `${n.id} ${shortName(n.name)} [${n.children.length} subpacks]` : `${n.id} ${shortName(n.name)}`);
        }
        const categories = Array.from(groups.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([cat, g]) => `${cat} (${g.n}, ${g.mb >= 1024 ? `${(g.mb / 1024).toFixed(1)}GB` : `${Math.round(g.mb)}MB`}): ${g.packs.join('|')}`);
        return {
          id: lib.id,
          name: lib.name,
          path: lib.path,
          counts: {
            packs: packs.length,
            subpacks: nodes.filter((n) => n.level === 'subpack').length,
            subassets: nodes.filter((n) => n.level === 'subasset').length,
            sizeGB: Math.round((packs.reduce((a, n) => a + n.sizeBytes, 0) / 1073741824) * 10) / 10,
            withStoreDescription: packs.filter((n) => n.descFound).length,
            contentIndexed: ci ? packs.filter((n) => n.manifest).length : 0,
          },
          facets: {
            kind: facet((n) => n.kind),
            style: facet((n) => catalog.attrValue(n, 'artStyle') || 'unknown'),
            pipeline: facet((n) => catalog.attrValue(n, 'pipeline') || 'unknown'),
            archive: facet((n) => (n.archives.length ? n.archives.map((a) => a.slice(1)) : ['folder'])),
            tags: Object.fromEntries(Object.entries(tagFacet).slice(0, 12)),
          },
          categories,
        };
      }),
      contentIndex: ci ? { running: ci.status().running, indexedPacks: ci.status().indexedPacks } : null,
      format: 'categories: "<path> (<packs>, <size>): id name|id name|..." (names shortened). Pass ids to any tool.',
    };
  }

  // ---- exports ------------------------------------------------------------

  const CSV_COLUMNS = ['category', 'pack', 'size_mb', 'archive', 'unity_versions', 'pipelines', 'tags', 'desc_found', 'desc_snippet',
    'id', 'level', 'parent_id', 'art_style', 'file_count', 'prefab_count'];

  function rowsFor(libraryId) {
    const c = build();
    if (!c.libs.some((l) => l.id === libraryId)) throw new CatalogError(`unknown libraryId: ${libraryId}`, 'not_found');
    return c.nodes
      .filter((n) => n.libraryId === libraryId)
      .sort((a, b) => (a.folderCategory || '').localeCompare(b.folderCategory || '') || a.name.localeCompare(b.name));
  }

  function catalogCsv(libraryId) {
    const lines = [CSV_COLUMNS.join(',')];
    for (const n of rowsFor(libraryId)) {
      const m = n.manifest;
      lines.push([
        n.folderCategory,
        n.name,
        (Math.round((n.sizeBytes / 1048576) * 10) / 10).toFixed(1),
        n.archives.join(';'),
        (catalog.attrValue(n, 'unityVersions') || []).join(';'),
        (catalog.attrValue(n, 'pipeline') || []).join(';'),
        n.tags.join(';'),
        n.descFound ? 'True' : 'False',
        n.description ? n.description.replace(/\s+/g, ' ').slice(0, 300) : '',
        n.id,
        n.level,
        n.parentPackId || '',
        catalog.attrValue(n, 'artStyle') || '',
        m ? m.fileCount : '',
        m ? (m.counts.prefab || 0) : '',
      ].map(csvCell).join(','));
    }
    return `${lines.join('\n')}\n`;
  }

  function catalogJsonl(libraryId) {
    return `${rowsFor(libraryId).map((n) => JSON.stringify({
      ...catalog.compact(n, ['level', 'attrs', 'publisher', 'storeUrl', 'counts', 'folder']),
      level: n.level,
      folderCategory: n.folderCategory,
    })).join('\n')}\n`;
  }

  function catalogMd(libraryId) {
    const c = build();
    const lib = c.libs.find((l) => l.id === libraryId);
    const rows = rowsFor(libraryId).filter((n) => n.level === 'pack');
    const lines = [`# ${lib.name}`, '', `${rows.length} packs. One line per pack: id, name, size, style, pipeline, summary.`, ''];
    let cat = null;
    for (const n of rows.slice().sort((a, b) => a.categoryPath.localeCompare(b.categoryPath) || a.name.localeCompare(b.name))) {
      if (n.categoryPath !== cat) {
        cat = n.categoryPath;
        lines.push('', `## ${cat || '(root)'}`);
      }
      const bits = [`${Math.round(n.sizeBytes / 1048576)} MB`];
      const st = catalog.attrValue(n, 'artStyle');
      if (st) bits.push(st);
      const pl = catalog.attrValue(n, 'pipeline');
      if (pl) bits.push(pl.join('/'));
      if (n.isCollection) bits.push(`${n.children.length} subpacks`);
      const sum = catalog.attrValue(n, 'summary');
      lines.push(`- \`${n.id}\` **${n.name}** (${bits.join(', ')})${sum ? ` — ${sum.slice(0, 140)}` : ''}`);
    }
    return `${lines.join('\n')}\n`;
  }

  function resources() {
    const c = build();
    const out = [];
    for (const lib of c.libs) {
      for (const [ext, mime, label] of [['csv', 'text/csv', 'CSV, one row per pack/sub-pack/sub-asset'], ['jsonl', 'application/x-ndjson', 'JSON Lines with attributes and sources'], ['md', 'text/markdown', 'category tree, one line per pack']]) {
        out.push({
          uri: `polyvault://library/${lib.id}/catalog.${ext}`,
          name: `${lib.name} catalog (${ext})`,
          description: `${lib.name}: ${label}. Regenerated from the live index on every read.`,
          mimeType: mime,
        });
      }
    }
    return out;
  }

  function readResource(uri) {
    const m = /^polyvault:\/\/library\/([^/]+)\/catalog\.(csv|jsonl|md)$/.exec(String(uri || ''));
    if (!m) throw new CatalogError(`unknown resource: ${uri}`, 'not_found');
    const [, libId, ext] = m;
    const text = ext === 'csv' ? catalogCsv(libId) : ext === 'jsonl' ? catalogJsonl(libId) : catalogMd(libId);
    const mimeType = ext === 'csv' ? 'text/csv' : ext === 'jsonl' ? 'application/x-ndjson' : 'text/markdown';
    return { uri, mimeType, text };
  }

  return {
    build,
    resolve,
    overview,
    listAssets,
    searchAssets,
    searchContents,
    getPackManifest,
    getAssets,
    findForNeeds,
    catalogCsv,
    catalogJsonl,
    catalogMd,
    resources,
    readResource,
  };
}

module.exports = { createAgentCatalog, CatalogError, shortName };
