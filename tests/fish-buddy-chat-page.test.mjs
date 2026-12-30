// 鱼搭子聊天页面的纯计算：状态怎么说、能不能发、两位各归各的、发一句的过程。全部合成数据，不连网。
import {bareReply} from '../src/buddy-acts.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {BUDDY_CHAT_STALE_MS, BUDDY_CHAT_WHO, buddyChatApply, buddyChatBanner, buddyChatCanReset, buddyChatConfirmActions, buddyChatFinding, buddyChatGate,
  buddyChatGroupMessages, buddyChatIsOpen, buddyChatMerge, buddyChatPollDelay, buddyChatProgressLabel, buddyChatSame, buddyChatScope, buddyChatSend,
  buddyChatSettled, buddyChatStatus, buddyChatTag, buddyChatTimeMark, buddyChatTypingState, buddyChatUnread} from '../web/fish-buddy-chat.mjs';

const NOW = Date.parse('2026-12-24T04:00:00Z'), at = (ago = 0) => new Date(NOW - ago).toISOString();
const mine = (state, more = {}) => ({id: 'm1', role: 'me', kind: 'say', text: '在吗', at: at(60000), state, ...more});
const blank = () => ({applied: 0, offset: 0, desk: null, paused: false, chats: {aya: {epoch: 0, more: false, messages: []}, erha: {epoch: 0, more: false, messages: []}},
  can: {aya: 'silent', erha: 'silent'}, outbox: {aya: [], erha: []}, older: {aya: [], erha: []}, olderMore: {aya: null, erha: null}});

test('一句话现在的样子：只照网站回来的代号说；没有回执的不说在办；认不出的照实说不明', () => {
  const say = (state, more) => buddyChatStatus(mine(state, more), '二哈', NOW);
  assert.deepEqual(say('sending'), {tone: 'wait', text: '发送中…', open: true});
  assert.equal(say('queued').text, '已存到网站，等接单台来取'); assert.equal(say('queued').cancel, true); assert.equal(say('queued').typing, undefined);
  assert.match(say('queued', {at: at(BUDDY_CHAT_STALE_MS + 1000)}).text, /请刷新核对/);
  assert.equal(say('queued', {at: at(BUDDY_CHAT_STALE_MS + 1000)}).retry, false);
  assert.match(say('taken',{stage:'committed'}).text,/可能已经送到/);
  assert.equal(say('taken').text, '接单台已取走，正在安排'); assert.equal(say('taken').typing, false);
  for (const [stage, words, typing] of [['accepted', '二哈已接单，正在办', true], ['queued', '二哈已接单，排队中：前面还有一件', false],
    ['sent', '已送进二哈的专用对话，等回信', true], ['working', '二哈正在办', true], ['hold-quota', '二哈的额度用完了，恢复后会自动接着办', false],
    ['hold-approval', '二哈停下来等你批准：请到 Orca 里打开它的对话看一眼', false]]) {
    const status = say('taken', {stage});
    assert.equal(status.text, words); assert.equal(status.typing, typing, stage); assert.equal(status.stop, true); assert.equal(status.open, true);
  }
  assert.equal(say('taken', {stage: 'hold-approval'}).tone, 'hold');
  assert.equal(say('taken', {stage: '编的阶段'}).text, '接单台已取走，正在安排');
  assert.match(say('failed', {why: 'closed'}).text, /这类事现在还不能在这里办，没有送给二哈/); assert.equal(say('failed', {why: 'closed'}).retry, false);
  assert.match(say('failed', {why: 'unverified'}).text, /没通过权限核对/);
  assert.match(say('failed', {why: 'scope'}).text, /还没开通「交办给阿雅」/); assert.equal(say('failed', {why: 'scope'}).retry, false);
  assert.equal(say('failed', {why: 'timeout'}).retry, false); assert.equal(say('failed', {why: 'stopped'}).tone, '');
  assert.equal(say('failed', {why: '<script>'}).text, '没办成，原因不明。');
  assert.equal(say('done').text, ''); assert.equal(say('cancelled').text, '已撤回，没有送出。'); assert.equal(say('编的状态').text, '状态不明。');
  assert.deepEqual(say('unsent', {problem: '没收到网站回话'}), {tone: 'bad', text: '没收到网站回话', open: true, check: true});
  assert.equal(say('taken', {kind: 'stop'}).stop, false); assert.equal(say('failed', {kind: 'stop', why: 'timeout'}).retry, false);
  assert.deepEqual(['sending', 'unsent', 'queued', 'taken', 'done', 'failed', 'cancelled'].map(state => buddyChatIsOpen({state})), [true, true, true, true, false, false, false]);
  assert.deepEqual(['progress', 'done', 'need', 'refused', 'said', 'x'].map(buddyChatTag), ['进度', '完成', '要你确认', '办不了', '', '']);
});

