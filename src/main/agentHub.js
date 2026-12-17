'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createAgentCatalog } = require('./agentCatalog');
const { KINDS, ART_STYLES } = require('./catalog');
const { TYPES: FILE_TYPE_ENUM } = require('./contentIndex');

// Local MCP endpoint for coding agents (Claude Code, Codex, Cursor, ...).
// Agents connect to POST /mcp on the same loopback bridge the Unity plugin
// uses; no data leaves the machine. Exports copy files into a project folder
// the agent names, and every session/export is surfaced in the desktop UI.

const PROTOCOL_VERSION = '2025-06-18';
const MAX_EXPORTS = 200;
const AGENT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_EXPORT_FILES = 2000;
const MAX_RECORDED_FILES = 200;
const MAX_COPY_BYTES = 2 * 1024 * 1024 * 1024;
const IGNORED_MARKERS = new Set(['.assetvault-ignore', '.nomedia', '.DS_Store', 'Thumbs.db']);

class AgentError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AgentError';
    this.code = code || 'invalid_request';
  }
}

function normalizeKey(p) {
  return path.resolve(p).toLowerCase();
}

function isWithin(target, root) {
  const t = normalizeKey(target);
  const r = normalizeKey(root);
  return t === r || t.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

function protectedRoots() {
  return ['WINDIR', 'SystemRoot', 'ProgramFiles', 'ProgramFiles(x86)']
    .map((key) => process.env[key])
    .filter(Boolean);
}

function assertDestination(raw, libraries) {
  if (!raw || typeof raw !== 'string') throw new AgentError('destination is required');
  if (!path.isAbsolute(raw)) throw new AgentError('destination must be an absolute path');
  const resolved = path.resolve(raw);
  if (path.parse(resolved).root === resolved) {
    throw new AgentError('destination cannot be a filesystem root');
  }
  for (const root of protectedRoots()) {
    if (isWithin(resolved, root)) throw new AgentError('destination is a protected system folder');
  }
  for (const lib of libraries) {
    if (isWithin(resolved, lib.path)) throw new AgentError('destination is inside a Poly Vault library');
  }
  return resolved;
}

function sanitizeSubfolder(raw) {
  if (raw == null || raw === '') return '';
  if (typeof raw !== 'string') throw new AgentError('subfolder must be a string');
  if (path.isAbsolute(raw)) throw new AgentError('subfolder must be relative');
  const parts = raw.split(/[\\/]+/).filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new AgentError('subfolder cannot escape the destination');
  return path.join(...parts);
}

function walkFiles(root, out = [], budget = { files: 0 }) {
  if (budget.files >= MAX_EXPORT_FILES) return out;
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const entry of entries) {
    if (budget.files >= MAX_EXPORT_FILES) break;
    if (IGNORED_MARKERS.has(entry.name)) continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) walkFiles(full, out, budget);
    else if (entry.isFile()) {
      out.push(full);
      budget.files += 1;
    }
  }
  return out;
}

function collectSources(asset) {
  const importables = (asset.importables || []).filter(
    (item) => item && typeof item.path === 'string' && fs.existsSync(item.path)
  );
  if (importables.length) {
    return importables.map((item) => ({
      path: item.path,
      rel: item.rel && !path.isAbsolute(item.rel) ? item.rel : path.basename(item.path),
    }));
  }
  return walkFiles(asset.folder).map((full) => ({
    path: full,
    rel: path.relative(asset.folder, full),
  }));
}

function assetSummary(asset, library) {
  return {
    assetId: asset.id,
    name: asset.name,
    libraryId: asset.libraryId,
    libraryName: library ? library.name : asset.libraryName,
    kind: asset.kind,
    kinds: asset.kinds || [],
    tags: asset.tags || [],
    importable: !!asset.importable,
    fileCount: asset.fileCount,
    sizeBytes: asset.sizeBytes,
    folder: asset.folder,
    description: asset.description || '',
  };
}

