import test from 'node:test';
import assert from 'node:assert/strict';
import {verify} from 'node:crypto';
import {handleReading} from '../server/index.mjs';
import {ownerId, config, publicKey, sample, simulatedDrive} from './server-drive-fixture.mjs';

const base = 'https://fixture.invalid/api/reading/drive';
const secret = JSON.stringify(config);
const invented = 'drive-' + '0'.repeat(64);

function fixture(t) {
  const drive = simulatedDrive();
  t.mock.method(globalThis, 'fetch', (url, init) => {
    drive.transport.push({cache: init.cache, redirect: init.redirect, signal: init.signal});
    return drive.reply(new Request(url, init));
  });
  drive.transport = [];
  drive.call = async (id = '', env = {READING_DRIVE: secret}, owner = ownerId) => {
    const response = await handleReading(new Request(base + (id ? '/' + id : '')), env, {ownerId: owner});
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.has('access-control-allow-origin'), false);
    return response;
  };
  drive.book = async () => (await (await drive.call()).json()).books[0];
  return drive;
}

test('独立配置缺失、主人不匹配或指定了根目录时关闭，绝不借用现有凭据', async t => {
  const api = fixture(t);
  for (const READING_DRIVE of [
    undefined, '', '{', secret.replace(ownerId, 'wrong-owner'), JSON.stringify({...config, type: 'oauth'}),
    JSON.stringify({...config, sub: 'other'}), JSON.stringify({...config, folder_id: 'root'}),
    JSON.stringify({...config, folder_id: 'bad/folder'}),
    JSON.stringify({...config, private_key: config.private_key.repeat(2)}),
    JSON.stringify({...config, private_key: config.private_key + 'extra'})
  ]) {
    const env = {DRIVE_ARCHIVE_AUDIO: secret, READING_DRIVE};
    assert.deepEqual(await (await api.call('', env)).json(), {enabled: false, books: []});
    assert.equal((await api.call(invented, env)).status, 404);
  }
  assert.deepEqual(await (await api.call('', {READING_DRIVE: secret}, 'someone')).json(), {enabled: false, books: []});
  assert.equal((await api.call(sample.id)).status, 404);
  assert.equal((await api.call('?fileId=' + sample.id)).status, 404);
  assert.equal(api.calls.length, 0);
});

