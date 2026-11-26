import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_SIZE_DEFAULT, PAGE_SIZE_MAX } from '../paging.ts';
import {
  createFolder,
  FILE_DESCRIPTION_MAX_LENGTH,
  FILE_NAME_MAX_LENGTH,
  FILE_PATH_MAX_LENGTH,
  fileContentPath,
  fileDescription,
  fileName,
  filePath,
  getFiles,
  getMatchingFiles,
  namesOfPath,
  newFileQuery,
  newVersionQuery,
  pathOfNames,
  SEARCH_QUERY_MAX_LENGTH,
  searchQuery,
  updateFile,
  wordsOfQuery
} from './file.ts';

const SPACE = '11111111-1111-4111-8111-111111111111';
const FILE = '22222222-2222-4222-8222-222222222222';

test('the name of a file is trimmed, and is compared as it is written', () => {
  assert.equal(fileName.parse('  Quarterly report.md '), 'Quarterly report.md');
  // A name may have spaces and dots in it, start with a dot, and be in any script
  for (const name of ['a', '.env', 'a b', 'notes.2026.md', '报告', '...', 'a'.repeat(FILE_NAME_MAX_LENGTH)]) {
    assert.equal(fileName.safeParse(name).success, true, `"${name.slice(0, 20)}"`);
  }
});

test('a name that is empty, too long, . or .., or has a / or a control character in it is refused', () => {
  for (const name of ['', '   ', '.', '..', ' .. ', 'a/b', '/', 'a\nb', 'a\tb', 'a\u0000b', 'a\u007fb']) {
    assert.equal(fileName.safeParse(name).success, false, JSON.stringify(name));
  }
  assert.equal(fileName.safeParse('a'.repeat(FILE_NAME_MAX_LENGTH + 1)).success, false);
});

test('a character that can be written in two ways is written one way: in a name, a path, a description and what is looked for', () => {
  // é as one character, and as e followed by an accent: what macOS hands out as the name of a file
  const [one, two] = ['caf\u00e9', 'cafe\u0301'];
  assert.notEqual(one, two);

  assert.equal(fileName.parse(`${two}.txt`), `${one}.txt`);
  assert.equal(filePath.parse(`/${two}/${two}.txt`), `/${one}/${one}.txt`);
  assert.equal(fileDescription.parse(`Menu of the ${two}`), `Menu of the ${one}`);
  assert.equal(searchQuery.parse(two), one);
  // Korean typed on macOS comes the same way: the parts of a syllable one by one
  assert.equal(fileName.parse('\u1112\u1161\u11ab'), '\ud55c');

  // Only two ways of writing one character are brought together. A character that is another one, however alike,
  // stays: the wide A of Chinese and Japanese typing is not A, and the one letter \ufb01 is not f and i
  assert.equal(fileName.parse('\uff21.txt'), '\uff21.txt');
  assert.equal(fileName.parse('\ufb01le.txt'), '\ufb01le.txt');

  // What is counted is what is kept: as many é as a name has characters, each written as two
  assert.equal(fileName.parse('e\u0301'.repeat(FILE_NAME_MAX_LENGTH)).length, FILE_NAME_MAX_LENGTH);
});

test('a description is trimmed, may be empty, and has a limit', () => {
  assert.equal(fileDescription.parse('  Raw data. Do not edit. '), 'Raw data. Do not edit.');
  assert.equal(fileDescription.parse('   '), '');
  assert.equal(fileDescription.safeParse('a'.repeat(FILE_DESCRIPTION_MAX_LENGTH)).success, true);
  assert.equal(fileDescription.safeParse('a'.repeat(FILE_DESCRIPTION_MAX_LENGTH + 1)).success, false);
});

test('a path is the names from the top down, each after a /, and reads back as the same names', () => {
  assert.deepEqual(namesOfPath('/Reports'), ['Reports']);
  assert.deepEqual(namesOfPath('/Reports/2026/Quarterly report.md'), ['Reports', '2026', 'Quarterly report.md']);
  assert.equal(pathOfNames(['Reports', '2026', 'Quarterly report.md']), '/Reports/2026/Quarterly report.md');
  assert.equal(filePath.safeParse('/Reports/2026').success, true);
});

test('text that is not a path is refused: no / in front, an empty name, a name no file can have, or too long', () => {
  for (const path of [
    '',
    '/',
    'Reports',
    'Reports/2026',
    '/Reports/',
    '//Reports',
    '/Reports//2026',
    '/a/../b',
    '/a/.'
  ]) {
    assert.equal(namesOfPath(path), null, `"${path}"`);
    assert.equal(filePath.safeParse(path).success, false, `"${path}"`);
  }
  // A name is not trimmed inside a path: what is asked for is the file of exactly that name
  assert.equal(namesOfPath('/Reports /2026'), null);
  assert.equal(namesOfPath(`/${'a/'.repeat(FILE_PATH_MAX_LENGTH / 2)}a`), null);
});

