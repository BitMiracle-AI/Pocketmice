import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getServerInfo } from '@pocketmice/contract/domains/server';
import { useTestApi } from '../testing.ts';
import { getServerInfo as implementation } from './getServerInfo.ts';

const api = useTestApi();

test('getServerInfo answers anyone with the version the server was started with, how people sign in to it, and that it shows Office documents', async () => {
  assert.deepEqual(await api.as(null)(getServerInfo, {}), {
    ok: true,
    data: { version: '1.2.3', signInMethod: 'password', officePreview: true }
  });
});

test('a server with no document server says that it shows no Office documents', async () => {
  const without = implementation({ version: '1.2.3', signIn: { method: 'password' }, office: null });

  assert.deepEqual(await without.run({}, { user: null, apiKeyId: null, membership: null, clientIp: null }), {
    version: '1.2.3',
    signInMethod: 'password',
    officePreview: false
  });
});
