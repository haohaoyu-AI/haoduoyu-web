import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';
import {memoryDb} from './memory-outbox.mjs';

// Exercise the bundled voice button, controller, transport and real note entry store together.
async function fixture(mode = 'ok', drafts = new Map()) {
  const nodes = [];
  const calls = {mode, writes: [], receipts: [], audio: [], drafts, get notices() { return nodes.map(node => node.textContent); }};
  const toasts = {children:nodes, append(node) { nodes.push(node); }, get firstElementChild() { return nodes[0]; }};
  const document = {
    addEventListener() {}, querySelector(selector) { return selector === '#toasts' ? toasts : null; },
    createElement() { return {setAttribute() {}, remove() { const i = nodes.indexOf(this); if (i >= 0) nodes.splice(i, 1); }}; }
  };
  const context = vm.createContext({
    window: new EventTarget(), document,
    location: {href:'http://localhost/'}, setTimeout() {}, clearTimeout() {}, EventTarget, Event, AbortController, DOMException,
    URLSearchParams, URL, crypto, Blob, Response, structuredClone, TextEncoder, calls
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  await run('installRecordingLibrary()');
  run(`
    state.me = {id:'one', publicBusiness:true}; state.page = 'notes'; state.recordingLibrary = true;
    voicePaint = voiceScheduleWarm = haptic = paintDailyNotesPage = registerDailyNotesEvents = () => {};
    readNoteLabels = readDailyScore = diaryTitle.load = suggestForNote = async () => {};
    recordingLibraryHooks().archiveHeld = async row => calls.audio.push(row);
    getOfflineRuntime = () => ({
      state: {scope:state.me.id},
      async retainDrafts(rows) {
        for (const row of rows) if (row.kind === 'note_entry') {
          if (row.dirty || row.pending) calls.drafts.set(row.id, structuredClone(row));
          else calls.drafts.delete(row.id);
        }
      },
      async retainedDraftRecords() { return [...calls.drafts.values()].map(data => ({data})); },
      async retainedDrafts() { return []; }
    });
    voiceSession = voiceCreateSession();
    const fixtureUnavailable = () => { throw Object.assign(Error('服务暂不可用'), {status:503}); };
    api = apiNetwork = async (path, options = {}) => {
      const {pathname, searchParams} = new URL(path, location.href);
      const date = searchParams.get('date'), category = searchParams.get('category') || 'life';
      if (pathname === '/daily-notes') return {category, date, version:0, text:'', deleted:false, can_edit:false};
      if (pathname === '/note-entries') {
        if (calls.mode === 'readFail') fixtureUnavailable();
        return {category, date, entries:[], can_edit:calls.mode !== 'readonly', labels_version:3};
      }
      const id = pathname.split('/').at(-1);
      if (pathname.includes('/operations/')) {
        calls.receipts.push(id);
        if (calls.mode === 'unknown' || calls.mode === 'late' || calls.mode === 'late503') fixtureUnavailable();
        if (calls.mode === 'switchReceipt') state.me.id = 'two';
        return {labels_version:3, found:!!calls.remote, ...calls.remote};
      }
      if (options.method !== 'PUT') {
        if (calls.remote) return calls.remote;
        throw Object.assign(Error('尚无记录'), {status:404});
      }
      const body = structuredClone(options.body);
      calls.writes.push(structuredClone({id, ...body}));
      const stamp = new Date().toISOString();
      calls.duringPut?.(body);
      const saved = {id, labels:[], ...body, version:body.version + 1, deleted:false, can_edit:true, created_at:stamp, updated_at:stamp,
        content_hash:'synthetic', labels_version:3};
      if (calls.mode === 'late503') { calls.remote = saved; fixtureUnavailable(); }
      if (calls.mode === 'lost' || calls.mode === 'late') {
        calls.remote = saved;
        throw Object.assign(Error('断网'), {code:'NETWORK_UNAVAILABLE'});
      }
      if (calls.mode === 'switch') state.me = {id:'two', publicBusiness:true};
      if (calls.mode === 'unknown' || calls.mode === 'writeFail') fixtureUnavailable();
      if (calls.mode === 'wrong') return {...saved, text:'其他文字'};
      if (calls.mode === 'queue') return localDocument({local:saved, operation:{save_id:body.save_id}});
      return saved;
    };
    const finishNote = () => voiceSaveText('合成终稿', {blob:new Blob(['test'])});
    const lifeNotes = () => entryStores.get('life');
    const firstNote = () => [...lifeNotes().entries.values()][0];
    const checkNote = () => handleEntryAction({dataset:{noteEntryAction:'check'},
      closest:()=>({dataset:{noteEntry:firstNote().id}})}, lifeNotes());
  `);
  return {run, calls, nodes, context, finish: () => run('finishNote()')};
}

for (const mode of ['readFail', 'readonly', 'writeFail', 'unknown', 'wrong', 'queue']) {
  test('语音终稿未确认不报成功、不关联原声 · ' + mode, async () => {
    const {calls, finish, run} = await fixture(mode);
    await finish();
    assert.ok(!calls.notices.some(message => message.includes('已存进碎碎念')));
    assert.equal(calls.audio.length, 0);
    assert.equal(calls.writes.length, ['readFail', 'readonly'].includes(mode) ? 0 : 1);
    const item = run('firstNote()');
    assert.equal(item.draft, '合成终稿');
    if (mode === 'queue') return assert.match(calls.notices.at(-1), /待同步/);
    assert.equal(calls.drafts.get(item.id).draft, '合成终稿');
    if (mode === 'readFail') {
      calls.mode = 'ok';
      await run('checkNote()');
      await run('lifeNotes().save(firstNote().id)');
      assert.equal(calls.writes[0].id, item.id);
      assert.equal(item.phase, 'saved');
      assert.deepEqual(calls.notices, []);
    }
    if (mode === 'writeFail' || mode === 'unknown') {
      assert.equal(calls.receipts[0], calls.writes[0].save_id);
      assert.equal(calls.drafts.get(item.id).pending.saveId, calls.writes[0].save_id);
      calls.mode = 'ok';
      await run('lifeNotes().reconcile(firstNote().id)');
      await run('lifeNotes().retryPending(firstNote().id)');
      assert.deepEqual(calls.writes, [calls.writes[0], calls.writes[0]]);
      assert.equal(item.phase, 'saved');
      assert.equal(calls.audio.length, 1);
      assert.equal(calls.audio[0].noteId, item.id);
      assert.deepEqual(calls.notices, []);
    }
  });
}

test('语音终稿独立保存，不占用手工草稿和标签', async () => {
  const {run, calls, finish} = await fixture();
  await run('loadFloatingNotes()');
  const manual = run(`newFloatingNote(); editFloatingNote('手工草稿');
    const manual = floatingNotesSnapshot().item; lifeNotes().relabelDraft(manual.id, ['合成标签']); manual`);
  await finish();
  assert.equal(calls.writes.length, 1);
  const [write] = calls.writes;
  assert.notEqual(write.id, manual.id);
  assert.equal(write.text, '合成终稿');
  assert.equal(write.labels.length, 0);
  assert.equal(run('floatingNotesSnapshot().item.id'), manual.id);
  assert.equal(manual.draft, '手工草稿');
  assert.equal(manual.labels[0], '合成标签');
  assert.equal(manual.dirty, true);
  assert.equal(calls.audio.length, 1);
  assert.equal(calls.audio[0].noteId, write.id);
  assert.deepEqual(calls.notices, ['文字已存进碎碎念']);
});

test('录音库写好的那条，重读后马上在今日列表里，并请 AI 看一眼', async () => {
  const {run, calls} = await fixture();
  await run('loadFloatingNotes()');
  calls.suggested = [];
  run(`suggestForNote = async item => { calls.suggested.push([item.id, item.serverText]); };
    const readBefore = api;
    api = apiNetwork = async (path, options) => {
      const value = await readBefore(path, options), {pathname, searchParams} = new URL(path, location.href);
      if (pathname !== '/note-entries' || searchParams.get('category') !== 'life') return value;
      const stamp = new Date().toISOString();
      return {...value, entries:[{id:'12345678-1234-4321-8234-123456789abc', category:'life', date:value.date, text:'合成随手记', labels:[],
        version:1, deleted:false, can_edit:true, created_at:stamp, updated_at:stamp, content_hash:'synthetic', labels_version:3}]};
    };`);
  assert.equal(run('floatingNotesSnapshot().entries.length'), 0);
  await run("showRecordedNote('12345678-1234-4321-8234-123456789abc')");
  assert.deepEqual([...run('floatingNotesSnapshot().entries.map(item => item.serverText)')], ['合成随手记']);
  assert.deepEqual(calls.suggested.map(row => [...row]), [['12345678-1234-4321-8234-123456789abc', '合成随手记']]);
  assert.equal(calls.writes.length, 0);
});

// 真的录音留存、碎碎念保存、删除和补传，只有网络和本机数据库是假的。
async function keptFixture(mode, store, drafts = new Map()) {
  const f = await fixture(mode, drafts);
  f.context.indexedDB = store.indexedDB;
  Object.assign(f.calls, {sent: [], remote: store.note});
  f.run(`refresh = async () => {}; navigate = async () => {}; install(); state.me.csrfToken = 'test';
    const offlineNow = getOfflineRuntime;
    getOfflineRuntime = () => ({...offlineNow(), flushDrafts: async () => {}, confirmRecoveredPut: async () => {},
      discardUnsentNoteDraft: async row => { calls.drafts.delete(row.id); }});
    const noteApi = api;
    api = apiNetwork = async (path, options) => {
      if (path !== '/recordings') return noteApi(path, options);
      calls.sent.push(['建档', options.body.note_entry_id, options.body.transcript]);
      return {id:options.body.id};
    };
    fetch = async (url, init) => {
      if (calls.offline) throw new TypeError('Failed to fetch');
      calls.sent.push(['原声', await init.body.text()]);
      return Response.json({data:{status:'done'}});
    };
    const speak = async () => {
      const held = {blob:new Blob(['原声'], {type:'audio/webm'}), startedAt:Date.now(), durationMs:8000};
      held.id = await recordingLibraryHooks().holdVoice(held);
      calls.heldId = held.id;
      if (calls.fullAfterHold) calls.store.full = true;
      await voiceSaveText('合成终稿', held);
    };`);
  f.calls.store = store;
  return f;
}
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); };

