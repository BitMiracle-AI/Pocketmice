import { z } from 'zod';
import { id } from '../id.ts';
import { operation } from '../operation.ts';
import { cursor, limit, nextCursor, PAGED } from '../paging.ts';

// Files: what is in a space. This file has seven parts:
// 1. the tree, and how something in it is named and found;
// 2. the content of a file, and its versions;
// 3. the trash, and deleting for good;
// 4. looking for a file by words;
// 5. lists that come a page at a time;
// 6. how the content gets in and out, which is not through operations;
// 7. the operations.
//
// 1. The tree. What is in a space is a tree of files and folders, and "a file" here means either: a folder is a file
// of the kind folder. Every file has an id that never changes. Where it is, is the folder it is in (parentId), and
// null means directly in the space: that is how it is written in every input and every output.
// The operations take ids. A path, like /Reports/2026/summary.md, is the names from the top of the space down to the
// file. It is not stored: it is worked out when asked for, so every file in an answer has its path, and
// getFileByPath turns a path into the file. Renaming or moving a folder changes the path of everything in it.
// In one folder a name is used once. Folders nest FOLDER_DEPTH_MAX deep and no deeper.
// What looks the same is the same: names, paths, descriptions and what is looked for are kept in one way of writing
// each character (see sameWriting).
//
// 2. Content. A file has content, a folder has none. Every write to a file is a new version, and the versions
// before it stay: nothing a person or an agent writes destroys what was there. The version a file points at is its
// content now.
// To write over a file, the caller says which version it is replacing (baseVersionId). When that is no longer the
// current one, somebody else wrote in between, and the answer is CONFLICT: read the file again, then decide. No
// write goes over a version its writer has not seen.
// A version records who wrote it, and through which API key when an agent did. Bringing an old version back
// (restoreFileVersion) adds a version with the same content, so the history only ever grows.
// Every version is kept, so every version takes up room: all of them count towards what the space holds, and
// towards what whoever wrote them holds in it, which the owner of the space can limit (see "Storage limits" in
// space.ts). A write that would pass a limit is refused before its bytes are taken. How much of what the space
// holds is in one file, or in one folder with everything in it, is asked of getFileSize.
//
// 3. The trash. trashFile does not remove anything: it puts the file in the trash, and what is in a trashed folder
// goes with it. What is in the trash does not exist for any operation but these: getTrashedFiles lists it,
// restoreFile puts it back, and deleteFile and emptyTrash delete it for good. Its name is free while it is there.
// Deleting for good is the one thing here that destroys content, so it is for the owner of the space, signed in
// themselves: no API key does it. Whatever anyone else does to the content of a file, a member or an agent, the
// owner can undo: a write is a new version, and a delete is the trash.
// That is a promise about content. The name of a file, its description and the folder it is in have no history:
// updateFile and moveFile put a new one in the place of the old, and the old is not kept.
//
// 4. Looking for a file. Whoever does not know where a file is looks for it by words (getMatchingFiles): the files
// of a space, or of one folder and the folders inside it, that have every one of the words in their name or their
// description. Only what a file is called and how it is described is looked at: not what it holds, and not the
// names of the folders it is in. What is in the trash is not found.
// So a file is found by what was written down about it, and the time to write it down is when the file is made:
// whoever makes it knows what it is. That is why making a file or a folder asks for its description (createFolder,
// newFileQuery). It may be empty, and it may not be left out: having nothing to say is said, not passed over.
// Written afterwards it is a second call that nothing asks for.
//
// 5. Pages. A list that can grow without limit comes a page at a time, by the rule every such list has (paging.ts).
//
// 6. The content itself. Bytes do not go through operations, whose inputs and outputs are JSON. They are uploaded
// to one address of the api, FILE_CONTENT_PATH, with what an operation would take as its input written in the
// query: who may call it is checked the way it is for an operation, and a failure is the same error body. They are
// downloaded from the storage the files are kept in, and not from the api: getFileDownloadUrl answers with an
// address of it, which works for a few minutes.

/** What a file is: a file with content, or a folder that holds others */
export const FILE_KINDS = ['file', 'folder'] as const;

