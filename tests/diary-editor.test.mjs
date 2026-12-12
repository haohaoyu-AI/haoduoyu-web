import test from 'node:test';
import assert from 'node:assert/strict';
import {diaryEditorBody, editableVoice, wireDiaryEditor} from '../web/diary-editor.mjs';

const day = '2026-12-12', typed = '/diary-inputs/' + day, voice = '/recordings/test';
const fail = (code,message = '操作未完成',status = 409) => Object.assign(new Error(message),{code,status});

// 用和编辑框相同的事件处理器检查请求、回执和冲突后的输入，不读取真实日记。
function editor(field,record,answer,options={}) {
  const calls = [], saved = [], input = {value:record?.[field] ?? '',focus() {}}, error = {scrollIntoView() {}};
  const button = {}, latest = {}, keep = {}, use = {};
  const panel = {hidden:true,querySelector:key => ({'.dj-latest':latest,'[data-keep]':keep,'[data-use]':use})[key]};
  const nodes = {'.input':input,'.primary':button,'[role="alert"]':error,'.dj-conflict':panel};
  const root = {querySelector:key => nodes[key],isConnected:true};
  const path = field === 'transcript' ? voice + '/transcript' : typed;
  wireDiaryEditor({root,field,record,path,onSaved:value => saved.push(value),...options,request:async (url,opts) => {
    calls.push({url,...opts});
    return answer ? answer(url,opts) : {[field]:opts.body[field],version:opts.body.version + 1};
  }});
  async function submit(value) {
    input.value = value;
    input.oninput?.();
    await button.onclick?.();
  }
  return {root,calls,saved,input,error,button,panel,latest,keep,use,submit};
}

function browser(t) {
  const rows = new Map();
  for (const name of ['localStorage','sessionStorage']) {
    const before = Object.getOwnPropertyDescriptor(globalThis,name);
    const data = new Map();
    Object.defineProperty(globalThis,name,{configurable:true,value:{
      setItem:(k,v) => data.set(k,v),getItem:k => data.get(k) ?? null,removeItem:k => data.delete(k)
    }});
    t.after(() => before ? Object.defineProperty(globalThis,name,before) : delete globalThis[name]);
    rows.set(name,data);
  }
  return rows;
}

test('打字稿和转写关框后分别恢复，原版本过期先比较，确认保存后才清本机草稿',async t => {
  const storage = browser(t);
  const owner = '仿真窗口',record = {text:'原打字稿',transcript:'原话',version:2,status:'done'};
  for (const field of ['text','transcript']) {
    const ui = editor(field,record,null,{owner});
    ui.input.value = '未保存的' + field;
    ui.input.oninput();
    ui.root.isConnected = false;
    assert.equal(editor(field,record,null,{owner:'其他账号'}).input.value,record[field]);
  }
  for (const field of ['text','transcript']) {
    const ui = editor(field,{...record,[field]:'别处已保存',version:3},null,{owner});
    assert.equal(ui.input.value,'未保存的' + field);
    assert.equal(ui.panel.hidden,false);
    assert.equal(ui.latest.textContent,'别处已保存');
    assert.equal(ui.calls.length,0);
    ui.keep.onclick();
    await ui.button.onclick();
    assert.equal(ui.calls[0].body.version,3);
    assert.equal(ui.calls[0].body[field],'未保存的' + field);
  }
  for (const data of storage.values()) assert.equal(data.size,0);
});

test('保存途中关闭，迟到的成功不删新草稿，失败会提示，空稿也能恢复',async t => {
  const storage = browser(t);
  const notices = [],opts = {owner:'仿真慢网',onFailed:msg => notices.push(msg)};
  const record = {text:'草稿原文',version:2};
  let resolve;
  const ui = editor('text',record,() => new Promise(done => {resolve=done;}),opts);
  const pending = ui.submit('关闭前');
  ui.root.isConnected = false;
  const next = editor('text',record,null,opts);
  assert.equal(next.input.value,'关闭前');
  next.input.value = '关闭后又输入';
  next.input.oninput();
  resolve({text:'关闭前',version:3});
  await pending;
  for (const data of storage.values()) assert.equal(JSON.parse([...data.values()][0]).value,'关闭后又输入');
  const failed = editor('text',record,async () => { throw fail('NETWORK_UNAVAILABLE'); },opts);
  assert.equal(failed.input.value,'关闭后又输入');
  const rejected = failed.submit('');
  failed.root.isConnected = false;
  await rejected;
  assert.match(notices[0],/草稿/);
  const retry = editor('text',record,null,opts);
  assert.equal(retry.input.value,'');
  await retry.button.onclick();
  assert.equal(retry.calls[0].body.save_id,failed.calls[0].body.save_id);
  for (const data of storage.values()) assert.equal(data.size,0);
});

test('已有打字稿可清空，新空稿、未读取的稿件和空转写不发请求，标题仍可清空',async () => {
  for (const field of ['text','title']) {
    const ui = editor(field,{[field]:'仿真内容',version:4});
    await ui.submit(' \n ');
    assert.equal(ui.calls[0].method,'PUT');
    assert.equal(ui.calls[0].body[field],'');
    assert.equal(ui.calls[0].body.version,4);
    assert.equal(ui.saved[0],field === 'text' ? '已清空打字稿' : '已保存');
  }
  for (const [field,row] of [['text',null],['text',{text:'',version:0}],['text',{text:'',version:3}],
    ['transcript',{transcript:'虚构转写',version:1}]]) {
    const ui = editor(field,row);
    await ui.submit('  ');
    assert.equal(ui.calls.length,0);
    assert.ok(ui.error.textContent);
  }
});

