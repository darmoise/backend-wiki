// Minimal dependency-free zip writer (store/deflate, no ZIP64, no encryption).
// No side effects on import. Used by scripts/pack.mjs.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const CF_DASHBOARD_MAX_FILES = 1000;
export const CF_WRANGLER_MAX_FILES = 20000;
export const CF_MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Service files that are not included in the archive (by base name). */
export const EXCLUDED_BASENAMES = ['build-report.json', '.DS_Store', 'Thumbs.db', 'desktop.ini', '.wiki-site-build'];
/** Any file/directory whose name starts with this prefix is skipped too. */
export const EXCLUDED_PREFIX = '.';

const MAX_U32 = 0xffffffff;
const MAX_U16 = 0xffff;
const DOS_DATE = 0x0021; // 1980-01-01
const DOS_TIME = 0x0000;
const FLAGS = 0x0800; // UTF-8 names, bit 3 is not set

export class ZipError extends Error {
  constructor(message, hint) {
    super(message);
    this.name = 'ZipError';
    if (hint) this.hint = hint;
  }
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let v = n;
  let i = -1;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < units.length - 1);
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function isExcludedName(name) {
  return EXCLUDED_BASENAMES.includes(name) || name.startsWith(EXCLUDED_PREFIX);
}

async function countFilesIn(dir) {
  let n = 0;
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += await countFilesIn(p);
    else if (e.isFile()) n++;
  }
  return n;
}

/**
 * List of directory files for the archive.
 * @returns {{files: {abs:string, rel:string, size:number}[], skipped: {rel:string, reason:'excluded'|'symlink'}[]}}
 *  files is sorted by rel (bytewise, UTF-8); skipped has one entry per skipped file
 *  (for an excluded directory, one per file inside) and per symbolic link.
 */
export async function collectFiles(rootDir) {
  const files = [];
  const skipped = [];
  async function walk(dir, prefix) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isSymbolicLink()) {
        skipped.push({ rel, reason: 'symlink' });
      } else if (e.isDirectory()) {
        if (isExcludedName(e.name)) {
          const n = await countFilesIn(abs);
          for (let i = 0; i < n; i++) skipped.push({ rel, reason: 'excluded' });
        } else {
          await walk(abs, rel);
        }
      } else if (e.isFile()) {
        if (isExcludedName(e.name)) skipped.push({ rel, reason: 'excluded' });
        else files.push({ abs, rel, size: (await fs.stat(abs)).size });
      }
    }
  }
  await walk(rootDir, '');
  files.sort((a, b) => Buffer.compare(Buffer.from(a.rel, 'utf8'), Buffer.from(b.rel, 'utf8')));
  return { files, skipped };
}

function localHeader(nameBuf, crc, method, csize, usize) {
  const h = Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50, 0);
  h.writeUInt16LE(20, 4);
  h.writeUInt16LE(FLAGS, 6);
  h.writeUInt16LE(method, 8);
  h.writeUInt16LE(DOS_TIME, 10);
  h.writeUInt16LE(DOS_DATE, 12);
  h.writeUInt32LE(crc, 14);
  h.writeUInt32LE(csize, 18);
  h.writeUInt32LE(usize, 22);
  h.writeUInt16LE(nameBuf.length, 26);
  h.writeUInt16LE(0, 28);
  return Buffer.concat([h, nameBuf]);
}

function centralHeader(nameBuf, crc, method, csize, usize, offset) {
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0);
  h.writeUInt16LE(0x0314, 4);
  h.writeUInt16LE(20, 6);
  h.writeUInt16LE(FLAGS, 8);
  h.writeUInt16LE(method, 10);
  h.writeUInt16LE(DOS_TIME, 12);
  h.writeUInt16LE(DOS_DATE, 14);
  h.writeUInt32LE(crc, 16);
  h.writeUInt32LE(csize, 20);
  h.writeUInt32LE(usize, 24);
  h.writeUInt16LE(nameBuf.length, 28);
  h.writeUInt16LE(0, 30); // extra
  h.writeUInt16LE(0, 32); // comment
  h.writeUInt16LE(0, 34); // disk
  h.writeUInt16LE(0, 36); // internal attrs
  h.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  h.writeUInt32LE(offset, 42);
  return Buffer.concat([h, nameBuf]);
}

function validate(files) {
  if (files.length > MAX_U16) throw new ZipError(`Too many files for zip without ZIP64: ${files.length} > ${MAX_U16}`);
  for (const f of files) {
    const nameLen = Buffer.byteLength(f.rel, 'utf8');
    if (nameLen > MAX_U16) throw new ZipError(`File name longer than 65535 UTF-8 bytes: ${f.rel.slice(0, 80)}...`);
    if (f.size >= MAX_U32) throw new ZipError(`File too large for zip without ZIP64 (>= 4 GB): ${f.rel}`);
  }
}

/**
 * Writes the archive: <dest>.tmp-<pid> -> rename. Files are read one by one; the whole archive is not held in memory.
 * On error the tmp file is removed and an existing dest is left unchanged. SIGINT/SIGTERM handlers are installed during writing
 * (they remove tmp and exit with code 130); they are removed after writing.
 * @returns {{bytes:number, entries:number}}
 */
export async function writeZip(files, destPath) {
  validate(files);
  const dest = path.resolve(destPath);
  const tmp = `${dest}.tmp-${process.pid}`;
  const onSignal = () => {
    try {
      fsSync.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let fh;
  try {
    fh = await fs.open(tmp, 'w');
    let offset = 0;
    const central = [];
    for (const f of files) {
      const nameBuf = Buffer.from(f.rel.replace(/^\.?\//, ''), 'utf8');
      const data = await fs.readFile(f.abs);
      if (data.length >= MAX_U32) throw new ZipError(`File too large for zip without ZIP64 (>= 4 GB): ${f.rel}`);
      const crc = crc32(data);
      let method = 0;
      let payload = data;
      if (data.length > 0) {
        const def = zlib.deflateRawSync(data, { level: 6 });
        if (def.length < data.length) {
          method = 8;
          payload = def;
        }
      }
      if (offset + 30 + nameBuf.length + payload.length >= MAX_U32) throw new ZipError('Archive too large for zip without ZIP64 (>= 4 GB)');
      const lh = localHeader(nameBuf, crc, method, payload.length, data.length);
      await fh.write(lh);
      await fh.write(payload);
      central.push(centralHeader(nameBuf, crc, method, payload.length, data.length, offset));
      offset += lh.length + payload.length;
    }
    const cd = Buffer.concat(central);
    if (offset + cd.length + 22 >= MAX_U32) throw new ZipError('Archive too large for zip without ZIP64 (>= 4 GB)');
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);
    await fh.write(cd);
    await fh.write(eocd);
    await fh.close();
    fh = null;
    try {
      await fs.rename(tmp, dest);
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EBUSY') {
        throw new ZipError(`Could not replace ${dest}: ${err.code}`, 'close the program holding dist.zip and retry');
      }
      throw err;
    }
    return { bytes: offset + cd.length + 22, entries: files.length };
  } finally {
    if (fh) await fh.close().catch(() => {});
    await fs.rm(tmp, { force: true }).catch(() => {});
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}