test('能不能发：设备没开通、连不上、暂停、这一位没开、接单台没来过，各说各的原因；能办什么照接单台报的写', () => {
  const gate = more => buddyChatGate({device: 'allowed', can: '', mode: 'all', name: '阿雅', ...more});
  assert.deepEqual(gate(), {blocked: false, why: '', text: ''});
  assert.equal(gate({device: 'checking'}).why, 'checking');
  for (const device of ['none', 'waiting']) { assert.equal(gate({device}).why, 'device'); assert.equal(gate({device}).go, true); }
  assert.equal(gate({device: 'unknown'}).why, 'unknown'); assert.equal(gate({unreachable: true}).why, 'offline');
  assert.equal(gate({can: 'paused'}).why, 'paused'); assert.equal(gate({can: 'off'}).why, 'off'); assert.equal(gate({mode: 'off'}).why, 'off');
  assert.equal(gate({can: 'silent'}).why, 'silent'); assert.match(gate({can: 'silent'}).text, /联系不上接单台/);
  // 接单台还没报到时网站给的是 desk:null，两位开没开通都不知道：只能说联系不上，不能说没开通。
  for (const mode of [undefined, 'off']) { assert.equal(gate({can: 'silent', mode}).why, 'silent'); assert.doesNotMatch(gate({can: 'silent', mode}).text, /还没开通/); }
  assert.equal(gate({can: 'off', mode: undefined}).why, 'off'); assert.equal(gate({can: 'paused', mode: undefined}).why, 'paused');
  assert.equal(gate({mode:'tasks'}).blocked,true);
  assert.equal(buddyChatScope('aya','tasks'),'阿雅本人的聊天还没开通。');
  assert.match(buddyChatScope('erha', 'all'), /当前连着二哈本人对话.*发布、删除、付款、对外发送、改权限仍先在聊天里问你/);
  assert.match(buddyChatScope('aya', 'off'), /本人的聊天还没开通/); assert.match(buddyChatScope('aya', undefined), /本人的聊天还没开通/);
});