test('被拒绝的文字保留在原框里，提示只说类型，改好后可保存，保留原换行和空格',async () => {
  for (const field of ['text','transcript']) {
    const ui = editor(field,{[field]:'',version:1},(_,opts) => {
      if (ui.calls.length === 1) throw fail('PRIVATE_TEXT','发现疑似密码、银行卡号。请删除仿真值',400);
      return {[field]:opts.body[field],version:2};
    });
    await ui.submit('没通过的仿真值');
    assert.match(ui.error.textContent,/密码、银行卡号/);
    assert.doesNotMatch(ui.error.textContent,/仿真值/);
    assert.equal(ui.input.value,'没通过的仿真值');
    assert.equal(ui.button.disabled,false);
    assert.deepEqual(ui.saved,[]);
    await ui.submit('  我换了密码。\n  ');
    assert.equal(ui.calls[1].body[field],'  我换了密码。\n  ');
    assert.notEqual(ui.calls[0].body.save_id,ui.calls[1].body.save_id);
    assert.deepEqual(ui.saved,['已保存']);
  }
});

test('版本冲突读取最新版，核对前不能覆盖，保留本次输入后用新版本和新编号提交',async () => {
  for (const field of ['text','transcript']) {
    const ui = editor(field,{[field]:'旧稿',version:1},(url,opts) => {
      if (!opts) return {[field]:'<b>网站版本</b>',version:3,status:'done',audio_store:'buffer'};
      if (opts.body.version === 1) throw fail('VERSION_CONFLICT');
      return {[field]:opts.body[field],version:4};
    });
    await ui.submit('本次输入');
    assert.equal(ui.calls[1].url,field === 'text' ? typed : voice);
    assert.equal(ui.calls[1].method,undefined);
    assert.equal(ui.latest.textContent,'<b>网站版本</b>');
    assert.equal(ui.input.value,'本次输入');
    assert.equal(ui.panel.hidden,false);
    await ui.button.onclick();
    assert.equal(ui.calls.length,2);
    ui.keep.onclick();
    assert.equal(ui.input.value,'本次输入');
    assert.equal(ui.calls.length,2);
    await ui.button.onclick();
    assert.equal(ui.calls[2].body.version,3);
    assert.notEqual(ui.calls[0].body.save_id,ui.calls[2].body.save_id);
    assert.deepEqual(ui.saved,['已保存']);
  }
});

test('可选择网站已清空的最新版，不自动发起写入，录音已经归档时不能改',async () => {
  const ui = editor('text',{text:'旧稿',version:1},(url,opts) => {
    if (opts) throw fail('VERSION_CONFLICT');
    return {text:'',version:2};
  });
  await ui.submit('这份要核对');
  assert.match(ui.latest.textContent,/已清空/);
  ui.use.onclick();
  assert.equal(ui.input.value,'');
  assert.equal(ui.calls.length,2);
  assert.ok(ui.panel.hidden);
  assert.deepEqual(ui.saved,[]);
  assert.ok(!editableVoice({transcript:'归档转写',status:'done',audio_store:'buffer',drive_state:'done'}));
});

test('上限、已过日期和新版读取失败都不会清掉输入，网络重试沿用原保存编号',async () => {
  for (const code of ['DIARY_LIMIT','DIARY_TOO_LARGE','DIARY_CLOSED','VERSION_CONFLICT']) {
    const ui = editor('text',{text:'旧稿',version:7},() => { throw fail(code); });
    await ui.submit('未保存的文字');
    assert.equal(ui.input.value,'未保存的文字');
    assert.equal(ui.panel.hidden,true);
    assert.equal(ui.calls.length,code === 'VERSION_CONFLICT' ? 2 : 1);
    assert.ok(ui.error.textContent);
    if (code === 'DIARY_LIMIT') assert.match(ui.error.textContent,/还能清空一次/);
    assert.deepEqual(ui.saved,[]);
  }
  const ui = editor('text',{text:'旧稿',version:1},() => {
    if (ui.calls.length === 1) throw fail('NETWORK_UNAVAILABLE','未收到响应',0);
    return {text:'',version:2};
  });
  await ui.submit('');
  await ui.button.onclick();
  assert.equal(ui.calls[0].body.save_id,ui.calls[1].body.save_id);
  assert.deepEqual(ui.saved,['已清空打字稿']);
});

test('仅打字框提供本人备份的本机找回说明，不向公开页面索取备份',() => {
  const html = diaryEditorBody('','text',day);
  assert.match(html,/找回旧稿/);
  assert.match(html,/2026-12-12/);
  assert.match(html,/drive-archive-operations.md#从备份取回打字稿/);
  assert.doesNotMatch(html,/type="file"|\/api\/v1\/backup/);
  assert.doesNotMatch(diaryEditorBody('','transcript',day),/找回旧稿/);
});
