// 网站要登录以后（2026-12-17）：录着、传着、收尾时登录没了（退出、过期、在别处被退出），原声都不能丢，也不能标成「网站没收」。
// 先停下、按开录时的身份存进手机；同一个人登录回来按原编号、原段号补传（只一份），换了人不发。
// 真的打包代码，假的麦克风、录音机、时钟、手机存储和网站（recording-page.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {memoryDb} from './memory-outbox.mjs';
import {finishes, page, plain, segPuts} from './recording-page.mjs';

const MIN = 60 * 1000;
const OWNER = JSON.stringify(['owner', false]);
const nobody = () => Response.json({error: {code: 'LOGIN_REQUIRED', message: '请先登录'}}, {status: 401});
const kept = store => [...store.rows.values()].filter(row => !row.finish && !row.drop);
// 登录没了时页面做的那一件事（controller 的 runtime.loginLost）：这里只记次数、照样停录存好，不真去换页面。
function watchLogin(app) {
  app.run(`shared.lost = 0; runtime.loginLost = () => { shared.lost++; return loginKeepRecordings(); };`);
}
// 同一台手机上再开一页：who 为空是登录页（还没认出人），为名字时是那个人登录进来了。几页共用浏览器的锁（替身在最下面）。
async function reopen(store, who = 'owner', options = {}) {
  const app = withLocks(await page({store, ...options}), store);
  app.run(`paintChoice = () => {}; document.body = {}; state.me = ${who ? `{id: ${JSON.stringify(who)}, csrfToken: 'x'}` : 'null'};`);
  return app;
}
function withLocks(app, store) {
  app.shared.locks = store.locks ||= lockManager();
  app.run('navigator.locks = shared.locks');
  return app;
}

test('录了 3 秒就登录没了：停下，说到这里的都按开录时的身份存进手机，不传、不收尾；登录回来只补一份，换了人不发', async () => {
  for (const mode of ['diary', 'long', 'note']) {
    const store = memoryDb(), app = await page({mode, store});
    watchLogin(app);
    await app.start();
    await app.pass(3000);
    const id = app.run('rec.id');
    // 录音库开录后第一秒就先存一份（以后每 10 秒一份），最后这两秒还只在内存里。
    const before = kept(store)[0]?.durationMs || 0;
    assert.ok(before < 2500, mode + '：手机里那份还没到 3 秒，' + before);
    await app.run('loginKeepRecordings()');
    assert.equal(app.run('rec'), null, mode + '：停下了');
    assert.equal(app.shared.recorder.state, 'inactive');
    const rows = kept(store);
    assert.equal(rows.length, 1, mode);
    assert.equal(rows[0].owner, OWNER, mode + '：按开录时的身份存');
    assert.ok(rows[0].blob.size >= 12 && rows[0].durationMs >= 2500, mode + '：3 秒都在，' + rows[0].durationMs);
    assert.equal(rows[0].refused, undefined);
    assert.equal(store.rows.has(id + ':finish'), mode !== 'note', mode + '：日记、长录音记着要收尾');
    assert.equal(app.shared.puts.length, 0, mode + '：没传');
    assert.equal(finishes(app, id), 0, mode + '：没收尾');

    // 登录页（还没认出人）、别人登录进来：都不发，原声还在。
    for (const who of [null, 'someone-else']) {
      const other = await reopen(store, who, {mode});
      await other.run('flushOutbox()');
      assert.deepEqual([other.created().length, other.shared.puts.length], [0, 0], mode + '：' + who);
      assert.equal(kept(store).length, 1);
    }
    // 同一个人登录回来：按原编号登记一次（日记、长录音录着时已经登记过）、传一份、该收尾的收尾一次，手机里清空。
    const back = await reopen(store, 'owner', {mode});
    await back.run('flushOutbox()');
    assert.deepEqual([...app.created(), ...back.created()].map(one => one.body.id), [id], mode);
    assert.equal(segPuts(back).length, 1, mode);
    assert.equal(finishes(back, id), mode === 'note' ? 0 : 1, mode);
    assert.equal(store.rows.size, 0, mode);
  }
});