test('读回来的一份：晚发出去的才算数，慢的旧回话盖不回去；两位各放各的；开了新对话就不再接着旧的往上翻', () => {
  const view = blank(), reply = id => ({id, role: 'buddy', text: '回信', at: at()});
  const data = (aya, erha, more = {}) => ({now: at(), desk: {at: at(), on: {aya: 'tasks', erha: 'all'}}, paused: false, can: {aya: '', erha: ''},
    chats: {aya: {epoch: 0, more: false, messages: aya}, erha: {epoch: 0, more: false, messages: erha}}, ...more});
  view.outbox.aya = [{id: 'a1', text: '本机还没确认的', at: at(), state: 'unsent'}, {id: 'a2', text: '另一句', at: at(), state: 'unsent'}];
  assert.equal(buddyChatApply(view, data([mine('queued', {id: 'a1'})], [reply('e1')]), 2), true);
  assert.deepEqual(view.chats.aya.messages.map(row => row.id), ['a1']); assert.deepEqual(view.chats.erha.messages.map(row => row.id), ['e1']);
  assert.deepEqual(view.outbox.aya.map(row => row.id), ['a2'], '网站已经认下的那句，本机那份丢掉');
  assert.deepEqual(view.can, {aya: '', erha: ''}); assert.equal(view.desk.on.erha, 'all');
  // 先发出去、后回来的旧一份：不用
  assert.equal(buddyChatApply(view, data([], []), 1), false); assert.equal(view.chats.aya.messages.length, 1);
  assert.equal(buddyChatApply(view, {now: at()}, 3), false, '没有 chats 的回话不当成一份');
  view.older.aya = [reply('old')]; view.olderMore.aya = true; view.older.erha = [reply('old2')];
  assert.equal(buddyChatApply(view, data([], [reply('e1')], {chats: {aya: {epoch: 1, more: true, messages: []}, erha: {epoch: 0, more: false, messages: [reply('e1')]}}}), 4), true);
  assert.deepEqual(view.older.aya, []); assert.equal(view.olderMore.aya, null); assert.equal(view.older.erha.length, 1, '另一位翻出来的不受影响');
  assert.equal(buddyChatApply(view, data([], [], {can: {aya: 7}}), 5), true); assert.deepEqual(view.can, {aya: 'silent', erha: 'silent'});
  assert.deepEqual(BUDDY_CHAT_WHO, ['aya', 'erha']);
});

test('本机那几句和网站那份合在一起：同一个编号只算一句，以网站为准；按时间排；有没有新回信只看对方的话', () => {
  const site = [{id: 'm1', role: 'me', at: at(5000)}, {id: 'm1:r1', role: 'buddy', at: at(3000)}];
  const box = [{id: 'm1', role: 'me', at: at(5000), state: 'unsent'}, {id: 'm2', role: 'me', at: at(4000), state: 'sending'}, {id: 'm3', role: 'me', at: at(1000), state: 'sending'}];
  assert.deepEqual(buddyChatMerge(site, box).map(row => row.id), ['m1', 'm2', 'm1:r1', 'm3']);
  assert.deepEqual(buddyChatSettled(site, box).map(row => row.id), ['m2', 'm3']);
  assert.deepEqual(buddyChatMerge(null, null), []);
  assert.equal(buddyChatUnread(site, ''), true); assert.equal(buddyChatUnread(site, at(3000)), false); assert.equal(buddyChatUnread(site, at(4000)), true);
  assert.equal(buddyChatUnread([{id: 'm1', role: 'me', at: at()}], ''), false);
  assert.equal(buddyChatTimeMark('', at(0), NOW), '今天　12:00'); assert.equal(buddyChatTimeMark(at(300000), at(0), NOW), '');
  assert.equal(buddyChatTimeMark(at(700000), at(0), NOW), '今天　12:00'); assert.equal(buddyChatTimeMark('', at(86400000), NOW), '昨天　12:00');
  assert.equal(buddyChatTimeMark('', '2026-12-20T15:59:00Z', NOW), '12月20日　23:59'); assert.equal(buddyChatTimeMark('', '坏的时间', NOW), '');
});