test('删掉没发出的语音草稿，本机原声一起作废，重开后不上传', async () => {
  for (const reopenFirst of [false, true]) {
    const store = memoryDb(), drafts = new Map();
    let f = await keptFixture('readFail', store, drafts);
    await f.run('speak()');
    assert.equal(store.rows.size, 1);
    if (reopenFirst) {
      f = await keptFixture('ok', store, drafts);
      await f.run('loadFloatingNotes()');
      await f.run('flushOutbox()');
      assert.equal(store.rows.size, 1, '文字还没发出去，原声接着留着，也不上传');
      assert.deepEqual(f.calls.sent, []);
    }
    f.calls.mode = 'ok';
    await f.run('checkNote()');
    await f.run('lifeNotes().deleteEntry(firstNote().id)');
    assert.equal(f.run('lifeNotes().entries.size'), 0);
    assert.equal(drafts.size, 0);
    assert.equal(store.rows.size, 0);
    const reopened = await keptFixture('ok', store, drafts);
    await reopened.run('flushOutbox()');
    assert.deepEqual(reopened.calls.sent, []);
  }
});

test('改过字再发，或存好后又删了，重开都不上传原来的文字和原声', async () => {
  const store = memoryDb(), f = await keptFixture('readFail', store);
  await f.run('speak()');
  f.calls.mode = 'ok';
  await f.run('checkNote()');
  f.run("lifeNotes().edit(firstNote().id, '改字终稿')");
  await f.run('lifeNotes().save(firstNote().id)');
  await settle();
  assert.match(f.calls.notices.join(''), /原声未归档/);
  assert.equal(store.rows.size, 0);
  for (const change of [{text:'改字终稿'}, {deleted:true}]) {
    const kept = memoryDb(), first = await keptFixture('unknown', kept);
    await first.run('speak()');
    kept.note = {id:first.calls.heldId, text:'合成终稿', version:2, ...change};
    const reopened = await keptFixture('ok', kept);
    await reopened.run('flushOutbox()');
    assert.deepEqual(reopened.calls.sent, []);
    assert.equal(kept.rows.size, 0);
  }
});