test('点一下就录、还没选种类时登录没了：存好，同一个人登录回来再问一次种类', async () => {
  const store = memoryDb(), app = withLocks(await page({store}), store);
  watchLogin(app);
  app.run('paintChoice = () => {}; openSheet()');
  await app.settle();
  await app.pass(3000);
  const id = app.run('rec.id');
  await app.run('loginKeepRecordings()');
  assert.deepEqual(kept(store).map(row => [row.pick, row.owner]), [['rec', OWNER]]);
  assert.equal(app.run('choice'), null, '登录没了时不问');
  const back = await reopen(store);
  await back.run('flushOutbox()');
  assert.equal(back.run('choice?.id'), id, '回来再问一次');
  assert.deepEqual([back.created().length, back.shared.puts.length], [0, 0], '问着的时候不交');
});

test('分段上传时网站说「请先登录」：回登录页，那一段不标成网站没收；登录回来照常补完、只收尾一次', async () => {
  let site = nobody;
  const store = memoryDb(), app = await page({store, put: async () => site()});
  watchLogin(app);
  await app.start();
  await app.pass(10 * MIN + 2000); // 第 1 段切下来去传，网站说没登录
  assert.equal(app.shared.lost, 1, '回登录页（只一次）');
  assert.equal(app.run('rec'), null, '先停下');
  const id = kept(store)[0].recordingId;
  assert.deepEqual(kept(store).map(row => [row.seq, row.owner, row.refused]).sort(), [[1, OWNER, undefined], [2, OWNER, undefined]]);
  assert.ok(store.rows.has(id + ':finish'));
  await app.run('flushOutbox()'); // 这一页还开着时再试：照样是 401，也不标成没收
  assert.ok(kept(store).every(row => row.refused === undefined));
  site = () => Response.json({data: {status: 'done'}});
  const back = await reopen(store);
  await back.run('flushOutbox()');
  assert.deepEqual(segPuts(back).map(one => one.url.split('/').at(-1)).sort(), ['1', '2']);
  assert.equal(finishes(back, id), 1);
  assert.equal(store.rows.size, 0);
});

test('收尾时登录没了、回执丢了：手机里的段和收尾标记都留着，登录回来再收尾；登记遇到 401 也不算网站不收', async () => {
  // 收尾那一下：网站已经收下、回执没回来（断了），接着再问就是 401。
  let finishAnswer = 'lost';
  const site = async (path, options) => {
    if (path.endsWith('/finish')) {
      if (finishAnswer === 'lost') throw Object.assign(new Error('断了'), {code: 'NETWORK_UNAVAILABLE'});
      if (finishAnswer === 'nobody') throw Object.assign(new Error('请先登录'), {status: 401, code: 'LOGIN_REQUIRED'});
    }
    return {id: options?.body?.id, status: 'done'};
  };
  const store = memoryDb(), app = await page({store, site});
  watchLogin(app);
  await app.start();
  await app.pass(5000);
  const id = app.run('rec.id');
  const stopping = app.run('stopRecording()'); await app.settle(); await stopping;
  assert.ok(store.rows.has(id + ':finish'), '回执没回来：收尾标记留着');
  finishAnswer = 'nobody';
  await app.run('flushOutbox()');
  assert.equal(store.rows.get(id + ':finish').refused, undefined, '401 不算网站不收');
  finishAnswer = 'ok';
  const back = await reopen(store, 'owner', {site});
  await back.run('flushOutbox()');
  assert.equal(finishes(back, id), 1);
  assert.equal(store.rows.size, 0);

  // 登记（录着时去网站建档）遇到 401：不标成不收，录音照常，过一会儿再登记。
  let registerAnswer = 'nobody';
  const other = await page({mode: 'long', site: async (path, options) => {
    if (path === '/recordings' && registerAnswer === 'nobody') throw Object.assign(new Error('请先登录'), {status: 401, code: 'LOGIN_REQUIRED'});
    return {id: options?.body?.id, status: 'done'};
  }});
  await other.start();
  await other.pass(2000);
  assert.equal(other.run('rec.refused'), undefined);
  registerAnswer = 'ok';
  await other.pass(20000);
  assert.equal(other.run('rec.unregistered'), false, '登录回来（或过一会儿）照常登记上');
});