test('发一句：编号先定好，重试还是它；没收到回话的留着，网站明确不收的退回输入框；回话对不上的不当成发成了', async () => {
  const calls = [], id = '0f0e0d0c-0000-4000-8000-000000000001';
  const post = answers => async (who, body) => { calls.push([who, body]); const next = answers.shift(); if (next instanceof Error) throw next; return next; };
  const lost = Object.assign(new Error('暂时无法连接网站'), {code: 'NETWORK_UNAVAILABLE'}), gateway = Object.assign(new Error('x'), {notFromSite: true, status: 502});
  const busy = Object.assign(new Error('前面还有 4 句没办完'), {status: 409, code: 'CHAT_BUSY'});
  const saved = {message: {id, role: 'me', state: 'queued', text: '在吗'}, replayed: false};
  // 断网两次，第三次成：三次都是同一个编号、同一句话，发给同一位
  const answers = post([lost, gateway, saved]);
  for (const expected of [false, false, true]) {
    const done = await buddyChatSend({who: 'erha', id, text: '在吗', post: answers});
    assert.equal(done.sent, expected); if (!expected) { assert.equal(done.keep, true); assert.match(done.problem, /不会发成两句/); }
  }
  assert.deepEqual(calls, [['erha', {id, text: '在吗'}], ['erha', {id, text: '在吗'}], ['erha', {id, text: '在吗'}]]);
  const refused = await buddyChatSend({who: 'aya', id, text: '在吗', post: post([busy])});
  assert.deepEqual(refused, {sent: false, keep: false, code: 'CHAT_BUSY', problem: '前面还有 4 句没办完'});
  const wrong = await buddyChatSend({who: 'aya', id, text: '在吗', post: post([{message: {id: '别的编号'}}])});
  assert.equal(wrong.sent, false); assert.equal(wrong.keep, true);
  const empty = await buddyChatSend({who: 'aya', id, text: '在吗', post: post([undefined])});
  assert.equal(empty.sent, false); assert.equal(empty.keep, true);
  calls.length = 0;
  const stop = await buddyChatSend({who: 'aya', id, text: '', stop: 'target-id', post: post([{message: {id}}])});
  assert.equal(stop.sent, true); assert.deepEqual(calls, [['aya', {id, stop: 'target-id'}]]);
  await assert.rejects(buddyChatSend({who: 'aya', id, text: '在吗', post: post([new TypeError('程序自己的错')])}), TypeError);
});

test('可能已经送达或结果不明时不给重试，停止失败也不说已停',()=>{
  for(const why of ['maybe','lost','unsure','timeout','quota','approval','rejected','detached','ended','unclear','crashed']) {
    const shown=buddyChatStatus(mine('failed',{why}),'阿雅');
    assert.equal(shown.retry,false,why);
    assert.doesNotMatch(shown.text,/没有送出|没送到/);
  }
  assert.match(buddyChatStatus(mine('failed',{kind:'stop',why:'nostop'}),'阿雅').text,/可能还在办/);
});

test('网页轮询：待回第 1 分钟 1.2 秒一次，1–3 分钟 3 秒，随后阶梯退避；额度/批准等待温和退避；无待回 20 秒',()=>{
  const delay=(messages,more={})=>buddyChatPollDelay({device:'allowed',messages,now:NOW,...more});
  assert.equal(delay([]),20000);
  assert.equal(delay([],{quiet:true}),45000);
  assert.equal(delay([],{quiet:true,again:true}),20000);
  assert.equal(delay([mine('queued',{at:at(10000)})],{quiet:true}),1200);
  assert.equal(delay([mine('done')]),20000);
  assert.equal(delay([mine('queued',{at:at(10000)})]),1200);
  assert.equal(delay([mine('taken',{stage:'working',at:at(59000)})]),1200);
  assert.equal(delay([mine('taken',{stage:'working',at:at(60000)})]),3000);
  assert.equal(delay([mine('taken',{stage:'working',at:at(179000)})]),3000);
  assert.equal(delay([mine('taken',{stage:'queued',at:at(5000)})]),1200);
  // 同时有一句旧的和一句刚发的：按最新一句算，保持 1.2 秒快速轮询
  assert.equal(delay([mine('taken',{stage:'working',at:at(900000)}),mine('queued',{id:'m2',at:at(3000)})]),1200);
  assert.equal(delay([mine('taken',{stage:'working',at:at(180000)})]),4000);
  assert.equal(delay([mine('taken',{stage:'working',at:at(600000)})]),10000);
  assert.equal(delay([mine('taken',{stage:'working',at:at(1800000)})]),20000);
  // 全部都在等额度/批准：温和退避不白耗额度
  assert.equal(delay([mine('taken',{stage:'hold-quota',at:at(10000)})]),6000);
  assert.equal(delay([mine('taken',{stage:'hold-approval',at:at(700000)})]),15000);
  // 等 6 位码和断网重连保持原有节拍
  assert.equal(buddyChatPollDelay({device:'waiting',code:{code:'123456'}}),5000);
  assert.equal(buddyChatPollDelay({device:'waiting',code:null}),0);
  assert.equal(buddyChatPollDelay({device:'unknown',again:true,tries:1}),5000);
  assert.equal(buddyChatPollDelay({device:'unknown',again:true,tries:2}),10000);
  assert.equal(buddyChatPollDelay({device:'unknown',again:true,tries:4}),20000);
});