test('文字按原样存好了但页面被关掉，重开后归档到原来那条', async () => {
  const store = memoryDb(), first = await keptFixture('unknown', store);
  await first.run('speak()');
  assert.equal(first.calls.writes[0].id, first.calls.heldId, '原声和碎碎念是同一个编号');
  store.note = {id:first.calls.heldId, text:'合成终稿', version:1, deleted:false};
  const reopened = await keptFixture('ok', store);
  await reopened.run('flushOutbox()');
  assert.deepEqual(reopened.calls.sent.map(row => [...row]), [['建档', first.calls.heldId, '合成终稿'], ['原声', '原声']]);
  assert.equal(reopened.calls.writes.length, 0);
  assert.equal(store.rows.size, 0);
});

test('第二次写本机失败，原来那份还在；重开后用同一个编号补传', async () => {
  const store = memoryDb(), first = await keptFixture('unknown', store);
  first.calls.fullAfterHold = true;
  await first.run('speak()');
  assert.equal(store.rows.size, 1, '唯一一份没有被删掉');
  assert.match(first.calls.notices.join(''), /保存未确认/);
  store.full = false;
  const reopened = await keptFixture('ok', store);
  reopened.run(`const listed = api; api = async (path, options) => {
    if (path === '/recordings') calls.recordingId = options.body.id;
    return listed(path, options);
  };`);
  await reopened.run('flushOutbox()');
  assert.deepEqual(reopened.calls.sent.map(row => [...row]), [['建档', undefined, undefined], ['原声', '原声']]);
  assert.equal(reopened.calls.recordingId, first.calls.writes[0].id, '服务器按这个编号认出同一条，不会另写');
});