export type FileKind = (typeof FILE_KINDS)[number];

export const fileKind = z.enum(FILE_KINDS);

/**
 * Text in which every character is written one way. Some characters can be written in two ways that look the same:
 * é as one character, or as e followed by an accent, which is how macOS hands out the names of its files. Kept as
 * they come, the two would be two names in one folder that nobody can tell apart, and a path or a word typed one
 * way would not find a file written the other way.
 * So whatever text of a file is compared comes in through this: its name, a path, its description and what is
 * looked for. Each is turned into the first of the two ways (the form Unicode calls NFC) before anything else is
 * asked of it, and that is how it is kept and answered.
 * leftOut is what to answer when the text is not there at all: for a text whose absence wants more than a word.
 * NFC does one thing more, which nobody asked for and which is left as it is. A few hundred characters that
 * Unicode has only for the sake of older encodings become the character they stand for: the ohm sign becomes the
 * letter omega. Among them are old forms of Japanese characters, drawn a little differently from the usual one
 * (U+FA19 for U+795E), so a name written with one of those comes back written with the usual one. Keeping them
 * would take a rule of our own in the place of NFC.
 */
function sameWriting(leftOut?: string) {
  // What is said of a text that is not there at all, in place of the library's "expected string". Anything else
  // that is wrong with it is said as it always is
  const text =
    leftOut === undefined
      ? z.string()
      : z.string({ error: ({ input }) => (input === undefined ? leftOut : undefined) });
  return text.normalize('NFC');
}

/** The name of a file has at most this many characters */
export const FILE_NAME_MAX_LENGTH = 255;

/**
 * Whether this is a name a file can have: not empty, not too long, not . or .. (which mean something else in a
 * path), and free of / (which separates the names of a path) and of control characters.
 */
function isFileName(name: string): boolean {
  if (name.length === 0 || name.length > FILE_NAME_MAX_LENGTH || name === '.' || name === '..') return false;
  for (const character of name) {
    const code = character.charCodeAt(0);
    if (character === '/' || code < 32 || code === 127) return false;
  }
  return true;
}

/**
 * The name of a file or a folder. Spaces around it are dropped. Names are compared as they are written: Notes and
 * notes are two names. A character that can be written in two ways is written one way (see sameWriting), so the
 * two are one name.
 */
export const fileName = sameWriting()
  .trim()
  .refine(isFileName, `A name has 1 to ${FILE_NAME_MAX_LENGTH} characters, none of them /, and is not . or ..`);

/**
 * How deep folders nest at most. A folder directly in the space is 1 deep, a folder in it 2, and no folder is deeper
 * than this; a file can be in any of them. Making a folder that would be deeper is refused, and so is moving a
 * folder to where it, or a folder inside it, would be.
 * Nothing real comes near it. It is there because where a file is, is read from the folders it is in, up to the top
 * of the space: with no limit, somebody who may write could put a file so deep that reading where it is costs more
 * than anybody waits for, and it would be out of everybody's reach.
 */
export const FOLDER_DEPTH_MAX = 100;

/** The description of a file has at most this many characters */
export const FILE_DESCRIPTION_MAX_LENGTH = 1024;

/**
 * How the description of an operation that takes a description says what to write in it: once, for all of them.
 * It is what a model reads when the operation is its tool, at the moment it fills the field in.
 */
export const DESCRIBED =
  'description is what this is, for whoever looks for it later: getMatchingFiles reads names and descriptions and ' +
  'nothing else, so the words in it are the words this is found by. Say what it holds, in the words somebody ' +
  'would look for it with: its subject, the people, the project and the time it is about, what kind of thing it ' +
  'is and where it came from. The name is looked at already: do not say it again.';

/** The same for an operation that makes a file or a folder, where the description has to be there */
export const DESCRIBED_WHEN_MADE = `${DESCRIBED} It has to be there: give it empty only when nothing is known of it.`;

/**
 * What whoever leaves the description out is told. It is all a caller gets who never read how to write one: a
 * program written before making a file asked for it, or an agent with an older copy of the skill.
 */