test('createFolder says where: parentId is a folder, or null for directly in the space, and cannot be left out', () => {
  const input = createFolder.input;

  assert.deepEqual(input.parse({ spaceId: SPACE, parentId: null, name: 'Reports', description: '' }), {
    spaceId: SPACE,
    parentId: null,
    name: 'Reports',
    description: ''
  });
  assert.equal(input.safeParse({ spaceId: SPACE, parentId: FILE, name: 'Reports', description: '' }).success, true);
  assert.equal(input.safeParse({ spaceId: SPACE, name: 'Reports', description: '' }).success, false);
});

test('making a folder or a file says what it is: the description may be empty, and may not be left out', () => {
  const folder = { spaceId: SPACE, parentId: null, name: 'Reports' };
  const file = { spaceId: SPACE, name: 'report.md' };

  for (const [input, rest] of [
    [createFolder.input, folder],
    [newFileQuery, file]
  ] as const) {
    assert.equal(input.safeParse({ ...rest, description: '' }).success, true);
    assert.equal(input.parse({ ...rest, description: ' Q3 figures ' }).description, 'Q3 figures');

    // Left out, the caller is told what to write: it may never have read how
    const leftOut = input.safeParse(rest);
    assert.equal(leftOut.success, false);
    const [issue] = leftOut.error?.issues ?? [];
    assert.deepEqual(issue?.path, ['description']);
    assert.match(issue?.message ?? '', /^It was left out\. Say what this is/);
  }

  // Anything else that is wrong with it is said as it always is, and not as "left out"
  const tooLong = newFileQuery.safeParse({ ...file, description: 'a'.repeat(FILE_DESCRIPTION_MAX_LENGTH + 1) });
  assert.doesNotMatch(tooLong.error?.issues[0]?.message ?? '', /left out/);
  const notText = createFolder.input.safeParse({ ...folder, description: 5 });
  assert.doesNotMatch(notText.error?.issues[0]?.message ?? '', /left out/);

  // Changing a file is not making one: a description left out there stays as it is
  assert.equal(updateFile.input.safeParse({ spaceId: SPACE, fileId: FILE, name: 'Reports' }).success, true);
});

test('updateFile takes a name, a description or both, and refuses a change of nothing', () => {
  const input = updateFile.input;

  assert.equal(input.safeParse({ spaceId: SPACE, fileId: FILE, name: 'Reports' }).success, true);
  // An empty description is a change: it takes the description away
  assert.equal(input.safeParse({ spaceId: SPACE, fileId: FILE, description: '' }).success, true);
  assert.equal(input.safeParse({ spaceId: SPACE, fileId: FILE, name: 'Reports', description: 'x' }).success, true);
  assert.equal(input.safeParse({ spaceId: SPACE, fileId: FILE }).success, false);
  // A field that is misspelled is dropped, so nothing is left to change
  assert.equal(input.safeParse({ spaceId: SPACE, fileId: FILE, descripton: 'x' }).success, false);
});

test('a page has the default size when limit is left out, and never more than the largest', () => {
  const input = getFiles.input;

  assert.equal(input.parse({ spaceId: SPACE, parentId: null }).limit, PAGE_SIZE_DEFAULT);
  assert.equal(input.parse({ spaceId: SPACE, parentId: null, limit: PAGE_SIZE_MAX }).limit, PAGE_SIZE_MAX);
  for (const limit of [0, -1, 1.5, PAGE_SIZE_MAX + 1]) {
    assert.equal(input.safeParse({ spaceId: SPACE, parentId: null, limit }).success, false, `${limit}`);
  }
});

test('what to look for is trimmed, is not empty, and can be as long as a whole name', () => {
  assert.equal(searchQuery.parse('  q3 report '), 'q3 report');
  assert.equal(searchQuery.safeParse('a'.repeat(SEARCH_QUERY_MAX_LENGTH)).success, true);
  assert.equal(SEARCH_QUERY_MAX_LENGTH, FILE_NAME_MAX_LENGTH);
  for (const query of ['', '   ', '\u3000', 'a'.repeat(SEARCH_QUERY_MAX_LENGTH + 1)]) {
    assert.equal(searchQuery.safeParse(query).success, false, JSON.stringify(query.slice(0, 20)));
  }
});