test('按住说话说到一半登录没了：头 10 秒还没留过也照样按开口时的身份存好、放行补传；登录回来同一个人才传', async () => {
  const store = memoryDb(), app = await page({mode: 'note', store});
  app.run(`globalThis.one = {chunks: [new Blob(['一二三'])], identity: notesIdentityNow(), owner: voiceOwner(), recordingAt: Date.now(), keptAt: Date.now(),
    startedAt: Date.now(), recorder: {state: 'inactive'}}; voiceSession = one; voicePaint = () => {}; voiceStopAll = () => {};
    registerLoginKeepVoice(voiceKeepForLogin); // 说话按钮装好时登记的那一步（假页面不装按钮）`);
  app.shared.t += 3000;
  app.run('state.me = null'); // 网站说没登录时身份先清掉了
  assert.equal(await app.run('loginKeepRecordings()'), true);
  const rows = kept(store);
  assert.deepEqual(rows.map(row => [row.owner, row.localOnly, row.mode]), [[OWNER, true, 'note']]);
  assert.equal(await rows[0].blob.text(), '一二三');
  assert.equal(app.run('voiceSession'), null);
  assert.equal(app.run('heldVoices.size'), 0, '放行了：不是「还在说」');
  const other = await reopen(store, 'someone-else', {mode: 'note'});
  await other.run('flushOutbox()');
  assert.deepEqual([other.created().length, other.shared.puts.length], [0, 0], '换了人不发');
  const back = await reopen(store, 'owner', {mode: 'note'});
  assert.equal(rows[0].textOnly,true);
  back.run(`transcribeBlob = async () => '合成文字';
    saveRecordedNote = async () => { throw Object.assign(new Error('断网'),{code:'NETWORK_UNAVAILABLE'}); };`);
  await back.run('flushOutbox()');
  assert.equal(await store.rows.get(rows[0].id).blob.text(),'一二三','保存失败仍可重试同一次音频');
  assert.equal(back.created().length,0);
  assert.equal(segPuts(back).length,0);
  back.run(`saveRecordedNote = async (id, text) => { shared.saved = [id,text]; };`);
  await back.run(`flushOutbox('${rows[0].recordingId}')`);
  assert.deepEqual([...back.shared.saved],[rows[0].recordingId,'合成文字']);
  assert.equal(back.created().length,0);
  assert.equal(segPuts(back).length,0);

  assert.equal(store.rows.size, 0);
});

test('转文字、分段上传听到「请先登录」：走登录没了那一套，只走一次', async () => {
  const app = await page({mode: 'note'});
  app.run(`shared.ended = []; sessionEnded = (need, me) => { shared.ended.push([need, voiceOwner(me)]); };`);
  app.run(`fetch = async () => Response.json({error: {code: 'LOGIN_REQUIRED', message: '请先登录'}}, {status: 401});`);
  await app.run(`recordingCall('/api/v1/recordings/x/segments/1', {method: 'PUT'}, '没传上去').catch(() => {})`);
  await app.run(`recordingCall('/api/v1/recordings/x/segments/2', {method: 'PUT'}, '没传上去').catch(() => {})`);
  // 身份先清了，清之前是谁跟着带过去：录完在等上传的（收尾时出事）按这个人认，登录框上照样说一句。
  assert.deepEqual(plain(app.shared.ended), [[true, OWNER]], '身份清了一次，第二次不再走');
  assert.equal(app.run('state.me'), null);
  // 别的 401（旧的公开模式里「只有所有者能用」）不算登录没了。
  const old = await page({mode: 'note'});
  old.run(`shared.ended = []; sessionEnded = need => { shared.ended.push(need); };
    fetch = async () => Response.json({error: {code: 'UNAUTHORIZED', message: '只有所有者能用'}}, {status: 401});`);
  await old.run(`recordingCall('/api/v1/recordings/x/segments/1', {method: 'PUT'}, '没传上去').catch(() => {})`);
  assert.deepEqual(plain(old.shared.ended), []);
});

// 浏览器的锁（navigator.locks）的替身：同一个名字同一时间只给一个，ifAvailable 拿不到就给 null（照 tap-to-record.test.mjs）。
function lockManager() {
  const held = new Set(), queue = new Map();
  const free = name => { held.delete(name); queue.get(name)?.shift()?.(); };
  const grant = (name, fn, resolve, reject) => {
    held.add(name);
    Promise.resolve().then(() => fn({name})).then(value => { free(name); resolve(value); }, error => { free(name); reject(error); });
  };
  return {
    request(name, options, fn) {
      if (typeof options === 'function') [fn, options] = [options, {}];
      return new Promise((resolve, reject) => {
        if (!held.has(name)) grant(name, fn, resolve, reject);
        else if (options.ifAvailable) Promise.resolve().then(() => fn(null)).then(resolve, reject);
        else (queue.get(name) || queue.set(name, []).get(name)).push(() => grant(name, fn, resolve, reject));
      });
    },
    async query() { return {held: [...held].map(name => ({name})), pending: []}; },
  };
}

