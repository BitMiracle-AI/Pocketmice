// The setup the tests of the domains share: a temporary database and a bucket of their own for the storage, people in
// the database, and calling the api the way a web page or an agent does. It is not a test, and nothing a running server uses imports it.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { after, afterEach, before } from 'node:test';
import { createAdaptorServer } from '@hono/node-server';
import { type ApiClient, createApiClient } from '@pocketmice/client/api';
import { apiKeyAuthorization } from '@pocketmice/contract/domains/apiKey';
import { connectDb, type Db } from '@pocketmice/db';
import { users } from '@pocketmice/db/schema/auth';
import { createTestDb, type TestDb } from '@pocketmice/db/testing';
import { eq } from 'drizzle-orm';
import { createApp } from '../app.ts';
import { requireEnv } from '../env.ts';
import { createOnlyOffice } from '../external/office/onlyOffice.ts';
import type { FileStorage } from '../external/storage/fileStorage.ts';
import { type MiniS3, startMiniS3 } from '../external/storage/miniS3.testing.ts';
import { createS3Storage } from '../external/storage/s3Storage.ts';
import { describeError } from '../http/errorLog.ts';
import type { CurrentUser } from '../http/operation.ts';
import { identifyCaller } from './apiKey/identifyCaller.ts';
import { findConversationAccess } from './conversation/findConversationAccess.ts';
import { fileContentTools } from './file/fileContentTools.ts';
import { domainImplementations } from './implementations.ts';
import { prepareSignIn } from './prepareSignIn.ts';
import { findMembership } from './space/findMembership.ts';

export const WEB_ORIGIN = 'http://localhost:11211';

/** An id that is written correctly and that nothing in the database has */
export const NOBODY = '00000000-0000-4000-8000-000000000000';

/**
 * The document server the api of a test file has: its address, and the secret it would check signatures with.
 * Nothing listens there: the api only signs for it, and a test reads the signature itself.
 */
export const TEST_OFFICE = { url: 'https://office.test', secret: 'the secret of the test document server' };

/** The name of the bucket a test file keeps its bytes in, in the small S3 started for it */
const BUCKET = 'files';

/** The request header a test uses to say who is calling, in place of the sign-in cookie */
const TEST_USER_HEADER = 'x-test-user';

export interface TestApi {
  /** The temporary database of this test file */
  readonly db: Db;
  /** The storage of this test file: a bucket of the small S3 of miniS3.testing.ts, which keeps it in memory */
  readonly storage: FileStorage;
  /** How many objects that bucket really holds: what a test asks to see what is kept, and what is gone */
  storedObjects: () => number;
  /** The bytes that bucket really holds under a key, which is the id of a version. Undefined when it holds none */
  storedBytes: (key: string) => Buffer | undefined;
  /**
   * Adds a person who signed up under this name: their user row, and what every signed-in person has (see
   * prepareSignIn). The sign-in library is not involved; it is tested in domains/auth/auth.test.ts.
   */
  addPerson: (name?: string) => Promise<CurrentUser>;
  /** Calls operations as this person, the way the web app does. Null calls them signed out */
  as: (person: CurrentUser | null) => ApiClient;
  /** Calls operations with this API key, the way an agent does: no web page, no sign-in */
  withKey: (key: string) => ApiClient;
  /**
   * Sends one request as it is, for what is not an operation (the content of files). who is a person, signed in the
   * way the web app is; or an API key; or null for nobody.
   */
  send: (who: CurrentUser | { key: string } | null, path: string, init?: RequestInit) => Promise<Response>;
  /**
   * Listens on a port of this machine, one the system picks, and returns the address: http://127.0.0.1:<port>. For
   * a caller that sends its requests over a real connection, like the SDK; the other ways of calling here hand the
   * request to the app without one. Called again it returns the same address, and the port is given back when the
   * file is done.
   */
  listen: () => Promise<string>;
  /**
   * What the server reported about itself since the last call. A test that expects the server to fail takes the
   * reports here; a report nobody took fails the test it happened in.
   */
  takeReported: () => { error: unknown; where: string }[];
}

/**
 * Call it once at the top of a test file. The file gets a temporary database and a bucket of its own, both gone
 * when the file is done, and an api on top of them with every operation, the content address, the
 * MCP entrance and the events of the spaces.
 */
