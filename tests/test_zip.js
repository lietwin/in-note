import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { crc32, unzip, zipFiles, ZipError, UNZIP_LIMITS } from '../extension/lib/zip.js';

const text = (bytes) => new TextDecoder().decode(bytes);

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test('zipFiles → unzip round-trips UTF-8 names and content', async () => {
  const zip = zipFiles([
    { path: 'in-note.json', data: '{"a":1}' },
    { path: 'notepads/2026-12-21 Été 🌊.md', data: '> café (https://e.org)\n' },
  ]);
  const entries = await unzip(zip);
  assert.deepEqual(
    entries.map((e) => [e.path, text(e.data)]),
    [
      ['in-note.json', '{"a":1}'],
      ['notepads/2026-12-21 Été 🌊.md', '> café (https://e.org)\n'],
    ],
  );
});

test('the zip system tool can read what zipFiles writes', async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'in-note-zip-'));
  const file = path.join(dir, 'b.zip');
  fs.writeFileSync(file, zipFiles([{ path: 'a.txt', data: 'hello' }]));
  try {
    const listing = execFileSync('unzip', ['-p', file, 'a.txt']).toString();
    assert.equal(listing, 'hello');
  } catch (error) {
    if (error.code === 'ENOENT') return; // no unzip tool on this machine
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only() selects entries; directories and others are skipped', async () => {
  const zip = zipFiles([
    { path: '__MACOSX/._in-note.json', data: 'junk' },
    { path: 'folder/', data: '' },
    { path: 'in-note.json', data: '{}' },
  ]);
  const entries = await unzip(zip, { only: (name) => name === 'in-note.json' });
  assert.deepEqual(entries.map((e) => e.path), ['in-note.json']);
});

// A deflate archive like Finder or Windows makes, built by hand with node:zlib.
function deflateZip(name, content, { claimSize } = {}) {
  const data = Buffer.from(content);
  const packed = zlib.deflateRawSync(data);
  const nameBytes = Buffer.from(name);
  const crc = crc32(data);
  const size = claimSize ?? data.length;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0808, 6); // UTF-8 + data descriptor, as Finder writes
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(nameBytes.length, 26);
  const descriptor = Buffer.alloc(16);
  descriptor.writeUInt32LE(0x08074b50, 0);
  descriptor.writeUInt32LE(crc, 4);
  descriptor.writeUInt32LE(packed.length, 8);
  descriptor.writeUInt32LE(size, 12);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0808, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  const centralAt = local.length + nameBytes.length + packed.length + descriptor.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + nameBytes.length, 12);
  end.writeUInt32LE(centralAt, 16);
  return new Uint8Array(Buffer.concat([local, nameBytes, packed, descriptor, central, nameBytes, end]));
}

test('reads deflate entries with data descriptors (re-zipped by Finder)', async () => {
  const [entry] = await unzip(deflateZip('in-note.json', '{"format":"in-note-backup"}'.repeat(50)));
  assert.equal(text(entry.data), '{"format":"in-note-backup"}'.repeat(50));
});

test('zip bomb: inflating past the per-entry limit stops with an error', async () => {
  const bomb = deflateZip('in-note.json', '\0'.repeat(2_000_000));
  await assert.rejects(unzip(bomb, { limits: { ...UNZIP_LIMITS, maxEntryBytes: 1_000_000 } }), ZipError);
});

test('an entry that inflates to more than its declared size is refused', async () => {
  await assert.rejects(unzip(deflateZip('in-note.json', 'x'.repeat(10_000), { claimSize: 100 })), /larger than it claims/);
});

test('checksum mismatch is refused', async () => {
  const zip = zipFiles([{ path: 'in-note.json', data: '{"a":1}' }]);
  zip[30 + 'in-note.json'.length + 2] ^= 0xff; // flip a content byte
  await assert.rejects(unzip(zip), /checksum/);
});

test('truncated, empty, oversized and non-zip input is refused with ZipError', async () => {
  const zip = zipFiles([{ path: 'in-note.json', data: '{"a":1}' }]);
  await assert.rejects(unzip(zip.subarray(0, zip.length - 10)), ZipError);
  await assert.rejects(unzip(new Uint8Array(5)), ZipError);
  await assert.rejects(unzip(new TextEncoder().encode('not a zip at all, just some text in a file')), ZipError);
  await assert.rejects(unzip(zip, { limits: { ...UNZIP_LIMITS, maxArchiveBytes: 10 } }), /too large/);
});

test('too many entries is refused before reading any', async () => {
  const zip = zipFiles(Array.from({ length: 5 }, (_, i) => ({ path: `f${i}`, data: '' })));
  await assert.rejects(unzip(zip, { limits: { ...UNZIP_LIMITS, maxEntries: 4 } }), /too many files/);
});

test('a directory pointing outside the file is refused', async () => {
  const zip = zipFiles([{ path: 'a', data: 'b' }]);
  const view = new DataView(zip.buffer);
  view.setUint32(zip.length - 22 + 16, 0xfffffff0, true);
  await assert.rejects(unzip(zip), ZipError);
});

test('unzip rejects non-byte input', async () => {
  await assert.rejects(unzip('PK'), TypeError);
});