test('没在录、但这台还有这个人没传完的（刚点了结束还在传、早先没传完的）：登录没了也算留着；别人的、网站明确不收的、要删的不算', async () => {
  const store = memoryDb(), app = await page({mode: 'diary', store});
  const who = JSON.stringify(OWNER);
  const row = extra => ({id: 'r1:1', recordingId: 'r1', seq: 1, blob: new Blob(['合成声音']), durationMs: 1000, owner: OWNER, ...extra});
  assert.equal(await app.run(`loginKeepRecordings(${who})`), false, '手机里什么都没有');
  for (const [extra, expected] of [[{owner: JSON.stringify(['someone-else', false])}, false], [{refused: {code: 'GONE', message: '已删除'}}, false],
    [{drop: true}, false], [{}, true], [{owner: undefined}, false]]) {
    store.rows.clear();
    store.rows.set('r1:1', row(extra));
    assert.equal(await app.run(`loginKeepRecordings(${who})`), expected, JSON.stringify(extra));
  }
  assert.equal(await app.run('loginKeepRecordings()'), false, '不知道登录没了之前是谁，就不说');
});

// 同一个公开别名背后是不同的主人。网站答复与本地页面分别控制，模拟另一标签页换号。
const publicMe = {id:'public-business', username:'公开编辑', publicBusiness:true};
const signed = letter => ({...publicMe, login:true, recordingScope:letter.repeat(64)});
function identify(app, me, current = me) {
  app.shared.current = current;
  app.run(`state.me = ${JSON.stringify(me)}; document.body = {}; paintChoice = () => {};
    apiNetwork = async path => { if (path !== '/auth/me') throw Error(path); return shared.current; };`);
}
function leavingPage(app) {
  app.run(`siteLoginForgetLocal = async () => {}; closeModal = () => {};
    document.getElementById = id => id === 'page-content' ? {} : null; document.querySelector = () => ({});
    siteLoginVeil = on => { shared.covered = on; };
    location.replace = () => { shared.replaced = true; };
    sessionStorage = {setItem: () => { shared.notice = true; }, removeItem() {}, getItem: () => null};`);
}

test('先结束再退出或最终 401：等 stop 尾音和本机事务，不能把第一秒快照当成完整录音', async () => {
  for (const mode of ['diary','long','note']) for (const expired of [false,true]) {
    const app = await page({mode});
    identify(app, signed('a')); leavingPage(app);
    await app.start(); await app.pass(3000);
    const recorder = app.shared.recorder;
    recorder.stop = () => { recorder.state = 'inactive'; };
    app.run(`const storeTail = outboxPut;
      outboxPut = async row => {
        if (row.blob) await new Promise(resolve => { shared.write = resolve; });
        return storeTail(row);
      };`);
    const stopping = app.run('stopRecording()');
    await app.settle();
    if (expired) app.run('siteLoginLost()'); else app.run('runtime.loginLost()');
    await app.settle();
    assert.ok(app.shared.covered);
    assert.equal(kept(app.store)[0].durationMs, 1000);
    assert.ok(!app.shared.replaced && !app.shared.notice);
    recorder.give('。'); recorder.dispatchEvent(new Event('stop'));
    await app.settle();
    assert.equal(app.run('rec'), null);
    assert.ok(!app.shared.replaced && !app.shared.notice);
    app.shared.write();
    await stopping; await app.run('runtime.siteLoginLeaving');
    assert.ok(app.shared.replaced && app.shared.notice);
    const [tail] = kept(app.store);
    assert.equal(tail.durationMs, 3000);
    assert.equal(await tail.blob.text(), '字'.repeat(12) + '。');
    assert.equal(app.shared.puts.length, 0);
    assert.equal(finishes(app, tail.recordingId), 0);
  }
});

test('本机没存下或等满八秒：不提示已经保存，也不等网络回执', async () => {
  for (const kind of ['full','timeout','network']) {
    const app = await page({mode:'note', put:async () => new Promise(() => {})});
    identify(app, signed('a')); leavingPage(app);
    await app.start(); await app.pass(3000);
    if (kind === 'timeout') app.shared.recorder.stop = () => {};
    if (kind === 'full') app.store.full = true;
    app.run('void stopRecording()');
    if (kind === 'network') { await app.settle(); assert.equal(app.shared.puts.length, 1); }
    const leaving = app.run('runtime.loginLost()');
    await app.settle();
    if (kind === 'timeout') { assert.ok(!app.shared.replaced); await app.pass(8000, false); }
    assert.ok(app.shared.replaced, kind);
    await leaving;
    assert.equal(Boolean(app.shared.notice), kind === 'network');
  }
});

