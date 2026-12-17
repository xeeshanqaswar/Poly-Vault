'use strict';

const fs = require('fs');
const zlib = require('zlib');
const { spawn } = require('child_process');

// Read-only listing of archive contents without unpacking to disk:
//   .unitypackage  gzip'd tar; each asset is <guid>/pathname + <guid>/asset
//   .zip           central directory; nested .unitypackage entries are streamed
//   .rar/.7z/...   bsdtar (libarchive), present on macOS and Windows 10+

const SMALL_KEEP = 64 * 1024;

// ---------------------------------------------------------------------------
// gzip header (Asset Store packages carry JSON metadata in the FEXTRA field)
// ---------------------------------------------------------------------------

function parseGzipExtra(buf) {
  if (!buf || buf.length < 12 || buf[0] !== 0x1f || buf[1] !== 0x8b) return null;
  const flags = buf[3];
  if (!(flags & 4)) return null;
  const xlen = buf.readUInt16LE(10);
  if (buf.length < 12 + xlen) return null;
  const extra = buf.subarray(12, 12 + xlen);
  let i = 0;
  while (i + 4 <= extra.length) {
    const len = extra.readUInt16LE(i + 2);
    const data = extra.subarray(i + 4, i + 4 + len).toString('utf8');
    const start = data.indexOf('{');
    if (start !== -1) {
      try {
        return JSON.parse(data.slice(start));
      } catch (_) { /* not JSON */ }
    }
    i += 4 + len;
  }
  return null;
}

// ---------------------------------------------------------------------------
// tar stream parser
// ---------------------------------------------------------------------------

function readOctal(buf, start, len) {
  if (buf[start] & 0x80) {
    let v = 0;
    for (let i = start + 1; i < start + len; i += 1) v = v * 256 + buf[i];
    return v;
  }
  const s = buf.toString('latin1', start, start + len).replace(/\0.*$/, '').trim();
  return s ? parseInt(s, 8) || 0 : 0;
}

function readString(buf, start, len) {
  const end = buf.indexOf(0, start);
  return buf.toString('utf8', start, end === -1 || end > start + len ? start + len : end);
}

/**
 * Push-based tar reader. onEntry(entry) returns true to receive the entry's
 * bytes through onData(entry, buffer); other entries are skipped unread.
 */
function createTarReader({ onEntry, onData }) {
  let buf = Buffer.alloc(0);
  let state = 'header';
  let current = null;
  let remaining = 0;
  let padding = 0;
  let chunks = null;
  let longName = null;
  let paxPath = null;
  let done = false;

  function finishData() {
    if (chunks && current) {
      const data = Buffer.concat(chunks);
      if (current.type === 'L') longName = readString(data, 0, data.length);
      else if (current.type === 'x') {
        const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
        if (m) paxPath = m[1];
      } else onData(current, data);
    }
    chunks = null;
    current = null;
  }

  function write(chunk) {
    if (done) return;
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let pos = 0;
    for (;;) {
      if (state === 'header') {
        if (buf.length - pos < 512) break;
        const h = buf.subarray(pos, pos + 512);
        pos += 512;
        if (h.every((b) => b === 0)) {
          done = true;
          break;
        }
        let name = readString(h, 0, 100);
        const prefix = h.toString('latin1', 257, 262) === 'ustar' ? readString(h, 345, 155) : '';
        if (prefix) name = `${prefix}/${name}`;
        const type = String.fromCharCode(h[156] || 48);
        if (longName && type !== 'L' && type !== 'x') {
          name = longName;
          longName = null;
        }
        if (paxPath && type !== 'L' && type !== 'x') {
          name = paxPath;
          paxPath = null;
        }
        const size = readOctal(h, 124, 12);
        current = { name, size, type };
        remaining = size;
        padding = (512 - (size % 512)) % 512;
        const meta = type === 'L' || type === 'x';
        chunks = meta || (size > 0 && onEntry(current)) ? [] : null;
        if (!chunks && !meta && size === 0) onEntry(current);
        state = 'data';
      }
      if (state === 'data') {
        const take = Math.min(remaining, buf.length - pos);
        if (chunks && take > 0) chunks.push(buf.subarray(pos, pos + take));
        pos += take;
        remaining -= take;
        if (remaining > 0) break;
        finishData();
        state = 'pad';
      }
      if (state === 'pad') {
        const take = Math.min(padding, buf.length - pos);
        pos += take;
        padding -= take;
        if (padding > 0) break;
        state = 'header';
      }
    }
    buf = pos >= buf.length ? Buffer.alloc(0) : Buffer.from(buf.subarray(pos));
  }

  return { write, isDone: () => done };
}