const DESCRIPTION_LEFT_OUT =
  'It was left out. Say what this is, in the words somebody would look for it with (what it holds, its subject, ' +
  'the time it is about, where it came from): looking for files reads names and descriptions and nothing else. ' +
  'To give none, send it empty: that is said, and not left out.';

/**
 * What a file is, in the words of whoever wrote it down, a person or an agent: what it holds, where it came from,
 * what to do with it. Spaces around it are dropped. Empty means there is none.
 */
export const fileDescription = sameWriting(DESCRIPTION_LEFT_OUT).trim().max(FILE_DESCRIPTION_MAX_LENGTH);

/** A path has at most this many characters */
export const FILE_PATH_MAX_LENGTH = 4096;

/**
 * The names a path is made of, from the top of the space down. Null when the text is not a path: a path starts
 * with /, the names in it are separated by one / each, every one of them is a name a file can have, and nothing
 * follows the last. So / alone is no path: it would be the space itself, which is not a file.
 */
export function namesOfPath(path: string): string[] | null {
  if (!path.startsWith('/') || path.length > FILE_PATH_MAX_LENGTH) return null;
  const names = path.slice(1).split('/');
  return names.every((name) => name.trim() === name && isFileName(name)) ? names : null;
}

/** The path made of these names, from the top of the space down */
export function pathOfNames(names: readonly string[]): string {
  return `/${names.join('/')}`;
}

/** The path of a file: /Reports/2026/summary.md */
export const filePath = sameWriting().refine(
  (path) => namesOfPath(path) !== null,
  'A path is written like /folder/name: it starts with /.'
);

/** What to look for has at most this many characters: as many as a name, so that a whole name can be looked for */
export const SEARCH_QUERY_MAX_LENGTH = FILE_NAME_MAX_LENGTH;

const QUERY_LENGTH = `What to look for has 1 to ${SEARCH_QUERY_MAX_LENGTH} characters.`;

/**
 * What to look for: one word, or several with spaces between. Spaces around it are dropped. What it finds is said
 * once, in the description of getMatchingFiles.
 */
export const searchQuery = sameWriting().trim().min(1, QUERY_LENGTH).max(SEARCH_QUERY_MAX_LENGTH, QUERY_LENGTH);

/**
 * The words of what to look for: what is between its spaces. A space is a space of any kind, a tab or the wide
 * space of Chinese typing as well.
 */
export function wordsOfQuery(query: string): string[] {
  return query.split(/\s+/u).filter((word) => word !== '');
}

/** One content a file has had */
export const fileVersion = z.object({
  id: z.string(),
  /** How many bytes it is */
  size: z.number(),
  /** Its SHA-256, in hex. Two contents with the same one are the same content */
  sha256: z.string(),
  /** When it was written: an ISO 8601 time in UTC */
  createdAt: z.iso.datetime(),
  /** Who wrote it, by the name they go by */
  user: z.object({ id: z.string(), name: z.string() }),
  /** The API key it was written through, when an agent wrote it for that person. Null when they wrote it themselves */
  apiKey: z.object({ id: z.string(), name: z.string() }).nullable()
});

/** A file or a folder, as the members of its space see it */
export const file = z.object({
  id: z.string(),
  /** The folder it is in. Null when it is directly in the space */
  parentId: z.string().nullable(),
  name: z.string(),
  kind: fileKind,
  /** Empty when it has none */
  description: z.string(),
  /** Where it is: the names from the top of the space down to it */
  path: z.string(),
  /** Its content now. Null for a folder */
  version: fileVersion.nullable(),
  /** When it was made: an ISO 8601 time in UTC */
  createdAt: z.iso.datetime(),
  /** When its name, its description, its place or its content last changed */
  updatedAt: z.iso.datetime()
});

/** A file that was put in the trash. Its path is where restoreFile puts it back */
const trashedFile = file.extend({
  /** When it was put there */
  trashedAt: z.iso.datetime()
});

