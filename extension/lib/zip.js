// Minimal ZIP writer and reader for in-note backups (SPEC §6), no dependencies. The writer
// stores files uncompressed; the reader also inflates deflate entries (Finder, Windows), reads
// sizes from the central directory, and enforces hard limits so a hostile file can't exhaust
// memory (plan risk R4). Works in Chrome and in Node (tests).

const CRC_TABLE = Array.from({ length: 256 }, (_, k) => {
  let c = k;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** CRC-32 (IEEE) of a byte array. */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export const UNZIP_LIMITS = Object.freeze({
  maxArchiveBytes: 50 * 1024 * 1024,
  maxEntryBytes: 100 * 1024 * 1024,
  maxEntries: 10_000,
});

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const encoder = new TextEncoder();

export class ZipError extends Error {
  constructor(message) {
    super(`Not a readable backup: ${message}`);
    this.name = 'ZipError';
  }
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Builds a ZIP (stored, UTF-8 names) from [{ path, data: string | Uint8Array }]. */
export function zipFiles(files, { modified = new Date() } = {}) {
  if (files.length > 0xffff) throw new RangeError('zipFiles: too many files for a ZIP without ZIP64');
  const { time, date } = dosDateTime(modified);
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.path);
    const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
    if (data.length > 0xfffffffe || offset > 0xfffffffe) throw new RangeError('zipFiles: archive too large');
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, LOCAL_SIG, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, UTF8_FLAG, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    locals.push(new Uint8Array(local.buffer), name, data);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, CENTRAL_SIG, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, UTF8_FLAG, true);
    central.setUint16(10, 0, true);
    central.setUint16(12, time, true);
    central.setUint16(14, date, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, data.length, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    centrals.push(new Uint8Array(central.buffer), name);

    offset += 30 + name.length + data.length;
  }
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, END_SIG, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function findEnd(view) {
  const lowest = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let i = view.byteLength - 22; i >= lowest; i--) {
    if (view.getUint32(i, true) === END_SIG) return i;
  }
  throw new ZipError('no ZIP directory found (truncated or not a ZIP)');
}

async function inflate(data, expected, maxBytes) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes || total > expected) {
        await reader.cancel();
        throw new ZipError('a file inside is larger than it claims (or than in-note allows)');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ZipError) throw error;
    throw new ZipError(`damaged compressed data (${error.message})`);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/**
 * Reads the entries whose name `only(name)` accepts (default: all files). Returns
 * [{ path, data: Uint8Array }]. Throws ZipError on anything malformed or over the limits.
 */
export async function unzip(bytes, { only = () => true, limits = UNZIP_LIMITS } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('unzip: expected a Uint8Array');
  if (bytes.length > limits.maxArchiveBytes) throw new ZipError('file is too large');
  if (bytes.length < 22) throw new ZipError('file is too small');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endAt = findEnd(view);
  const count = view.getUint16(endAt + 10, true);
  const centralSize = view.getUint32(endAt + 12, true);
  const centralAt = view.getUint32(endAt + 16, true);
  if (count === 0xffff || centralAt === 0xffffffff) throw new ZipError('ZIP64 archives are not supported');
  if (count > limits.maxEntries) throw new ZipError(`too many files (${count})`);
  if (centralAt + centralSize > endAt) throw new ZipError('directory points outside the file');

  const decoder = new TextDecoder();
  const entries = [];
  let at = centralAt;
  for (let n = 0; n < count; n++) {
    if (at + 46 > endAt || view.getUint32(at, true) !== CENTRAL_SIG) throw new ZipError('damaged directory');
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const path = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    if (path.endsWith('/') || !only(path)) continue;
    if (flags & 0x1) throw new ZipError('encrypted files are not supported');
    if (size > limits.maxEntryBytes) throw new ZipError(`"${path}" is too large`);
    if (localAt + 30 > centralAt || view.getUint32(localAt, true) !== LOCAL_SIG) throw new ZipError(`damaged entry "${path}"`);
    const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
    if (dataAt + compressedSize > centralAt) throw new ZipError(`entry "${path}" runs past the end`);
    const raw = bytes.subarray(dataAt, dataAt + compressedSize);

    let data;
    if (method === 0) {
      if (compressedSize !== size) throw new ZipError(`entry "${path}" has inconsistent sizes`);
      data = raw.slice();
    } else if (method === 8) {
      data = await inflate(raw, size, limits.maxEntryBytes);
      if (data.length !== size) throw new ZipError(`entry "${path}" is shorter than it claims`);
    } else {
      throw new ZipError(`unsupported compression in "${path}"`);
    }
    if (crc32(data) !== crc) throw new ZipError(`"${path}" is corrupt (checksum mismatch)`);
    entries.push({ path, data });
  }
  return entries;
}