test('主聊天无备用槽隐藏新对话，专用支线和旧接单台保留；气泡折叠进度、确认按钮与轻提示条兼容新旧状态',()=>{
  assert.equal(buddyChatCanReset({on:{aya:'all',erha:'all'},slots:{aya:[0],erha:[0,1]}},'aya',0),false);
  assert.equal(buddyChatCanReset({on:{aya:'all',erha:'all'},slots:{aya:[0],erha:[0,1]}},'erha',0),true);
  assert.equal(buddyChatCanReset({on:{aya:'all',erha:'all'}},'aya',0),true,'旧接单台未报 slots 时兼容保留');
  assert.equal(buddyChatCanReset({on:{aya:'off',erha:'all'},slots:{aya:[0,1],erha:[0,1]}},'aya',0),false);

  const m1=mine('done',{id:'m1',at:at(50000)});
  const p1={id:'m1:r1',role:'buddy',to:'m1',tag:'progress',text:'正在翻看这周的事项记录和进度单，稍等一下。',at:at(45000)};
  const d1={id:'m1:r2',role:'buddy',to:'m1',tag:'done',text:'看完了。',at:at(40000)};
  const m2=mine('done',{id:'m2',at:at(30000)});
  const n2={id:'m2:r1',role:'buddy',to:'m2',tag:'need',text:'正式发出属于对外发送，确认现在发出去吗？',at:at(25000)};
  const live=mine('taken',{id:'m3',stage:'hold-quota',at:at(10000)});
  const lp={id:'m3:r1',role:'buddy',to:'m3',tag:'progress',text:'二哈当前模型额度已用完，恢复后会自动接着回。',at:at(5000)};
  const grouped=buddyChatGroupMessages([m1,p1,d1,m2,n2,live,lp]);
  assert.equal(grouped.some(r=>r.id==='m1:r1'),false,'有正式回信时进度折进气泡');
  assert.deepEqual(grouped.find(r=>r.id==='m1:r2').foldedProgress,[p1]);
  assert.equal(grouped.find(r=>r.id==='m2:r1').answered,true,'后面已有新话时确认按钮不再重复显示');
  assert.equal(grouped.find(r=>r.id==='m3:r1').isLiveProgress,true,'尚未出正式回信的进度/额度提醒保持可见');
  // 最新一句就是 need（尚未回复）
  const openNeed=buddyChatGroupMessages([m2,n2]);
  assert.equal(openNeed.find(r=>r.id==='m2:r1').answered,false);
  assert.equal(buddyChatConfirmActions(n2.text)[0].label,'确认发出');
  assert.deepEqual(buddyChatConfirmActions('那是 2 小时前阿雅问的，还要吗？','late').map(act=>act.reply),['确认','先不']);
  // 按钮上的每一句，网站都要认得是在点头或摇头，才走「一个确认只算一次」那道防重。
  for(const text of ['删除吗？','发布吗？','现在发出去吗？','要付款吗？','改吗？','用哪个？','继续吗？','随便一句？'])
    for(const {reply} of buddyChatConfirmActions(text))assert.ok(bareReply(reply),text+reply);
  assert.equal(buddyChatFinding([{find:{waiting:false,books:[{save:{waiting:true}}]}}]),true);assert.equal(buddyChatFinding([{role:'me'}]),false);
  assert.equal(buddyChatConfirmActions('确认删除这条记录吗？')[0].label,'确认删除');
  // 拿不准就用通用说法：问的那句没点明动作、一句里两种动作、带否定、问了两件，都不替主人猜。
  for(const text of ['这样改可以吗？','我删掉了三处重复。这样可以吗？','要删除旧稿再发布新稿吗？','是不是先不删除？','确认删除旧稿吗？还是先发布？','确认发布吗？确认付款吗？','',null])
    assert.equal(buddyChatConfirmActions(text)[0].reply,'确认继续',text);
  assert.equal(buddyChatConfirmActions('旧稿已删除备份。现在发布这一版吗？')[0].reply,'确认发布');
  // 连着问了两件：只有最近那件带按钮
  const twoNeeds=buddyChatGroupMessages([m2,{...n2,id:'m2:r1'},{...n2,id:'m2:r2',text:'确认付款吗？'}]);
  assert.deepEqual(twoNeeds.filter(r=>r.tag==='need').map(r=>r.answered),[true,false]);
  assert.match(buddyChatProgressLabel([p1]),/^正在翻看这周的事项记录/);
  assert.match(buddyChatProgressLabel([p1,{text:'第二步整理完了。'}]),/（2 步）$/);

  // 对方侧输入状态与顶栏轻提示
  assert.equal(buddyChatTypingState([mine('queued',{id:'q1',at:at(5000)})],NOW).canCancel,true);
  assert.equal(buddyChatTypingState([mine('taken',{id:'t1',stage:'working',at:at(5000)})],NOW).label,'正在输入');
  assert.equal(buddyChatTypingState([mine('taken',{id:'t1',stage:'queued',at:at(5000)})],NOW).label,'排队中');
  assert.equal(buddyChatTypingState([mine('taken',{id:'t1',stage:'hold-quota',at:at(5000)})],NOW),null);
  assert.equal(buddyChatBanner({device:'allowed',loaded:true,can:'',mode:'all',name:'阿雅',list:[mine('taken',{stage:'working'})]}),null);
  assert.equal(buddyChatBanner({device:'allowed',loaded:true,can:'',mode:'all',name:'阿雅',list:[mine('taken',{stage:'queued'})]}).why,'queued');
  assert.equal(buddyChatBanner({device:'allowed',loaded:true,can:'',mode:'all',name:'二哈',list:[mine('taken',{stage:'hold-quota'})]}).why,'hold-quota');
  assert.equal(buddyChatBanner({device:'allowed',loaded:true,can:'',mode:'all',name:'二哈',list:[mine('taken',{stage:'hold-approval'})]}).why,'hold-approval');
  assert.equal(buddyChatBanner({device:'allowed',loaded:true,can:'paused',mode:'all',name:'阿雅'}).why,'paused');
  assert.equal(buddyChatBanner({device:'allowed',loaded:true,can:'',mode:'all',name:'阿雅',unreachable:true}).why,'offline');
});