for (const failed of ['建档', '原声']) {
  test('文字存好但' + failed + '没传上，删掉这条碎碎念后重开不再上传；没删的照常补传', async () => {
    for (const remove of ['当页删', '在别处删', '不删']) {
      const store = memoryDb(), f = await keptFixture('ok', store);
      f.calls.failed = failed;
      f.run(`const saving = api, sending = fetch;
        api = async (path, options) => {
          if (path === '/recordings' && calls.failed === '建档') fixtureUnavailable();
          return saving(path, options);
        };
        fetch = async (...args) => {
          if (calls.failed) return Response.json({error:{message:'暂不可用'}}, {status:503});
          return sending(...args);
        };`);
      await f.run('speak()');
      await settle();
      assert.equal(f.run('firstNote().phase'), 'saved');
      assert.equal(store.rows.size, 1, '没归档成功的先留着');
      store.note = {id:f.calls.heldId, text:'合成终稿', version:1, deleted:remove === '在别处删'};
      if (remove === '当页删') {
        f.run(`const oldTransport = apiNetwork, oldOffline = getOfflineRuntime;
          apiNetwork = async (path, options) => options?.method === 'DELETE'
            ? {...firstNote(), text:firstNote().serverText, version:2, deleted:true, can_edit:true, label:null, labels_version:3,
               created_at:firstNote().createdAt, updated_at:firstNote().updatedAt, content_hash:'deleted'} : oldTransport(path, options);
          getOfflineRuntime = () => ({...oldOffline(), purgeUserDeletedNoteDrafts:async()=>{}})`);
        await f.run('lifeNotes().deleteEntry(firstNote().id)');
        await settle();
        assert.equal(f.run('firstNote().deleted'), true);
        assert.equal(store.rows.size, 0, '本机那份跟着作废');
      }
      const reopened = await keptFixture('ok', store);
      await reopened.run('flushOutbox()');
      assert.deepEqual(reopened.calls.sent.map(row => row[0]), remove === '不删' ? ['建档', '原声'] : [], remove);
      assert.equal(store.rows.size, 0);
    }
  });
}

test('在录音库删掉待传的原声后，同一页按原文发出草稿，只存文字不再上传', async () => {
  const store = memoryDb(), f = await keptFixture('readFail', store);
  await f.run('speak()');
  f.calls.mode = 'ok';
  await f.run('checkNote()');
  const card = f.run('localCards()');
  assert.equal((await card)[0].status_label, '等碎碎念存好再归档');
  f.run('document.getElementById = () => null; document.querySelector = selector => selector === "#toasts" ? {append() {}, children:[]} : null;');
  await f.run('localCards().then(rows => removeItem({item:rows[0], owner:recordingOwner()}))');
  assert.equal(store.rows.size, 0);
  await f.run('lifeNotes().save(firstNote().id)');
  await settle();
  assert.equal(f.calls.writes.length, 1);
  assert.equal(f.run('firstNote().phase'), 'saved');
  assert.deepEqual(f.calls.sent, []);
  assert.equal(store.rows.size, 0);
});