test('the words of what to look for are what is between its spaces, of whatever kind', () => {
  assert.deepEqual(wordsOfQuery('report'), ['report']);
  assert.deepEqual(wordsOfQuery('q3  报告\t2026\u3000draft'), ['q3', '报告', '2026', 'draft']);
  // Nothing but a space separates: a dot, a dash and a quote are part of the word
  assert.deepEqual(wordsOfQuery('summary.md "q3-report"'), ['summary.md', '"q3-report"']);
  // What searchQuery lets through always has a word
  assert.deepEqual(wordsOfQuery(searchQuery.parse('  a ')), ['a']);
});

test('getMatchingFiles says where to look: folderId is a folder, or null for the whole space, and cannot be left out', () => {
  const input = getMatchingFiles.input;

  assert.deepEqual(input.parse({ spaceId: SPACE, folderId: null, query: ' report ' }), {
    spaceId: SPACE,
    folderId: null,
    query: 'report',
    limit: PAGE_SIZE_DEFAULT
  });
  assert.equal(input.safeParse({ spaceId: SPACE, folderId: FILE, query: 'report', kind: 'folder' }).success, true);
  assert.equal(input.safeParse({ spaceId: SPACE, query: 'report' }).success, false);
  assert.equal(input.safeParse({ spaceId: SPACE, folderId: null }).success, false);
  assert.equal(input.safeParse({ spaceId: SPACE, folderId: null, query: 'report', kind: 'image' }).success, false);
});

test('the query of an upload says a new file or a new version, and refuses a parameter it does not know', () => {
  // Left out, parentId means directly in the space: a query cannot say null
  assert.deepEqual(newFileQuery.parse({ spaceId: SPACE, name: ' report.md ', description: '' }), {
    spaceId: SPACE,
    name: 'report.md',
    description: ''
  });
  assert.equal(
    newFileQuery.safeParse({ spaceId: SPACE, parentId: FILE, name: 'report.md', description: '' }).success,
    true
  );
  assert.equal(newFileQuery.safeParse({ spaceId: SPACE, name: 'a/b', description: '' }).success, false);
  // A misspelled parameter is not dropped: the file would land somewhere the caller did not mean
  assert.equal(
    newFileQuery.safeParse({ spaceId: SPACE, parentid: FILE, name: 'report.md', description: '' }).success,
    false
  );

  assert.equal(newVersionQuery.safeParse({ spaceId: SPACE, fileId: FILE, baseVersionId: FILE }).success, true);
  // Writing over a file without saying which version is replaced is not a query
  assert.equal(newVersionQuery.safeParse({ spaceId: SPACE, fileId: FILE }).success, false);
});

test('the address of an upload is read back by the query it was written for', () => {
  /** The query of an address, as the server reads it */
  const queryOf = (path: string) => Object.fromEntries(new URL(path, 'https://api.example.com').searchParams);

  // A name with what a query gives a meaning of its own (a space, &, =, +, #, ?) and with another script
  const name = 'Q3 报告 & notes = a+b #1?.md';
  const description = 'Figures of Q3 & the notes = a+b #1? 第三季度的数字';
  const newFile = fileContentPath({ spaceId: SPACE, parentId: FILE, name, description });
  assert.equal(newFile.startsWith('/api/fileContent?'), true);
  assert.deepEqual(newFileQuery.parse(queryOf(newFile)), { spaceId: SPACE, parentId: FILE, name, description });

  // Directly in the space is null, as in every operation, or left out: neither is written into the query. An
  // empty description is written: it is not "none", it is what the caller said
  for (const parentId of [null, undefined]) {
    const path = fileContentPath({ spaceId: SPACE, parentId, name: 'a.md', description: '' });
    assert.deepEqual(queryOf(path), { spaceId: SPACE, name: 'a.md', description: '' });
    assert.equal(newFileQuery.safeParse(queryOf(path)).success, true);
  }

  // The longest description there is, in the script that takes the most bytes to write into an address: it
  // comes back as it went, and the address stays under what Node takes for the head of a request (16 KB)
  const longest = '描'.repeat(FILE_DESCRIPTION_MAX_LENGTH);
  const longestPath = fileContentPath({ spaceId: SPACE, parentId: FILE, name: 'a.md', description: longest });
  assert.equal(newFileQuery.parse(queryOf(longestPath)).description, longest);
  assert.equal(longestPath.length < 12 * 1024, true, `${longestPath.length}`);

  const newVersion = { spaceId: SPACE, fileId: FILE, baseVersionId: FILE };
  assert.deepEqual(newVersionQuery.parse(queryOf(fileContentPath(newVersion))), newVersion);
});
