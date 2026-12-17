'use strict';

// Acceptance evals for the agent (MCP) interface, run against a live app and a
// real library. Read-only except for an optional relocate round-trip.
//
//   node tests/mcp-eval.js --url http://127.0.0.1:7111 \
//     --csv /path/unity-asset-catalog.csv [--relocate-to /path/symlink-to-library]

const fs = require('fs');

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? acc.concat([[a.slice(2), all[i + 1]]]) : acc), [])
);
const BASE = (args.url || 'http://127.0.0.1:7111').replace(/\/$/, '');

let session = null;
let rpcId = 0;
const traffic = { calls: 0, bytes: 0 };

async function rpc(method, params, { count = false } = {}) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  if (session) headers['Mcp-Session-Id'] = session;
  const res = await fetch(`${BASE}/mcp`, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  session = res.headers.get('mcp-session-id') || session;
  const text = await res.text();
  if (count) {
    traffic.calls += 1;
    traffic.bytes += Buffer.byteLength(text);
  }
  const json = JSON.parse(text);
  if (json.error) throw new Error(`${method}: ${json.error.message}`);
  return json.result;
}

async function tool(name, a, opts) {
  const r = await rpc('tools/call', { name, arguments: a }, opts);
  const text = r.content[0].text;
  if (r.isError) throw new Error(`${name}: ${text}`);
  return { data: JSON.parse(text), bytes: Buffer.byteLength(text) };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows;
  return body.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])));
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

// Game needs from the road-trip asset map, with the packs it chose.
const ROADTRIP = [
  ['camper trailer caravan', /Low Poly Ultimate Pack/i],
  ['player pickup van car', /Low Poly Ultimate Pack|Poly Universal Pack/i],
  ['abandoned traffic cars trucks', /Poly Universal Pack|Low Poly Ultimate Pack/i],
  ['vehicle driving physics trailer hitch snow ice tires', /NWH Vehicle Physics/i],
  ['snowy winter trees', /Poly Universal Pack|Low Poly Ultimate Pack/i],
  ['snowy props rocks cliffs', /Lowpoly Style Ultra|Low Poly Ultimate Pack/i],
  ['icebergs frozen lake', /Poly Universal Pack/i],
  ['roadside cabin diner buildings', /Low Poly Ultimate Pack/i],
  ['gas station fuel pump', /Cozy Cartoon Profession Rooms|Modular City|Low Poly Ultimate Pack/i],
  ['low poly terrain', /Polaris|Low Poly Tools Bundle/i],
  ['survival loot jerrycan generator sleeping bag', /Poly Universal Pack/i],
  ['winter characters hitchhikers', /Low Poly Ultimate Pack/i],
  ['wildlife moose reindeer wolf polar bear', /Quirky Series|Low Poly Ultimate Pack/i],
  ['cold weather walk idle animations', /Survival Mocap/i],
  ['car get in get out animations', /Car Interaction|Survival Mocap/i],
  ['snow blizzard weather sky', /COZY/i],
  ['toon shader outline', /Toony Colors|MK Toon/i],
  ['color grading LUT', /LUT/i],
  ['game feel camera shake feedback', /Feel/i],
  ['engine sounds', /Engine Sound/i],
  ['howling wind blizzard sound', /Howling Winds|COZY|Wind/i],
  ['snow ice footsteps sound', /Snow|Ice/i],
  ['CB radio', /CB Radio/i],
  ['survival icons', /Survival Icons/i],
  ['casual game GUI', /GUI/i],
];