// 建档答复先压着，等删除做完再放行。
const holdCreate = f => f.run(`const create = api;
  api = async (path, options) => {
    const made = await create(path, options);
    if (path === '/recordings') await new Promise(resolve => { calls.answer = resolve; });
    return made;
  };`);

test('首次归档等建档答复时删掉碎碎念，之后不再发原声；不删的照常上传一次', async () => {
  for (const remove of [true, false]) {
    const store = memoryDb(), f = await keptFixture('ok', store);
    holdCreate(f);
    await f.run('speak()');
    await settle();
    assert.deepEqual(f.calls.sent.map(row => row[0]), ['建档']);
    if (remove) {
      f.run(`const oldTransport = apiNetwork, oldOffline = getOfflineRuntime;
        apiNetwork = async (path, options) => options?.method === 'DELETE'
          ? {...firstNote(), text:firstNote().serverText, version:2, deleted:true, can_edit:true, label:null, labels_version:3,
             created_at:firstNote().createdAt, updated_at:firstNote().updatedAt, content_hash:'deleted'} : oldTransport(path, options);
        getOfflineRuntime = () => ({...oldOffline(), purgeUserDeletedNoteDrafts:async()=>{}})`);
      await f.run('lifeNotes().deleteEntry(firstNote().id)');
      await settle();
      assert.equal(f.run('firstNote().deleted'), true);
      assert.equal(store.rows.size, 0);
    }
    f.calls.answer();
    await settle();
    assert.deepEqual(f.calls.sent.map(row => row[0]), remove ? ['建档'] : ['建档', '原声']);
    assert.equal(store.rows.size, 0);
  }
});

test('重开补传等建档答复时在录音库删掉，之后不再发原声；不删的照常上传一次', async () => {
  for (const remove of [true, false]) {
    const store = memoryDb(), first = await keptFixture('unknown', store);
    await first.run('speak()');
    assert.equal(store.rows.size, 1);
    store.note = {id:first.calls.heldId, text:'合成终稿', version:1, deleted:false};
    const f = await keptFixture('ok', store);
    holdCreate(f);
    const sending = f.run('flushOutbox()');
    await settle();
    assert.deepEqual(f.calls.sent.map(row => row[0]), ['建档']);
    if (remove) {
      f.run('document.getElementById = () => null; document.querySelector = selector => selector === "#toasts" ? {append() {}, children:[]} : null;');
      await f.run('localCards().then(rows => removeItem({item:rows[0], owner:recordingOwner()}))');
      assert.equal(store.rows.size, 0);
    }
    f.calls.answer();
    await sending;
    assert.deepEqual(f.calls.sent.map(row => row[0]), remove ? ['建档'] : ['建档', '原声']);
    assert.equal(store.rows.size, 0);
  }
});

test('写入后断网，核对原保存凭据和正文，确认后只归档一次', async () => {
  const {calls, finish} = await fixture('lost');
  await finish();
  assert.equal(calls.writes.length, 1);
  assert.deepEqual(calls.receipts, [calls.writes[0].save_id]);
  assert.deepEqual(calls.notices, ['文字已存进碎碎念']);
  assert.equal(calls.audio.length, 1);
});

test('录音中切换账号不代发，写入中切换不归档、不提示新账号', async () => {
  const before = await fixture();
  before.run("state.me.id = 'two'");
  await before.finish();
  assert.equal(before.calls.writes.length, 0);
  assert.equal(before.calls.audio.length, 0);
  assert.doesNotMatch(before.calls.notices.join(''), /合成终稿|已存进/);
  const during = await fixture('switch');
  await during.finish();
  assert.equal(during.calls.audio.length, 0);
  assert.equal(during.calls.notices.length, 0);
});