test('网站说没变：说的就是手上这份才算数，聊天不动；对不上、过时、授权不同都不用',()=>{
  const view={...blank(),grant:'g',tag:''},full={now:at(),tag:'t1',desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''},chats:{aya:{epoch:0,messages:[mine('taken')]},erha:{epoch:0,messages:[]}}};
  assert.equal(buddyChatSame(view,{now:at(),grant:'g',tag:''},1),false,'手上还没有版本号');
  assert.equal(buddyChatApply(view,full,1),true);assert.equal(view.tag,'t1');
  const kept=view.chats.aya.messages;
  assert.equal(buddyChatSame(view,{now:at(),grant:'g',tag:'t1'},2),true);assert.equal(view.applied,2);assert.equal(view.chats.aya.messages,kept);
  assert.equal(buddyChatSame(view,{now:at(),grant:'g',tag:'t1'},2),false,'过时的回话');
  assert.equal(buddyChatSame(view,{now:at(),grant:'g',tag:'t0'},3),false);assert.equal(buddyChatSame(view,{now:at(),grant:'x',tag:'t1'},3),false);assert.equal(view.applied,2);
  // 旧版网站不给版本号：清空，下次照旧读整份
  assert.equal(buddyChatApply(view,{...full,tag:undefined},4),true);assert.equal(view.tag,'');
});