/**
 * The address the content of files is uploaded to. It is not an operation: what is sent is the bytes of a file.
 * A PUT uploads. The body is the content, sent with a content-length (not in chunks) and no larger than
 * MAX_FILE_BYTES; the query says what it is (newFileQuery or newVersionQuery). The answer is the file, as getFile
 * answers.
 * A download does not come through here: getFileDownloadUrl answers with the address the bytes are fetched from.
 */
export const FILE_CONTENT_PATH = '/api/fileContent';

/** The content of a file has at most this many bytes */
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** For how long the address getFileDownloadUrl answers with can be fetched from, in seconds */
export const DOWNLOAD_URL_SECONDS = 300;

/**
 * What a caller hands to fileContentPath for each of the two queries below. For a new file parentId may be null,
 * which is how every operation says "directly in the space"; in the query itself it is left out. The description
 * is not like that: empty is written, as description= with nothing after it.
 */
export type NewFileQuery = Omit<z.input<typeof newFileQuery>, 'parentId'> & { parentId?: string | null };
export type NewVersionQuery = z.input<typeof newVersionQuery>;

/**
 * The address of one upload, after the host: FILE_CONTENT_PATH with its query. Every caller builds
 * it here, so that a name is written into a query the one way that is right, and "none" is said the one way a
 * query can say it: a field that is null, or left out, is not written. An empty text is not "none", and is written.
 */
export function fileContentPath(query: NewFileQuery | NewVersionQuery): string {
  const written = new URLSearchParams();
  for (const [field, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) written.set(field, value);
  }
  return `${FILE_CONTENT_PATH}?${written}`;
}

/**
 * The query of an upload that makes a file: in the folder parentId, or directly in the space when parentId is left
 * out. (A query cannot say null, so here leaving it out is how "directly in the space" is said.)
 * description is what the file is (see DESCRIBED_WHEN_MADE), and has to be there: empty, description= with nothing after it,
 * makes the file without one. It is the one long thing in the query: 1024 characters of Chinese are about 9,200
 * bytes of address, which Node takes (its limit on a request's head is 16 KB) and a proxy in front may not (nginx
 * takes 8 KB unless told otherwise, and answers 414).
 * NOT_FOUND: there is no folder parentId. CONFLICT: the name is taken there. SPACE_STORAGE_LIMIT_EXCEEDED: the
 * space may not hold this much more. MEMBER_STORAGE_LIMIT_EXCEEDED: the space may, and the caller may not (see
 * "Storage limits" in space.ts).
 */
export const newFileQuery = z.strictObject({
  spaceId: id,
  parentId: id.optional(),
  name: fileName,
  description: fileDescription
});

/**
 * The query of an upload that writes over a file: the content becomes a new version, in place of baseVersionId.
 * NOT_FOUND: there is no such file. CONFLICT: baseVersionId is not the current version of the file: somebody wrote
 * to it since the caller read it, or it is a folder, which has no content. SPACE_STORAGE_LIMIT_EXCEEDED and
 * MEMBER_STORAGE_LIMIT_EXCEEDED: as for a new file. The version written over stays, so the whole of the new
 * content is added to what is held.
 */
export const newVersionQuery = z.strictObject({ spaceId: id, fileId: id, baseVersionId: id });

export const createFolder = operation({
  name: 'createFolder',
  description:
    'Makes a folder, in the folder parentId or directly in the space when parentId is null. Answers with the ' +
    'folder. ' +
    DESCRIBED_WHEN_MADE +
    ' NOT_FOUND: there is no folder parentId. CONFLICT: the name is taken there, or the folder would be ' +
    `deeper than folders nest, which is ${FOLDER_DEPTH_MAX} deep.`,
  kind: 'write',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'editor',
  input: z.object({
    spaceId: id,
    parentId: id.nullable(),
    name: fileName,
    description: fileDescription
  }),
  output: z.object({ file }),
  errors: ['NOT_FOUND', 'CONFLICT']
});

export const getFiles = operation({
  name: 'getFiles',
  description:
    'What is in the folder parentId, or directly in the space when parentId is null: files and folders ' +
    'together, in the order of their names. ' +
    PAGED +
    ' NOT_FOUND: there is no folder parentId.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, parentId: id.nullable(), limit, cursor }),
  output: z.object({ files: z.array(file), nextCursor }),
  errors: ['NOT_FOUND']
});