export function useTestApi(): TestApi {
  let testDb: TestDb | undefined;
  let db: Db | undefined;
  let stored: { storage: FileStorage; bucket: MiniS3 } | undefined;
  let app: ReturnType<typeof createApp> | undefined;
  let server: Server | undefined;
  let listening: Promise<string> | undefined;
  let reported: { error: unknown; where: string }[] = [];

  before(async () => {
    testDb = await createTestDb(requireEnv('DATABASE_URL'));
    const connected = connectDb(testDb.url);
    db = connected;
    const bucket = await startMiniS3();
    const storage = createS3Storage({
      endpoint: bucket.url,
      bucket: BUCKET,
      region: 'us-east-1',
      accessKeyId: 'test',
      secretAccessKey: 'test',
      forcePathStyle: true
    });
    stored = { storage, bucket };
    const reportError = (error: unknown, where: string) => reported.push({ error, where });
    app = createApp({
      // The sign-in library has no part in these tests
      auth: { handler: async () => new Response(null, { status: 404 }) },
      webOrigins: [WEB_ORIGIN],
      implementations: domainImplementations({
        db: connected,
        storage,
        office: createOnlyOffice(TEST_OFFICE),
        version: '1.2.3',
        // A server that sends no mail. Signing in with a code is tested in domains/auth
        signIn: { method: 'password' },
        reportError
      }),
      content: { db: connected, storage },
      mcp: { version: '1.2.3', tools: fileContentTools },
      events: { db: connected },
      // An API key is recognised the way a running server does it. Who is signed in is read from the test's header,
      // which holds the id of a user row
      identifyCaller: identifyCaller(connected, async (headers) => {
        const id = headers.get(TEST_USER_HEADER);
        if (id === null) return { user: null };
        const [user] = await connected.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, id));
        return { user: user ?? null };
      }),
      spaceMembership: (spaceId, userId) => findMembership(connected, spaceId, userId),
      conversationAccess: (spaceId, conversationId, userId) =>
        findConversationAccess(connected, spaceId, conversationId, userId),
      reportError
    });
  });

  afterEach(() => {
    const left = reported;
    reported = [];
    assert.deepEqual(
      left.map(({ error, where }) => `${where}: ${describeError(error)}`),
      [],
      'the server reported an internal error that the test did not expect'
    );
  });

  after(async () => {
    // A connection a caller left open is closed with the server: waiting for it would hold the file up
    server?.closeAllConnections();
    server?.close();
    // Disconnect first, then drop: a database someone is connected to cannot be dropped
    await db?.$client.end();
    await testDb?.drop();
    await stored?.bucket.close();
  });

  function ready() {
    if (!db || !app || !stored) throw new Error('useTestApi is used before the test file has started.');
    return { db, app, ...stored };
  }

  return {
    get db() {
      return ready().db;
    },

    get storage() {
      return ready().storage;
    },

    storedObjects() {
      return ready().bucket.objects.size;
    },

    storedBytes(key) {
      return ready().bucket.objects.get(`${BUCKET}/${key}`);
    },

    async send(who, path, init = {}) {
      const { app } = ready();
      const headers = new Headers(init.headers);
      if (who !== null && 'key' in who) headers.set('authorization', apiKeyAuthorization(who.key));
      else {
        // From the web app, unless the test says which web page it comes from
        if (!headers.has('origin')) headers.set('origin', WEB_ORIGIN);
        if (who !== null) headers.set(TEST_USER_HEADER, who.id);
      }
      return app.request(path, { ...init, headers });
    },

    async addPerson(name = 'Ada') {
      const { db } = ready();
      const [user] = await db
        .insert(users)
        .values({ name, email: `${name.toLowerCase().replaceAll(' ', '.')}-${randomUUID()}@example.com` })
        .returning({ id: users.id, email: users.email });
      if (!user) throw new Error('The user row was not created.');
      await prepareSignIn(db, user.id);
      return user;
    },

    as(person) {
      const { app } = ready();
      return createApiClient({
        baseUrl: 'http://api.test',
        fetch: async (url, init) =>
          app.request(url, {
            ...init,
            headers: { ...init.headers, origin: WEB_ORIGIN, ...(person && { [TEST_USER_HEADER]: person.id }) }
          }),
        reportError: (error, name) => assert.fail(`the client reported ${describeError(error)} calling ${name}`)
      });
    },

    withKey(key) {
      const { app } = ready();
      return createApiClient({
        baseUrl: 'http://api.test',
        fetch: async (url, init) =>
          app.request(url, { ...init, headers: { ...init.headers, authorization: apiKeyAuthorization(key) } }),
        reportError: (error, name) => assert.fail(`the client reported ${describeError(error)} calling ${name}`)
      });
    },

    listen() {
      const { app } = ready();
      listening ??= new Promise<string>((resolve, reject) => {
        // Typed as possibly an HTTP/2 server; given no HTTP/2 options, what it builds is a plain HTTP server
        const started = createAdaptorServer({ fetch: app.fetch }) as Server;
        server = started;
        started.once('error', reject);
        started.listen(0, '127.0.0.1', () => {
          const address = started.address();
          if (address === null || typeof address === 'string') reject(new Error('The test server has no port.'));
          else resolve(`http://127.0.0.1:${address.port}`);
        });
      });
      return listening;
    },

    takeReported() {
      const taken = reported;
      reported = [];
      return taken;
    }
  };
}
