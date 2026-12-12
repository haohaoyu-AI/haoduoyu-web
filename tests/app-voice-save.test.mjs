import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {frontendSource} from './frontend-client.mjs';

// Exercise the bundled voice button, controller, transport and real note entry store together.
async function fixture(mode = 'ok', drafts = new Map()) {
  const calls = {mode, writes: [], receipts: [], audio: [], notices: [], drafts};
  const context = vm.createContext({
    window: new EventTarget(), document: {addEventListener() {}, querySelector() { return null; }},
    location: {href:'http://localhost/'}, setTimeout() {}, clearTimeout() {}, EventTarget, Event, AbortController, DOMException,
    URLSearchParams, URL, crypto, Blob, structuredClone, TextEncoder, calls
  });
  const run = code => vm.runInContext(code, context);
  run(await frontendSource());
  await run('installRecordingLibrary()');
  run(`
    state.me = {id:'one', publicBusiness:true}; state.page = 'notes'; state.recordingLibrary = true;
    voicePaint = voiceScheduleWarm = haptic = paintDailyNotesPage = registerDailyNotesEvents = () => {};
    readNoteLabels = readDailyScore = diaryTitle.load = suggestForNote = async () => {};
    toast = message => calls.notices.push(message);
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
        if (calls.mode === 'unknown') fixtureUnavailable();
        return {labels_version:3, found:!!calls.remote, ...calls.remote};
      }
      if (options.method !== 'PUT') {
        if (calls.remote) return calls.remote;
        throw Object.assign(Error('尚无记录'), {status:404});
      }
      const body = structuredClone(options.body);
      calls.writes.push(structuredClone({id, ...body}));
      const stamp = new Date().toISOString();
      const saved = {id, ...body, version:1, deleted:false, can_edit:true, created_at:stamp, updated_at:stamp,
        content_hash:'synthetic', labels_version:3};
      if (calls.mode === 'lost') {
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
  `);
  return {run, calls, finish: () => run('finishNote()')};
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
      await run("handleEntryAction({dataset:{noteEntryAction:'check'}, closest:()=>({dataset:{noteEntry:firstNote().id}})}, lifeNotes())");
      await run('lifeNotes().save(firstNote().id)');
      assert.equal(calls.writes[0].id, item.id);
      assert.equal(item.phase, 'saved');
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
  const during = await fixture('switch');
  await during.finish();
  assert.equal(during.calls.audio.length, 0);
  assert.equal(during.calls.notices.length, 0);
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