function matchesQuery(asset, query) {
  if (!query) return true;
  const needle = String(query).toLowerCase();
  const haystack = [
    asset.name,
    asset.category,
    asset.relPath,
    asset.kind,
    ...(asset.kinds || []),
    ...(asset.tags || []),
    asset.description || '',
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(needle);
}

function flattenAssets(libraries) {
  const out = [];
  for (const lib of libraries) {
    for (const asset of lib.assets || []) out.push({ asset, library: lib });
  }
  return out;
}

function resolveAsset(libraries, args) {
  const all = flattenAssets(libraries);
  if (!all.length) throw new AgentError('no assets indexed yet - add a library in Poly Vault');

  const libraryId = args.libraryId ? String(args.libraryId) : null;
  const scoped = libraryId ? all.filter((entry) => entry.library.id === libraryId) : all;
  if (libraryId && !scoped.length) throw new AgentError(`unknown libraryId: ${libraryId}`, 'not_found');

  if (args.assetId) {
    const hit = scoped.find((entry) => entry.asset.id === String(args.assetId));
    if (!hit) throw new AgentError(`unknown assetId: ${args.assetId}`, 'not_found');
    return hit;
  }

  if (!args.name || typeof args.name !== 'string') {
    throw new AgentError('provide assetId or name');
  }
  const needle = args.name.trim().toLowerCase();
  const hits = scoped.filter((entry) => entry.asset.name.toLowerCase() === needle);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) {
    throw new AgentError(
      `asset name "${args.name}" is ambiguous - pass assetId or libraryId (matches: ${hits
        .map((h) => h.asset.id)
        .join(', ')})`,
      'ambiguous'
    );
  }
  const partial = scoped.filter((entry) => entry.asset.name.toLowerCase().includes(needle));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new AgentError(
      `no exact asset named "${args.name}" - narrow it down (matches: ${partial
        .slice(0, 5)
        .map((h) => `${h.asset.name} [${h.asset.id}]`)
        .join(', ')})`,
      'ambiguous'
    );
  }
  throw new AgentError(`no asset found for "${args.name}"`, 'not_found');
}

function clampLimit(value, fallback = DEFAULT_LIMIT) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), MAX_LIMIT);
}

// Compact JSON text only: agents pay for every byte, and repeating the
// payload as structuredContent would double it.
function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } };
}

const FILTER_PROPS = {
  libraryId: { type: 'string' },
  category: { type: 'string', description: 'Category path prefix, e.g. "3D/Vehicles" or "Audio".' },
  kind: { type: 'string', enum: KINDS },
  tags: { type: 'array', items: { type: 'string' }, description: 'All must match.' },
  style: { type: 'string', enum: ART_STYLES },
  pipeline: { type: 'string', enum: ['URP', 'HDRP', 'Built-in'] },
  unityVersion: { type: 'string', description: 'Version prefix, e.g. "2022" or "6000".' },
  archive: { type: 'string', enum: ['unitypackage', 'zip', 'rar', '7z', 'folder'] },
  mobileReady: { type: 'boolean' },
  hasDescription: { type: 'boolean' },
  favorite: { type: 'boolean' },
  minSizeMB: { type: 'number' },
  maxSizeMB: { type: 'number' },
  nameContains: { type: 'string' },
  level: { type: 'string', enum: ['pack', 'subpack', 'subasset', 'any'], description: 'Default "pack" (list) or all levels (search).' },
  parentPackId: { type: 'string', description: 'Only the sub-packs/sub-assets of this pack.' },
};

const FIELDS_PROP = {
  type: 'array',
  items: { type: 'string', enum: ['description', 'attrs', 'counts', 'publisher', 'storeUrl', 'mobileReady', 'folder', 'level', 'children', 'favorite', 'libraryId', 'fullId'] },
  description: 'Extra fields beyond the compact default (id, name, categoryPath, kind, tags, style, pipeline, unityVersions, sizeMB, archive, summary, previewPath).',
};
const PAGE_PROPS = {
  cursor: { type: 'string', description: 'nextCursor from the previous page.' },
};
const FILE_TYPES = { type: 'array', items: { type: 'string', enum: FILE_TYPE_ENUM } };

const SERVER_INSTRUCTIONS = [
  'Poly Vault indexes local game-asset libraries (Unity packages, archives, loose folders).',
  'Start with poly_vault_library_overview (or read the polyvault://library/<id>/catalog.md resource) to see every pack by category in one call.',
  'Filter with poly_vault_list_assets; rank with poly_vault_search_assets (any word may match, synonyms and typos handled).',
  'Use poly_vault_search_contents for anything inside packs (scripts, prefabs, presets, materials, sounds) - archives are already indexed, never unpack them yourself.',
  'For several needs at once use poly_vault_find_for_needs.',
  'Call poly_vault_get_pack_manifest before recommending a pack, then poly_vault_export_asset to copy it into a project.',
  'Ids are short strings like "k3x9q2"; every tool accepts them. Results are compact and paged: pass nextCursor to continue.',
].join(' ');

