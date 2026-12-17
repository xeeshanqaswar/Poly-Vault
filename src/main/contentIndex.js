'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const archives = require('./archives');

// Indexes every file inside every pack (loose files and archive contents),
// caches one gzip'd manifest per pack, and re-indexes a pack only when one of
// its files changes size or mtime.

const INDEX_VERSION = 3;
const MAX_FILES_PER_UNIT = 250000;
const ARCHIVE_EXT = new Set(['.unitypackage', '.zip', '.rar', '.7z']);
const SKIP_NAME = /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$|\.meta$|(^|\/)__MACOSX\//i;

const TYPES = ['prefab', 'mesh', 'texture', 'audio', 'animation', 'scene', 'script', 'shader', 'material',
  'plugin', 'video', 'font', 'doc', 'data', 'archive', 'other'];
const TYPE_INDEX = new Map(TYPES.map((t, i) => [t, i]));

const EXT_TYPE = {};
const assign = (type, list) => { for (const e of list.split(' ')) EXT_TYPE[e] = type; };
assign('prefab', '.prefab');
assign('mesh', '.fbx .obj .glb .gltf .blend .dae .3ds .max .c4d .mb .ma .abc .lwo .ply .stl .x .dxf .asset_mesh');
assign('texture', '.png .jpg .jpeg .tga .psd .tif .tiff .bmp .gif .exr .hdr .dds .webp .ktx .svg .cubemap');
assign('audio', '.wav .mp3 .ogg .aif .aiff .flac .xm .mod .it .s3m .m4a .wma .bank');
assign('animation', '.anim .controller .overridecontroller .bvh .htr .mask .playable');
assign('scene', '.unity');
assign('script', '.cs .js .boo .asmdef .asmref .py .lua');
assign('shader', '.shader .shadergraph .shadersubgraph .hlsl .cginc .compute .shadervariants .vfx .surfshader');
assign('material', '.mat .physicmaterial .physicsmaterial .mtl .sbsar .terrainlayer');
assign('plugin', '.dll .so .a .aar .jar .bundle .dylib .framework .jslib');
assign('video', '.mp4 .mov .avi .webm .m4v .mpg .mpeg .wmv');
assign('font', '.ttf .otf .fnt .fontsettings');
assign('doc', '.pdf .txt .md .rtf .html .htm .doc .docx .url');
assign('data', '.asset .json .xml .csv .yaml .yml .bytes .lighting .spriteatlas .mixer .guiskin .renderTexture .rendertexture .preset .terraindata');
assign('archive', '.unitypackage .zip .rar .7z .tgz .gz');

function typeOf(p) {
  const ext = path.extname(p).toLowerCase();
  const base = EXT_TYPE[ext] || 'other';
  if (base === 'mesh' && /anim|mocap|motion|@/i.test(p)) return 'animation';
  if (base === 'data' && /preset/i.test(p)) return 'data';
  return base;
}

