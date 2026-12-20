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
    readNoteLabels = suggestForNote = async () => {};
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
  f.run(`refresh = async () => {}; navigate = async () => {}; install(); state.me = {id:'one', csrfToken:'test'}; voiceSession = voiceCreateSession();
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
      const held = {owner:voiceOwner(), blob:new Blob(['原声'], {type:'audio/webm'}), startedAt:Date.now(), durationMs:8000};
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
      // 重开后不再摆回编辑框：主人在「n 条待上传」里删掉这一份（删的是本机备份，再交给页面收尾）。
      assert.equal(f.run('lifeNotes().entries.size'), 0);
      const [row] = drafts.values();
      drafts.delete(row.id);
      await f.run(`pendingDraftHooks.discarded(${JSON.stringify(row)})`);
    } else {
      f.calls.mode = 'ok';
      await f.run('checkNote()');
      await f.run('lifeNotes().deleteEntry(firstNote().id)');
      assert.equal(f.run('lifeNotes().entries.size'), 0);
    }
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

// 旧版归档兼容测试专用，模拟升级前创建的队列。新录音另按 textOnly 测试。
async function legacyVoiceFixture(...args) {
  const f = await keptFixture(...args);
  f.run('VOICE_TEXT_ONLY = false');
  return f;
}

test('新短语音只存文字，失败重开后确认同编号文字才清除本机音频',async () => {
  for (const mode of ['ok','unknown']) {
    const store = memoryDb(), f = await keptFixture(mode,store);
    await f.run('speak()');
    await settle();
    assert.equal(f.calls.sent.length,0);
    if (mode === 'unknown') {
      assert.equal(store.rows.size,1);
      assert.ok([...store.rows.values()][0].textOnly);
      store.note = {id:f.calls.heldId,text:'合成终稿',version:1,deleted:false};
      const again = await keptFixture('ok',store);
      await again.run('flushOutbox()');
      assert.equal(again.calls.sent.length,0);
    }
    assert.equal(store.rows.size,0);
  }
});

test('文字按原样存好了但页面被关掉，重开后归档到原来那条', async () => {
  const store = memoryDb(), first = await legacyVoiceFixture('unknown', store);
  await first.run('speak()');
  assert.equal(first.calls.writes[0].id, first.calls.heldId, '原声和碎碎念是同一个编号');
  store.note = {id:first.calls.heldId, text:'合成终稿', version:1, deleted:false};
  const reopened = await legacyVoiceFixture('ok', store);
  await reopened.run('flushOutbox()');
  assert.deepEqual(reopened.calls.sent.map(row => [...row]), [['建档', first.calls.heldId, '合成终稿'], ['原声', '原声']]);
  assert.equal(reopened.calls.writes.length, 0);
  assert.equal(store.rows.size, 0);
});

test('第二次写本机失败，原来那份还在；重开后用同一个编号补传', async () => {
  const store = memoryDb(), first = await legacyVoiceFixture('unknown', store);
  first.calls.fullAfterHold = true;
  await first.run('speak()');
  assert.equal(store.rows.size, 1, '唯一一份没有被删掉');
  assert.match(first.calls.notices.join(''), /保存未确认/);
  store.full = false;
  const reopened = await legacyVoiceFixture('ok', store);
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
      const store = memoryDb(), f = await legacyVoiceFixture('ok', store);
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
      const reopened = await legacyVoiceFixture('ok', store);
      await reopened.run('flushOutbox()');
      assert.deepEqual(reopened.calls.sent.map(row => row[0]), remove === '不删' ? ['建档', '原声'] : [], remove);
      assert.equal(store.rows.size, 0);
    }
  });
}

test('在录音库删掉待传的原声后，同一页按原文发出草稿，只存文字不再上传', async () => {
  const store = memoryDb(), f = await legacyVoiceFixture('readFail', store);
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
    const store = memoryDb(), f = await legacyVoiceFixture('ok', store);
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
    const store = memoryDb(), first = await legacyVoiceFixture('unknown', store);
    await first.run('speak()');
    assert.equal(store.rows.size, 1);
    store.note = {id:first.calls.heldId, text:'合成终稿', version:1, deleted:false};
    const f = await legacyVoiceFixture('ok', store);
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

// 关掉重开后的后台清理（「n 条待上传」用的同一套规则），读写都走这一页的假网站。
const cleanupUploads = (run, drafts) => run(`cleanRetainedDrafts({today: dailyNotesToday(),
  records: ${JSON.stringify([...drafts.values()])}.map((data, i) => ({key: 'k' + i, saved_at: i, data})),
  readEntry: id => apiNetwork('/note-entries/' + id),
  readLegacy: async () => ({text: ''}), put: (id, body) => apiNetwork('/note-entries/' + id, {method: 'PUT', body}),
  drop: async list => list.length})`);

test('未确认时关掉重开：不摆回编辑框，后台补传还是同一条，不关联别的录音', async () => {
  const first = await fixture('unknown');
  await first.finish();
  const {run, calls} = await fixture('ok', first.calls.drafts);
  await run('loadFloatingNotes()');
  assert.equal(run('lifeNotes().entries.size'), 0);
  await cleanupUploads(run, first.calls.drafts);
  assert.deepEqual(calls.writes.map(write => [write.id, write.version, write.text]), [[first.calls.writes[0].id, 0, '合成终稿']]);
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

// 独审第 2 条（App）：录音面板里先选的标签，和文字一起进同一条碎碎念，第一次保存就带上。
// 没存成留成草稿、关掉重开、断网待同步，标签都跟着这一条，不会丢，也不会留给下一条。
const sameRealm = value => JSON.parse(JSON.stringify(value));
const panelTake = (run, labels) => run(`voiceSession = voiceCreateSession();
  var got = [], handed = {paint() {}, over() {}, saved: result => got.push(result), labels: () => ${JSON.stringify(labels)}};
  voiceSession.panel = handed; voiceSaveText('合成终稿', null)`);

test('面板里先选的标签：第一次保存就带上，不再多存一趟；连着两条各带各的', async () => {
  const {run, calls} = await fixture();
  await panelTake(run, ['读书', '家里']);
  assert.equal(calls.writes.length, 1, '只存一趟');
  assert.deepEqual(sameRealm(calls.writes[0].labels), ['读书', '家里']);
  assert.equal(calls.writes[0].version, 0);
  assert.deepEqual(sameRealm(run('got')), [{id: calls.writes[0].id, text: '合成终稿', queued: false}], '存好后面板出那张卡片');
  await panelTake(run, ['运动']);
  assert.deepEqual(calls.writes.map(write => sameRealm(write.labels)), [['读书', '家里'], ['运动']]);
  assert.notEqual(calls.writes[1].id, calls.writes[0].id);
  await panelTake(run, []);
  assert.deepEqual(sameRealm(calls.writes[2].labels), [], '没选就不带，上一条的不会跟过来');
});

for (const mode of ['readFail', 'readonly', 'writeFail', 'unknown', 'queue']) {
  test('面板里先选的标签跟着这一条：没存成、关掉重开、断网待同步都还在 · ' + mode, async () => {
    const first = await fixture(mode), {run, calls} = first;
    await panelTake(run, ['读书', '家里']);
    const item = run('firstNote()');
    assert.deepEqual(sameRealm(item.labels), ['读书', '家里'], '标签在这一条草稿上');
    if (mode === 'queue') {
      assert.deepEqual(sameRealm(calls.writes[0].labels), ['读书', '家里'], '存本机待同步的那一笔带着标签');
      assert.deepEqual(sameRealm(run('got')), [{id: item.id, text: '合成终稿', queued: true}]);
      return;
    }
    assert.equal(run('got.length'), 0, '没存踏实：不出「已存好」的卡片');
    assert.ok(calls.notices.some(message => /草稿|未确认|核对/.test(message)), '照旧提示去核对');
    assert.deepEqual(sameRealm(calls.drafts.get(item.id).labels), ['读书', '家里'], '写进本机草稿的那一份也带着标签');
    if (mode !== 'readFail' && mode !== 'readonly') assert.deepEqual(sameRealm(calls.writes[0].labels), ['读书', '家里']);
    // 关掉重开：不再摆回编辑框，后台把本机这份补传上去。
    const again = await fixture('ok', calls.drafts);
    await again.run('loadFloatingNotes()');
    assert.equal(again.run('lifeNotes().entries.size'), 0);
    await cleanupUploads(again.run, calls.drafts);
    assert.deepEqual(sameRealm(again.calls.writes.at(-1).labels), ['读书', '家里'], '补发出去的那一笔带着标签');
    assert.equal(again.calls.writes.at(-1).id, item.id, '还是同一条');
  });
}

test('面板里录的没转成文字（断网）：选的标签跟着留在本机的原声，重开补传上去后贴到那条碎碎念上', async () => {
  const store = memoryDb(), f = await keptFixture('ok', store);
  const keep = (failed, labels) => f.run(`(async () => {
    const held = {owner:voiceOwner(), blob:new Blob(['原声'], {type:'audio/webm'}), startedAt:Date.now(), durationMs:8000};
    held.id = await recordingLibraryHooks().holdVoice(held);
    calls.heldId = held.id; calls.asked = 0;
    return voiceKeepWithoutText({tap:true, panel:{labels: () => { calls.asked++; return ${JSON.stringify(labels)}; }}}, held, ${failed});
  })()`);
  assert.equal(await keep(true, ['读书', '家里']), true);
  const row = store.rows.get(f.calls.heldId + ':1');
  assert.deepEqual(sameRealm(row.labels), ['读书', '家里'], '标签和原声存在同一条待传记录里');
  assert.equal(row.blob.size > 0, true);
  // 关掉重开，联网后补传
  const again = await keptFixture('ok', store);
  again.run(`var labelled = []; showRecordedNote = async () => {};
    saveRecordedNote = async (id,text) => { calls.saved = {id,text}; };
    relabelSavedNote = async (id, labels) => { labelled.push([id, [...labels]]); return true; };
    fetch = async (url, init) => { calls.sent.push(['原声', await init.body.text()]); return Response.json({data:{text:'测试'}}); };`);
  await again.run('flushOutbox()');
  assert.deepEqual(sameRealm(again.run('labelled')), [[f.calls.heldId, ['读书', '家里']]]);
  assert.equal(store.rows.size, 0);
  // 没听清的那种不会有字：标签不跟过去，留在面板上
  assert.equal(await keep(false, ['读书']), true);
  assert.equal(f.calls.asked, 0);
  assert.equal(store.rows.get(f.calls.heldId + ':1').labels, undefined);
  assert.equal(store.rows.get(f.calls.heldId + ':1').noSpeech, true);
});

// ---- 2026-12-14 晚：保存前要读的那几轮，趁说话先读（prepareVoiceNote）；刚读过就不再为确认多标签多读一次 ----
// 记下保存这一段里页面发的每个请求（方法、接口、是不是按多标签读的）。
const watchRequests = run => run(`calls.log = [];
  api = apiNetwork = (inner => async (path, options = {}) => {
    const {pathname} = new URL(path, location.href);
    calls.log.push((options.method || 'GET') + ' ' + pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, 'ID')
      + (options.headers?.['X-Note-Labels-Version'] === '3' ? ' v3' : ''));
    return inner(path, options);
  })(apiNetwork);`);
const prepared = async run => { run('prepareVoiceNote()'); await run('voicePrepared.promise'); };

test('趁说话先读好：字一定稿只发一次写入，不再干等几轮读取；没先读、读的那份旧了、换了账号都照旧先读再写', async () => {
  const {run, calls, finish} = await fixture();
  watchRequests(run);
  await prepared(run);
  assert.ok(calls.log.includes('GET /note-entries v3'), '先读的那一遍确认了服务器认多标签');
  assert.equal(calls.log.some(line => line.startsWith('PUT')), false, '先读的时候什么都不写');
  calls.log.length = 0;
  await finish();
  assert.deepEqual(sameRealm(calls.log.filter(line => /note-entries|daily-notes/.test(line))), ['PUT /note-entries/ID v3'], '定稿后只有这一次写入');
  assert.equal(calls.writes.length, 1);
  assert.equal(calls.writes[0].text, '合成终稿');
  assert.equal(calls.writes[0].version, 0);
  assert.deepEqual(calls.notices, ['文字已存进碎碎念']);
  assert.equal(calls.audio.length, 1, '原声照常归档到这一条');

  // 松手时 20 秒内刚读过就不重读（连点几次也只算一次），定稿后还是只写一次。
  calls.log.length = 0;
  run('prepareVoiceNote(); prepareVoiceNote(); voiceSession = voiceCreateSession()');
  await finish();
  assert.deepEqual(sameRealm(calls.log.filter(line => /note-entries|daily-notes/.test(line))), ['PUT /note-entries/ID v3']);
  assert.equal(calls.writes.length, 2);
  assert.notEqual(calls.writes[1].id, calls.writes[0].id);

  // 连着说下一条：开始说话时，上一次读的要是超过 3 秒了就重读一遍（正在读的不重复读），这样松手时它还新，定稿后直接写。
  run('voicePrepared.doneAt -= 4000');
  calls.log.length = 0;
  run('prepareVoiceNote(true); prepareVoiceNote(true); prepareVoiceNote()');
  await run('voicePrepared.promise');
  assert.equal(calls.log.filter(line => line === 'GET /note-entries v3').length, 2, '生活、工作各读一遍，没有重复读');
  calls.log.length = 0;
  run('prepareVoiceNote(true); voiceSession = voiceCreateSession()');
  await finish();
  assert.deepEqual(sameRealm(calls.log.filter(line => /note-entries|daily-notes/.test(line))), ['PUT /note-entries/ID v3'], '3 秒内刚读完，不重读');
  assert.equal(calls.writes.length, 3);

  // 读的那份超过 30 秒了：保存时照旧现读一遍，写之前也照旧再确认一次多标签。
  run('voicePrepared.doneAt -= 31000; voiceSession = voiceCreateSession()');
  calls.log.length = 0;
  await finish();
  const stale = calls.log.filter(line => /note-entries/.test(line));
  assert.equal(stale.at(-1), 'PUT /note-entries/ID v3');
  assert.ok(stale.indexOf('GET /note-entries v3') >= 0 && stale.indexOf('GET /note-entries v3') < stale.length - 1, '旧了就先读再写');
  assert.equal(calls.writes.length, 4);

  // 完全没先读过（比如别的入口进来的保存）：和原来一样。
  const plain = await fixture();
  watchRequests(plain.run);
  await plain.finish();
  const before = plain.calls.log.filter(line => /note-entries/.test(line));
  assert.equal(before.at(-1), 'PUT /note-entries/ID v3');
  assert.ok(before.filter(line => line === 'GET /note-entries v3').length >= 2, '读一遍，写之前再确认一遍多标签');
  assert.equal(plain.calls.writes.length, 1);

  // 先读的是另一个账号：不用它的结果。
  const other = await fixture();
  await prepared(other.run);
  watchRequests(other.run);
  other.run(`voicePrepared.expected = 'someone-else'`);
  await other.finish();
  assert.ok(other.calls.log.filter(line => line === 'GET /note-entries v3').length >= 2);
  assert.equal(other.calls.writes.length, 1);
});

test('先读还没读完字就定稿了：等它读完再写，只写一次，标签照带；先读没读成就现读，还读不成不发、留草稿', async () => {
  const {run, calls} = await fixture();
  watchRequests(run);
  run('prepareVoiceNote()'); // 不等它
  await panelTake(run, ['读书', '家里']);
  assert.equal(calls.writes.length, 1);
  assert.deepEqual(sameRealm(calls.writes[0].labels), ['读书', '家里'], '标签和文字一起在第一次写入里');
  const lines = calls.log.filter(line => /note-entries/.test(line));
  assert.ok(lines.indexOf('GET /note-entries v3') < lines.indexOf('PUT /note-entries/ID v3'), '读完了才写');
  assert.equal(lines.filter(line => line === 'PUT /note-entries/ID v3').length, 1);
  assert.equal(run('got.length'), 1, '面板拿到存好的那一条');

  // 先读时网站读不出来：保存时再读一次；好了就照常发。
  const flaky = await fixture('readFail');
  await prepared(flaky.run);
  assert.equal(flaky.calls.writes.length, 0);
  flaky.calls.mode = 'ok';
  await flaky.finish();
  assert.equal(flaky.calls.writes.length, 1, '保存时重读成功，照常写入');
  assert.deepEqual(flaky.calls.notices, ['文字已存进碎碎念']);

  // 一直读不出来：不发，文字留成草稿，不报成功。
  const down = await fixture('readFail');
  await prepared(down.run);
  await down.finish();
  assert.equal(down.calls.writes.length, 0);
  assert.equal(down.run('firstNote().draft'), '合成终稿');
  assert.equal(down.calls.drafts.get(down.run('firstNote().id')).draft, '合成终稿', '草稿写进了本机');
  assert.ok(!down.calls.notices.some(message => message.includes('已存进碎碎念')));
});

for (const mode of ['readonly', 'writeFail', 'unknown', 'wrong', 'queue']) {
  test('先读过再保存，未确认时同样不报成功、不关联原声、草稿留着 · ' + mode, async () => {
    const {calls, finish, run} = await fixture(mode);
    await prepared(run);
    await finish();
    assert.ok(!calls.notices.some(message => message.includes('已存进碎碎念')));
    assert.equal(calls.audio.length, 0);
    assert.equal(calls.writes.length, mode === 'readonly' ? 0 : 1);
    const item = run('firstNote()');
    assert.equal(item.draft, '合成终稿');
    if (mode === 'queue') return assert.match(calls.notices.at(-1), /待同步/);
    assert.equal(calls.drafts.get(item.id).draft, '合成终稿');
    if (mode === 'writeFail' || mode === 'unknown') {
      assert.equal(calls.receipts[0], calls.writes[0].save_id, '按原保存凭据核对，不换编号');
      calls.mode = 'ok';
      await run('lifeNotes().reconcile(firstNote().id)');
      await run('lifeNotes().retryPending(firstNote().id)');
      assert.deepEqual(calls.writes, [calls.writes[0], calls.writes[0]], '补发的是同一条、同一个凭据');
      assert.equal(item.phase, 'saved');
      assert.equal(calls.audio.length, 1);
    }
  });
}

test('删掉的语音草稿不会被后面的先读、再保存带上去：之后再说一条，只发新的这一条，原声也只传新的', async () => {
  const store = memoryDb(), drafts = new Map();
  const f = await keptFixture('readFail', store, drafts), {run, calls} = f;
  await prepared(run);
  await run('speak()'); // 读不出来：留成草稿
  assert.equal(calls.writes.length, 0);
  const id = run('firstNote().id');
  calls.mode = 'ok';
  await run('checkNote()');
  await run('lifeNotes().deleteEntry(firstNote().id)');
  assert.equal(run('lifeNotes().entries.size'), 0, '草稿删掉了');
  assert.equal(drafts.size, 0, '本机那一份也清了');
  assert.equal(store.rows.size, 0, '留着的原声一起作废');
  run('voicePrepared = null; voiceSession = voiceCreateSession()');
  await prepared(run);
  await run(`voiceSaveText('第二条', null)`);
  await settle();
  assert.equal(calls.writes.length, 1, '只有新说的这一条');
  assert.equal(calls.writes[0].text, '第二条');
  assert.notEqual(calls.writes[0].id, id, '删掉的那条没有被发上去');
  assert.equal(calls.sent.some(row => row.includes(id) || row.includes('合成终稿')), false, '删掉的那条的原声和文字都没上传');
});

test('写之前确认多标签那一次读取：只有语音保存、并且 30 秒内刚从网络读到过才省；别的写入照旧每次先读', async () => {
  const {run, calls} = await fixture();
  watchRequests(run);
  run(`var transport = dailyNotesTransport('life', notesIdentityNow(), () => {});
    var put = extra => transport.noteRequest('/note-entries/11111111-1111-4111-8111-111111111111',
      {method:'PUT', body:{category:'life', date:dailyNotesToday(), text:'字', labels:['读书'], version:0, save_id:crypto.randomUUID()}, ...extra});`);
  await run('put({recentV3:true})');
  assert.deepEqual(sameRealm(calls.log), ['GET /note-entries v3', 'PUT /note-entries/ID v3'], '这条通道还没读到过多标签：先读');
  calls.log.length = 0;
  await run('put({recentV3:true})');
  assert.deepEqual(sameRealm(calls.log), ['PUT /note-entries/ID v3'], '刚读到过：直接写');
  assert.deepEqual(sameRealm(calls.writes.at(-1).labels), ['读书'], '标签照样在写入里');
  assert.equal('recentV3' in calls.writes.at(-1), false, '这个记号不会发给服务器');
  calls.log.length = 0;
  await run('put({})');
  assert.deepEqual(sameRealm(calls.log), ['GET /note-entries v3', 'PUT /note-entries/ID v3'], '没带记号的写入照旧先读');
  calls.log.length = 0;
  run('var realNow = Date.now; Date.now = () => realNow() + 31000');
  await run('put({recentV3:true})');
  assert.deepEqual(sameRealm(calls.log), ['GET /note-entries v3', 'PUT /note-entries/ID v3'], '超过 30 秒：先读');
  run('Date.now = realNow');
  // 服务器不认多标签：读的那一次就拦下，不写。
  run(`api = apiNetwork = (inner => async (path, options = {}) => {
    const value = await inner(path, options);
    return new URL(path, location.href).pathname === '/note-entries' ? {...value, labels_version:1} : value;
  })(apiNetwork); Date.now = () => realNow() + 62000;`);
  const writes = calls.writes.length;
  await assert.rejects(run('put({recentV3:true})'), /多标签/);
  assert.equal(calls.writes.length, writes, '服务器不认多标签时不写，标签不会被悄悄丢掉');
});