test('只读签名、固定目录分页、三种格式和大小边界，过滤子目录、快捷方式与不允许下载的文件', async t => {
  const api = fixture(t);
  const max = 128 * 1024 * 1024;
  const epub = {...sample, name: '乙.epub', mimeType: 'application/epub+zip', id: 'E', size: String(max)};
  const pdf = {...sample, name: '丙.pdf', mimeType: 'application/pdf', id: 'P', size: String(max)};
  const txt = {...sample, name: '丁.txt', mimeType: 'application/octet-stream', id: 'T', size: String(max / 8)};
  const blocked = [
    {parents: ['other']}, {parents: [...sample.parents, 'other']}, {trashed: true},
    {capabilities: {canDownload: false}}, {capabilities: {}}, {size: '0'}, {size: String(max / 8 + 1)},
    {mimeType: 'application/vnd.google-apps.shortcut'}, {mimeType: 'text/html'}, {name: 'wrong.html'},
    {name: 'wrong.pdf'}, {version: null}, {...pdf, size: String(max + 1)}, {...epub, size: String(max + 1)}
  ].map((patch, i) => ({...sample, ...patch, id: 'blocked' + i}));
  api.pages = [{files: [sample, ...blocked], nextPageToken: '1'}, {files: [sample, epub, pdf, txt]}];
  const result = await (await api.call()).json();
  assert.equal(result.enabled, true);
  assert.equal(result.books.length, 4);
  assert.deepEqual(result.books.map(b => b.format), ['txt', 'epub', 'pdf', 'txt']);
  const {id} = result.books[0];
  assert.match(id, /^drive-[a-f0-9]{64}$/);
  assert.deepEqual(result.books[0], {id, title: '样书', author: '甲', format: 'txt', size: 4, version: '8'});
  assert.equal(result.books[1].author, '');
  for (const hidden of [sample.id, config.folder_id, ownerId, config.client_email])
    assert.ok(!JSON.stringify(result).includes(hidden));
  assert.equal(api.tokens.length, 1);
  const grant = api.tokens[0];
  assert.equal(grant.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [head, payload, signature] = grant.get('assertion').split('.');
  assert.ok(verify('RSA-SHA256', Buffer.from(head + '.' + payload), publicKey, Buffer.from(signature, 'base64url')));
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.equal(claims.iss, config.client_email);
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/drive.readonly');
  assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
  assert.equal(claims.exp - claims.iat, 300);
  assert.ok(!('sub' in claims));
  assert.equal(api.calls[0].method, 'POST');
  for (const {url, method, authorization} of api.calls.slice(1)) {
    assert.equal(method, 'GET');
    assert.equal(authorization, 'Bearer fixture-only');
    assert.equal(url.origin, 'https://www.googleapis.com');
    if (url.pathname.endsWith('/files'))
      assert.equal(url.searchParams.get('q'), "'" + config.folder_id + "' in parents and trashed = false");
  }
  for (const link of api.transport) {
    assert.equal(link.cache, 'no-store');
    assert.equal(link.redirect, 'manual');
    assert.ok(link.signal instanceof AbortSignal);
  }
});

test('打开时只认现有目录中的版本，移动、换版或撤权不下发旧文件', async t => {
  const api = fixture(t);
  const {id} = await api.book();
  assert.equal((await api.book()).id, id);
  assert.equal((await api.call(invented)).status, 404);
  assert.ok(api.calls.every(c => !c.url.pathname.endsWith(sample.id)));
  api.pages = [{files: [{...sample, version: '9'}]}];
  assert.notEqual((await api.book()).id, id);
  assert.equal((await api.call(id)).status, 404);
  api.pages = [{files: [sample]}];
  for (const changed of [{parents: ['elsewhere']}, {trashed: true}, {version: '9'}, {id: 'other'},
    {capabilities: {canDownload: false}}, {mimeType: 'application/vnd.google-apps.shortcut'}]) {
    api.getFile = () => ({...sample, ...changed});
    assert.equal((await api.call(id)).status, 404);
  }
  assert.ok(api.calls.every(c => !c.url.searchParams.has('alt')));
  let inspected = 0;
  api.getFile = () => ++inspected === 1 ? sample : {...sample, parents: ['moved']};
  assert.equal((await api.call(id)).status, 404);
  assert.equal(inspected, 2);
  api.getFile = () => sample;
  const root = api.root;
  let checked = 0;
  api.root = () => ({...root(), trashed: ++checked === 2});
  assert.equal((await api.call(id)).status, 404);
  assert.equal(checked, 2);
});

test('流式读取原书，下载跳转不带令牌，屏蔽上游文件名和响应头', async t => {
  const api = fixture(t);
  const {id} = await api.book();
  api.download = () => new Response('book', {headers: {
    'Content-Length': '4', 'Set-Cookie': 'ignored=test', 'Content-Type': 'text/html',
    'Content-Disposition': 'inline; filename="private.txt"'
  }});
  const response = await api.call(id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/plain');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="book.txt"');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(await response.text(), 'book');
  api.download = () => Response.redirect('https://synthetic.googleusercontent.com/dl');
  assert.equal(await (await api.call(id)).text(), 'book');
  const redirected = api.calls.find(c => c.url.hostname === 'synthetic.googleusercontent.com');
  assert.equal(redirected.authorization, null);
  api.download = () => Response.redirect('https://refused.invalid/dl');
  assert.equal((await api.call(id)).status, 503);
  assert.ok(!api.calls.some(c => c.url.hostname === 'refused.invalid'));
});

test('下载长度不匹配、分页不完整、凭据和网络错误安全失败', async t => {
  const api = fixture(t);
  const {id} = await api.book();
  for (const bytes of ['bad', 'wrong']) {
    api.download = () => new Response(bytes);
    await assert.rejects((await api.call(id)).arrayBuffer(), /DRIVE_UNAVAILABLE/);
  }
  api.download = () => new Response('bad', {headers: {'Content-Length': '3'}});
  assert.equal((await api.call(id)).status, 503);
  api.pages = [{files: [sample], incompleteSearch: true}];
  assert.equal((await api.call()).status, 503);
  api.pages = [{files: [], nextPageToken: '1'}, {files: [], nextPageToken: '1'}];
  assert.equal((await api.call()).status, 503);
  for (const failure of [
    () => { throw new Error('synthetic private information'); },
    () => new Response('synthetic private information', {status: 401}),
    () => Response.json({access_token: 'synthetic', scope: 'unexpected'})
  ]) {
    api.grant = failure;
    const failed = await api.call();
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), {error: 'DRIVE_UNAVAILABLE'});
  }
});

test('取书不预读完整文件，用户取消后关闭上游读取', {timeout: 3000}, async t => {
  const api = fixture(t);
  const {id} = await api.book();
  let cancelled = false;
  api.download = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('bo')); },
    cancel() { cancelled = true; }
  }));
  const response = await api.call(id);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'bo');
  await reader.cancel();
  assert.equal(cancelled, true);
});
