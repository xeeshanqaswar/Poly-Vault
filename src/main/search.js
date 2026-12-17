'use strict';

const { pathWords } = require('./contentIndex');

// Ranked search for agents: any query word can match (OR), words are
// stemmed, a synonym map widens each word, and unknown words fall back to the
// closest indexed spelling. Pack fields are weighted name > category > tags >
// description (BM25F).

const STOP = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'with', 'in', 'on', 'to', 'or', 'by', 'from', 'my', 'some', 'any', 'pack', 'asset', 'assets', 'unity', 'game']);

const SYNONYM_GROUPS = [
  ['car', 'vehicle', 'truck', 'van', 'pickup', 'jeep', 'automobile', 'auto', 'suv', 'lorry'],
  ['snow', 'winter', 'ice', 'icy', 'blizzard', 'frost', 'frozen', 'arctic', 'snowy'],
  ['sfx', 'sound', 'audio', 'soundfx', 'fx'],
  ['camper', 'caravan', 'trailer', 'rv', 'motorhome', 'campervan'],
  ['character', 'people', 'person', 'human', 'humanoid', 'npc'],
  ['animal', 'creature', 'wildlife', 'beast'],
  ['tree', 'forest', 'vegetation', 'foliage', 'plant'],
  ['weapon', 'gun', 'firearm', 'rifle', 'pistol'],
  ['ui', 'gui', 'hud', 'interface', 'icon'],
  ['music', 'soundtrack', 'bgm', 'song'],
  ['animation', 'anim', 'mocap', 'motion'],
  ['road', 'highway', 'street'],
  ['building', 'house', 'cabin'],
  ['weather', 'rain', 'storm', 'fog', 'sky'],
  ['fire', 'flame', 'campfire'],
  ['water', 'ocean', 'sea', 'river', 'lake'],
  ['explosion', 'blast'],
  ['footstep', 'step', 'walk'],
  ['shader', 'material'],
  ['physic', 'physics', 'controller'],
  ['gas', 'fuel', 'petrol', 'gasoline'],
  ['voice', 'speech', 'dialogue', 'vo'],
  ['wind', 'gust', 'howling'],
  ['survival', 'loot', 'scavenge'],
  ['low', 'lowpoly'],
];

// Wider, looser associations used only by mode "broad".
const RELATED = {
  snow: ['cold', 'christmas', 'polar', 'ski'],
  winter: ['cold', 'christmas', 'polar', 'ski'],
  car: ['drive', 'driving', 'racing', 'wheel', 'tire', 'road'],
  trailer: ['hitch', 'tow', 'caravan'],
  survival: ['food', 'fuel', 'tool', 'craft', 'camp'],
  horror: ['zombie', 'dark', 'creepy'],
  medieval: ['fantasy', 'castle', 'knight'],
  scifi: ['space', 'robot', 'futuristic'],
  ambience: ['ambient', 'atmosphere', 'background'],
};

function stem(w) {
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s')) return w.slice(0, -1);
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  return w;
}

function words(text) {
  return pathWords(text).filter((w) => !STOP.has(w));
}

function tokens(text) {
  return words(text).map(stem);
}

const SYN = new Map();
for (const group of SYNONYM_GROUPS) {
  const stems = group.map(stem);
  for (const s of stems) {
    const set = SYN.get(s) || new Set();
    for (const t of stems) if (t !== s) set.add(t);
    SYN.set(s, set);
  }
}

function editDistanceWithin(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return false;
  const prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let rowMin = i;
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
      if (prev[j] < rowMin) rowMin = prev[j];
    }
    if (rowMin > max) return false;
  }
  return prev[b.length] <= max;
}

/**
 * Expands a query into concepts. Each concept is one query word with weighted
 * variants: { term, variants: Map<stem, weight> }.
 */