// ---------------------------------------------------------------------------
// .unitypackage
// ---------------------------------------------------------------------------

/**
 * @param {import('stream').Readable} source  raw (gzip) package bytes
 * @param {(path:string)=>boolean} [wantContent]  keep small files' bytes
 * @returns {Promise<{files:Array<{path:string,size:number}>, meta:object|null, content:Object<string,string>, error?:string}>}
 */
function readUnityPackage(source, wantContent = () => false) {
  return new Promise((resolve) => {
    const byGuid = new Map();
    const files = [];
    const content = {};
    let meta = null;
    let headerSeen = false;
    let settled = false;

    const guidOf = (name) => {
      const parts = name.replace(/^\.\//, '').split('/');
      return parts.length >= 2 ? { guid: parts[0], leaf: parts[1] } : null;
    };
    const record = (guid) => {
      let r = byGuid.get(guid);
      if (!r) {
        r = { path: null, size: null, data: null };
        byGuid.set(guid, r);
      }
      return r;
    };
    const flush = (guid, r) => {
      if (r.path === null || r.size === null) return;
      files.push({ path: r.path, size: r.size });
      if (r.data && wantContent(r.path)) content[r.path] = r.data.toString('utf8');
      byGuid.delete(guid);
    };

    const tar = createTarReader({
      onEntry: (e) => {
        const g = guidOf(e.name);
        if (!g) return false;
        if (g.leaf === 'pathname') return true;
        if (g.leaf === 'asset') {
          const r = record(g.guid);
          r.size = e.size;
          if (r.path !== null) {
            const keep = e.size <= SMALL_KEEP && wantContent(r.path);
            if (!keep) flush(g.guid, r);
            return keep;
          }
          return e.size <= 4096;
        }
        return false;
      },
      onData: (e, data) => {
        const g = guidOf(e.name);
        if (!g) return;
        const r = record(g.guid);
        if (g.leaf === 'pathname') {
          r.path = data.toString('utf8').split('\n')[0].trim();
        } else if (g.leaf === 'asset') {
          r.data = data;
        }
        flush(g.guid, r);
      },
    });

    const finish = (error) => {
      if (settled) return;
      settled = true;
      resolve({ files, meta, content, error: error ? String(error.message || error) : undefined });
    };

    // Most packages are gzip'd; some are a plain tar with the same layout.
    let gunzip = null;
    source.on('error', (err) => finish(err));
    source.on('data', (chunk) => {
      if (!headerSeen) {
        headerSeen = true;
        if (chunk[0] === 0x1f && chunk[1] === 0x8b) {
          meta = parseGzipExtra(chunk);
          gunzip = zlib.createGunzip();
          gunzip.on('data', (c) => tar.write(c));
          gunzip.on('end', () => finish());
          gunzip.on('error', (err) => finish(err));
        }
      }
      if (gunzip) {
        if (!gunzip.write(chunk)) {
          source.pause();
          gunzip.once('drain', () => source.resume());
        }
      } else {
        tar.write(chunk);
      }
    });
    source.on('end', () => {
      if (gunzip) gunzip.end();
      else finish();
    });
  });
}

// ---------------------------------------------------------------------------
// .zip
// ---------------------------------------------------------------------------

function readRange(fd, start, length) {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, start + read);
    if (!n) break;
    read += n;
  }
  return buf.subarray(0, read);
}

