'use strict';

const path = require('path');

// Per-path stores (tags, descriptions, favorites) are keyed by
// "<libraryId>|<relative path>" so they follow a library when its root moves.
// Paths outside every library keep their absolute key. Callers still read and
// write with absolute paths; this module converts in both directions.

const SEP = '|';

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function libraryFor(abs, libraries) {
  const resolved = path.resolve(abs);
  let best = null;
  for (const lib of libraries) {
    const root = path.resolve(lib.path);
    if (resolved === root || resolved.startsWith(root + path.sep)) {
      if (!best || root.length > path.resolve(best.path).length) best = lib;
    }
  }
  return best;
}

function toKey(abs, libraries) {
  const resolved = path.resolve(abs);
  const lib = libraryFor(resolved, libraries);
  if (!lib) return resolved;
  return `${lib.id}${SEP}${toPosix(path.relative(path.resolve(lib.path), resolved))}`;
}

function parseKey(key) {
  if (path.isAbsolute(key)) return null;
  const i = key.indexOf(SEP);
  if (i <= 0) return null;
  return { libId: key.slice(0, i), rel: key.slice(i + 1) };
}

function toAbs(key, libById) {
  const parsed = parseKey(key);
  if (!parsed) return key;
  const lib = libById.get(parsed.libId);
  if (!lib) return null;
  return parsed.rel ? path.join(lib.path, ...parsed.rel.split('/')) : path.resolve(lib.path);
}

/**
 * Wraps one field of a JsonStore ({ [field]: { key: value } }).
 *
 * @param {object} opts
 * @param {import('./store').JsonStore} opts.store
 * @param {string} opts.field
 * @param {() => Array<{id:string,path:string}>} opts.getLibraries
 * @param {(a:any, b:any) => any} [opts.merge]  resolves two values that land on one key
 */
function createPathMap({ store, field, getLibraries, merge }) {
  const mergeValues = merge || ((a, b) => (a === undefined ? b : a));
  let cache = null;
  let cacheSig = '';

  const raw = () => store.get(field) || {};
  const libsSig = (libs) => libs.map((l) => `${l.id}=${l.path}`).join(';');

  function getAll() {
    const libs = getLibraries();
    const sig = libsSig(libs);
    if (cache && cacheSig === sig) return cache;
    const libById = new Map(libs.map((l) => [l.id, l]));
    const out = {};
    for (const [key, value] of Object.entries(raw())) {
      const abs = toAbs(key, libById);
      if (abs) out[abs] = value;
    }
    cache = out;
    cacheSig = sig;
    return out;
  }

  function get(abs) {
    return raw()[toKey(abs, getLibraries())];
  }

  function writeAll(mutator) {
    const all = raw();
    mutator(all);
    store.set(field, all);
    cache = null;
  }

  function set(abs, value) {
    const key = toKey(abs, getLibraries());
    writeAll((all) => {
      if (value === undefined || value === null) delete all[key];
      else all[key] = value;
    });
    return value;
  }

  function setMany(entries) {
    const libs = getLibraries();
    writeAll((all) => {
      for (const { path: abs, value } of entries) {
        const key = toKey(abs, libs);
        if (value === undefined || value === null) delete all[key];
        else all[key] = value;
      }
    });
  }

  /**
   * Converts absolute keys to relative ones and re-attaches entries whose
   * library moved. `relsByLib` maps libraryId -> Set of relative paths that
   * exist in that library now (asset and folder paths from a scan).
   */
  function rebase(relsByLib) {
    const libs = getLibraries();
    const libIds = new Set(libs.map((l) => l.id));
    const all = raw();
    const next = {};
    const stats = { converted: 0, rebased: 0, merged: 0, orphaned: 0 };
    const put = (key, value) => {
      if (Object.prototype.hasOwnProperty.call(next, key)) {
        next[key] = mergeValues(next[key], value);
        stats.merged += 1;
      } else {
        next[key] = value;
      }
    };

    const orphanRel = new Map();
    const pending = [];
    for (const [key, value] of Object.entries(all)) {
      const parsed = parseKey(key);
      if (parsed) {
        if (libIds.has(parsed.libId)) put(key, value);
        else {
          if (!orphanRel.has(parsed.libId)) orphanRel.set(parsed.libId, []);
          orphanRel.get(parsed.libId).push({ key, rel: parsed.rel, value });
        }
        continue;
      }
      const lib = libraryFor(key, libs);
      if (lib) {
        put(toKey(key, libs), value);
        stats.converted += 1;
      } else {
        pending.push({ key, value });
      }
    }

    // Entries of a library that is gone: move them to the current library that
    // holds most of their relative paths.
    for (const [, entries] of orphanRel) {
      let bestLib = null;
      let bestHits = 0;
      for (const lib of libs) {
        const rels = relsByLib.get(lib.id);
        if (!rels) continue;
        const hits = entries.filter((e) => rels.has(e.rel)).length;
        if (hits > bestHits) {
          bestHits = hits;
          bestLib = lib;
        }
      }
      for (const e of entries) {
        const rels = bestLib && relsByLib.get(bestLib.id);
        if (bestLib && bestHits * 2 >= entries.length && rels && rels.has(e.rel)) {
          put(`${bestLib.id}${SEP}${e.rel}`, e.value);
          stats.rebased += 1;
        } else {
          put(e.key, e.value);
          stats.orphaned += 1;
        }
      }
    }

    // Absolute keys outside every library: match the longest tail of the old
    // path against the relative paths that exist now.
    for (const { key, value } of pending) {
      const segs = toPosix(key).split('/').filter(Boolean);
      let target = null;
      for (let i = 1; i < segs.length && !target; i += 1) {
        const tail = segs.slice(i).join('/');
        const minSegs = segs.length - i;
        for (const lib of libs) {
          const rels = relsByLib.get(lib.id);
          if (rels && rels.has(tail) && (minSegs >= 2 || !tail.includes('/'))) {
            target = `${lib.id}${SEP}${tail}`;
            break;
          }
        }
      }
      if (target) {
        put(target, value);
        stats.rebased += 1;
      } else {
        put(key, value);
        stats.orphaned += 1;
      }
    }

    store.set(field, next);
    cache = null;
    return stats;
  }

  return { getAll, get, set, setMany, rebase, toKey: (abs) => toKey(abs, getLibraries()) };
}

function mergeMetaValues(a, b) {
  if (!a) return b;
  if (!b) return a;
  const score = (e) => (e.urlManual ? 4 : 0) + (e.description ? 2 : 0) + (e.found ? 1 : 0);
  const [win, lose] = score(b) > score(a) ? [b, a] : [a, b];
  const out = { ...lose, ...win };
  if (!out.url && lose.url) out.url = lose.url;
  return out;
}

function mergeTagValues(a, b) {
  return Array.from(new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])).sort();
}

module.exports = {
  createPathMap,
  toKey,
  parseKey,
  libraryFor,
  mergeMetaValues,
  mergeTagValues,
};