async function main() {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-eval', version: '1' } });
  check('server instructions mention overview, list, contents and manifest',
    /library_overview/.test(init.instructions) && /list_assets/.test(init.instructions) && /search_contents/.test(init.instructions) && /get_pack_manifest/.test(init.instructions));
  const libs = (await tool('poly_vault_list_libraries', {})).data.libraries;
  const lib = libs[0];
  check('a library is registered', !!lib, lib && `${lib.name}: ${lib.packCount} packs, ${lib.subpackCount} sub-packs`);

  // 1. Paging reaches every entry.
  const seen = new Map();
  let cursor = null;
  let pages = 0;
  let total = 0;
  do {
    const { data } = await tool('poly_vault_list_assets', { libraryId: lib.libraryId, level: 'any', limit: 200, fields: ['level'], cursor: cursor || undefined });
    total = data.total;
    for (const item of data.items) seen.set(item.id, item);
    cursor = data.nextCursor;
    pages += 1;
  } while (cursor && pages < 50);
  check('paging reaches every catalog entry', seen.size === total, `${seen.size}/${total} in ${pages} pages`);

  // 2. Catalog export matches the reference CSV.
  const csvRes = await rpc('resources/read', { uri: `polyvault://library/${lib.libraryId}/catalog.csv` });
  const exported = parseCsv(csvRes.contents[0].text);
  if (args.csv) {
    const ref = parseCsv(fs.readFileSync(args.csv, 'utf8'));
    const key = (r) => `${r.category}\u0000${r.pack}`;
    const exportedKeys = new Map(exported.map((r) => [key(r), r]));
    const missing = ref.filter((r) => !exportedKeys.has(key(r)));
    const refKeys = new Set(ref.map(key));
    const extra = exported.filter((r) => !refKeys.has(key(r)));
    check('catalog export contains every reference pack', missing.length === 0, `${ref.length - missing.length}/${ref.length}${missing.length ? `; missing e.g. ${missing.slice(0, 3).map((r) => r.pack).join(', ')}` : ''}`);
    check('extra export rows are only pack folders that group reference rows', extra.every((r) => r.level === 'pack' && exported.some((x) => x.parent_id === r.id)), `${extra.length} extra: ${extra.map((r) => r.pack).join(', ')}`);
    const sonniss = exported.filter((r) => /Sonniss/i.test(r.category) && refKeys.has(key(r)));
    check('Sonniss members are sub-packs, not top-level packs', sonniss.length > 0 && sonniss.every((r) => r.level === 'subpack'), `${sonniss.length} sub-packs`);
    const topLevel = exported.filter((r) => r.level === 'pack').length;
    check('top-level pack count excludes sub-packs and sub-assets', topLevel < ref.length, `${topLevel} packs (reference listed ${ref.length} rows)`);

    // 3. Metadata coverage.
    const refPipe = ref.filter((r) => r.pipelines).length;
    const refVer = ref.filter((r) => r.unity_versions).length;
    const expPipe = exported.filter((r) => refKeys.has(key(r)) && r.pipelines).length;
    const expVer = exported.filter((r) => refKeys.has(key(r)) && r.unity_versions).length;
    const up = exported.filter((r) => /unitypackage/.test(r.archive) && r.level !== 'subasset');
    const upPipe = up.filter((r) => r.pipelines).length;
    const upVer = up.filter((r) => r.unity_versions).length;
    check('Unity version filled for most .unitypackage packs', upVer / up.length > 0.5, `${upVer}/${up.length} unitypackage packs; all rows ${expVer} vs reference ${refVer}`);
    check('render pipeline filled for more packs than the reference', expPipe > refPipe, `${upPipe}/${up.length} unitypackage packs; all rows ${expPipe} vs reference ${refPipe}`);
  }

  // 4. Search misses from the agent session.
  for (const q of ['vehicle car truck', 'snow winter ice']) {
    const { data } = await tool('poly_vault_search_assets', { query: q, limit: 5 });
    check(`search "${q}" returns results`, data.total > 0, `${data.total} results; top: ${data.items.slice(0, 3).map((i) => i.name).join(', ')}`);
  }

  // 5. Content search inside packs.
  const contentCases = [
    ['trailer hitch', /TrailerHitchModule\.cs$/, /NWH/],
    ['snow tire friction preset', /SnowTireFrictionPreset/, /NWH/],
    ['ice tire friction preset', /IceTireFrictionPreset/, /NWH/],
    ['caravan interior', /Caravan_interior/, /Car Mega Ramp/],
  ];
  for (const [q, fileRe, packRe] of contentCases) {
    const { data } = await tool('poly_vault_search_contents', { query: q, filesPerPack: 10, limit: 10 });
    const pack = data.packs.find((p) => packRe.test(p.name) && p.files.some((f) => fileRe.test(f.path)));
    check(`search_contents "${q}" finds ${fileRe.source.replace(/\\|\$/g, '')}`, !!pack, pack ? `${pack.name}: ${pack.files.find((f) => fileRe.test(f.path)).path}` : `top: ${data.packs.slice(0, 3).map((p) => p.name).join(', ')}`);
  }

  // 6. Road-trip table from nothing, counting every byte the agent reads.
  traffic.calls = 0;
  traffic.bytes = 0;
  const overview = await tool('poly_vault_library_overview', { libraryId: lib.libraryId }, { count: true });
  check('library_overview fits in 15 KB', overview.bytes <= 15000, `${(overview.bytes / 1024).toFixed(1)} KB`);
  const needs = ROADTRIP.map(([n]) => n);
  let page = await tool('poly_vault_find_for_needs', { needs, perNeed: 3, filesPerPack: 2 }, { count: true });
  const answers = [...page.data.needs];
  while (page.data.nextCursor && traffic.calls < 6) {
    page = await tool('poly_vault_find_for_needs', { needs, perNeed: 3, filesPerPack: 2, cursor: page.data.nextCursor }, { count: true });
    answers.push(...page.data.needs);
  }
  const manifest = await tool('poly_vault_get_pack_manifest', { assetId: answers[3].packs[0].id, fileTypes: ['script'], pathContains: 'trailer', limit: 20 }, { count: true });
  let hit = 0;
  const misses = [];
  ROADTRIP.forEach(([need, re], i) => {
    const a = answers[i];
    if (a && a.packs.some((p) => re.test(p.name))) hit += 1;
    else misses.push(`${need} → ${a ? a.packs.map((p) => p.name).join(' / ') : 'none'}`);
  });
  check('road-trip needs map to the packs the human research chose', hit / ROADTRIP.length >= 0.8, `${hit}/${ROADTRIP.length}${misses.length ? `; misses: ${misses.join(' | ')}` : ''}`);
  check('road-trip rebuild takes ≤ 6 calls and < 60 KB', traffic.calls <= 6 && traffic.bytes < 60000, `${traffic.calls} calls, ${(traffic.bytes / 1024).toFixed(1)} KB (manifest check: ${manifest.data.filesTotal} trailer scripts)`);

  // 7. Path rebasing round-trip (optional, uses a second path to the same library).
  if (args['relocate-to']) {
    const before = (await tool('poly_vault_library_overview', { libraryId: lib.libraryId })).data.libraries[0].counts;
    const allIds = async () => parseCsv((await rpc('resources/read', { uri: `polyvault://library/${lib.libraryId}/catalog.csv` })).contents[0].text).map((r) => r.id).sort().join(',');
    const idsBefore = await allIds();
    const post = async (p) => (await fetch(`${BASE}/api/libraries/relocate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: lib.libraryId, path: p }) })).json();
    const moved = await post(args['relocate-to']);
    const after = (await tool('poly_vault_library_overview', { libraryId: lib.libraryId })).data.libraries[0];
    const idsAfter = await allIds();
    const back = await post(lib.path);
    check('moving the library root keeps descriptions, tags and ids',
      moved.ok && back.ok && after.path === args['relocate-to'] && after.counts.withStoreDescription === before.withStoreDescription && idsAfter === idsBefore,
      `descriptions ${before.withStoreDescription} → ${after.counts.withStoreDescription}; ids ${idsAfter === idsBefore ? 'unchanged' : 'CHANGED'}`);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('EVAL ERROR:', err);
  process.exit(2);
});