test('602 秒首段断回执：公开、缺归属、换主人和旧缓存都不补传，原主人按原编号、原字节收尾一次', async () => {
  const store = memoryDb(), app = await page({store, mode:'long', put:async () => { throw new Error('断回执'); }});
  identify(app, signed('a'));
  await app.start(); await app.pass(602000);
  const id = app.run('rec.id'), [lost] = segPuts(app);
  assert.ok(lost);
  await app.run('state.me = null; loginKeepRecordings()');
  assert.equal(store.rows.size, 3);
  assert.equal(kept(store).reduce((n, r) => n + r.durationMs, 0), 602000);
  for (const [me, current] of [[null], [publicMe], [{...publicMe,login:true}], [signed('b')], [signed('a'),signed('b')],
    [signed('a'),publicMe], [{...signed('a'),offlineIdentity:true}]]) {
    const other = await page({store, mode:'long'});
    identify(other, me, current);
    await other.run('flushOutbox()');
    assert.deepEqual([other.created().length,other.shared.puts.length,finishes(other,id),store.rows.size], [0,0,0,3]);
  }
  const back = await page({store, mode:'long'});
  identify(back, signed('a'));
  await back.run('flushOutbox()'); await back.run('flushOutbox()');
  assert.deepEqual(segPuts(back).map(part => part.url.split('/').at(-1)), ['1','2']);
  assert.equal(segPuts(back)[0].url, lost.url);
  assert.equal(segPuts(back)[0].bytes, lost.bytes);
  assert.equal(finishes(back,id), 1);
  assert.equal(store.rows.size, 0);
});

test('无归属旧行整条隔离，登记、分片和收尾前分别核对同一主人', async () => {
  const store = memoryDb(), app = await page({store, mode:'note'});
  identify(app, signed('a'));
  await app.start(); await app.pass(3000);
  await app.run('loginKeepRecordings()');
  const [row] = kept(store);
  const original = row.owner;
  for (const owner of [undefined, JSON.stringify(['public-business',true])]) {
    row.owner = owner;
    store.rows.set('finish', {id:'finish',recordingId:row.recordingId,finish:true,owner:original});
    await app.run('flushOutbox()');
    assert.equal(app.shared.asked.length + app.shared.puts.length, 0);
    assert.equal(store.rows.size, 2);
  }
  row.owner = original;
  app.shared.current = signed('b');
  await app.run('flushOutbox()');
  assert.equal(app.shared.asked.length + app.shared.puts.length, 0);
  app.shared.current = signed('a');
  app.shared.site = async () => { app.shared.current = signed('b'); return {}; };
  await app.run('flushOutbox()');
  assert.equal(app.created().length, 1);
  assert.equal(app.shared.puts.length, 0);
  app.shared.current = signed('a');
  app.shared.put = async () => { app.shared.current = signed('b'); return Response.json({data:{status:'done'}}); };
  await app.run('flushOutbox()');
  assert.equal(app.shared.puts.length, 1);
  assert.equal(finishes(app,row.recordingId), 0);
  assert.ok(store.rows.has('finish'));
});

test('第一片交完后切换主人：不发下一片、整段或收尾；切回原主人可按原编号继续', async () => {
  const app = await page({mode:'long'});
  identify(app, signed('a'));
  const owner = app.run('voiceOwner()'), id = 'large-take';
  const blob = new Blob([new Uint8Array(65537)], {type:'audio/webm'});
  app.store.rows.set(id+':1', {id:id+':1',recordingId:id,owner,seq:1,mode:'long',blob,durationMs:1000,level:0.2});
  app.store.rows.set(id+':finish', {id:id+':finish',recordingId:id,owner,finish:true});
  app.shared.put = async (url, init) => {
    assert.equal(init.headers['X-Recording-Owner'], signed('a').recordingScope);
    if (app.shared.puts.length === 1) app.shared.current = signed('b');
    return Response.json({data:{status:'done'}});
  };
  await app.run('flushOutbox()');
  assert.equal(app.shared.puts.length, 1);
  assert.match(app.shared.puts[0].url, /segments\/1\/parts\/0$/);
  assert.equal(finishes(app,id), 0);
  assert.equal(app.store.rows.size, 2);
  app.shared.current = signed('a');
  await app.run('flushOutbox()');
  assert.equal(app.shared.puts[1].url, app.shared.puts[0].url);
  assert.equal(app.shared.puts[1].bytes, app.shared.puts[0].bytes);
  assert.equal(segPuts(app).length, 1);
  assert.equal(finishes(app,id), 1);
  assert.equal(app.store.rows.size, 0);
});