test('两个相同错误和原声通知共存，只撤已确认那一条', async () => {
  const {run, calls, nodes, finish} = await fixture('writeFail');
  await finish();
  run('voiceSession = voiceCreateSession()');
  await finish();
  assert.equal(run("toast('原声待补传', true, true)"), undefined);
  assert.equal(run("toast('原声待补传', true, true)"), undefined);
  const [first, second, audio] = nodes;
  assert.match(first.textContent, /保存未确认/);
  assert.equal(first.textContent, second.textContent);
  calls.mode = 'ok';
  await run('lifeNotes().retryPending(firstNote().id)');
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0], second);
  assert.equal(nodes[1], audio);
  assert.equal(calls.audio[0].noteId, calls.writes[0].id);
});

test('首次读取失败，改字后发送只撤这条警告，有原声才提示未归档', async () => {
  for (const withAudio of [true, false]) {
    const {run, calls, nodes, finish} = await fixture('readFail');
    if (withAudio) await finish();
    else await run("voiceSaveText('合成终稿')");
    const [warning] = nodes;
    run("toast(calls.notices[0], true); toast('原声待补传')");
    const [, other, audio] = nodes;
    calls.mode = 'ok';
    await run('checkNote()');
    run("lifeNotes().edit(firstNote().id, '改字终稿')");
    assert.equal(nodes[0], warning);
    await run('lifeNotes().save(firstNote().id)');
    assert.equal(calls.writes.length, 1);
    assert.equal(calls.writes[0].id, run('firstNote().id'));
    assert.equal(calls.writes[0].text, '改字终稿');
    assert.equal(calls.audio.length, 0);
    assert.equal(nodes[0], other);
    assert.equal(nodes[1], audio);
    assert.deepEqual(calls.notices.slice(2), withAudio ? ['修改后的文字已保存，原声未归档。'] : []);
  }
});

test('改字后的回执未核实、已换号或还在编辑，不提示修订成功或归档原声', async () => {
  for (const mode of ['switchReceipt', 'editing', 'ok']) {
    const {run, calls, finish} = await fixture('readFail');
    await finish();
    calls.mode = 'late';
    await run('checkNote()');
    await run("lifeNotes().edit(firstNote().id, '改字终稿'); lifeNotes().save(firstNote().id)");
    const [warning] = calls.notices;
    assert.match(warning, /保存未确认/);
    assert.equal(calls.notices.length, 1);
    if (mode === 'editing') run("lifeNotes().edit(firstNote().id, '又改了一次')");
    calls.mode = mode;
    await run('checkNote()');
    assert.equal(calls.writes.length, 1);
    assert.equal(calls.audio.length, 0);
    if (mode === 'ok') assert.deepEqual(calls.notices, ['修改后的文字已保存，原声未归档。']);
    else assert.deepEqual(calls.notices, mode === 'switchReceipt' ? [warning] : []);
  }
});

test('晚回执在核对或跳页中确认，不再显示未确认，不重复写入', async () => {
  for (const duringNavigation of [false, true]) {
    const {run, calls, finish} = await fixture('late');
    if (duringNavigation) run(`state.page = 'review'; navigate = async () => {
      calls.mode = 'ok'; await lifeNotes().reconcile(firstNote().id);
    }`);
    await finish();
    if (!duringNavigation) {
      assert.match(calls.notices[0], /保存未确认/);
      calls.mode = 'ok';
      await run('lifeNotes().reconcile(firstNote().id)');
    }
    assert.equal(calls.writes.length, 1);
    assert.equal(calls.audio.length, 1);
    assert.doesNotMatch(calls.notices.join(''), /未确认/);
  }
});

test('录音中身份范围消失只给通用提醒，跨账号晚回执不报成功', async () => {
  const f = await fixture();
  f.run('getOfflineRuntime = () => ({state:{scope:null}})');
  await f.finish();
  assert.match(f.calls.notices[0], /未保存/);
  assert.doesNotMatch(f.calls.notices.join(''), /合成终稿/);
  assert.equal(f.calls.writes.length + f.calls.audio.length + f.calls.drafts.size, 0);
  const late = await fixture('late');
  await late.finish();
  late.calls.mode = 'switchReceipt';
  await late.run('lifeNotes().reconcile(firstNote().id)');
  assert.equal(late.calls.audio.length, 0);
  assert.doesNotMatch(late.calls.notices.join(''), /已存进|合成终稿/);
});