const TOOLS = [
  {
    name: 'poly_vault_library_overview',
    description: 'Whole-library overview in one call: counts, facet counts (kind, style, pipeline, archive, tags) and every pack as "id name" grouped by category. Start here.',
    inputSchema: { type: 'object', properties: { libraryId: { type: 'string' } }, additionalProperties: false },
  },
  {
    name: 'poly_vault_list_libraries',
    description: 'List the asset libraries registered in Poly Vault, with pack counts and filesystem roots.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'poly_vault_list_assets',
    description: 'List packs matching exact filters, paged (cursor). Default level "pack"; use level/parentPackId for sub-packs and sub-assets.',
    inputSchema: {
      type: 'object',
      properties: {
        ...FILTER_PROPS,
        sort: { type: 'string', enum: ['category', 'name', 'size'] },
        fields: FIELDS_PROP,
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        ...PAGE_PROPS,
      },
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_search_assets',
    description: 'Ranked pack search (BM25; name > category > tags > contents > description). Any query word may match; plurals, synonyms (car/vehicle/truck, snow/winter/ice, sfx/sound, camper/caravan/trailer, ...) and typos are handled. mode "broad" adds looser related words. Accepts the list_assets filters. Paged.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        mode: { type: 'string', enum: ['keyword', 'broad', 'semantic'], description: '"semantic" is an alias of "broad" (lexical expansion, no embeddings).' },
        ...FILTER_PROPS,
        fields: FIELDS_PROP,
        limit: { type: 'integer', minimum: 1, maximum: 200 },
        ...PAGE_PROPS,
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_search_contents',
    description: 'Search the indexed file paths INSIDE packs (.unitypackage, .zip, .rar and folders) - scripts, prefabs, presets, materials, sounds. Results grouped by pack with matching files. Example: "trailer hitch" finds TrailerHitchModule.cs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        fileTypes: { ...FILE_TYPES, description: 'Only these file types.' },
        packIds: { type: 'array', items: { type: 'string' }, description: 'Only inside these packs.' },
        libraryId: { type: 'string' },
        category: { type: 'string' },
        kind: { type: 'string', enum: KINDS },
        mode: { type: 'string', enum: ['keyword', 'broad', 'semantic'] },
        filesPerPack: { type: 'integer', minimum: 1, maximum: 50 },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Packs per page (default 15).' },
        ...PAGE_PROPS,
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_get_pack_manifest',
    description: 'What is inside one pack: file counts by type, render pipeline (with evidence), Unity version, publisher, demo scenes, largest files, and a paged file list (filter by fileTypes/pathContains).',
    inputSchema: {
      type: 'object',
      properties: {
        assetId: { type: 'string' },
        fileTypes: FILE_TYPES,
        pathContains: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        ...PAGE_PROPS,
      },
      required: ['assetId'],
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_get_assets',
    description: 'Details for up to 100 ids in one call. Default extra fields: level, attrs (each with source store|manifest|inferred), counts, publisher, storeUrl, folder, children, favorite. Add "description" to fields for the store text.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, maxItems: 100 },
        fields: FIELDS_PROP,
        fullDescription: { type: 'boolean' },
      },
      required: ['ids'],
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_get_asset',
    description: 'One asset by id or exact name (same output as poly_vault_get_assets).',
    inputSchema: {
      type: 'object',
      properties: { assetId: { type: 'string' }, name: { type: 'string' }, fields: FIELDS_PROP },
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_find_for_needs',
    description: 'Shortlist packs for several needs at once, e.g. ["camper trailer", "snowy trees", "blizzard wind sound"]. Each need gets ranked packs with a reason and matching files inside them.',
    inputSchema: {
      type: 'object',
      properties: {
        needs: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 60 },
        perNeed: { type: 'integer', minimum: 1, maximum: 10 },
        filesPerPack: { type: 'integer', minimum: 0, maximum: 10 },
        libraryId: { type: 'string' },
        category: { type: 'string' },
        kind: { type: 'string', enum: KINDS },
        mode: { type: 'string', enum: ['keyword', 'broad', 'semantic'] },
        ...PAGE_PROPS,
      },
      required: ['needs'],
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_export_asset',
    description:
      'Copy a pack or sub-asset into a project folder on disk. Importable files are copied; folders without importables copy their contents. Refuses destinations inside a Poly Vault library or a system folder.',
    inputSchema: {
      type: 'object',
      properties: {
        assetId: { type: 'string' },
        name: { type: 'string' },
        libraryId: { type: 'string' },
        destination: {
          type: 'string',
          description: 'Absolute path of the project folder to copy into.',
        },
        subfolder: {
          type: 'string',
          description: 'Relative subfolder under destination (e.g. "Assets/ThirdParty").',
        },
        flatten: {
          type: 'boolean',
          description: 'Copy files directly into destination instead of destination/<asset name>.',
        },
        overwrite: { type: 'boolean', description: 'Replace files that already exist.' },
      },
      required: ['destination'],
      additionalProperties: false,
    },
  },
  {
    name: 'poly_vault_list_exports',
    description: 'List recent agent exports recorded by Poly Vault.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
];

/**
 * @param {object} deps
 * @param {() => Array} deps.scanAll        full library scans (tree + assets)
 * @param {() => Array} deps.getLibraries   [{id,name,path}]
 * @param {() => string} deps.getVersion
 * @param {string} deps.mcpUrl
 * @param {{getAll:()=>Array, add:(record:object)=>void}} deps.exports
 * @param {() => object} [deps.getMeta]       absPath -> store record
 * @param {() => object} [deps.getTags]       absPath -> tags
 * @param {() => object} [deps.getFavorites]  absPath -> true
 * @param {() => object|null} [deps.getContentIndex]
 */
function createAgentHub({ scanAll, getLibraries, getVersion, mcpUrl, exports, getMeta, getTags, getFavorites, getContentIndex }) {
  const sessions = new Map();
  const agentCatalog = createAgentCatalog({
    scanAll,
    getMeta: getMeta || (() => ({})),
    getTags: getTags || (() => ({})),
    getFavorites: getFavorites || (() => ({})),
    getContentIndex: getContentIndex || (() => null),
  });
  let exportsCache = [];

  const now = () => Date.now();

  function touch(sessionId, client, tool) {
    let session = sessionId ? sessions.get(sessionId) || null : null;
    // Clients normally echo Mcp-Session-Id; when one doesn't, keep its calls on
    // the most recently active session instead of inventing a new agent row.
    if (!session && !client && sessions.size) {
      session = Array.from(sessions.values()).sort((a, b) => b.lastSeenAt - a.lastSeenAt)[0];
    }
    const id = session ? session.id : sessionId || crypto.randomUUID();
    const at = now();
    if (!session) {
      session = {
        id,
        name: (client && client.name) || 'Unknown agent',
        version: (client && client.version) || '',
        connectedAt: at,
        lastSeenAt: at,
        calls: 0,
        lastTool: '',
        tools: {},
      };
      sessions.set(id, session);
    }
    session.lastSeenAt = at;
    if (client && client.name) session.name = client.name;
    if (client && client.version) session.version = client.version;
    if (tool) {
      session.calls += 1;
      session.lastTool = tool;
      session.tools[tool] = (session.tools[tool] || 0) + 1;
    }
    return session;
  }

  function closeSession(sessionId) {
    if (sessionId) sessions.delete(sessionId);
  }

  function recordExport(record) {
    exports.add(record);
    exportsCache = exports.getAll();
    if (exportsCache.length > MAX_EXPORTS) exportsCache = exportsCache.slice(-MAX_EXPORTS);
  }

  // Catalog ids (packs, sub-packs, sub-assets) or scanner ids / names.
  function resolveForExport(libraries, args) {
    if (args.assetId) {
      let node = null;
      try { node = agentCatalog.resolve(args.assetId); } catch (_) { node = null; }
      if (node) {
        const library = libraries.find((l) => l.id === node.libraryId) || null;
        const asset = node.asset || {
          id: node.fullId,
          name: node.name,
          folder: node.folder,
          libraryId: node.libraryId,
          libraryName: library ? library.name : '',
          importables: [],
          kinds: [],
          tags: node.tags || [],
          kind: 'folder',
        };
        return { asset, library };
      }
    }
    return resolveAsset(libraries, args);
  }

  function exportAsset(args, session) {
    const libraries = scanAll();
    const { asset, library } = resolveForExport(libraries, args);
    const destination = assertDestination(args.destination, getLibraries());
    const subfolder = sanitizeSubfolder(args.subfolder);
    const root = path.join(destination, subfolder);
    const flatten = args.flatten === true;
    const overwrite = args.overwrite === true;

    if (asset.folder && isWithin(root, asset.folder)) {
      throw new AgentError('destination cannot be the asset folder itself or inside it');
    }
    fs.mkdirSync(root, { recursive: true });

    const sources = collectSources(asset);
    const files = [];
    const skippedFiles = [];
    let copied = 0;
    let skipped = 0;
    let bytes = 0;
    const seenTargets = new Set();

    for (const source of sources) {
      if (copied + skipped >= MAX_EXPORT_FILES) break;
      if (!fs.existsSync(source.path) || !fs.statSync(source.path).isFile()) {
        skipped += 1;
        continue;
      }
      const rel = flatten ? path.basename(source.path) : path.join(asset.name, source.rel || path.basename(source.path));
      const target = path.join(root, rel);
      if (!isWithin(target, root)) {
        skipped += 1;
        continue;
      }
      const targetKey = normalizeKey(target);
      if (seenTargets.has(targetKey)) {
        skipped += 1;
        continue;
      }
      seenTargets.add(targetKey);
      if (fs.existsSync(target) && !overwrite) {
        skipped += 1;
        skippedFiles.push(target);
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source.path, target);
      const size = fs.statSync(target).size;
      bytes += size;
      if (bytes > MAX_COPY_BYTES) throw new AgentError('export exceeds the 2 GB safety limit');
      files.push(target);
      copied += 1;
    }

    const record = {
      id: crypto.randomUUID(),
      assetId: asset.id,
      assetName: asset.name,
      libraryId: library ? library.id : asset.libraryId,
      libraryName: library ? library.name : asset.libraryName,
      destination: root,
      fileCount: files.length,
      copied,
      skipped,
      bytes,
      flatten,
      status: copied > 0 ? 'done' : 'skipped',
      files: files.slice(0, MAX_RECORDED_FILES),
      skippedFiles: skippedFiles.slice(0, MAX_RECORDED_FILES),
      createdAt: new Date().toISOString(),
      agent: session ? { name: session.name, version: session.version } : null,
    };
    recordExport(record);
    return {
      ...record,
      asset: assetSummary(asset, library),
      hint:
        copied > 0
          ? `Copied ${copied} file(s) into ${root}`
          : 'Nothing copied - every target file already exists (pass overwrite: true to replace).',
    };
  }

  async function callTool(name, args, session) {
    switch (name) {
      case 'poly_vault_list_libraries': {
        const c = agentCatalog.build();
        return {
          libraries: c.libs.map((lib) => {
            const nodes = c.nodes.filter((n) => n.libraryId === lib.id);
            return {
              libraryId: lib.id,
              name: lib.name,
              path: lib.path,
              packCount: nodes.filter((n) => n.level === 'pack').length,
              subpackCount: nodes.filter((n) => n.level === 'subpack').length,
              fileCount: lib.fileCount,
            };
          }),
        };
      }
      case 'poly_vault_library_overview':
        return agentCatalog.overview(args);
      case 'poly_vault_list_assets':
        return agentCatalog.listAssets(args);
      case 'poly_vault_search_assets':
        return agentCatalog.searchAssets(args);
      case 'poly_vault_search_contents':
        return agentCatalog.searchContents(args);
      case 'poly_vault_get_pack_manifest':
        return agentCatalog.getPackManifest(args);
      case 'poly_vault_get_assets':
        return agentCatalog.getAssets(args);
      case 'poly_vault_get_asset': {
        const id = args.assetId || (args.name ? agentCatalog.resolve(args.name).id : null);
        if (!id) throw new AgentError('provide assetId or name');
        const res = agentCatalog.getAssets({ ids: [id], fields: args.fields });
        if (!res.items.length) throw new AgentError(`unknown asset: ${id}`, 'not_found');
        return res.items[0];
      }
      case 'poly_vault_find_for_needs':
        return agentCatalog.findForNeeds(args);
      case 'poly_vault_export_asset':
        return exportAsset(args, session);
      case 'poly_vault_list_exports': {
        const limit = clampLimit(args.limit);
        return { exports: exportsCache.slice(-limit).reverse() };
      }
      default:
        throw new AgentError(`unknown tool: ${name}`, 'method_not_found');
    }
  }

  async function handleMessage(message, sessionId) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      return { payload: rpcError(message && message.id, -32600, 'invalid request'), sessionId };
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id');
    const id = message.id;

    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return { payload: rpcError(id, -32600, 'invalid request'), sessionId };
    }

    const params = message.params || {};

    if (message.method === 'initialize') {
      const session = touch(sessionId, params.clientInfo, 'initialize');
      return {
        sessionId: session.id,
        payload: rpcResult(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
          serverInfo: { name: 'poly-vault', version: getVersion() },
          instructions: SERVER_INSTRUCTIONS,
        }),
      };
    }

    if (message.method === 'ping') {
      return { payload: hasId ? rpcResult(id, {}) : null, sessionId };
    }

    if (message.method === 'notifications/initialized' || !hasId) {
      if (message.method && message.method.startsWith('notifications/')) {
        touch(sessionId);
        return { payload: null, sessionId };
      }
      return { payload: null, sessionId };
    }

    if (message.method === 'tools/list') {
      touch(sessionId);
      return {
        payload: rpcResult(id, { tools: TOOLS }),
        sessionId,
      };
    }

    if (message.method === 'tools/call') {
      const name = params.name;
      const session = touch(sessionId, null, typeof name === 'string' ? name : '');
      try {
        const payload = await callTool(name, params.arguments || {}, session);
        return { payload: rpcResult(id, toolResult(payload)), sessionId: session.id };
      } catch (err) {
        return {
          payload: rpcResult(id, {
            content: [{ type: 'text', text: String((err && err.message) || err) }],
            isError: true,
          }),
          sessionId: session.id,
        };
      }
    }

    if (message.method === 'resources/list') {
      touch(sessionId);
      try {
        return { payload: rpcResult(id, { resources: agentCatalog.resources() }), sessionId };
      } catch (err) {
        return { payload: rpcError(id, -32603, String((err && err.message) || err)), sessionId };
      }
    }

    if (message.method === 'resources/templates/list') {
      return { payload: rpcResult(id, { resourceTemplates: [] }), sessionId };
    }

    if (message.method === 'resources/read') {
      touch(sessionId, null, 'resources/read');
      try {
        return { payload: rpcResult(id, { contents: [agentCatalog.readResource(params.uri)] }), sessionId };
      } catch (err) {
        return { payload: rpcError(id, -32002, String((err && err.message) || err)), sessionId };
      }
    }

    if (message.method === 'prompts/list') {
      return { payload: rpcResult(id, { prompts: [] }), sessionId };
    }

    return { payload: rpcError(id, -32601, `method not found: ${message.method}`), sessionId };
  }

  async function handleRpc(body, sessionHeader) {
    if (Array.isArray(body)) {
      const replies = [];
      let sessionId = sessionHeader;
      for (const message of body) {
        const out = await handleMessage(message, sessionId);
        sessionId = out.sessionId || sessionId;
        if (out.payload) replies.push(out.payload);
      }
      return { payload: replies.length ? replies : null, sessionId };
    }
    return handleMessage(body, sessionHeader);
  }

  function snapshot() {
    const at = now();
    const agents = Array.from(sessions.values())
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, 20)
      .map((session) => ({
        ...session,
        connected: at - session.lastSeenAt < AGENT_TTL_MS,
      }));
    return {
      agents,
      exports: exportsCache.slice(-25).reverse(),
      mcp: { url: mcpUrl, protocolVersion: PROTOCOL_VERSION, tools: TOOLS.length },
    };
  }

  return { handleRpc, closeSession, snapshot, recordExport, catalog: agentCatalog };
}

module.exports = {
  createAgentHub,
  AgentError,
  TOOLS,
  PROTOCOL_VERSION,
  SERVER_INSTRUCTIONS,
  MAX_EXPORTS,
  AGENT_TTL_MS,
  isWithin,
  assertDestination,
  sanitizeSubfolder,
  resolveAsset,
  walkFiles,
  collectSources,
};
