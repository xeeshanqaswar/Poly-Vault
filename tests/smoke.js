'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const { scanLibrary } = require('../src/main/library');
const { startBridge, pruneJobs, JOB_STATES } = require('../src/main/bridgeServer');
const { createEnrichment, mergeMetaEntry } = require('../src/main/enrichment');
const { JsonStore } = require('../src/main/store');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'assetvault-smoke-'));

function write(rel, content) {
  const p = path.join(ROOT, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

// Nested fixture:
//   MyAssets
//     3d
//       Props
//         Furniture
//           Chair   -> preview.png + chair.fbx   (deep asset, importable mesh)
//           Vase    -> preview.jpg + vase.obj    (asset)
//       Vehicles
//         Car       -> preview.webp only         (not importable)
//     2d
//       GrassTex    -> preview.jpg + grass.png   (texture, importable)
//       Pack        -> preview.gif + sheet.unitypackage (unitypackage)
//     .git/config   (ignored)
//     Unused/       -> empty container, skipped
write('MyAssets/3d/Props/Furniture/Chair/preview.png', 'fake-png');
write('MyAssets/3d/Props/Furniture/Chair/chair.fbx', 'fake-fbx');
write('MyAssets/3d/Props/Furniture/Chair/readme.txt', 'hi');
write('MyAssets/3d/Props/Furniture/Vase/preview.jpg', 'fake-jpg');
write('MyAssets/3d/Props/Furniture/Vase/vase.obj', 'fake-obj');
write('MyAssets/3d/Vehicles/Car/preview.webp', 'fake-webp');
write('MyAssets/2d/GrassTex/preview.jpg', 'fake-jpg');
write('MyAssets/2d/GrassTex/grass.png', 'fake-png-tex');
write('MyAssets/2d/Pack/preview.gif', 'fake-gif');
write('MyAssets/2d/Pack/sheet.unitypackage', 'fake-pkg');
write('MyAssets/.git/config', '[core]');

const LIB_ROOT = path.join(ROOT, 'MyAssets');
const tagsGetter = () => [];
const lib = scanLibrary({ id: 'lib1', name: 'MyAssets', path: LIB_ROOT }, { getTags: tagsGetter });

assert.strictEqual(lib.totalAssets, 5, 'total asset count');

// Tree: 2d + 3d top-level containers
const names = (nodes) => nodes.map((n) => n.name).sort();
assert.deepStrictEqual(names(lib.tree), ['2d', '3d']);

const c3d = lib.tree.find((n) => n.name === '3d');
assert.strictEqual(c3d.type, 'container');
assert.strictEqual(c3d.count, 3);
const props = c3d.children.find((n) => n.name === 'Props');
const vehicles = c3d.children.find((n) => n.name === 'Vehicles');
const furniture = props.children.find((n) => n.name === 'Furniture');
assert.deepStrictEqual(names(furniture.children), ['Chair', 'Vase']);
assert.deepStrictEqual(names(vehicles.children), ['Car']);

// Flattened assets
const byName = (n) => lib.assets.find((a) => a.name === n);

const chair = byName('Chair');
assert.strictEqual(chair.relPath, '3d/Props/Furniture/Chair');
assert.strictEqual(chair.category, '3d/Props/Furniture');
assert.ok(chair.importable, 'Chair importable');
assert.strictEqual(chair.kind, 'mesh');
assert.ok(chair.preview && chair.preview.rel === 'preview.png');

const car = byName('Car');
assert.strictEqual(car.importable, false, 'Car not importable');

const pack = byName('Pack');
assert.strictEqual(pack.kind, 'unitypackage');

// New scanner metadata
assert.ok(typeof chair.created === 'string' && chair.created.length > 0, 'asset created date present');
assert.ok(typeof chair.updated === 'string' && chair.updated.length > 0, 'asset updated date present');
assert.strictEqual(c3d.assetCount, 3, 'container asset count');
assert.strictEqual(c3d.fileCount, 6, 'container file count (Chair 3 + Vase 2 + Car 1)');
assert.strictEqual(c3d.sizeBytes > 0, true, 'container size aggregated');
assert.strictEqual(c3d.kindCounts.mesh, 2, 'container mesh kind count (Chair fbx + Vase obj)');
assert.deepStrictEqual(c3d.tags, [], 'container tag aggregation starts empty');
assert.ok(typeof c3d.created === 'string' && c3d.created.length > 0, 'container created date present');

console.log(`scan ok: ${lib.totalAssets} assets, nested depth ok`);

// Test pruneJobs keeps active jobs and caps terminal jobs
const testJobs = [
  { id: '1', status: JOB_STATES.DONE },
  { id: '2', status: JOB_STATES.FAILED },
  { id: '3', status: JOB_STATES.DONE },
  { id: '4', status: JOB_STATES.PENDING },
  { id: '5', status: JOB_STATES.PROCESSING },
];
const pruned = pruneJobs(testJobs, 2);
assert.strictEqual(pruned.length, 4, 'prunes oldest terminal job (1) and keeps last 2 terminal + 2 active');
assert.deepStrictEqual(pruned.map((j) => j.id), ['2', '3', '4', '5'], 'retains newest terminal jobs and all active jobs');

// ---- bridge ----
(async () => {
  // ---- enrichment engine (fake store lookup, no network) ----
  const metaDB = {};
  const tagDB = {};
  let lookups = 0;
  const eng = createEnrichment({
    getMeta: (p) => metaDB[p] || null,
    setMeta: (p, entry) => {
      metaDB[p] = mergeMetaEntry(metaDB[p], entry, '2026-01-01T00:00:00.000Z');
      return metaDB[p];
    },
    getTags: (p) => tagDB[p] || [],
    setTags: (entries) => {
      for (const e of entries) {
        if (!e.tags || !e.tags.length) delete tagDB[e.path];
        else tagDB[e.path] = e.tags;
      }
    },
    lookup: async (name) => {
      lookups += 1;
      if (name === 'Chair') {
        return { found: true, name: 'Wooden Chair', url: 'https://store/p/1', category: '3D > Furniture', description: 'A low poly wooden chair with a fabric seat.' };
      }
      if (name === 'Ghost') throw new Error('network down');
      return { found: false };
    },
  });
  const waitIdle = async () => {
    for (let i = 0; i < 300; i += 1) {
      if (eng.status().state === 'idle') return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return false;
  };

  const freshItems = [
    { path: 'E:\\Lib\\Chair', name: 'Chair' },
    { path: 'E:\\Lib\\Ghost', name: 'Ghost' },
    { path: 'E:\\Lib\\Mystery', name: 'Mystery' },
  ];
  assert.strictEqual(eng.request(freshItems), 3, 'enrichment queues every new asset');
  assert.strictEqual(await waitIdle(), true, 'enrichment drains back to idle');
  assert.strictEqual(lookups, 3, 'each new asset looked up exactly once');
  assert.strictEqual(metaDB['E:\\Lib\\Chair'].found, true, 'found flag persisted');
  assert.ok(metaDB['E:\\Lib\\Chair'].description.includes('low poly'), 'fetched description persisted');
  assert.deepStrictEqual(tagDB['E:\\Lib\\Chair'], ['furniture', 'low-poly'], 'tags derived from description + category');
  assert.strictEqual(metaDB['E:\\Lib\\Ghost'].found, false, 'failed lookup recorded as not-found');

  // A hand-entered link survives a later lookup; a found link is kept otherwise.
  const manual = mergeMetaEntry({ url: 'https://example.com/mine', urlManual: true }, { url: 'https://assetstore.unity.com/x', found: true });
  assert.strictEqual(manual.url, 'https://example.com/mine', 'manual link not overwritten');
  assert.strictEqual(manual.urlManual, true);
  const auto = mergeMetaEntry({ url: 'https://assetstore.unity.com/old' }, { url: 'https://assetstore.unity.com/new', found: true });
  assert.strictEqual(auto.url, 'https://assetstore.unity.com/new', 'found link refreshed');
  assert.strictEqual(tagDB['E:\\Lib\\Ghost'], undefined, 'no tags invented when the lookup fails');
  assert.strictEqual(eng.request(freshItems), 0, 'already-enriched assets are never re-fetched');

  lookups = 0;
  assert.strictEqual(eng.request(freshItems, { force: true }), 2, 'force retries only the not-found assets');
  assert.strictEqual(await waitIdle(), true);
  assert.strictEqual(lookups, 2, 'force skips assets that already have a store description');

  const jobsStore = new JsonStore(path.join(ROOT, 'jobs.json'), { jobs: [] });
  const tagsStore = new JsonStore(path.join(ROOT, 'tags.json'), { tags: {} });
  const metaStore = new JsonStore(path.join(ROOT, 'meta.json'), { meta: {} });
  const tagMap = () => tagsStore.get('tags') || {};
  const metaMap = () => metaStore.get('meta') || {};
  const favDB = {};

  const store = {
    name: 'Poly Vault',
    version: '0.3.0',
    libraries: [{ id: 'lib1', name: 'MyAssets', path: LIB_ROOT }],
    jobs: jobsStore.get('jobs'),
  };
  const port = 7411;
  const agentExports = [];
  const bridge = startBridge({
    host: '127.0.0.1',
    port,
    getState: () => store,
    agentExports: {
      getAll: () => agentExports,
      add: (record) => { agentExports.push(record); },
    },
    tags: {
      getAll: tagMap,
      set: (p, list) => {
        const all = tagMap();
        const key = path.resolve(p);
        if (!list.length) delete all[key];
        else all[key] = list;
        tagsStore.set('tags', all);
        return all[key];
      },
      applyBulk: (entries) => {
        const all = tagMap();
        for (const e of entries) {
          const key = path.resolve(e.path);
          if (!e.tags || !e.tags.length) delete all[key];
          else all[key] = e.tags;
        }
        tagsStore.set('tags', all);
        return entries.length;
      },
    },
    favorites: {
      getAll: () => favDB,
      set: (p, favorite) => {
        if (favorite) favDB[path.resolve(p)] = true;
        else delete favDB[path.resolve(p)];
        return !!favDB[path.resolve(p)];
      },
    },
    meta: {
      getAll: metaMap,
      set: (p, description) => {
        const all = metaMap();
        const key = path.resolve(p);
        if (!description && !(all[key] && all[key].url)) delete all[key];
        else all[key] = { ...(all[key] || {}), description: description || '' };
        metaStore.set('meta', all);
        return all[key] ? all[key].description : '';
      },
      setUrl: (p, url) => {
        const all = metaMap();
        const key = path.resolve(p);
        const next = { ...(all[key] || {}) };
        if (url) Object.assign(next, { url, urlManual: true });
        else { delete next.url; delete next.urlManual; }
        all[key] = next;
        metaStore.set('meta', all);
        return next.url || '';
      },
    },
    update: {
      run: async () => {
        const t = tagMap();
        const m = metaMap();
        const libs = store.libraries.map((l) =>
          scanLibrary(l, {
            getTags: (p) => t[path.resolve(p)] || [],
            getMeta: (p) => (m[path.resolve(p)] || {}).description || '',
          })
        );
        return { libraries: libs, targets: [] };
      },
    },
    enrichment: {
      request: () => 0,
      status: () => ({ state: 'idle', pending: 0, active: 0, done: 0, message: '' }),
    },
  });
  await bridge.listen();
  const base = `http://127.0.0.1:${port}`;

  const status = await (await fetch(`${base}/api/status`)).json();
  assert.strictEqual(status.ok, true);
  assert.strictEqual(status.libraryCount, 1);

  const libData = await (await fetch(`${base}/api/library`)).json();
  const scan = libData.libraries[0];
  assert.strictEqual(scan.assets.length, 5);
  assert.strictEqual(scan.assets.filter((a) => a.tags.length === 0).length, 5);

  const chairLive = scan.assets.find((a) => a.name === 'Chair');
  const prev = await fetch(`${base}/api/preview?path=${encodeURIComponent(chairLive.preview.path)}`);
  assert.strictEqual(prev.status, 200);
  const prevEtag = prev.headers.get('etag');
  assert.ok(prevEtag && prevEtag.startsWith('W/"'), 'preview carries a weak ETag');
  assert.match(prev.headers.get('cache-control') || '', /private/, 'preview is privately cacheable');
  await prev.arrayBuffer();

  const revalidate = await fetch(`${base}/api/preview?path=${encodeURIComponent(chairLive.preview.path)}`, {
    headers: { 'If-None-Match': prevEtag },
  });
  assert.strictEqual(revalidate.status, 304, 'unchanged preview revalidates to 304');
  assert.strictEqual((await revalidate.text()).length, 0, '304 carries no body');

  const byDate = await fetch(`${base}/api/preview?path=${encodeURIComponent(chairLive.preview.path)}`, {
    headers: { 'If-Modified-Since': prev.headers.get('last-modified') || '' },
  });
  assert.strictEqual(byDate.status, 304, 'If-Modified-Since also revalidates to 304');

  const outside = await fetch(`${base}/api/preview?path=${encodeURIComponent(path.join(ROOT, 'outside.png'))}`);
  assert.strictEqual(outside.status, 403, 'paths outside library rejected');

  // Tags round-trip
  const put = await fetch(`${base}/api/tags`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: chairLive.folder, tags: ['Wood', 'Furniture', '  ', 'wood'] }),
  });
  const putJson = await put.json();
  assert.strictEqual(putJson.ok, true);
  assert.deepStrictEqual(putJson.tags, ['wood', 'furniture'], 'tags normalized + deduped by set');

  const tagPut = await fetch(`${base}/api/tags`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: path.join(ROOT, 'outside.png'), tags: ['x'] }),
  });
  assert.strictEqual(tagPut.status, 403, 'tagging outside library rejected');

  const tagsAfter = await (await fetch(`${base}/api/tags`)).json();
  assert.ok(tagsAfter.tags[path.resolve(chairLive.folder)], 'tag stored by resolved path');

  // Meta (description) round-trip
  const metaPut = await fetch(`${base}/api/meta`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: chairLive.folder, description: 'A wooden chair with thin legs' }),
  });
  const metaPutJson = await metaPut.json();
  assert.strictEqual(metaPut.status, 200);
  assert.strictEqual(metaPutJson.description, 'A wooden chair with thin legs');

  const metaPutWrap = await fetch(`${base}/api/meta`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: c3d.path, description: 'All vehicles and props' }),
  });
  assert.strictEqual(metaPutWrap.status, 200);

  const metaOutside = await fetch(`${base}/api/meta`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: path.join(ROOT, 'outside.png'), description: 'nope' }),
  });
  assert.strictEqual(metaOutside.status, 403, 'meta edit outside library rejected');

  const metaAfter = await (await fetch(`${base}/api/meta`)).json();
  assert.strictEqual(metaAfter.meta[path.resolve(chairLive.folder)].description, 'A wooden chair with thin legs');

  // Favorites round-trip
  const putFav = (body) => fetch(`${base}/api/favorites`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const favList = async () => (await (await fetch(`${base}/api/favorites`)).json()).favorites;
  const favOn = await (await putFav({ path: chairLive.folder, favorite: true })).json();
  assert.strictEqual(favOn.favorite, true);
  assert.strictEqual((await favList())[path.resolve(chairLive.folder)], true, 'favorite stored');
  const favOutside = await putFav({ path: path.join(ROOT, 'outside.png'), favorite: true });
  assert.strictEqual(favOutside.status, 403, 'favorite outside library rejected');
  await putFav({ path: chairLive.folder, favorite: false });
  assert.deepStrictEqual(await favList(), {}, 'favorite removed');

  // Source link: a url-only PUT stores the link and keeps the description
  const putUrl = (body) => fetch(`${base}/api/meta`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: chairLive.folder, ...body }),
  });
  const linkRes = await putUrl({ url: 'https://example.com/chair' });
  const linkJson = await linkRes.json();
  assert.strictEqual(linkRes.status, 200);
  assert.strictEqual(linkJson.url, 'https://example.com/chair');
  assert.strictEqual(linkJson.description, 'A wooden chair with thin legs', 'url-only PUT keeps description');
  const badLink = await putUrl({ url: 'javascript:alert(1)' });
  assert.strictEqual(badLink.status, 400, 'non-http link rejected');
  const linkMeta = (await (await fetch(`${base}/api/meta`)).json()).meta[path.resolve(chairLive.folder)];
  assert.strictEqual(linkMeta.url, 'https://example.com/chair');
  assert.strictEqual(linkMeta.urlManual, true);
  const clearLink = await (await putUrl({ url: '' })).json();
  assert.strictEqual(clearLink.url, '', 'empty url clears the link');
  assert.strictEqual(clearLink.description, 'A wooden chair with thin legs');

  const rescanned = await (await fetch(`${base}/api/library`)).json();
  const chairTagged = rescanned.libraries[0].assets.find((a) => a.name === 'Chair');
  assert.deepStrictEqual(chairTagged.tags, ['wood', 'furniture'], 'tags flow into scan results');
  assert.strictEqual(chairTagged.description, 'A wooden chair with thin legs', 'description flows into asset scan');
  const rescanTree3d = rescanned.libraries[0].tree.find((n) => n.name === '3d');
  assert.deepStrictEqual(rescanTree3d.tags, ['furniture', 'wood'], 'container aggregates descendant tags');
  assert.strictEqual(rescanTree3d.description, 'All vehicles and props', 'description flows into container scan');

  // Enrichment status endpoint
  const enrichStatus = await (await fetch(`${base}/api/enrichment`)).json();
  assert.strictEqual(enrichStatus.ok, true);
  assert.strictEqual(enrichStatus.status.state, 'idle');

  // Scoped update endpoint (scans + returns targets)
  const updateRes = await fetch(`${base}/api/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: { type: 'library', libId: 'lib1' } }),
  });
  const updateJson = await updateRes.json();
  assert.strictEqual(updateJson.ok, true);
  assert.strictEqual(updateJson.libraries.length, 1);
  assert.deepStrictEqual(Array.isArray(updateJson.targets), true);
  assert.strictEqual(updateJson.status.state, 'idle');

  // Bulk tag apply (folder cascade: folder + descendant assets in one call)
  const cascade = await fetch(`${base}/api/tags/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths: [chairLive.folder, byName('Vase').folder], add: ['indoor'], remove: ['wood'] }),
  });
  const cascadeJson = await cascade.json();
  assert.strictEqual(cascadeJson.ok, true);
  assert.strictEqual(cascadeJson.count, 2);
  const cascadeTags = await (await fetch(`${base}/api/tags`)).json();
  const chairCascade = cascadeTags.tags[path.resolve(chairLive.folder)];
  const vaseCascade = cascadeTags.tags[path.resolve(byName('Vase').folder)];
  assert.deepStrictEqual(chairCascade, ['furniture', 'indoor'], 'bulk apply merges add + removes remove');
  assert.deepStrictEqual(vaseCascade, ['indoor'], 'bulk apply sets tag on every listed path');

  const applyOutside = await fetch(`${base}/api/tags/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths: [path.join(ROOT, 'outside.png')], add: ['x'] }),
  });
  assert.strictEqual(applyOutside.status, 403, 'bulk tag apply outside library rejected');

  const applyBad = await fetch(`${base}/api/tags/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths: [] }),
  });
  assert.strictEqual(applyBad.status, 400, 'bulk apply with no paths rejected');

  // Restore chair tags for the job assertion below
  await fetch(`${base}/api/tags`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: chairLive.folder, tags: ['wood', 'furniture'] }),
  });

  // Job with tags
  const jobRes = await fetch(`${base}/api/import-job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetId: chair.id,
      assetName: chair.name,
      category: chair.category,
      libraryName: 'MyAssets',
      assetFolder: chair.folder,
      tags: chairTagged.tags,
      importables: chair.importables,
    }),
  });
  assert.strictEqual(jobRes.status, 201);
  const { job } = await jobRes.json();
  assert.strictEqual(job.status, 'pending');
  assert.deepStrictEqual(job.tags, ['wood', 'furniture']);

  const active = await (await fetch(`${base}/api/unity/import-jobs`)).json();
  assert.strictEqual(active.jobs.length, 1);
  assert.strictEqual(active.jobs[0].id, job.id);

  const proc = await fetch(`${base}/api/unity/import-jobs/${job.id}/processing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'extracting package' }),
  });
  assert.strictEqual(proc.status, 200);
  const activeProc = await (await fetch(`${base}/api/unity/import-jobs`)).json();
  assert.strictEqual(activeProc.jobs.length, 1);
  assert.strictEqual(activeProc.jobs[0].status, 'processing');

  const failed = await fetch(`${base}/api/unity/import-jobs/${job.id}/failed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'Unity import failed' }),
  });
  assert.strictEqual(failed.status, 200);
  const activeFailed = await (await fetch(`${base}/api/unity/import-jobs`)).json();
  assert.strictEqual(activeFailed.jobs.length, 1, 'failed jobs stay visible so Unity can retry them');
  assert.strictEqual(activeFailed.jobs[0].status, 'failed');

  const retried = await fetch(`${base}/api/unity/import-jobs/${job.id}/retry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'retry requested' }),
  });
  assert.strictEqual(retried.status, 200);
  const activeRetry = await (await fetch(`${base}/api/unity/import-jobs`)).json();
  assert.strictEqual(activeRetry.jobs[0].status, 'pending', 'retry puts the same job back in the queue');

  const done = await fetch(`${base}/api/unity/import-jobs/${job.id}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ note: 'ok' }),
  });
  assert.strictEqual(done.status, 200);

  const activeAfter = await (await fetch(`${base}/api/unity/import-jobs`)).json();
  assert.strictEqual(activeAfter.jobs.length, 0, 'job terminal');

  // Re-importing after completion succeeds and creates a new pending job
  const reimportRes = await fetch(`${base}/api/import-job`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      assetId: chair.id,
      assetName: chair.name,
      category: chair.category,
      libraryName: 'MyAssets',
      assetFolder: chair.folder,
      tags: ['wood'],
      importables: chair.importables,
    }),
  });
  assert.strictEqual(reimportRes.status, 201);
  const { job: reimportJob } = await reimportRes.json();
  assert.strictEqual(reimportJob.status, 'pending');
  assert.notStrictEqual(reimportJob.id, job.id);
  const activeReimport = await (await fetch(`${base}/api/unity/import-jobs`)).json();
  assert.strictEqual(activeReimport.jobs.length, 1);
  assert.strictEqual(activeReimport.jobs[0].id, reimportJob.id);

  // ---- coding agents over MCP ----
  const mcp = async (payload) => {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(payload),
    });
    return { res, json: await res.json() };
  };

  const init = await mcp({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'smoke-agent', version: '1.0.0' },
      capabilities: {},
    },
  });
  assert.strictEqual(init.res.status, 200);
  assert.ok(init.res.headers.get('mcp-session-id'), 'MCP session id header');
  assert.strictEqual(init.json.result.serverInfo.name, 'poly-vault');

  const toolsRes = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const toolNames = toolsRes.json.result.tools.map((t) => t.name);
  for (const name of [
    'poly_vault_list_libraries',
    'poly_vault_search_assets',
    'poly_vault_get_asset',
    'poly_vault_export_asset',
    'poly_vault_list_exports',
  ]) {
    assert.ok(toolNames.includes(name), `MCP tool ${name}`);
  }

  const callTool = async (id, name, args) => {
    const out = await mcp({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    const result = out.json.result;
    let payload = result.structuredContent;
    if (!payload) {
      const text = result.content && result.content[0] ? result.content[0].text : '';
      try {
        payload = JSON.parse(text);
      } catch (_) {
        payload = { error: text };
      }
    }
    return { result, payload };
  };

  const search = await callTool(3, 'poly_vault_search_assets', { query: 'chair' });
  assert.ok(search.payload.total >= 1, 'search finds the chair');
  assert.strictEqual(search.payload.items[0].name, 'Chair');

  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'assetvault-export-'));
  const exported = await callTool(4, 'poly_vault_export_asset', { name: 'Chair', destination: exportDir });
  assert.strictEqual(exported.result.isError, undefined);
  assert.strictEqual(exported.payload.copied, 1, 'only importable files are exported');
  assert.ok(fs.existsSync(path.join(exportDir, 'Chair', 'chair.fbx')), 'mesh copied into the project');

  const blocked = await callTool(5, 'poly_vault_export_asset', { name: 'Chair', destination: LIB_ROOT });
  assert.strictEqual(blocked.result.isError, true, 'export into a library is refused');

  const agents = await (await fetch(`${base}/api/agents`)).json();
  assert.strictEqual(agents.agents.length, 1);
  assert.strictEqual(agents.agents[0].name, 'smoke-agent');
  assert.strictEqual(agents.agents[0].connected, true);
  assert.strictEqual(agents.exports.length, 1);
  assert.strictEqual(agents.exports[0].assetName, 'Chair');
  assert.ok(agents.mcp.url.endsWith('/mcp'));

  console.log('bridge ok: preview, auth guard, tags + meta round-trip, job queue, MCP agent export');
  bridge.server.close();

  // ---- enrichment wired through the bridge (real engine, fake lookup) ----
  const wMeta = {};
  const wTags = {};
  let wireLookups = 0;
  const wireEng = createEnrichment({
    getMeta: (p) => wMeta[path.resolve(p)] || null,
    setMeta: (p, entry) => {
      const key = path.resolve(p);
      wMeta[key] = mergeMetaEntry(wMeta[key], entry, '2026-01-01T00:00:00.000Z');
      return wMeta[key];
    },
    getTags: (p) => wTags[path.resolve(p)] || [],
    setTags: (entries) => {
      for (const e of entries) {
        const key = path.resolve(e.path);
        if (!e.tags.length) delete wTags[key];
        else wTags[key] = e.tags;
      }
    },
    lookup: async (name) => {
      wireLookups += 1;
      if (name === 'Chair') {
        return { found: true, name: 'Wooden Chair', category: '3D > Furniture', description: 'A low poly wooden chair with a fabric seat.' };
      }
      if (name === 'Mystery') return { found: false };
      return { found: false };
    },
  });
  const port2 = 7412;
  const wireBridge = startBridge({
    host: '127.0.0.1',
    port: port2,
    getState: () => store,
    tags: {
      getAll: () => wTags,
      set: (p, list) => {
        const key = path.resolve(p);
        if (!list.length) delete wTags[key];
        else wTags[key] = list;
        return wTags[key] || [];
      },
      applyBulk: (entries) => {
        for (const e of entries) {
          const key = path.resolve(e.path);
          if (!e.tags.length) delete wTags[key];
          else wTags[key] = e.tags;
        }
        return entries.length;
      },
    },
    meta: {
      getAll: () => wMeta,
      set: (p, description) => {
        const key = path.resolve(p);
        if (!description) delete wMeta[key];
        else wMeta[key] = { description };
        return wMeta[key] ? wMeta[key].description : '';
      },
    },
    update: {
      run: async (scope) => {
        const libs = store.libraries.map((l) =>
          scanLibrary(l, {
            getTags: (p) => wTags[path.resolve(p)] || [],
            getMeta: (p) => (wMeta[path.resolve(p)] || {}).description || '',
          })
        );
        const targets = [];
        for (const l of libs) {
          if (scope.type === 'all' || (scope.type === 'library' && l.id === (scope.libId || null))) {
            targets.push(...(l.assets || []).map((a) => ({ path: a.folder, name: a.name })));
          }
        }
        return { libraries: libs, targets };
      },
    },
    enrichment: {
      request: (items, opts) => wireEng.request(items, opts),
      status: () => wireEng.status(),
    },
  });
  await wireBridge.listen();
  const base2 = `http://127.0.0.1:${port2}`;

  // A plain scan auto-enriches every new asset (description + derived tags)
  await (await fetch(`${base2}/api/library`)).json();
  let drained = false;
  for (let i = 0; i < 400; i += 1) {
    if (wireEng.status().state === 'idle') { drained = true; break; }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.strictEqual(drained, true, 'bridge auto-enrichment drains to idle');
  assert.strictEqual(wireLookups, 5, 'every new asset looked up exactly once');
  assert.ok((wMeta[path.resolve(chairLive.folder)].description || '').includes('low poly'), 'auto-fetched description stored');
  assert.deepStrictEqual(wTags[path.resolve(chairLive.folder)], ['furniture', 'low-poly'], 'auto-tags derived from description');
  assert.strictEqual(wMeta[path.resolve(byName('Pack').folder)].found, false, 'assets with no store match are marked not-found');

  const afterScan = await (await fetch(`${base2}/api/library`)).json();
  const chairAfterScan = afterScan.libraries[0].assets.find((a) => a.name === 'Chair');
  assert.deepStrictEqual(chairAfterScan.tags, ['furniture', 'low-poly'], 'auto-tags flow into subsequent scans');
  assert.ok(chairAfterScan.description.includes('low poly'), 'auto-description flows into subsequent scans');

  // Update re-checks only the not-found assets (force), not the enriched ones
  wireLookups = 0;
  const wireUpdate = await (await fetch(`${base2}/api/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: { type: 'library', libId: 'lib1' } }),
  })).json();
  assert.strictEqual(wireUpdate.ok, true);
  assert.strictEqual(wireUpdate.targets.length, 5, 'library scope targets every asset');
  drained = false;
  for (let i = 0; i < 400; i += 1) {
    if (wireEng.status().state === 'idle') { drained = true; break; }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.strictEqual(drained, true);
  assert.strictEqual(wireLookups, 4, 'update retries only the 4 assets without a store description');

  // A user-typed description survives a later failed store lookup
  const packFolder = path.resolve(byName('Pack').folder);
  wMeta[packFolder].description = 'Hand-written notes about this pack';
  await (await fetch(`${base2}/api/update`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: { type: 'all' } }),
  })).json();
  drained = false;
  for (let i = 0; i < 400; i += 1) {
    if (wireEng.status().state === 'idle') { drained = true; break; }
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.strictEqual(drained, true);
  assert.strictEqual(wMeta[packFolder].description, 'Hand-written notes about this pack', 'missed lookups never wipe a manual description');

  console.log('enrichment ok: auto-fetch on scan, derived tags, force-retry on update, manual edits kept');

  // ---- path rebasing: records follow a library whose root moves ----
  {
    const { createPathMap, mergeMetaValues } = require('../src/main/pathKeys');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'assetvault-rebase-'));
    const oldRoot = path.join(base, 'old', 'Lib');
    fs.mkdirSync(path.join(oldRoot, 'Cat', 'Pack A'), { recursive: true });
    fs.writeFileSync(path.join(oldRoot, 'Cat', 'Pack A', 'a.fbx'), 'x');
    const libsRef = { list: [{ id: 'libA', name: 'Lib', path: oldRoot }] };
    const metaStore = new JsonStore(path.join(base, 'meta.json'), { meta: {} });
    // Legacy absolute keys, plus a stale duplicate from an even older root.
    metaStore.set('meta', {
      [path.join(oldRoot, 'Cat', 'Pack A')]: { description: '', found: false },
      [path.join(base, 'older', 'Lib', 'Cat', 'Pack A')]: { description: 'Store text', found: true, url: 'https://x' },
    });
    const meta = createPathMap({ store: metaStore, field: 'meta', getLibraries: () => libsRef.list, merge: mergeMetaValues });
    const rels = () => new Map([[libsRef.list[0].id, new Set(['Cat', 'Cat/Pack A'])]]);
    const st1 = meta.rebase(rels());
    assert.strictEqual(st1.converted, 1);
    assert.strictEqual(st1.rebased, 1, 'old-root record matched by relative tail');
    assert.deepStrictEqual(Object.keys(metaStore.get('meta')), ['libA|Cat/Pack A'], 'one relative key after merge');
    assert.strictEqual(meta.get(path.join(oldRoot, 'Cat', 'Pack A')).description, 'Store text', 'merge keeps the found description');
    // Move the folder; only the library path changes, records stay attached.
    const newRoot = path.join(base, 'new', 'Lib');
    fs.mkdirSync(path.dirname(newRoot), { recursive: true });
    fs.renameSync(oldRoot, newRoot);
    libsRef.list = [{ ...libsRef.list[0], path: newRoot }];
    assert.strictEqual(meta.getAll()[path.join(newRoot, 'Cat', 'Pack A')].description, 'Store text', 'record follows the moved root');
    // Library removed and added again under a new id: orphaned records re-attach.
    libsRef.list = [{ id: 'libB', name: 'Lib', path: newRoot }];
    const st2 = meta.rebase(new Map([['libB', new Set(['Cat', 'Cat/Pack A'])]]));
    assert.strictEqual(st2.rebased, 1);
    assert.strictEqual(meta.get(path.join(newRoot, 'Cat', 'Pack A')).description, 'Store text', 'record re-attached to the new library id');
    console.log('rebase ok: relative keys, old-root recovery, moved root, re-added library');
  }

  // ---- archive readers: gzip + plain-tar unitypackage, zip with nested package ----
  {
    const zlib = require('zlib');
    const archives = require('../src/main/archives');
    const { indexUnit } = require('../src/main/contentIndex');
    const tarEntry = (name, data) => {
      const body = Buffer.from(data);
      const h = Buffer.alloc(512);
      h.write(name, 0, 'utf8');
      h.write('0000644\0', 100);
      h.write('0000000\0', 108);
      h.write('0000000\0', 116);
      h.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124);
      h.write('00000000000\0', 136);
      h.write('        ', 148);
      h[156] = 48;
      h.write('ustar\0', 257);
      h.write('00', 263);
      let sum = 0;
      for (const b of h) sum += b;
      h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
      const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
      return Buffer.concat([h, body, pad]);
    };
    const pkgTar = Buffer.concat([
      tarEntry('aaa/asset', 'using UnityEngine; class TrailerHitchModule {}'),
      tarEntry('aaa/pathname', 'Assets/NWH/Modules/TrailerHitchModule.cs\n00'),
      tarEntry('./bbb/pathname', 'Assets/NWH/URP/SnowTireFrictionPreset.asset'),
      tarEntry('./bbb/asset', 'x'.repeat(5000)),
      tarEntry('ccc/pathname', 'Assets/NWH'),
      Buffer.alloc(1024),
    ]);
    // gzip with Asset Store metadata in FEXTRA
    const gz = zlib.gzipSync(pkgTar);
    const json = Buffer.from('{"unity_version":"2022.3.20f1","publisher":{"label":"NWH Coding"},"title":"NWH"}');
    const sub = Buffer.concat([Buffer.from('A$'), Buffer.from([json.length & 255, json.length >> 8]), json]);
    const withExtra = Buffer.concat([gz.subarray(0, 3), Buffer.from([gz[3] | 4]), gz.subarray(4, 10), Buffer.from([sub.length & 255, sub.length >> 8]), sub, gz.subarray(10)]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assetvault-pkg-'));
    fs.writeFileSync(path.join(dir, 'NWH.unitypackage'), withExtra);
    fs.writeFileSync(path.join(dir, 'Plain.unitypackage'), pkgTar);
    const r1 = await archives.readUnityPackage(fs.createReadStream(path.join(dir, 'NWH.unitypackage')));
    assert.deepStrictEqual(r1.files.map((f) => f.path).sort(), ['Assets/NWH/Modules/TrailerHitchModule.cs', 'Assets/NWH/URP/SnowTireFrictionPreset.asset']);
    assert.strictEqual(r1.meta.unity_version, '2022.3.20f1');
    const r2 = await archives.readUnityPackage(fs.createReadStream(path.join(dir, 'Plain.unitypackage')));
    assert.strictEqual(r2.files.length, 2, 'plain (uncompressed) tar packages are read too');
    const m = await indexUnit({ id: 'u', libraryId: 'l', rel: 'NWH', folder: dir });
    assert.ok(m.files.some((f) => f[0] === 'NWH.unitypackage::Assets/NWH/Modules/TrailerHitchModule.cs'));
    assert.deepStrictEqual(m.summary.unityVersions, ['2022.3.20f1']);
    assert.strictEqual(m.summary.publisher, 'NWH Coding');
    assert.deepStrictEqual(m.summary.pipelines, ['URP']);
    assert.strictEqual(await indexUnit({ id: 'u', libraryId: 'l', rel: 'NWH', folder: dir }, m.sig), null, 'unchanged pack is skipped');
    console.log('archives ok: gzip/plain unitypackage, store metadata, pipeline evidence, change detection');
  }
  wireBridge.server.close();
  console.log('SMOKE PASS');
  process.exit(0);
})().catch((err) => {
  console.error('SMOKE FAIL:', err);
  process.exit(1);
});