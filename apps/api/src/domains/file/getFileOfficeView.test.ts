import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createApiKey } from '@pocketmice/contract/domains/apiKey';
import {
  createFolder,
  DOWNLOAD_URL_SECONDS,
  FILE_CONTENT_PATH,
  getFileOfficeView,
  trashFile
} from '@pocketmice/contract/domains/file';
import { createSpace } from '@pocketmice/contract/domains/space';
import { spaceMembers } from '@pocketmice/db/schema/space';
import { ApiError, type CurrentUser } from '../../http/operation.ts';
import { NOBODY, TEST_OFFICE, useTestApi } from '../testing.ts';
import { getFileOfficeView as implementation } from './getFileOfficeView.ts';

const api = useTestApi();

interface Uploaded {
  id: string;
  version: { id: string; size: number; sha256: string };
}

async function makeSpace(owner: CurrentUser) {
  const result = await api.as(owner)(createSpace, { name: 'Research notes' });
  assert.ok(result.ok, `createSpace should have worked: ${JSON.stringify(result)}`);
  return result.data.space.id;
}

/** Uploads content as this person, as a new file or over one, and returns the file */
async function upload(person: CurrentUser, query: Record<string, string>, content: Buffer | string) {
  const body = Buffer.from(content);
  const response = await api.send(person, `${FILE_CONTENT_PATH}?${new URLSearchParams(query)}`, {
    method: 'PUT',
    headers: { 'content-length': String(body.length) },
    body
  });
  const answer = (await response.json()) as { file: Uploaded };
  assert.equal(response.status, 200, `the upload should have worked: ${JSON.stringify(answer)}`);
  return answer.file;
}

/** What a token says, when it is signed with the secret of the test's document server: the way that server reads one */
function signedIn(token: string): Record<string, unknown> {
  const [header = '', payload = '', signature = ''] = token.split('.');
  assert.equal(
    signature,
    createHmac('sha256', TEST_OFFICE.secret).update(`${header}.${payload}`).digest('base64url'),
    'the token should be signed with the secret of the document server'
  );
  return JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<string, unknown>;
}

test('getFileOfficeView answers with what the document server is handed: the version by its id, where its bytes are, read only, signed', async () => {
  const ada = await api.addPerson('Ada');
  const spaceId = await makeSpace(ada);
  const file = await upload(ada, { spaceId, name: '季度预算 Budget.DOCX', description: '' }, 'the bytes of a document');
  const before = Math.floor(Date.now() / 1000);

  const result = await api.as(ada)(getFileOfficeView, { spaceId, fileId: file.id, versionId: null });

  assert.ok(result.ok, JSON.stringify(result));
  const { serverUrl, config } = result.data;
  assert.equal(serverUrl, TEST_OFFICE.url);
  const { url, ...named } = config.document;
  assert.deepEqual(named, {
    fileType: 'docx',
    key: file.version.id,
    title: '季度预算 Budget.DOCX',
    permissions: {
      edit: false,
      comment: false,
      review: false,
      chat: false,
      protect: false,
      download: false,
      print: true,
      copy: true
    }
  });
  assert.deepEqual(config.editorConfig, { mode: 'view' });
  // The address is the storage's: whoever holds it fetches the bytes, as the document server will
  assert.equal(await (await fetch(url)).text(), 'the bytes of a document');
  // What is signed is what was answered with, and it is good for as long as the address
  const { exp, ...signed } = signedIn(config.token);
  assert.deepEqual(signed, { document: config.document, editorConfig: config.editorConfig });
  assert.ok(
    typeof exp === 'number' && exp >= before + DOWNLOAD_URL_SECONDS && exp <= before + DOWNLOAD_URL_SECONDS + 5,
    `exp is ${String(exp)}`
  );
});

