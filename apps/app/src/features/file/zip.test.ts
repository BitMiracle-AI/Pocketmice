// To run it, in apps/app: node --test src/features/file/zip.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ZIP_DIRECTORY_BYTES, ZIP_END_BYTES, zipDirectoryOf, zipEntriesOf, zipListOf } from './zip.ts';

// The archives here are written out by hand, the way the programs that make them do: no program is at hand in a
// test, and what is read is only the directory and the end. The walk in a browser reads archives made by zip,
// by Python and by the Finder.

interface Written {
  /** The name as bytes: a test says how it is written */
  name: Uint8Array;
  size: number;
  /** Whether the entry says its name is UTF-8 (bit 11 of its flags) */
  saysUtf8?: boolean;
  /** Written the way a large archive writes a size: all ones, and the real one in the extra field */
  large?: boolean;
}

const utf8 = (text: string) => new TextEncoder().encode(text);

function entryOf({ name, size, saysUtf8 = false, large = false }: Written): Uint8Array {
  // The extra field of large archives: its id, its length, the unpacked size, the packed size
  const extra = large ? new Uint8Array(4 + 16) : new Uint8Array(0);
  if (large) {
    const view = new DataView(extra.buffer);
    view.setUint16(0, 0x0001, true);
    view.setUint16(2, 16, true);
    view.setBigUint64(4, BigInt(size), true);
    view.setBigUint64(12, BigInt(size), true);
  }
  const bytes = new Uint8Array(46 + name.length + extra.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(8, saysUtf8 ? 0x0800 : 0, true);
  view.setUint32(20, large ? 0xffffffff : size, true);
  view.setUint32(24, large ? 0xffffffff : size, true);
  view.setUint16(28, name.length, true);
  view.setUint16(30, extra.length, true);
  bytes.set(name, 46);
  bytes.set(extra, 46 + name.length);
  return bytes;
}

function join(parts: Uint8Array[]): Uint8Array {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

/** The last record of an archive whose directory is where it says, followed by a comment */
function endOf(directory: { offset: number; size: number; entries: number }, comment = ''): Uint8Array {
  const said = utf8(comment);
  const bytes = new Uint8Array(22 + said.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, directory.entries, true);
  view.setUint16(10, directory.entries, true);
  view.setUint32(12, directory.size, true);
  view.setUint32(16, directory.offset, true);
  view.setUint16(20, said.length, true);
  bytes.set(said, 22);
  return bytes;
}

/** A whole archive: content bytes of what it packs (which nothing here reads), its directory, its end */
function archiveOf(content: number, entries: Written[], comment = ''): Uint8Array {
  const directory = join(entries.map(entryOf));
  return join([
    new Uint8Array(content),
    directory,
    endOf({ offset: content, size: directory.length, entries: entries.length }, comment)
  ]);
}

test('the end of an archive says where its directory is, also when a comment follows it', () => {
  const entries = [
    { name: utf8('a.txt'), size: 5 },
    { name: utf8('b/'), size: 0 }
  ];
  const plain = archiveOf(1000, entries);
  assert.deepEqual(zipDirectoryOf(plain.buffer as ArrayBuffer, plain.length), {
    offset: 1000,
    size: 46 + 5 + 46 + 2,
    entries: 2
  });

  const commented = archiveOf(1000, entries, 'packed on a Tuesday');
  assert.deepEqual(zipDirectoryOf(commented.buffer as ArrayBuffer, commented.length), {
    offset: 1000,
    size: 99,
    entries: 2
  });
});

test('only the last bytes of a file are needed, wherever in the file they are', () => {
  const archive = archiveOf(500_000, [{ name: utf8('big.bin'), size: 500_000 }]);
  const end = archive.slice(archive.length - 200);

  assert.deepEqual(zipDirectoryOf(end.buffer as ArrayBuffer, archive.length), {
    offset: 500_000,
    size: 53,
    entries: 1
  });
  // The longest comment there may be still leaves the last record within what is fetched
  assert.ok(ZIP_END_BYTES >= 22 + 65535);
});

test('what does not end the way a ZIP does has no directory', () => {
  const words = utf8('these are words, and no archive. '.repeat(10));
  assert.equal(zipDirectoryOf(words.buffer as ArrayBuffer, words.length), null);
  assert.equal(zipDirectoryOf(new ArrayBuffer(0), 0), null);
  assert.equal(zipDirectoryOf(new ArrayBuffer(10), 10), null);
  // An end that says its directory is where the file is not: the file is not all there
  const cut = endOf({ offset: 5000, size: 99, entries: 2 });
  assert.equal(zipDirectoryOf(cut.buffer as ArrayBuffer, cut.length), null);
});

test('a large archive says where its directory is in a second record before the last', () => {
  const directory = { offset: 5_000_000_000, size: 1234, entries: 70_000 };
  const record = new Uint8Array(56);
  const recordView = new DataView(record.buffer);
  recordView.setUint32(0, 0x06064b50, true);
  recordView.setBigUint64(32, BigInt(directory.entries), true);
  recordView.setBigUint64(40, BigInt(directory.size), true);
  recordView.setBigUint64(48, BigInt(directory.offset), true);
  const fileSize = directory.offset + directory.size + 56 + 20 + 22;
  const locator = new Uint8Array(20);
  const locatorView = new DataView(locator.buffer);
  locatorView.setUint32(0, 0x07064b50, true);
  locatorView.setBigUint64(8, BigInt(directory.offset + directory.size), true);
  const end = join([record, locator, endOf({ offset: 0xffffffff, size: 0xffffffff, entries: 0xffff })]);

  assert.deepEqual(zipDirectoryOf(end.buffer as ArrayBuffer, fileSize), directory);
  // Without the record the ones point at, the numbers are not known
  const alone = endOf({ offset: 0xffffffff, size: 0xffffffff, entries: 0xffff });
  assert.equal(zipDirectoryOf(alone.buffer as ArrayBuffer, fileSize), null);
});

test('a directory lists files with their size and folders without one, in the order they are written', () => {
  const directory = join(
    [
      { name: utf8('Reports/'), size: 0 },
      { name: utf8('Reports/2026/summary.md'), size: 1234 },
      { name: utf8('photo.jpg'), size: 98_765 }
    ].map(entryOf)
  );

  assert.deepEqual(zipEntriesOf(directory.buffer as ArrayBuffer), [
    { name: 'Reports', folder: true, size: 0 },
    { name: 'Reports/2026/summary.md', folder: false, size: 1234 },
    { name: 'photo.jpg', folder: false, size: 98_765 }
  ]);
  assert.deepEqual(zipEntriesOf(new ArrayBuffer(0)), []);
});

test('a name is read as UTF-8 whether the entry says so or not, and as GB18030 when it is that', () => {
  // "预算.xlsx" three ways: said to be UTF-8, UTF-8 without a word (the Finder), and as a Chinese Windows writes it
  const gbk = Uint8Array.from([0xd4, 0xa4, 0xcb, 0xe3, 0x2e, 0x78, 0x6c, 0x73, 0x78]);
  const directory = join(
    [
      { name: utf8('预算.xlsx'), size: 1, saysUtf8: true },
      { name: utf8('预算.xlsx'), size: 2 },
      { name: gbk, size: 3 }
    ].map(entryOf)
  );

  assert.deepEqual(
    zipEntriesOf(directory.buffer as ArrayBuffer).map((entry) => entry.name),
    ['预算.xlsx', '预算.xlsx', '预算.xlsx']
  );
});

test('a file too large for the number of an entry has its size in the extra field', () => {
  const directory = entryOf({ name: utf8('film.mkv'), size: 6_000_000_000, large: true });

  assert.deepEqual(zipEntriesOf(directory.buffer as ArrayBuffer), [
    { name: 'film.mkv', folder: false, size: 6_000_000_000 }
  ]);
});

test('of a directory that is cut, the entries that are all there are listed', () => {
  const directory = join(
    [
      { name: utf8('one.txt'), size: 1 },
      { name: utf8('two.txt'), size: 2 },
      { name: utf8('three.txt'), size: 3 }
    ].map(entryOf)
  );
  // Cut in the name of the third, and in its fixed part
  for (const kept of [directory.length - 3, 46 + 7 + 46 + 7 + 10]) {
    assert.deepEqual(
      zipEntriesOf(directory.slice(0, kept).buffer as ArrayBuffer).map((entry) => entry.name),
      ['one.txt', 'two.txt'],
      `${kept} bytes`
    );
  }
});

/** Gives parts of an archive the way a storage does, and keeps which were asked for */
function fetcherOf(archive: Uint8Array) {
  const asked: [number, number][] = [];
  const fetch = async (first: number, last: number) => {
    asked.push([first, last]);
    return archive.slice(first, last + 1).buffer as ArrayBuffer;
  };
  return { asked, fetch };
}

test('a small archive is listed from its end alone', async () => {
  const archive = archiveOf(300, [
    { name: utf8('a.txt'), size: 100 },
    { name: utf8('b.txt'), size: 200 }
  ]);
  const { asked, fetch } = fetcherOf(archive);

  assert.deepEqual(await zipListOf(archive.length, fetch), {
    entries: [
      { name: 'a.txt', folder: false, size: 100 },
      { name: 'b.txt', folder: false, size: 200 }
    ],
    of: 2
  });
  assert.deepEqual(asked, [[0, archive.length - 1]]);
});

test('a directory that is not within the end is fetched by itself, and nothing of what is packed', async () => {
  // Two thousand entries with long names: a directory of some 200 KB, before the end that is fetched first
  const entries = Array.from({ length: 2000 }, (_, index) => ({
    name: utf8(`folder/${'x'.repeat(50)}-${String(index).padStart(4, '0')}.txt`),
    size: index
  }));
  const archive = archiveOf(3_000_000, entries);
  const { asked, fetch } = fetcherOf(archive);

  const list = await zipListOf(archive.length, fetch);

  assert.equal(list?.of, 2000);
  assert.equal(list?.entries.length, 2000);
  assert.deepEqual(list?.entries.at(-1), { name: `folder/${'x'.repeat(50)}-1999.txt`, folder: false, size: 1999 });
  const directorySize = archive.length - 22 - 3_000_000;
  assert.deepEqual(asked, [
    [archive.length - ZIP_END_BYTES, archive.length - 1],
    [3_000_000, 3_000_000 + directorySize - 1]
  ]);
});

test('of a directory longer than what is read of one, the first entries are listed, and how many there are in all', async () => {
  const entries = Array.from({ length: 12_000 }, (_, index) => ({
    name: utf8(`${'y'.repeat(60)}-${String(index).padStart(5, '0')}`),
    size: 1
  }));
  const archive = archiveOf(10, entries);
  const { asked, fetch } = fetcherOf(archive);

  const list = await zipListOf(archive.length, fetch);

  assert.equal(list?.of, 12_000);
  // Each entry is 46 bytes and a name of 66
  assert.equal(list?.entries.length, Math.floor(ZIP_DIRECTORY_BYTES / 112));
  assert.deepEqual(asked[1], [10, 10 + ZIP_DIRECTORY_BYTES - 1]);
});

test('a file that is no archive, or holds nothing, is not listed', async () => {
  const words = utf8('these are words, and no archive');
  assert.equal(await zipListOf(words.length, fetcherOf(words).fetch), null);
  assert.equal(await zipListOf(0, fetcherOf(new Uint8Array(0)).fetch), null);
  // An archive with nothing in it is one: 22 bytes
  const empty = archiveOf(0, []);
  assert.deepEqual(await zipListOf(empty.length, fetcherOf(empty).fetch), { entries: [], of: 0 });
});