function expandQuery(query, vocab, mode = 'keyword') {
  const concepts = [];
  const seen = new Set();
  for (const w of words(query)) {
    const s = stem(w);
    if (seen.has(s)) continue;
    seen.add(s);
    // "snow winter ice" is one idea: fold a word into an earlier word's
    // synonym set instead of counting the same match three times.
    const host = concepts.find((c) => c.variants.has(s) && c.variants.get(s) >= 0.7);
    if (host) {
      host.variants.set(s, 1);
      host.term = `${host.term} ${w}`;
      continue;
    }
    const variants = new Map([[s, 1]]);
    for (const syn of SYN.get(s) || []) variants.set(syn, 0.7);
    if (mode === 'broad') {
      for (const r of RELATED[s] || RELATED[w] || []) if (!variants.has(stem(r))) variants.set(stem(r), 0.4);
    }
    if (vocab && !vocab.has(s) && s.length >= 4) {
      const max = s.length >= 8 ? 2 : 1;
      let added = 0;
      for (const v of vocab) {
        if (variants.has(v)) continue;
        if ((v.startsWith(s) && v.length - s.length <= 6) || editDistanceWithin(s, v, max)) {
          variants.set(v, v.startsWith(s) ? 0.6 : 0.5);
          added += 1;
          if (added >= 8) break;
        }
      }
    }
    concepts.push({ term: w, variants });
  }
  return concepts;
}

const FIELD_WEIGHTS = { name: 3, category: 2, tags: 1.5, contents: 0.5, description: 1 };
const K1 = 1.2;
const B = 0.75;

/**
 * Builds a BM25F index over documents with text fields.
 * @param {Array<{id:string, fields:Object<string,string>}>} docs
 */
function buildIndex(docs) {
  const fieldNames = Object.keys(FIELD_WEIGHTS);
  const postings = new Map();
  const lengths = {};
  const totals = {};
  for (const f of fieldNames) totals[f] = 0;
  const vocab = new Set();
  docs.forEach((doc, di) => {
    lengths[di] = {};
    for (const f of fieldNames) {
      const toks = tokens(doc.fields[f] || '');
      lengths[di][f] = toks.length;
      totals[f] += toks.length;
      for (const t of toks) {
        vocab.add(t);
        let p = postings.get(t);
        if (!p) {
          p = new Map();
          postings.set(t, p);
        }
        let entry = p.get(di);
        if (!entry) {
          entry = {};
          p.set(di, entry);
        }
        entry[f] = (entry[f] || 0) + 1;
      }
    }
  });
  const avg = {};
  for (const f of fieldNames) avg[f] = docs.length ? totals[f] / docs.length || 1 : 1;
  return { docs, postings, lengths, avg, vocab, n: docs.length };
}

function scoreTerm(index, term, weight) {
  const out = new Map();
  const p = index.postings.get(term);
  if (!p) return out;
  const idf = Math.log(1 + (index.n - p.size + 0.5) / (p.size + 0.5));
  for (const [di, tf] of p) {
    let wtf = 0;
    for (const [f, count] of Object.entries(tf)) {
      const norm = 1 - B + B * (index.lengths[di][f] / index.avg[f]);
      wtf += (FIELD_WEIGHTS[f] * count) / norm;
    }
    out.set(di, { s: ((idf * wtf * (K1 + 1)) / (wtf + K1)) * weight, term, weight, fields: Object.keys(tf) });
  }
  return out;
}

/**
 * @returns {Array<{doc:object, score:number, coverage:number, reasons:string[]}>}
 */
