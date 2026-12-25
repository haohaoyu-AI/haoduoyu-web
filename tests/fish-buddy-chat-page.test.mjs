// 鱼搭子聊天页面的纯计算：状态怎么说、能不能发、两位各归各的、发一句的过程。全部合成数据，不连网。
import assert from 'node:assert/strict';
import test from 'node:test';
import {BUDDY_CHAT_STALE_MS, BUDDY_CHAT_WHO, buddyChatApply, buddyChatGate, buddyChatIsOpen, buddyChatMerge, buddyChatScope, buddyChatSend, buddyChatSettled,
  buddyChatStatus, buddyChatTag, buddyChatTimeMark, buddyChatUnread} from '../web/fish-buddy-chat.mjs';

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
  assert.match(buddyChatScope('erha', 'all'), /连着二哈本人的专用对话：可以聊天、直接交办、补充和追问.*等你到 Orca 里单独确认/);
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