// Split "Assets/NWH/TrailerHitchModule.cs" into lowercase words, including
// camelCase and digit boundaries.
function pathWords(p) {
  return String(p)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z]{2,})/g, '$1 $2')
    .replace(/([a-zA-Z])(\d)/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const PIPE_RULES = [
  ['URP', (w, s) => w.includes('urp') || w.includes('lwrp') || /universal ?(rp|render|pipeline)/.test(s)],
  ['HDRP', (w, s) => w.includes('hdrp') || /high ?definition ?(rp|render)/.test(s)],
  ['Built-in', (w, s) => w.includes('birp') || w.includes('brp') || /built ?in ?(rp|render|pipeline|shaders?)/.test(s) || /\bbuiltin\b/.test(s) || /standard ?(rp|render ?pipeline)/.test(s)],
];

function summarize(files, sources) {
  const counts = {};
  let totalBytes = 0;
  const pipeEvidence = {};
  const scenes = [];
  const largest = [];
  let mobileHints = 0;
  let srpAssets = 0;
  for (const f of files) {
    if (/\.(shadergraph|shadersubgraph|vfx)$/i.test(f.path) || /Packages\/com\.unity\.render-pipelines/i.test(f.path)) srpAssets += 1;
    const type = f.type;
    counts[type] = (counts[type] || 0) + 1;
    totalBytes += f.size || 0;
    const words = pathWords(f.path);
    const joined = words.join(' ');
    for (const [name, test] of PIPE_RULES) {
      if (test(words, joined)) {
        if (!pipeEvidence[name]) pipeEvidence[name] = { count: 0, example: f.path };
        pipeEvidence[name].count += 1;
      }
    }
    if (type === 'scene') scenes.push(f.path);
    if (/(^|\s)mobile(\s|$)/.test(joined)) mobileHints += 1;
    if (largest.length < 5 || f.size > largest[largest.length - 1].size) {
      largest.push({ path: f.path, size: f.size });
      largest.sort((a, b) => b.size - a.size);
      if (largest.length > 5) largest.pop();
    }
  }
  const unityVersions = new Set();
  let publisher = null;
  let storeTitle = null;
  let storeVersion = null;
  let storeCategory = null;
  let assetStoreId = null;
  for (const s of sources) {
    const m = s.packageMeta;
    if (m) {
      if (m.unity_version) unityVersions.add(String(m.unity_version));
      if (m.publisher && m.publisher.label && !publisher) publisher = m.publisher.label;
      if (m.title && !storeTitle) storeTitle = m.title;
      if (m.version && !storeVersion) storeVersion = m.version;
      if (m.category && m.category.label && !storeCategory) storeCategory = m.category.label;
      if (m.id && !assetStoreId) assetStoreId = String(m.id);
    }
    for (const v of s.versionHints || []) unityVersions.add(v);
    for (const p of s.pipelineHints || []) {
      if (!pipeEvidence[p]) pipeEvidence[p] = { count: 0, example: s.file };
      pipeEvidence[p].count += 1;
    }
  }
  const demo = scenes.filter((p) => /demo|example|sample|showcase|preview|test/i.test(p));
  return {
    fileCount: files.length,
    totalBytes,
    counts,
    pipelines: Object.keys(pipeEvidence).sort(),
    pipelineEvidence: pipeEvidence,
    unityVersions: Array.from(unityVersions).sort(),
    publisher,
    storeTitle,
    storeVersion,
    storeCategory,
    assetStoreId,
    demoScenes: (demo.length ? demo : scenes).slice(0, 8),
    sceneCount: scenes.length,
    largestFiles: largest.map((l) => ({ path: l.path, sizeMB: Math.round((l.size / 1048576) * 10) / 10 })),
    mobileHints: mobileHints > 0,
    srpAssets,
    archives: sources.filter((s) => s.format !== 'folder').map((s) => ({ file: s.file, format: s.format, entries: s.entries, error: s.error })),
  };
}

const CONTENT_FILES = /(^|\/)(ProjectVersion\.txt|package\.json|manifest\.json)$/i;

function hintsFromContent(content) {
  const versions = [];
  const pipelines = [];
  for (const [p, text] of Object.entries(content || {})) {
    if (/ProjectVersion\.txt$/i.test(p)) {
      const m = /m_EditorVersion:\s*(\S+)/.exec(text);
      if (m) versions.push(m[1]);
    } else {
      try {
        const json = JSON.parse(text);
        if (json.unity) versions.push(`${json.unity}${json.unityRelease ? `.${json.unityRelease}` : ''}+`);
        const deps = json.dependencies || {};
        if (deps['com.unity.render-pipelines.universal']) pipelines.push('URP');
        if (deps['com.unity.render-pipelines.high-definition']) pipelines.push('HDRP');
      } catch (_) { /* not JSON */ }
    }
  }
  return { versions, pipelines };
}

function walk(root, out = [], rel = '') {
  if (out.length >= MAX_FILES_PER_UNIT) return out;
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
    if (out.length >= MAX_FILES_PER_UNIT) break;
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (e.name.startsWith('.') || e.name === '__MACOSX') continue;
      walk(root, out, r);
    } else if (e.isFile()) {
      if (SKIP_NAME.test(r)) continue;
      try {
        const st = fs.statSync(path.join(root, r));
        out.push({ rel: r, size: st.size, mtime: Math.floor(st.mtimeMs) });
      } catch (_) { /* vanished */ }
    }
  }
  return out;
}

function signatureOf(localFiles) {
  const h = crypto.createHash('sha1');
  h.update(String(INDEX_VERSION));
  for (const f of localFiles) h.update(`${f.rel}\0${f.size}\0${f.mtime}\n`);
  return h.digest('hex');
}

