// 合成回执，控制确认补充和每次取榜的完成顺序，不访问数据库或登录接口。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountWriters,writerRefresh,writerView} from '../web/pages/review-writers.mjs';

const a='V字',b='Z极客';
function root() {
  let form,dialog;
  return {
    dataset:{},isConnected:true,querySelectorAll:()=>[],
    querySelector(selector) {return selector==='[data-writer-form]'?form:dialog;},
    set innerHTML(html) {
      this.html=html;
      if(form)form.isConnected=false;
      const output={},button={};
      form={isConnected:true,values:{pgc_id:'42',writer:'新主笔',account:b},querySelector:s=>s==='output'?output:button};
      dialog={showModal(){this.open=true;}};
    },
    submit(){return form.onsubmit({preventDefault(){}});},
    edit(writer){
      form.values.writer=writer;
      this.oninput({target:{closest:()=>form}});
    },
    retry(){return this.onclick({target:{closest:()=>({type:'button',dataset:{writerRetry:''}})}});},
    get detail(){return dialog.innerHTML;}
  };
}
function fixture(t) {
  const original=globalThis.FormData;
  globalThis.FormData=class {constructor(form){return Object.entries(form.values);}};
  t.after(()=>{globalThis.FormData=original;});
  const state={},view=writerView(state,a),save=Promise.withResolvers(),reads=[],posts=[],queue=[],previews=[];
  view.sections.add('proof');
  const reply=(account,writer)=>({account,rows:[{account,writer,delivery:view.filters.end,time:'',original:'合成稿'}]});
  const request=async (path,options)=>{
    if(options){
      assert.equal(path,'/review/writers');
      assert.equal(options.body.record.account,a);
      posts.push(options.body.apply);
      if(options.body.apply)await save.promise;
      else if(previews.length)return previews.shift().promise;
      return {applied:options.body.apply,changed:true,conflicts:[],missing:[]};
    }
    const account=new URL(path,'http://localhost').searchParams.get('account');
    reads.push(account);
    return queue.length?queue.shift()():reply(account,account===b?'另号主笔':'待核实');
  };
  const mount=(node,account=a)=>mountWriters(node,request,state,account);
  const start=async node=>{await mount(node);await node.submit();assert.deepEqual(posts,[false]);};
  return {state,view,save,reads,posts,queue,previews,mount,start,fresh:()=>reply(a,'新主笔')};
}

test('补充已保存但取榜失败，旧榜和明细均提示，反复重试只发 GET，恢复后明细同步',async t=>{
  const {view,save,reads,posts,queue,start,fresh}=fixture(t),node=root();
  view.filters.sort='有效';
  await start(node);
  const pending=node.submit();
  view.detail={scope:'all',key:'全部稿件'};
  queue.push(()=>{throw Error('503');},()=>({account:b,rows:[]}),fresh);
  save.resolve();await pending;
  for(let i=0;i<2;i++){
    for(const html of [node.html,node.detail]){
      assert.match(html,/role="alert"/);
      assert.match(html,/V字.*已保存.*未刷新.*无需重复提交/);
      assert.match(html,/data-writer-retry/);
      assert.match(html,/待核实/);
    }
    assert.doesNotMatch(node.html,/确认补充|正在刷新|提交失败/);
    assert.equal(view.proof,null);
    await node.retry();
  }
  assert.match(node.html,/榜单已更新/);
  assert.doesNotMatch(node.html,/role="alert"|正在刷新|重试读取/);
  assert.match(node.detail,/新主笔/);
  assert.equal(view.filters.sort,'有效');
  assert.deepEqual(posts,[false,true]);
  assert.deepEqual(reads,[a,a,a,a]);
});

test('确认时切走又返回，重读当前节点，迟到的旧读取不能盖掉新榜和后来输入的内容',async t=>{
  const {state,save,reads,posts,queue,start,mount,fresh,view}=fixture(t),node=root(),back=root();
  await start(node);
  const pending=node.submit();
  node.isConnected=false;
  await mount(root(),b);
  writerRefresh(state);
  const slow=Promise.withResolvers();
  queue.push(()=>slow.promise,fresh);
  const prior=mount(back);
  back.edit('后来输入的主笔');
  save.resolve();await pending;
  const now=back.html;
  assert.match(now,/新主笔/);
  assert.match(now,/榜单已更新/);
  assert.match(now,/value="后来输入的主笔"/);
  assert.equal(view.form.writer,'后来输入的主笔');
  slow.reject(Error('旧的读取失效'));await prior;
  assert.equal(back.html,now);
  assert.deepEqual(posts,[false,true]);
  assert.deepEqual(reads,[a,b,a,a]);
});