test('文字已确认时跳页异常单独提示，不改报保存失败', async () => {
  const {run, calls, finish} = await fixture();
  run("state.page = 'review'; navigate = async () => { throw Error('跳页失败'); }");
  await finish();
  assert.equal(calls.writes.length, 1);
  assert.equal(calls.audio.length, 1);
  assert.match(calls.notices.join(''), /文字已存进碎碎念/);
  assert.match(calls.notices.join(''), /打开碎碎念/);
  assert.doesNotMatch(calls.notices.join(''), /未确认|合成终稿/);
});

test('未确认时刷新只恢复文字和凭据，联网后核对再发，不关联别的录音', async () => {
  const first = await fixture('unknown');
  await first.finish();
  const {run, calls} = await fixture('ok', first.calls.drafts);
  await run('loadFloatingNotes()');
  assert.equal(run('firstNote().draft'), '合成终稿');
  await run('lifeNotes().retryPending(firstNote().id)');
  assert.equal(calls.writes.length, 0);
  await run('lifeNotes().reconcile(firstNote().id)');
  await run('lifeNotes().retryPending(firstNote().id)');
  assert.deepEqual(calls.writes, first.calls.writes);
  assert.equal(run('firstNote().phase'), 'saved');
  assert.equal(calls.audio.length, 0);
});

for (const scenario of ['直接成功','首笔晚回执','晚回执','又改一次','保存失败','无原声','切换账号','删除']) {
  test('语音改字发出后继续编辑，最终保存才提示一次未归档 · ' + scenario, async () => {
    const {run, calls, finish} = await fixture('readFail');
    if (scenario === '无原声') await run("voiceSaveText('合成终稿')");
    else await finish();
    calls.mode = 'ok';
    await run('checkNote()');
    run("lifeNotes().edit(firstNote().id, '改一')");
    calls.duringPut = body => {
      if (!body.version) run("lifeNotes().edit(firstNote().id, '改二')");
      else if (scenario === '又改一次' && body.version === 1) run("lifeNotes().edit(firstNote().id, '改三')");
    };
    const send = () => run('lifeNotes().save(firstNote().id)');
    if (scenario === '首笔晚回执') calls.mode = 'late503';
    await send();
    if (scenario === '首笔晚回执') {
      calls.mode = 'ok';
      await run('checkNote()');
    }
    assert.equal(run('firstNote().dirty'), true);
    assert.deepEqual(calls.notices, []);
    if (scenario === '切换账号') calls.mode = 'switch';
    if (scenario === '保存失败') calls.mode = 'unknown';
    if (scenario === '晚回执') calls.mode = 'late503';
    if (scenario === '删除') {
      run(`const oldTransport = apiNetwork;
        apiNetwork = async (path, options) => options?.method === 'DELETE'
          ? {...firstNote(), text:firstNote().serverText, version:2, deleted:true, can_edit:true, label:null, labels_version:3,
             created_at:firstNote().createdAt, updated_at:firstNote().updatedAt, content_hash:'deleted'} : oldTransport(path, options);
        const oldOffline = getOfflineRuntime();
        getOfflineRuntime = () => ({...oldOffline, flushDrafts:async()=>{}, purgeUserDeletedNoteDrafts:async()=>{}})`);
      await run('lifeNotes().deleteEntry(firstNote().id)');
      assert.equal(run('firstNote().deleted'), true);
    } else await send();
    if (scenario === '晚回执' || scenario === '又改一次') {
      assert.deepEqual(calls.notices, []);
      calls.mode = 'ok';
      if (scenario === '晚回执') await run('checkNote()');
      else await send();
    }
    const notified = ['直接成功','首笔晚回执','晚回执','又改一次'].includes(scenario);
    assert.deepEqual(calls.notices, notified ? ['修改后的文字已保存，原声未归档。'] : []);
    assert.equal(calls.writes.length, scenario === '又改一次' ? 3 : scenario === '删除' ? 1 : 2);
    if (notified) {
      run("lifeNotes().edit(firstNote().id, '普通改字')");
      await send();
      assert.deepEqual(calls.notices, ['修改后的文字已保存，原声未归档。']);
    }
    assert.equal(calls.audio.length, 0);
  });
}