async function indexArchive(abs, rel, push) {
  const ext = path.extname(abs).toLowerCase();
  const source = { file: rel, format: ext.slice(1), entries: 0 };
  const addInner = (prefix, inner, size) => {
    if (SKIP_NAME.test(inner)) return;
    push(`${prefix}::${inner}`, size);
    source.entries += 1;
  };
  try {
    if (ext === '.unitypackage') {
      const res = await archives.readUnityPackage(fs.createReadStream(abs, { highWaterMark: 1 << 20 }), (p) => CONTENT_FILES.test(p));
      for (const f of res.files) addInner(rel, f.path, f.size);
      source.packageMeta = res.meta;
      const hints = hintsFromContent(res.content);
      source.versionHints = hints.versions;
      source.pipelineHints = hints.pipelines;
      if (res.error) source.error = res.error;
      return source;
    }
    if (ext === '.zip') {
      const entries = archives.readZipDirectory(abs);
      const content = {};
      source.nested = [];
      for (const e of entries) {
        addInner(rel, e.name, e.size);
        if (CONTENT_FILES.test(e.name) && e.size <= 65536) {
          try {
            content[e.name] = (await archives.readStreamToBuffer(archives.zipEntryStream(abs, e))).toString('utf8');
          } catch (_) { /* unreadable entry */ }
        }
      }
      for (const e of entries.filter((x) => /\.unitypackage$/i.test(x.name))) {
        const res = await archives.readUnityPackage(archives.zipEntryStream(abs, e), (p) => CONTENT_FILES.test(p));
        const prefix = `${rel}::${e.name}`;
        for (const f of res.files) addInner(prefix, f.path, f.size);
        source.nested.push({ file: e.name, entries: res.files.length, packageMeta: res.meta, error: res.error });
        Object.assign(content, res.content);
      }
      const hints = hintsFromContent(content);
      source.versionHints = hints.versions;
      source.pipelineHints = hints.pipelines;
      const nestedMeta = source.nested.find((n) => n.packageMeta);
      if (nestedMeta) source.packageMeta = nestedMeta.packageMeta;
      return source;
    }
    const res = await archives.listWithBsdtar(abs);
    for (const f of res.files) addInner(rel, f.path, f.size);
    if (res.error && !res.files.length) source.error = res.error;
    source.nested = [];
    for (const f of res.files.filter((x) => /\.unitypackage$/i.test(x.path))) {
      const inner = await archives.readUnityPackage(archives.bsdtarEntryStream(abs, f.path));
      for (const g of inner.files) addInner(`${rel}::${f.path}`, g.path, g.size);
      source.nested.push({ file: f.path, entries: inner.files.length, packageMeta: inner.meta, error: inner.error });
    }
    const nestedMeta = source.nested.find((n) => n.packageMeta);
    if (nestedMeta) source.packageMeta = nestedMeta.packageMeta;
    return source;
  } catch (err) {
    source.error = String((err && err.message) || err);
    return source;
  }
}

/**
 * Indexes one pack folder. Returns null when the signature is unchanged.
 */
async function indexUnit(unit, prevSig) {
  const local = walk(unit.folder);
  const sig = signatureOf(local);
  if (prevSig && prevSig === sig) return null;
  const files = [];
  const push = (p, size) => {
    if (files.length < MAX_FILES_PER_UNIT) files.push({ path: p, size, type: typeOf(p) });
  };
  const sources = [{ file: '', format: 'folder', entries: 0 }];
  const localContent = {};
  for (const f of local) {
    push(f.rel, f.size);
    sources[0].entries += 1;
    const ext = path.extname(f.rel).toLowerCase();
    if (ARCHIVE_EXT.has(ext)) {
      sources.push(await indexArchive(path.join(unit.folder, f.rel), f.rel, push));
    } else if (CONTENT_FILES.test(f.rel) && f.size <= 65536) {
      try { localContent[f.rel] = fs.readFileSync(path.join(unit.folder, f.rel), 'utf8'); } catch (_) { /* unreadable */ }
    }
  }
  const hints = hintsFromContent(localContent);
  sources[0].versionHints = hints.versions;
  sources[0].pipelineHints = hints.pipelines;
  return {
    v: INDEX_VERSION,
    id: unit.id,
    libraryId: unit.libraryId,
    rel: unit.rel,
    sig,
    indexedAt: new Date().toISOString(),
    files: files.map((f) => [f.path, f.size, TYPE_INDEX.get(f.type)]),
    summary: summarize(files, sources),
  };
}

/**
 * @param {object} opts
 * @param {string} opts.cacheDir
 * @param {() => Array<{id:string, libraryId:string, rel:string, folder:string}>} opts.getUnits
 * @param {number} [opts.concurrency]
 * @param {(event:object)=>void} [opts.onChange]
 */