test('提交后停在另一号，原账号的保存回执不动当前草稿，回原号才读新榜',async t=>{
  const {state,save,reads,posts,queue,start,mount,fresh}=fixture(t),node=root(),other=root();
  await start(node);const pending=node.submit();
  writerView(state,b).sections.add('proof');
  await mount(other,b);other.edit('另一份草稿');
  const before=other.html;
  save.resolve();await pending;
  assert.equal(other.html,before);
  assert.equal(state.account,b);
  assert.equal(state.views.get(b).form.writer,'另一份草稿');
  assert.deepEqual(reads,[a,b]);
  queue.push(fresh);
  const back=root();await mount(back);
  assert.match(back.html,/新主笔/);
  assert.match(back.html,/榜单已更新/);
  assert.deepEqual(reads,[a,b,a]);
  assert.deepEqual(posts,[false,true]);
});

test('保存后读取中再挂载，复用同一次请求，保留编辑且不重发确认',async t=>{
  const {save,reads,posts,queue,start,mount,fresh,view}=fixture(t),node=root();
  await start(node);const pending=node.submit();
  node.edit('新输入');
  const slow=Promise.withResolvers(),reading=Promise.withResolvers();
  queue.push(()=>{reading.resolve();return slow.promise;});
  save.resolve();await reading.promise;
  const back=root(),again=mount(back);
  assert.match(back.html,/正在刷新榜单/);
  back.edit('刷新中输入');
  slow.resolve(fresh());await Promise.all([pending,again]);
  assert.match(back.html,/新主笔/);
  assert.doesNotMatch(back.html,/正在刷新榜单|确认补充/);
  assert.equal(view.form.writer,'刷新中输入');
  assert.deepEqual(posts,[false,true]);
  assert.deepEqual(reads,[a,a]);
});

test('提交期间同一节点重画不重复确认，写入前发出的读取晚到也不覆盖新榜',async t=>{
  const {state,save,reads,posts,queue,start,mount,fresh}=fixture(t),node=root();
  await start(node);
  const pending=node.submit(),old=Promise.withResolvers();
  writerRefresh(state);queue.push(()=>old.promise,fresh);
  const previous=mount(node);
  await node.submit();
  save.resolve();await pending;
  assert.match(node.html,/榜单已更新/);
  const html=node.html;
  old.resolve({account:a,rows:[]});await previous;
  assert.equal(node.html,html);
  assert.deepEqual(posts,[false,true]);
  assert.deepEqual(reads,[a,a,a]);
});

test('没有补充操作时缓存重读失败也有账号和重试，不能误报保存成功',async t=>{
  const {state,queue,mount,posts,reads}=fixture(t),node=root();
  await mount(node);
  writerRefresh(state);queue.push(()=>({account:a}));
  await mount(node);
  assert.match(node.html,/role="alert".*V字.*未刷新/);
  assert.doesNotMatch(node.html,/已保存/);
  await node.retry();
  assert.doesNotMatch(node.html,/role="alert"|已保存/);
  assert.deepEqual(posts,[]);
  assert.deepEqual(reads,[a,a,a]);
});

test('先核对期间重画到新节点，缺少对应稿件的提示和确认按钮跟着当前草稿',async t=>{
  const {mount,previews,posts,reads,view}=fixture(t),node=root(),next=root();
  const pre=Promise.withResolvers();
  previews.push(pre);
  await mount(node);node.edit('合成主笔');
  const pending=node.submit();
  node.isConnected=false;
  await mount(next);
  pre.resolve({applied:false,changed:true,conflicts:[],missing:['review_article']});
  await pending;
  assert.match(next.html,/V字 还没有对应稿件，请核实编号/);
  assert.match(next.html,/确认补充/);
  assert.ok(view.proof.ready);
  assert.deepEqual(posts,[false]);
  assert.deepEqual(reads,[a]);
});

test('先核对时改值再核对，旧回包不能替换新草稿的提示和确认内容',async t=>{
  const {mount,previews,posts,view}=fixture(t),node=root();
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  previews.push(first,second);
  await mount(node);
  const pending=node.submit();
  node.edit('改过的主笔');
  const latest=node.submit();
  second.resolve({applied:false,changed:true,conflicts:[],missing:[]});await latest;
  first.resolve({applied:false,changed:true,conflicts:[],missing:['review_article']});await pending;
  assert.match(view.proof.status,/核对通过/);
  assert.equal(JSON.parse(view.proof.ready).writer,'改过的主笔');
  assert.deepEqual(posts,[false,false]);
});

test('先核对时切走再回来，旧回包不能恢复已清空的表单',async t=>{
  const {mount,previews,posts,view}=fixture(t),node=root(),back=root();
  const pre=Promise.withResolvers();previews.push(pre);
  await mount(node);const pending=node.submit();
  await mount(root(),b);await mount(back);
  pre.resolve({applied:false,changed:true,conflicts:[],missing:[]});await pending;
  assert.equal(view.proof,null);
  assert.equal(view.form,null);
  assert.doesNotMatch(back.html,/确认补充|核对通过/);
  assert.deepEqual(posts,[false]);
});