export const getFile = operation({
  name: 'getFile',
  description:
    'One file or folder, by its id: its name, its description, its path, and for a file which version its ' +
    'content is now (version: its id, its size, who wrote it and when). The content itself is not in the ' +
    'answer. NOT_FOUND: there is no such file.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, fileId: id }),
  output: z.object({ file }),
  errors: ['NOT_FOUND']
});

export const getFileDownloadUrl = operation({
  name: 'getFileDownloadUrl',
  description:
    'Where to download the content of a file from: of the version versionId, or of its content now when ' +
    'versionId is null. Answers with url, an address a GET fetches the bytes from, and version, the version they ' +
    'are (its id, its size, its sha256, who wrote it and when). The address is of the storage the files are kept ' +
    'in, not of this server: fetch it as it is, without the API key or the sign-in. A Range header fetches a ' +
    'part. It answers with the bytes as a file to save, under the name of the file. The address works for ' +
    `${DOWNLOAD_URL_SECONDS / 60} minutes, for whoever holds it: do not pass it on or keep it, ask for another. ` +
    'When the content now was asked for, version.id is the baseVersionId to write over the file with. ' +
    'NOT_FOUND: there is no such file, it is a folder, or it has no such version.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, fileId: id, versionId: id.nullable() }),
  output: z.object({ url: z.string(), version: fileVersion }),
  errors: ['NOT_FOUND']
});

// Office documents (those of Word, Excel and PowerPoint, and their like) are not drawn by a browser. A server may
// have a document server beside it, of ONLYOFFICE Docs, that shows them: getServerInfo says whether it has. The
// document server fetches the bytes itself, from an address of the storage like the one getFileDownloadUrl gives,
// and shows the document in a frame of its own, read only. It opens only what this operation signed, so who may
// see a document is decided here, as it is for a download.
// Only a person signed in is answered: the answer is of use to a page and to nothing else, so it is not a tool of
// an agent or a method of the SDK.
export const getFileOfficeView = operation({
  name: 'getFileOfficeView',
  description:
    'What the document server of this server is handed to show an Office document, read only: of the version ' +
    'versionId of a file, or of its content now when versionId is null. Answers with serverUrl, the address of ' +
    'the document server (its script is at /web-apps/apps/api/documents/api.js), and config, which the editor ' +
    'of that script is made with as it is, with how it is to look added: the document it names is the version, ' +
    'by its id, fetched from an address of the storage, and its signature (token) is what the document server ' +
    `opens it for. It is opened within ${DOWNLOAD_URL_SECONDS / 60} minutes or not at all: ask again each time ` +
    'a document is to be shown. NOT_FOUND: there is no such file, it is a folder, it has no such version, or ' +
    'this server has no document server (officePreview of getServerInfo says so).',
  kind: 'read',
  access: 'session',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, fileId: id, versionId: id.nullable() }),
  output: z.object({
    serverUrl: z.string(),
    config: z.object({
      document: z.object({
        /** What kind of file it is: the end of its name, without the dot */
        fileType: z.string(),
        /** The id of the version: the document server keeps what it made of a document under it */
        key: z.string(),
        /** The name of the file */
        title: z.string(),
        /** Where the document server fetches the bytes from: an address of the storage, good for a few minutes */
        url: z.string(),
        /** What may be done with the document, each by the name the document server has for it */
        permissions: z.record(z.string(), z.boolean())
      }),
      editorConfig: z.object({ mode: z.literal('view') }),
      token: z.string()
    })
  }),
  errors: ['NOT_FOUND']
});

export const getFileByPath = operation({
  name: 'getFileByPath',
  description:
    'One file or folder, by its path: the names from the top of the space down to it, like ' +
    '/Reports/2026/summary.md. NOT_FOUND: there is nothing at the path.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, path: filePath }),
  output: z.object({ file }),
  errors: ['NOT_FOUND']
});

