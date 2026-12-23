import test from 'node:test';
import assert from 'node:assert/strict';
import {gone,page,plain} from './recording-page.mjs';
import {renderFeatureRows} from '../web/pages/ai-feature-rows.mjs';

// 真的打包代码，假的网站。site 一问一答，返回做到哪。
const seen=(state,done,more={})=>({id:'a',version:1,state,done,total:5,...more});
const failure=(status,code,message='不行')=>Object.assign(new Error(message),{status,code});
async function setup(answers) {
  const queue=[...answers],app=await page({site:async(path,options)=>{
    if(!queue.length)throw new Error('多问了一次：'+(options?.method||'GET')+' '+path);
    const [method,answer]=queue.shift();
    assert.equal(options?.method||'GET',method,path);assert.equal(options?.silent,true,'在后台做，顶上不出加载条');
    if(answer instanceof Error)throw answer;
    return answer;
  }});
  await app.settle(); // 录音库装好以后再换成记账的
  app.run(`state.me={id:'owner',csrfToken:'x',login:true,recordingScope:'s'};shared.finished=[];shared.shown=[];
    watchOrganizing(id=>{const row=organizing(id);shared.shown.push(row?(row.running?organizeWords(row):row.state):'')},(id,more)=>shared.finished.push([id,more.auto]))`);
  const asks=()=>plain(app.shared.asked.map(one=>[one.method,one.body??null]));
  const go=async(more='{version:1,total:5}',wait=0)=>{app.run(`shared.job=organizeRecording('a',${more})`);await app.settle();if(wait)await app.pass(wait,false);await app.settle();
    assert.equal(queue.length,0,'还有没用上的回答');};
  return {...app,asks,go,row:()=>plain(app.run("organizing('a')"))};
}

test('一步步做到完，进度写成「整理中 2/5」；只有头一次带着「主人点了」',async()=>{
  const app=await setup([['POST',seen('paused',1)],['POST',seen('paused',2)],['POST',seen('paused',3)],['POST',seen('paused',4)],['POST',seen('done',5,{version:2})]]);
  await app.go();
  assert.deepEqual(app.asks().map(([,body])=>body),[{version:1,retry:true},...Array(4).fill({version:1})]);
  assert.deepEqual(plain(app.shared.finished),[['a',false]]);assert.equal(app.row(),null);
  assert.deepEqual([...new Set(plain(app.shared.shown))],['整理中 1/5','整理中 2/5','整理中 3/5','整理中 4/5','整理中 5/5','']);
});

test('没等到回执只问不重发：做了一步的接着做，整份做完的不从头来，没做成的等主人点',async()=>{
  let app=await setup([['POST',seen('paused',1)],['POST',gone()],['GET',seen('busy',1)],['GET',seen('paused',2)],['POST',seen('stopped',2,{error:'额度用完'})]]);
  await app.go(undefined,5000);
  assert.equal(app.row().error,'额度用完');assert.equal(app.row().running,false);assert.equal(app.shared.finished.length,0);
  app=await setup([['POST',seen('paused',4)],['POST',failure(502,'INTERNAL_ERROR')],['GET',seen('done',5,{version:2})]]);
  await app.go();assert.equal(app.shared.finished.length,1);
  app=await setup([['POST',gone()],['GET',seen('stopped',1,{error:'上次没等到结果'})]]);
  await app.go();assert.equal(app.row().error,'上次没等到结果');
  // 重新整理时头一步没送到：网站说的「整理好了」是上一次的，这次照样做。
  app=await setup([['POST',gone()],['GET',seen('done',5)],['POST',seen('paused',1)],['POST',seen('stopped',1,{error:'停'})]]);
  await app.go();assert.equal(app.shared.finished.length,0);assert.equal(app.row().done,1);
});

test('断网停下，说清楚做好的都在；一直没进展不会没完没了地发',async()=>{
  let app=await setup([['POST',gone()],...Array(5).fill(['GET',gone()])]);
  await app.go(undefined,20000);
  assert.equal(app.row().state,'stopped');assert.match(app.row().error,/没连上网站/);
  app=await setup(Array(6).fill(['POST',seen('paused',0)]));
  await app.go();assert.match(app.row().error,/没有进展/);
});

test('做到一半改了名字：读到新版本接着做；换了登录就不再发',async()=>{
  let app=await setup([['POST',failure(409,'VERSION_CONFLICT')],['GET',seen('stopped',1,{version:3})],['POST',seen('paused',2,{version:3})],['POST',seen('done',5,{version:4})]]);
  await app.go();
  assert.deepEqual(app.asks().filter(([method])=>method==='POST').map(([,body])=>body),[{version:1,retry:true},{version:3,retry:true},{version:3}]);
  let answer;
  app=await setup([['POST',new Promise(resolve=>{answer=resolve;})]]);
  await app.go();
  app.run('runtime.sessionEpoch++');answer(seen('paused',1));await app.settle();
  assert.equal(app.asks().length,1);assert.equal(app.row(),null);
});