test('getFileOfficeView names an earlier version by its own id, so that the document server keeps the two apart', async () => {
  const ada = await api.addPerson('Ada');
  const spaceId = await makeSpace(ada);
  const first = await upload(ada, { spaceId, name: 'plan.xlsx', description: '' }, 'the first');
  const second = await upload(ada, { spaceId, fileId: first.id, baseVersionId: first.version.id }, 'the second');

  const now = await api.as(ada)(getFileOfficeView, { spaceId, fileId: first.id, versionId: null });
  const earlier = await api.as(ada)(getFileOfficeView, { spaceId, fileId: first.id, versionId: first.version.id });

  assert.ok(now.ok && earlier.ok);
  assert.deepEqual(
    [now.data.config.document.key, earlier.data.config.document.key],
    [second.version.id, first.version.id]
  );
  assert.equal(await (await fetch(now.data.config.document.url)).text(), 'the second');
  assert.equal(await (await fetch(earlier.data.config.document.url)).text(), 'the first');
});

test('getFileOfficeView is NOT_FOUND for what has no content to show: no such file, a folder, a file in the trash, a version of another file', async () => {
  const ada = await api.addPerson('Ada');
  const spaceId = await makeSpace(ada);
  const file = await upload(ada, { spaceId, name: 'notes.docx', description: '' }, 'kept');
  const other = await upload(ada, { spaceId, name: 'other.docx', description: '' }, 'another');
  const folder = await api.as(ada)(createFolder, { spaceId, parentId: null, name: 'Reports', description: '' });
  assert.ok(folder.ok);
  const trashed = await upload(ada, { spaceId, name: 'gone.docx', description: '' }, 'in the trash');
  assert.ok((await api.as(ada)(trashFile, { spaceId, fileId: trashed.id })).ok);

  for (const input of [
    { fileId: NOBODY, versionId: null },
    { fileId: folder.data.file.id, versionId: null },
    { fileId: trashed.id, versionId: null },
    { fileId: file.id, versionId: other.version.id },
    { fileId: file.id, versionId: NOBODY }
  ]) {
    const result = await api.as(ada)(getFileOfficeView, { spaceId, ...input });
    assert.equal(!result.ok && result.code, 'NOT_FOUND', JSON.stringify(input));
  }
});

test('getFileOfficeView is NOT_FOUND on a server that has no document server', async () => {
  const ada = await api.addPerson('Ada');
  const spaceId = await makeSpace(ada);
  const file = await upload(ada, { spaceId, name: 'notes.docx', description: '' }, 'kept');
  const without = implementation({ db: api.db, storage: api.storage, office: null });

  await assert.rejects(
    without.run(
      { spaceId, fileId: file.id, versionId: null },
      { user: ada, apiKeyId: null, membership: null, clientIp: null }
    ),
    (error) => error instanceof ApiError && error.code === 'NOT_FOUND'
  );
});

test('getFileOfficeView is for a person signed in who can read the space: a viewer is answered, a key of the owner, someone outside and nobody are not', async () => {
  const ada = await api.addPerson('Ada');
  const grace = await api.addPerson('Grace');
  const stranger = await api.addPerson('Edsger');
  const spaceId = await makeSpace(ada);
  await api.db.insert(spaceMembers).values({ spaceId, userId: grace.id, role: 'viewer' });
  const file = await upload(ada, { spaceId, name: 'notes.docx', description: '' }, 'for members');
  const key = await api.as(ada)(createApiKey, { name: 'Agent', permission: 'write' });
  assert.ok(key.ok);
  const input = { spaceId, fileId: file.id, versionId: null };

  const viewer = await api.as(grace)(getFileOfficeView, input);
  assert.ok(viewer.ok);
  assert.equal(viewer.data.config.document.key, file.version.id);
  const agent = await api.withKey(key.data.apiKey.key)(getFileOfficeView, input);
  assert.equal(!agent.ok && agent.code, 'FORBIDDEN');
  const outside = await api.as(stranger)(getFileOfficeView, input);
  assert.equal(!outside.ok && outside.code, 'UNKNOWN_SPACE');
  const nobody = await api.as(null)(getFileOfficeView, input);
  assert.equal(!nobody.ok && nobody.code, 'UNAUTHENTICATED');
});
