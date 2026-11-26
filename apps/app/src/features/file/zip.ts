// What a ZIP archive holds, read without fetching the archive: a ZIP ends in a list of everything in it (its
// directory), and the last bytes of the file say where that list is. So two parts of the file are enough, however
// large it is: its end, and its directory when that is not in the end already. Nothing in the archive is unpacked.
// This file reads those bytes, with nothing of the browser in it. Which bytes to fetch is decided here too, so
// that whoever fetches them knows nothing of how a ZIP is written.
//
// How a ZIP is written, as far as this goes (APPNOTE.TXT of PKWARE): every number is little-endian. The file ends
// in a record that begins with 50 4b 05 06 and says how many entries there are and where the directory begins and
// how long it is, followed only by a comment of at most 65535 bytes. An archive too large for those numbers, or
// with too many entries, writes ff… there and has a second record before it (the ZIP64 one) with the real ones.
// The directory is one record for each entry, beginning with 50 4b 01 02.

import { textOf } from './preview.ts';

/**
 * How much of the end of a file is fetched to find where the directory is: the last record, the longest comment
 * that may follow it, and the two records of a large archive before it. The directory of an archive of a few
 * hundred entries is within it as well, so that archive takes one request.
 */
export const ZIP_END_BYTES = 22 + 65535 + 20 + 56;

/** How much of a directory is read, in bytes, from its start: some ten thousand entries. More than that is cut */
export const ZIP_DIRECTORY_BYTES = 1024 * 1024;

/** Where the directory of an archive is: from which byte of the file, and how many bytes; and how many entries it lists */
export interface ZipDirectory {
  offset: number;
  size: number;
  entries: number;
}

/** What an archive holds: its entries as far as they were read, and how many the archive says there are */
export interface ZipList {
  entries: ZipEntry[];
  /** More than entries has when the directory is longer than what is read of one */
  of: number;
}

/** One thing an archive holds: a file with how many bytes it is unpacked, or a folder */
export interface ZipEntry {
  /** Its path in the archive, with / between the folders. A folder has none at its end here */
  name: string;
  folder: boolean;
  /** How many bytes the file is once unpacked. 0 for a folder */
  size: number;
}

const END = 0x06054b50;
const END64 = 0x06064b50;
const END64_LOCATOR = 0x07064b50;
const ENTRY = 0x02014b50;

/** A number of eight bytes. One too large to be counted exactly is no position in a file a browser could fetch */
function eightBytes(view: DataView, at: number): number {
  return Number(view.getBigUint64(at, true));
}

/**
 * Where the directory is, read from the last bytes of the file. end is those bytes, and fileSize how many bytes
 * the whole file is. Null when the bytes do not end the way a ZIP does: the file is no ZIP, or not all of one.
 */
export function zipDirectoryOf(end: ArrayBuffer, fileSize: number): ZipDirectory | null {
  const view = new DataView(end);
  /** Where in the file the first byte of end is */
  const start = fileSize - end.byteLength;
  // The last record, looked for from the end: the comment after it is nearly always empty
  let at = end.byteLength - 22;
  while (at >= 0 && view.getUint32(at, true) !== END) at -= 1;
  if (at < 0) return null;

  let found: ZipDirectory = {
    entries: view.getUint16(at + 10, true),
    size: view.getUint32(at + 12, true),
    offset: view.getUint32(at + 16, true)
  };
  // A number that does not fit is written as all ones, and the real one is in the record a locator before this
  // one points at
  if (found.entries === 0xffff || found.size === 0xffffffff || found.offset === 0xffffffff) {
    const locator = at - 20;
    if (locator < 0 || view.getUint32(locator, true) !== END64_LOCATOR) return null;
    const record = eightBytes(view, locator + 8) - start;
    if (record < 0 || record + 56 > end.byteLength || view.getUint32(record, true) !== END64) return null;
    found = {
      entries: eightBytes(view, record + 32),
      size: eightBytes(view, record + 40),
      offset: eightBytes(view, record + 48)
    };
  }
  // A directory that is said to be where the file is not, is not one
  return found.offset + found.size <= fileSize ? found : null;
}

/**
 * The entries a directory lists, in the order they are written. bytes is the directory from its start, or the
 * first part of it: an entry that is not all there ends the list.
 * A name is written in UTF-8 by most programs, whether they say so or not; one that is not is read the way a text
 * is (textOf): as GB18030 when it is that, which is how an archive made on a Chinese Windows names its files.
 */
export function zipEntriesOf(bytes: ArrayBuffer): ZipEntry[] {
  const view = new DataView(bytes);
  const entries: ZipEntry[] = [];
  let at = 0;
  while (at + 46 <= bytes.byteLength && view.getUint32(at, true) === ENTRY) {
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > bytes.byteLength) break;

    let size = view.getUint32(at + 24, true);
    if (size === 0xffffffff) {
      // The real size is in the extra field of large archives (0x0001), which holds, in this order, each of the
      // numbers that did not fit: the unpacked size is the first
      let extra = at + 46 + nameLength;
      const extraEnd = extra + extraLength;
      while (extra + 4 <= extraEnd) {
        const length = view.getUint16(extra + 2, true);
        if (view.getUint16(extra, true) === 0x0001 && length >= 8) {
          size = eightBytes(view, extra + 4);
          break;
        }
        extra += 4 + length;
      }
    }
    const written = textOf(bytes.slice(at + 46, at + 46 + nameLength), false);
    const folder = written.endsWith('/');
    entries.push({ name: folder ? written.slice(0, -1) : written, folder, size: folder ? 0 : size });
    at = next;
  }
  return entries;
}

/**
 * What an archive of fileSize bytes holds. fetch gives the bytes of the file from first to last, both counted:
 * it is asked for the end of the file, and for the directory when that is not within the end.
 * Null when the file is no ZIP.
 */
export async function zipListOf(
  fileSize: number,
  fetch: (first: number, last: number) => Promise<ArrayBuffer>
): Promise<ZipList | null> {
  if (fileSize === 0) return null;
  const from = Math.max(0, fileSize - ZIP_END_BYTES);
  const end = await fetch(from, fileSize - 1);
  const directory = zipDirectoryOf(end, fileSize);
  if (!directory) return null;
  /** The byte after the last that is read of the directory */
  const until = directory.offset + Math.min(directory.size, ZIP_DIRECTORY_BYTES);
  const bytes =
    directory.offset >= from
      ? end.slice(directory.offset - from, until - from)
      : await fetch(directory.offset, until - 1);
  return { entries: zipEntriesOf(bytes), of: directory.entries };
}
