import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import { createOnlyOffice } from './onlyOffice.ts';

const document = {
  fileType: 'docx',
  key: '0f77bd2e-35b3-4c66-974f-d4356257f787',
  title: '季度预算 budget.docx',
  url: 'https://bucket.example.com/0f77bd2e-35b3-4c66-974f-d4356257f787?signed=yes'
};

/** The parts of a JSON Web Token, read the way the document server reads them */
function read(token: string) {
  const [header = '', payload = '', signature = ''] = token.split('.');
  const parsed = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>;
  return { header: parsed(header), payload: parsed(payload), signature, signedOver: `${header}.${payload}` };
}

test('a view is the document as it was given, to be read only, and is signed with the secret of the document server', () => {
  const office = createOnlyOffice({ url: 'https://office.example.com', secret: 'the shared secret' });
  const before = Math.floor(Date.now() / 1000);

  const view = office.view(document, 300);

  assert.deepEqual(view.document, {
    ...document,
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
  assert.deepEqual(view.editorConfig, { mode: 'view' });
  const { header, payload, signature, signedOver } = read(view.token);
  assert.deepEqual(header, { alg: 'HS256', typ: 'JWT' });
  assert.equal(signature, createHmac('sha256', 'the shared secret').update(signedOver).digest('base64url'));
  // What is signed is what the page hands over, and the time it is good until
  const { exp, ...signed } = payload;
  assert.deepEqual(signed, { document: view.document, editorConfig: view.editorConfig });
  assert.ok(typeof exp === 'number' && exp >= before + 300 && exp <= before + 301, `exp is ${String(exp)}`);
});

test('another secret signs the same view differently', () => {
  const one = createOnlyOffice({ url: 'https://office.example.com', secret: 'one' }).view(document, 300);
  const other = createOnlyOffice({ url: 'https://office.example.com', secret: 'other' }).view(document, 300);

  assert.notEqual(read(one.token).signature, read(other.token).signature);
});

test('the address of the document server is given without a slash at its end', () => {
  assert.equal(createOnlyOffice({ url: 'https://office.example.com/', secret: 's' }).url, 'https://office.example.com');
  assert.equal(createOnlyOffice({ url: 'http://localhost:11212', secret: 's' }).url, 'http://localhost:11212');
});