function createContentIndexer({ cacheDir, getUnits, concurrency = 2, onChange }) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const summaryFile = path.join(cacheDir, 'summaries.json');
  let summaries = {};
  try {
    const data = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
    if (data.v === INDEX_VERSION) summaries = data.units || {};
  } catch (_) { /* first run */ }

  const state = { running: false, queued: 0, done: 0, total: 0, current: [], startedAt: null, finishedAt: null, errors: 0 };
  let generation = 0;
  let filesCache = null;
  let rerun = false;
  let saveTimer = null;
  const retried = new Set();

  const manifestPath = (id) => path.join(cacheDir, `${id.replace(/[^a-z0-9_-]/gi, '_')}.json.gz`);

  function saveSummaries() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const tmp = `${summaryFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: INDEX_VERSION, units: summaries }));
      fs.renameSync(tmp, summaryFile);
    }, 500);
  }

  async function run() {
    if (state.running) {
      rerun = true;
      return;
    }
    state.running = true;
    state.startedAt = new Date().toISOString();
    state.errors = 0;
    do {
      rerun = false;
      const units = getUnits();
      const liveIds = new Set(units.map((u) => u.id));
      for (const id of Object.keys(summaries)) {
        if (!liveIds.has(id)) {
          delete summaries[id];
          try { fs.unlinkSync(manifestPath(id)); } catch (_) { /* gone */ }
          generation += 1;
        }
      }
      const queue = units.slice();
      state.total = units.length;
      state.done = 0;
      state.queued = queue.length;
      const lane = async () => {
        while (queue.length) {
          const unit = queue.shift();
          state.queued = queue.length;
          state.current.push(unit.rel);
          try {
            const prev = summaries[unit.id];
            // Archives that failed to read are retried once per app start.
            const failed = prev && !retried.has(unit.id) && (prev.summary.archives || []).some((a) => a.error);
            if (failed) retried.add(unit.id);
            const hasManifest = prev && !failed && fs.existsSync(manifestPath(unit.id));
            const manifest = await indexUnit(unit, hasManifest ? prev.sig : null);
            if (manifest) {
              fs.writeFileSync(manifestPath(unit.id), zlib.gzipSync(JSON.stringify(manifest)));
              summaries[unit.id] = { sig: manifest.sig, rel: unit.rel, libraryId: unit.libraryId, indexedAt: manifest.indexedAt, summary: manifest.summary };
              generation += 1;
              filesCache = null;
              saveSummaries();
              if (onChange) onChange({ type: 'unit', id: unit.id });
            }
          } catch (err) {
            state.errors += 1;
            if (process.env.ASSETVAULT_DEBUG) console.warn('[content-index]', unit.rel, err);
          } finally {
            state.current = state.current.filter((r) => r !== unit.rel);
            state.done += 1;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, lane));
    } while (rerun);
    state.running = false;
    state.finishedAt = new Date().toISOString();
    saveSummaries();
    if (onChange) onChange({ type: 'done' });
  }

  let scheduleTimer = null;
  function schedule(delayMs = 1500) {
    clearTimeout(scheduleTimer);
    scheduleTimer = setTimeout(() => { run().catch(() => {}); }, delayMs);
  }

  function summaryOf(id) {
    const s = summaries[id];
    return s ? s.summary : null;
  }

  function readManifest(id) {
    try {
      return JSON.parse(zlib.gunzipSync(fs.readFileSync(manifestPath(id))).toString('utf8'));
    } catch (_) {
      return null;
    }
  }

  // All indexed file paths, for content search. Kept in memory once loaded
  // and dropped whenever any manifest changes.
  function allFiles() {
    if (filesCache && filesCache.generation === generation) return filesCache;
    const units = [];
    for (const id of Object.keys(summaries)) {
      const m = readManifest(id);
      if (!m) continue;
      const paths = new Array(m.files.length);
      const words = new Array(m.files.length);
      const sizes = new Array(m.files.length);
      const types = new Uint8Array(m.files.length);
      for (let i = 0; i < m.files.length; i += 1) {
        const [p, size, t] = m.files[i];
        paths[i] = p;
        sizes[i] = size;
        types[i] = t;
        const leaf = p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('::') + 1) + 1);
        words[i] = ` ${pathWords(leaf).join(' ')} | ${pathWords(p.slice(0, p.length - leaf.length)).join(' ')} `;
      }
      units.push({ id, paths, words, sizes, types });
    }
    filesCache = { generation, units };
    return filesCache;
  }

  function status() {
    return {
      running: state.running,
      indexedPacks: Object.keys(summaries).length,
      done: state.done,
      total: state.total,
      current: state.current.slice(0, 4),
      errors: state.errors,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
    };
  }

  return { schedule, run, summaryOf, readManifest, allFiles, status, generation: () => generation };
}

module.exports = {
  TYPES,
  typeOf,
  pathWords,
  indexUnit,
  summarize,
  createContentIndexer,
  INDEX_VERSION,
};