// 先用同一账号上次核实过的日记许可画底栏，再让 /recordings/enabled 的关闭答复慢一拍。
async function coldNav(device, prior = 'a') {
  const app = await page({switches:{recordingLibrary:null, diaryPage:false}});
  identify(app, signed('a'));
  app.run(`install();
    ${device === 'app' ? "window.HaoduoyuApp = {version:'test'}" :
      "window.navigator = {userAgent:'Android'}; window.matchMedia = query => ({matches:query.includes('standalone')})"};
    state.page = 'todos';
    savedSession = () => ({me:${JSON.stringify(signed(prior))}, diaryPage:true});
    rememberSession = forgetBook = () => {};
    shared.nav = {};
    document.querySelector = q => q === '.mobile-nav' ? shared.nav : ['.shell','.nav-list'].includes(q) ? {} : null;
    api = path => new Promise(resolve => {
      if (path === '/recordings/enabled') {
        shared.disable = () => resolve({enabled:false});
        shared.enable = scope => resolve({enabled:true,diaryPage:true,diaryScope:scope});
      }
    });
    shared.probe = loadRecordingFlag(runtime.sessionEpoch);
    paintModuleLinks();`);
  assert.equal(app.run('state.diaryPage'), false, '缓存不能打开日记');
  assert.doesNotMatch(app.shared.nav.innerHTML, /data-nav="diary"/);
  if (prior === 'a') {
    assert.match(app.shared.nav.innerHTML, /开始录音/);
    assert.match(app.shared.nav.innerHTML, /data-rl-action="open-library" disabled/);
  }
  return app;
}

test('缓存的日记许可不授予另一账号开录或读取权限', async () => {
  const app = await coldNav('app', 'b');
  assert.doesNotMatch(app.shared.nav.innerHTML, /nav-record|open-library/);
  app.run('toggleNavRecording()');
  assert.equal(app.shared.mics, 0);
  app.shared.disable(); await app.shared.probe;
});

test('冷启动已开录，晚到的关闭答复只撤开录资格，重画和横竖屏都能结束原来这一段', async () => {
  for (const device of ['app','pwa']) {
    const app = await coldNav(device);
    app.run('toggleNavRecording()');
    await app.settle(); await app.pass(3000);
    const id = app.run('rec.id');
    app.shared.disable(); await app.shared.probe;
    for (const width of [320,844,390]) {
      assert.equal((app.shared.nav.innerHTML.match(/data-rl-action="nav-record"/g) || []).length, 1);
      assert.match(app.shared.nav.innerHTML, /录音中 00:03，点按返回录音/);
      assert.doesNotMatch(app.shared.nav.innerHTML, /开始录音|open-library/);
      app.run(`window.innerWidth = ${width}; paintModuleLinks()`);
    }
    app.run('toggleNavRecording()'); await app.settle();
    assert.equal(app.shared.recorder.stream.one.readyState, "live", "返回录音面板不结束");
    app.run("void stopRecording()"); await app.settle();
    assert.equal(app.shared.recorder.stream.one.readyState, 'ended');
    assert.equal(app.run('rec'), null);
    // 停录本身必须恢复导航。不能先调 paintModuleLinks 掩盖丢入口的问题。
    const links = app.shared.nav.innerHTML;
    assert.deepEqual([...links.matchAll(/data-nav="([^"]+)"/g)].map(match => match[1]),
      ['review','todos','notes','ideas','ai-reports']);
    assert.doesNotMatch(links, /nav-record|open-library|data-nav="diary"/);
    assert.equal(app.run('state.pendingRecordingScope'), '');
    assert.equal(app.run('state.diaryPage'), false);
    const [row] = kept(app.store);
    assert.equal(row.recordingId, id);
    assert.equal(row.owner, app.run('voiceOwner()'));
    assert.equal(await row.blob.text(), '字'.repeat(12) + '。');
    assert.equal(app.shared.puts.length, 0);
    app.run('toggleNavRecording()');
    assert.equal(app.run('state.recordingLibrary'), false);
    assert.doesNotMatch(app.shared.nav.innerHTML, /nav-record/);
    assert.equal(app.shared.mics, 1);
  }
});