// The number is not in the answers that carry a file (getFile, getFiles): it is added up from everything under the
// folder, and a list of folders would pay that for each of them, every time it is read. It is asked for by
// itself, of the one file or folder it is wanted of.
export const getFileSize = operation({
  name: 'getFileSize',
  description:
    'How much a file or a folder holds: storageSize, in bytes, counted as getSpaceSize counts. For a file it is ' +
    'every version of it, the versions before the current one included, since all of them are kept: it can be ' +
    'more than the size of its content now, which is version.size of getFile. For a folder it is every version ' +
    'of every file in it and in the folders inside it. What is in the trash is not counted, so the files and ' +
    'folders directly in a space together hold what getSpaceSize answers, less what is in the trash. It is added ' +
    'up when it is asked for, and that takes longer the more files a folder has, over ten seconds for a ' +
    'million: ask it of the folders it is wanted of, not of every folder of a list. NOT_FOUND: there is no such ' +
    'file.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, fileId: id }),
  output: z.object({
    /** The bytes of every version of the file, or of every file in the folder. What is in the trash is left out */
    storageSize: z.number()
  }),
  errors: ['NOT_FOUND']
});

export const getMatchingFiles = operation({
  name: 'getMatchingFiles',
  description:
    'Looks for files and folders by words, for when it is not known where something is. query is one word or ' +
    'several with spaces between; a file or a folder matches when every word is in its name or in its ' +
    'description, in capitals or not. One word may be in the name and another in the description. A word is ' +
    'looked for as it is written: no character stands for others, and there is no "or" and no "not", so a few ' +
    'words find more than a sentence does. Only names and descriptions are looked at: not what a file holds, ' +
    'and not the names of the folders it is in. folderId is the folder to look in, together with the folders ' +
    'inside it, or null for the whole space; the folder itself is not among what is found. With kind, only ' +
    'files or only folders. What is in the trash is not found. The latest changed come first. ' +
    PAGED +
    ' Finding nothing is an empty list, not an error. A file that changes while the pages are being read moves ' +
    'to the front, so the pages after may not have it. NOT_FOUND: there is no folder folderId.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({
    spaceId: id,
    folderId: id.nullable(),
    query: searchQuery,
    kind: fileKind.optional(),
    limit,
    cursor
  }),
  output: z.object({ files: z.array(file), nextCursor }),
  errors: ['NOT_FOUND']
});

export const updateFile = operation({
  name: 'updateFile',
  description:
    'Changes the name of a file or a folder, its description, or both: what is left out stays as it is. Where ' +
    'it is does not change; that is moveFile. Answers with the file as it is after the change. ' +
    DESCRIBED +
    ' NOT_FOUND: there is no such file. CONFLICT: the new name is taken in the folder it is in.',
  kind: 'write',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'editor',
  input: z
    .object({ spaceId: id, fileId: id, name: fileName.optional(), description: fileDescription.optional() })
    .refine(
      (input) => input.name !== undefined || input.description !== undefined,
      'Give a name, a description, or both: there is nothing else to change.'
    ),
  output: z.object({ file }),
  errors: ['NOT_FOUND', 'CONFLICT']
});

export const moveFile = operation({
  name: 'moveFile',
  description:
    'Moves a file or a folder into the folder parentId, or to directly in the space when parentId is null. It ' +
    'keeps its name. Answers with the file as it is after the move. NOT_FOUND: there is no such file, or no ' +
    'folder parentId. CONFLICT: its name is taken there, the folder to move it into is the file itself or ' +
    `inside it, or a folder would end up deeper than folders nest, which is ${FOLDER_DEPTH_MAX} deep.`,
  kind: 'write',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'editor',
  input: z.object({ spaceId: id, fileId: id, parentId: id.nullable() }),
  output: z.object({ file }),
  errors: ['NOT_FOUND', 'CONFLICT']
});

export const trashFile = operation({
  name: 'trashFile',
  description:
    'Puts a file in the trash, and with a folder everything in it. Nothing is removed: restoreFile puts it ' +
    'back. This is as far as deleting goes with an API key: deleting for good is done by the owner of the ' +
    'space, signed in themselves, on what is already in the trash. NOT_FOUND: there is no such file, or it is in ' +
    'the trash already.',
  kind: 'write',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'editor',
  input: z.object({ spaceId: id, fileId: id }),
  output: z.object({}),
  errors: ['NOT_FOUND']
});