function search(index, query, { mode = 'keyword' } = {}) {
  const concepts = expandQuery(query, index.vocab, mode);
  if (!concepts.length) return [];
  const scores = new Map();
  const hits = new Map();
  const matchedIdf = new Map();
  // How informative each query word is: a pack named "LUTs" should beat
  // packs that only mention "color" somewhere.
  const conceptIdf = concepts.map((c) => {
    let best = 0;
    for (const [term, weight] of c.variants) {
      if (weight < 1) continue;
      const p = index.postings.get(term);
      const df = p ? p.size : 0;
      best = Math.max(best, Math.log(1 + (index.n - df + 0.5) / (df + 0.5)));
    }
    return best || 0.1;
  });
  const idfTotal = conceptIdf.reduce((a, b) => a + b, 0);
  concepts.forEach((c, ci) => {
    // A document is credited once per query word, by its best variant.
    // Best variant counts fully; further variants of the same idea add a little.
    const best = new Map();
    const sum = new Map();
    for (const [term, weight] of c.variants) {
      for (const [di, r] of scoreTerm(index, term, weight)) {
        const cur = best.get(di);
        if (!cur || r.s > cur.s) best.set(di, r);
        sum.set(di, (sum.get(di) || 0) + r.s);
      }
    }
    for (const [di, r] of best) {
      scores.set(di, (scores.get(di) || 0) + r.s + 0.3 * (sum.get(di) - r.s));
      matchedIdf.set(di, (matchedIdf.get(di) || 0) + conceptIdf[ci]);
      if (!hits.has(di)) hits.set(di, []);
      const literal = c.term.split(' ').some((t) => stem(t) === r.term);
      hits.get(di).push(`${literal ? r.term : `~${r.term}`} in ${r.fields.slice(0, 2).join('/')}`);
    }
  });
  const out = [];
  for (const [di, score] of scores) {
    const reasons = hits.get(di);
    const coverage = matchedIdf.get(di) / idfTotal;
    out.push({ doc: index.docs[di], score: score * (0.5 + coverage), coverage, reasons });
  }
  out.sort((x, y) => y.score - x.score);
  return out;
}

/**
 * Searches file paths. `units` come from contentIndexer.allFiles().
 * A file scores per concept: a hit in the file name beats a hit in a folder.
 */
function searchPaths(units, query, { mode = 'keyword', allow = null, typeFilter = null, vocab = null } = {}) {
  const concepts = expandQuery(query, vocab, mode);
  if (!concepts.length) return { concepts, hits: [] };
  // Short words must match a whole word (car, cars); longer ones may start a
  // word (tire matches tires, tirefriction).
  const patterns = concepts.map((c) => {
    const list = [];
    for (const [v, w] of c.variants) {
      if (v.length <= 4) {
        list.push({ v: ` ${v} `, w }, { v: ` ${v}s `, w }, { v: ` ${v}es `, w });
      } else {
        list.push({ v: ` ${v}`, w });
      }
    }
    return list;
  });
  const hits = [];
  for (const u of units) {
    if (allow && !allow.has(u.id)) continue;
    const { paths, words: ws, types, sizes } = u;
    for (let i = 0; i < paths.length; i += 1) {
      if (typeFilter && !typeFilter.has(types[i])) continue;
      const hay = ws[i];
      const bar = hay.indexOf(' | ');
      let score = 0;
      let matched = 0;
      let vars = '';
      for (const pats of patterns) {
        let best = 0;
        let bestV = '';
        for (const { v, w } of pats) {
          const at = hay.indexOf(v);
          if (at === -1) continue;
          const s = (at < bar ? 2 : 0.6) * w;
          if (s > best) {
            best = s;
            bestV = v.trim();
          }
        }
        if (best) {
          score += best;
          matched += 1;
          vars += `${bestV.replace(/e?s$/, '')} `;
        }
      }
      if (!matched) continue;
      score *= matched / concepts.length;
      hits.push({ unit: u.id, i, score, path: paths[i], type: types[i], size: sizes[i], matched, vars });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  return { concepts, hits };
}

function stemWords(text) {
  return tokens(text);
}

module.exports = {
  stem,
  tokens,
  words,
  stemWords,
  expandQuery,
  buildIndex,
  search,
  searchPaths,
  SYNONYM_GROUPS,
};