test('开录后收到允许答复，只有本次核实了日记归属才替换想法池，停录仍保留录音库和更多菜单', async () => {
  for (const scope of ['a','b']) {
    const app = await coldNav('pwa');
    app.run('toggleNavRecording()');
    await app.settle(); await app.pass(3000);
    app.shared.enable(signed(scope).recordingScope);
    await app.shared.probe;
    await app.run('stopRecording()'); await app.settle();
    const links = app.shared.nav.innerHTML;
    assert.equal(app.run('state.diaryPage'), scope === 'a');
    assert.equal(links.includes('data-nav="diary"'), scope === 'a');
    assert.equal(links.includes('data-nav="ideas"'), scope !== 'a');
    assert.match(links, /data-rl-action="nav-record"/);
    assert.match(links, /data-rl-action="open-library"/);
    assert.doesNotMatch(links, /open-library" disabled/);
    assert.match(app.run('mobileModuleMenu()'), /data-nav="review".*data-nav="ai-reports"/s);
    assert.equal(app.shared.mics, 1);
  }
});

test('离开手机独立模式仍可返回和完成这一段，结束后两处导航都不能再开录', async () => {
  const app = await coldNav('pwa');
  app.shared.enable(signed('a').recordingScope);
  await app.shared.probe;
  app.run(`shared.side = {};
    const find = document.querySelector;
    document.querySelector = q => q === '.nav-list' ? shared.side : find(q);
    toggleNavRecording();`);
  await app.settle(); await app.pass(3000);
  const id = app.run('rec.id');
  app.run(`window.matchMedia = () => ({matches:false});
    paintModuleLinks(); paintOverlay = () => { shared.returned = rec.id; };
    paintChoice = () => {}; toggleNavRecording();`);
  assert.equal(app.shared.returned, id);
  for (const nav of [app.shared.nav,app.shared.side]) assert.match(nav.innerHTML, /00:03/);
  await app.run('stopRecording()'); await app.settle();
  assert.equal(app.run('choice.id'), id);
  for (const nav of [app.shared.nav,app.shared.side]) {
    assert.doesNotMatch(nav.innerHTML, /nav-record/);
    assert.match(nav.innerHTML, /open-library/);
  }
  assert.equal(app.shared.mics, 1);
  assert.equal(app.shared.puts.length, 0);
});

test('尚在等麦克风授权时收到关闭答复，迟到的音轨立即释放', async () => {
  const app = await coldNav('app');
  app.run(`const getMic = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = await getMic(); shared.track = stream.one;
      await shared.probe; return stream;
    }; toggleNavRecording();`);
  app.shared.disable(); await app.settle();
  assert.equal(app.shared.track.readyState, 'ended');
  assert.equal(app.run('rec'), null);
  assert.doesNotMatch(app.shared.nav.innerHTML, /nav-record/);
});

test('开录后开关关闭，退出或 401 仍按原登录归属写完尾音，换号不可领走', async () => {
  for (const expired of [false,true]) {
    const app = await coldNav(expired ? 'pwa' : 'app');
    app.run('toggleNavRecording()'); await app.settle(); await app.pass(3000);
    const id = app.run('rec.id'), owner = app.run('voiceOwner()');
    app.shared.disable(); await app.shared.probe;
    leavingPage(app);
    app.run(expired ? 'siteLoginLost()' : 'runtime.loginLost()');
    await app.run('runtime.siteLoginLeaving');
    assert.equal(app.shared.recorder.stream.one.readyState, 'ended');
    const [row] = kept(app.store);
    assert.equal(row.owner, owner);
    assert.equal(await row.blob.text(), '字'.repeat(12) + '。');
    assert.equal(app.run('choice'), null);
    const back = await reopen(app.store);
    identify(back, signed('b')); await back.run('flushOutbox()');
    assert.equal(back.run('choice'), null);
    assert.equal(back.shared.puts.length, 0);
    identify(back, signed('a')); await back.run('flushOutbox()');
    assert.equal(back.run('choice?.id'), id);
  }
});