function readZipDirectory(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = readRange(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd === -1) throw new Error('not a zip file');
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) {
      const loc = eocd - 20;
      if (loc >= 0 && tail.readUInt32LE(loc) === 0x07064b50) {
        const z64Off = Number(tail.readBigUInt64LE(loc + 8));
        const z64 = readRange(fd, z64Off, 56);
        if (z64.readUInt32LE(0) === 0x06064b50) {
          count = Number(z64.readBigUInt64LE(32));
          cdSize = Number(z64.readBigUInt64LE(40));
          cdOffset = Number(z64.readBigUInt64LE(48));
        }
      }
    }
    const cd = readRange(fd, cdOffset, cdSize);
    const entries = [];
    let p = 0;
    while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      let compSize = cd.readUInt32LE(p + 20);
      let uncompSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const nameBuf = cd.subarray(p + 46, p + 46 + nameLen);
      const name = nameBuf.toString(flags & 0x800 ? 'utf8' : 'utf8');
      const extra = cd.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
      let e = 0;
      while (e + 4 <= extra.length) {
        const id = extra.readUInt16LE(e);
        const len = extra.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (uncompSize === 0xffffffff && q + 8 <= e + 4 + len) { uncompSize = Number(extra.readBigUInt64LE(q)); q += 8; }
          if (compSize === 0xffffffff && q + 8 <= e + 4 + len) { compSize = Number(extra.readBigUInt64LE(q)); q += 8; }
          if (offset === 0xffffffff && q + 8 <= e + 4 + len) { offset = Number(extra.readBigUInt64LE(q)); q += 8; }
        }
        e += 4 + len;
      }
      if (!name.endsWith('/')) {
        entries.push({ name, size: uncompSize, compSize, method, offset, encrypted: !!(flags & 1) });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function zipEntryStream(file, entry) {
  const fd = fs.openSync(file, 'r');
  let header;
  try {
    header = readRange(fd, entry.offset, 30);
  } finally {
    fs.closeSync(fd);
  }
  if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('bad zip local header');
  const start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  if (entry.encrypted) throw new Error('encrypted zip entry');
  const raw = fs.createReadStream(file, { start, end: start + entry.compSize - 1, highWaterMark: 1 << 20 });
  if (entry.method === 0) return raw;
  if (entry.method !== 8) throw new Error(`unsupported zip method ${entry.method}`);
  const inflate = zlib.createInflateRaw();
  raw.on('error', (err) => inflate.destroy(err));
  return raw.pipe(inflate);
}

function readStreamToBuffer(stream, limit = SMALL_KEEP) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let total = 0;
    stream.on('data', (c) => {
      total += c.length;
      if (total <= limit) parts.push(c);
    });
    stream.on('end', () => resolve(Buffer.concat(parts)));
    stream.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// bsdtar (rar, 7z, anything libarchive reads)
// ---------------------------------------------------------------------------

let bsdtarPath;
function findBsdtar() {
  if (bsdtarPath !== undefined) return bsdtarPath;
  const candidates = process.platform === 'win32'
    ? [`${process.env.SystemRoot || 'C:\\Windows'}\\System32\\tar.exe`]
    : ['/usr/bin/bsdtar', '/usr/local/bin/bsdtar', '/opt/homebrew/bin/bsdtar', '/usr/bin/tar'];
  bsdtarPath = candidates.find((c) => {
    try { return fs.existsSync(c); } catch (_) { return false; }
  }) || null;
  return bsdtarPath;
}

const BSDTAR_LINE = /^\S{10}\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\w{3}\s+\d{1,2}\s+(?:\d{1,2}:\d{2}|\d{4})\s(.*)$/;

function listWithBsdtar(file) {
  return new Promise((resolve) => {
    const bin = findBsdtar();
    if (!bin) {
      resolve({ files: [], error: 'no archive tool (bsdtar) available' });
      return;
    }
    const child = spawn(bin, ['-tvf', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    const files = [];
    let rest = '';
    let errText = '';
    child.stdout.on('data', (c) => {
      const lines = (rest + c.toString('utf8')).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        const m = BSDTAR_LINE.exec(line.replace(/\r$/, ''));
        if (m && !line.startsWith('d') && !m[2].endsWith('/')) files.push({ path: m[2], size: Number(m[1]) });
      }
    });
    child.stderr.on('data', (c) => { errText += c.toString('utf8'); });
    child.on('error', (err) => resolve({ files, error: String(err.message || err) }));
    child.on('close', (code) => resolve({ files, error: code ? errText.trim().slice(0, 300) || `bsdtar exit ${code}` : undefined }));
  });
}

function bsdtarEntryStream(file, entryName) {
  const bin = findBsdtar();
  if (!bin) throw new Error('no archive tool (bsdtar) available');
  const pattern = entryName.replace(/([[\]*?\\])/g, '\\$1');
  const child = spawn(bin, ['-xOf', file, pattern], { stdio: ['ignore', 'pipe', 'ignore'] });
  return child.stdout;
}

module.exports = {
  parseGzipExtra,
  createTarReader,
  readUnityPackage,
  readZipDirectory,
  zipEntryStream,
  readStreamToBuffer,
  listWithBsdtar,
  bsdtarEntryStream,
  findBsdtar,
};