export const restoreFile = operation({
  name: 'restoreFile',
  description:
    'Puts a file that was trashed back where it was, under the name it had. Answers with the file. NOT_FOUND: ' +
    'no such file was put in the trash. A file that is in the trash only because a folder it is in was ' +
    'trashed is not restored on its own: restore the folder. CONFLICT: its name has been taken in the ' +
    'meantime, or the folder it was in is in the trash now.',
  kind: 'write',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'editor',
  input: z.object({ spaceId: id, fileId: id }),
  output: z.object({ file }),
  errors: ['NOT_FOUND', 'CONFLICT']
});

export const getFileVersions = operation({
  name: 'getFileVersions',
  description:
    'The versions of a file, the latest first: the first is its content now. A folder has none. ' +
    PAGED +
    ' NOT_FOUND: there is no such file.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, fileId: id, limit, cursor }),
  output: z.object({ versions: z.array(fileVersion), nextCursor }),
  errors: ['NOT_FOUND']
});

export const restoreFileVersion = operation({
  name: 'restoreFileVersion',
  description:
    'Makes an old version of a file its content again. The old version is not moved: a new version with the ' +
    'same content is added, written by the caller, in place of baseVersionId, the version that is current ' +
    'now. Answers with the file. Asked to bring back the version that is current already, it changes nothing. ' +
    'NOT_FOUND: there is no such file, or it has no such version. CONFLICT: baseVersionId is not the current ' +
    'version of the file: somebody wrote to it in the meantime. SPACE_STORAGE_LIMIT_EXCEEDED: the new version ' +
    'is as large as the old one, and the space may not hold that much more (see getSpaceSize). ' +
    'MEMBER_STORAGE_LIMIT_EXCEEDED: the space may, and the caller may not (see getMembers). For both, only the ' +
    'owner of the space can help.',
  kind: 'write',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'editor',
  input: z.object({ spaceId: id, fileId: id, versionId: id, baseVersionId: id }),
  output: z.object({ file }),
  errors: ['NOT_FOUND', 'CONFLICT', 'SPACE_STORAGE_LIMIT_EXCEEDED', 'MEMBER_STORAGE_LIMIT_EXCEEDED']
});

export const deleteFile = operation({
  name: 'deleteFile',
  description:
    'Deletes for good a file that was put in the trash: every version of it, and with a folder everything in ' +
    'it. Nothing brings it back. NOT_FOUND: no such file was put in the trash. Only what is in the trash is ' +
    'deleted: trash it first. A file that is in the trash only because a folder it is in was trashed is not ' +
    'deleted on its own: it goes with the folder.',
  kind: 'write',
  access: 'session',
  belongsTo: 'space',
  minRole: 'owner',
  input: z.object({ spaceId: id, fileId: id }),
  output: z.object({}),
  errors: ['NOT_FOUND']
});

export const emptyTrash = operation({
  name: 'emptyTrash',
  description: 'Deletes for good everything in the trash of a space. Nothing brings it back.',
  kind: 'write',
  access: 'session',
  belongsTo: 'space',
  minRole: 'owner',
  input: z.object({ spaceId: id }),
  output: z.object({}),
  errors: []
});

export const getTrashedFiles = operation({
  name: 'getTrashedFiles',
  description:
    'The files that were put in the trash in a space, the latest first. ' +
    PAGED +
    ' A file that is there only because a folder it is in was trashed is not listed: it comes back with the ' +
    'folder. Until restoreFile puts it back, what is in the trash does not exist for any other operation: ' +
    'asked for by its id, it is NOT_FOUND.',
  kind: 'read',
  access: 'authenticated',
  belongsTo: 'space',
  minRole: 'viewer',
  input: z.object({ spaceId: id, limit, cursor }),
  output: z.object({ files: z.array(trashedFile), nextCursor }),
  errors: []
});