test('自动整理挨个做，不带「主人点了」；开关关了、今天次数不多了就悄悄停，一分钟内不重复问',async()=>{
  const app=await setup([['GET',{on:true,items:[{id:'a',version:1},{id:'b',version:2},{id:'c',version:1}]}],['POST',seen('done',1,{total:1,version:2})],
    ['POST',failure(409,'AUTO_ORGANIZE_REST')]]);
  app.run('autoOrganize();autoOrganize()');await app.settle();
  assert.deepEqual(app.asks(),[['GET',null],['POST',{version:1,auto:true}],['POST',{version:2,auto:true}]]);
  assert.deepEqual(plain(app.shared.finished),[['a',true]]);assert.equal(plain(app.run("organizing('b')")),null);
  await app.run('autoOrganize()');assert.equal(app.asks().length,3);
  assert.deepEqual(plain(app.shared.toasts),[]);
});

test('详情里那一格：没有就一个按钮，长的先说大约几次，要换掉旧的先说',async()=>{
  const app=await page();
  const html=(more='',organize="{state:'none',done:0,total:5,version:1}")=>app.run(`organizeHtml({id:'a',mode:'long',status:'done',version:1,organize:${organize}${more}})`);
  assert.match(html(),/data-rl-action="organize" data-id="a">AI 整理</);
  assert.match(html(',organized:{}'),/>重新整理</);
  assert.equal(html('',null),'','旧网站没给就不出现');assert.equal(html(",deleted_at:1"),'');
  app.run("ui.organizeAsk='a'");
  assert.match(html(),/大约要请求 AI 5 次[\s\S]*>开始整理<[\s\S]*>先不</);assert.match(html(',organized:{}'),/会换掉现在这份/);
  app.run("ui.organizeAsk=''");
  assert.match(html('',"{state:'paused',done:2,total:5}"),/已经做好 2\/5，还要请求 AI 约 3 次[\s\S]*>继续整理</);
  assert.match(html('',"{state:'stopped',done:0,total:1,error:'<b>坏'}"),/&lt;b&gt;坏[\s\S]*>再试一次</);
  assert.equal(app.run("tagHtml(tagsFor({id:'a',mode:'long',status:'done',status_label:'已转成文字'}))").includes('整理中'),false);
});

test('API 管理：开关在「录音整理」那一行，默认没勾，别的行没有',()=>{
  const feature=(id,more={})=>({id,name:id,capability:'text',live:true,fixed:false,custom:false,effort_supported:true,effort:'',providers:[],choices:[],now:null,...more});
  const html=(on,busy='')=>renderFeatureRows({view:{providers:[],info:[],features:[feature('todo',{off:false}),feature('recording',{auto_organize:on})]},models:{},busy},
    {drafts:{},messages:{},dirty:()=>false});
  assert.equal(html(false).match(/data-ai-switch/g).length,1);
  assert.match(html(false),/data-f="switch:auto_organize">长录音录完自动整理/);
  assert.match(html(true),/auto_organize" checked>[\s\S]*按 API 价扣钱[\s\S]*先确认/);
  assert.match(html(false,'switch::auto_organize'),/checked disabled/);
});

test('整理好了：往下看原文、在放原声、或是自动整理的，不把人拉走，只留「看整理」；还看得见进度的直接翻过去',async()=>{
  const done=async(tab,{auto=false,playing=false,bottom=300}={})=>{
    const app=await page({site:async()=>({id:'a',version:2,organized:{one_line:'新的'},organize:{state:'done',done:1,total:1}})});
    app.run(`shared.painted=0;paintPane=()=>{shared.painted++};paintOrganizing=()=>{};libraryRoot=()=>({hidden:false,querySelector:()=>({getBoundingClientRect:()=>({bottom:${bottom}})})});audioNode=()=>({paused:${!playing}});
      Object.assign(ui,{detail:{id:'a',version:1},tab:'${tab}',organizeFresh:''})`);
    await app.run(`organizedDone('a',{auto:${auto}})`);
    return plain(app.run('({tab:ui.tab,fresh:ui.organizeFresh,painted:shared.painted,version:ui.detail.version})'));
  };
  assert.deepEqual(await done('text',{bottom:-40}),{tab:'text',fresh:'a',painted:0,version:2});
  assert.deepEqual(await done('text'),{tab:'ai',fresh:'',painted:1,version:2});
  assert.deepEqual(await done('ai'),{tab:'ai',fresh:'',painted:1,version:2});
  assert.deepEqual(await done('ai',{playing:true}),{tab:'ai',fresh:'a',painted:0,version:2});
  assert.deepEqual(await done('ai',{auto:true}),{tab:'ai',fresh:'a',painted:0,version:2});
});
