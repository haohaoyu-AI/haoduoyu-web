// Full signed-in workbench, isolated Worker/D1 and synthetic examples only.
// Requests to chat and model services are replaced locally. Never contact a live origin.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {USERNAME,PASSWORD} from './harness.mjs';
import {shift} from '../src/lib/time.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT||'playwright');
const dir=process.env.SHOTS;
const origins=[],writes=[];
const startServer=()=>spawn(process.execPath,['tests/heart-dialogue-browser-server.mjs'],{cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit']});
let browser,child;
const book='读完《论语》，最喜欢那句“温故而知新”。';
const text=book+'今天很开心。明天买花、寄书。可以写一篇关于植物的文章。还有一个想法：给书桌做盏阅读灯。';
const taskSelector='[data-nw-progress]';
const mockChat=who=>({epoch:0,messages:[{id:who+'0',role:'buddy',state:'done',kind:'say',text:'今天读到哪儿了？',at:new Date().toISOString()}]});
async function run({origin,today},width,height,skin){
  const mobile=width<768,errors=[],network=[],owner=await browser.newContext({serviceWorkers:'block',isMobile:mobile,hasTouch:mobile,
    viewport:{width,height},locale:'zh-CN',timezoneId:'Asia/Shanghai'});
  await owner.addInitScript(name=>localStorage.setItem('haoduoyu.skin',name),skin);
  await owner.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname,method=req.method();
    if(url.origin!==origin){origins.push(path);return route.abort();}
    if(!['GET','HEAD'].includes(method))writes.push(path);
    const ok=data=>route.fulfill({json:{data},headers:{'Cache-Control':'no-store'}});
    if(path==='/api/v1/buddy')return ok({chat:true,now:new Date().toISOString(),tasks:[],signal:{
      at:new Date().toISOString(),desk:'ok',aya:{on:true,busy:false},erha:{on:true,busy:false}}});
    if(path==='/api/v1/auth/buddy-chat-devices')return ok({state:'allowed',grant:'synthetic',devices:[{current:true}]});
    if(path==='/api/v1/buddy/chat'&&method==='GET')return ok({device:'allowed',grant:'synthetic',
      chats:{aya:mockChat('aya'),erha:mockChat('erha')},desk:{on:{aya:'all',erha:'all'},slots:{aya:[0],erha:[0,1]}},can:{aya:'',erha:''}});
    if(path==='/api/v1/buddy/chat/reader'&&method==='GET')return ok({device:'allowed',grant:'synthetic',chats:{reader:mockChat('reader')}});
    if(path==='/api/v1/speech/realtime'&&method==='GET')return ok({enabled:false,configured:false});
    if(path.startsWith('/api/v1/buddy/')){errors.push('unexpected '+path);return route.abort();}
    if(path==='/api/v1/note-suggest')return ok({needs_model:false,enabled:false,off:true});
    return route.continue();
  });
  const page=await owner.newPage(),el=s=>page.locator(s).first(),open='[data-nw-doc]';
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',res=>{if(res.status()>=400)network.push([new URL(res.url()).pathname,res.status()]);});
  const shot=async title=>{
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'页面横向溢出 '+title);
    const over=await page.locator('.nw-sheet').evaluateAll(nodes=>nodes.filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.className));
    assert.deepEqual(over,[],'面板横向溢出 '+title);
    if(dir)await page.screenshot({path:dir+'/'+title+'-'+width+'.png',animations:'disabled'});
  };
  async function api(path,method='GET',data,extra={}){
    const res=await owner.request.fetch(origin+'/api/v1/'+path,{method,headers:{Origin:origin,'X-Public-Business':'1','X-Note-Labels-Version':'3',...extra},data});
    assert.ok(res.ok(),path+' '+res.status());
    return (await res.json()).data;
  }
  const seed=async(body,id=randomUUID(),version=0,labels=['生活'])=>{
    await api('note-entries/'+id,'PUT',{date:today,category:'life',version,text:body,save_id:randomUUID(),labels});
    return id;
  };
  const go=async name=>{await page.goto(origin+'/?page='+name);await el('.shell[data-user]').waitFor();};
  async function close(){
    await el('#overlay .modal-head button').click();
    if(await el('.modal-leave').isVisible())await el('.modal-leave [data-action=close-modal]').click();
    await el('#overlay .modal').waitFor({state:'detached'});
  }
  try{
    await page.goto(origin+'/?page=todos');
    await el('#username').fill(USERNAME);await el('#password').fill(PASSWORD);
    await el('#login-form button[type=submit]').click();
    await el('.shell[data-user]').waitFor();
    const id=await seed(text),sel='[data-note-actions-for="'+id+'"]';
    const other=await seed('想法：给小书桌做一盏小灯。其他想法等明年再说。');
    await seed('今天沿着湖边散步。树叶轻轻晃动，老朋友发来几张旅行照片。');
    await go('notes');
    const noteMenu=async key=>el('[data-note-entry="'+key+'"] [data-note-more]').click();
    const apply=async()=>{
      await el('[data-nw-apply]').click();
      await el(open).waitFor({state:'detached'});
    };
    const convert=async(key=id)=>{
      await noteMenu(key);await el('[data-note-todo]').click();
      await el('[data-nw-day]').waitFor();
      assert.equal(await page.locator('[data-nw-form] input, [data-nw-form] select, [data-nw-form] textarea').count(),2);
    };
    const excerpt=async(word,kind='writing',key=id)=>{
      await noteMenu(key);await el('[data-nw-mode=excerpt]').click();
      await el('[data-nw-excerpt]').evaluate((box,word)=>{
        const start=box.value.indexOf(word);
        if(start<0)throw Error('没有找到要摘录的原话');
        box.setSelectionRange(start,start+word.length);
      },word);
      await el('[data-nw-kind]').selectOption(kind);
    };
    await el('[data-note-entry="'+id+'"]').waitFor();
    assert.equal(await page.locator('[data-history-mode], [data-nw-label], [data-nw-check]').count(),0);
    await shot('note-select');
    assert.equal((await api('ideas/organize?note='+id)).references.length,0);
    await convert();
    assert.equal(await el('[data-nw-text]').inputValue(),'买花');
    assert.equal(await el('[data-nw-day]').inputValue(),shift(today,1));
    await el('[data-nw-text]').fill('花市挑一束花');
    await el('[data-nw-day]').fill(today);
    await shot('note-save');
    await apply();
    await convert();
    assert.equal(await el('[data-nw-text]').inputValue(),'寄书');
    await el('[data-nw-day]').fill('');
    await apply();
    for(const [part,kind] of [[book,'book'],['今天很开心。','diary'],['可以写一篇关于植物的文章。','writing'],['还有一个想法：给书桌做盏阅读灯。','idea']]){
      await excerpt(part,kind);
      await apply();
    }
    const actual=await api('ideas/organize?note='+id);
    assert.equal(actual.note.text,text);
    assert.equal(actual.references.length,4);
    assert.deepEqual(actual.tasks.map(t=>[t.text,t.date]),[['花市挑一束花',today],['寄书',null]]);
    await el(sel+' '+taskSelector).click();
    await el(sel+' .nw-task').click();
    await el(sel+' .nw-task[aria-checked=true]').waitFor();
    assert.equal((await api('todos?date='+today)).items.find(t=>t.id===actual.tasks[0].id).completed,true);
    await shot('note-progress');
    await el(sel+' .nw-task[aria-checked=true]').click();
    await page.waitForFunction(s=>document.querySelector(s+' [data-nw-progress]')?.textContent.includes('0/2'),sel);
    await el(sel+' '+taskSelector).click();
    // Simulate a separate device writing between the compact and expanded reads.
    const external=async completed=>{
      const row=(await api('ideas/organize?tasks='+id)).tasks.find(t=>t.id===actual.tasks[0].id);
      await api('todos/'+row.id,'PATCH',{completed,version:row.version});
      await el(sel+' '+taskSelector).click();
      await el(sel+' [data-nw-toggle="'+row.id+'"][aria-checked='+completed+']').waitFor();
      await page.waitForFunction(([s,label])=>document.querySelector(s+' [data-nw-progress]')?.textContent.includes(label),
        [sel,completed?'1/2':'0/2']);
      await el(sel+' '+taskSelector).click();
    };
    // Closing a slow list must not let the next click reuse its pre-edit snapshot.
    const progressUrl=origin+'/api/v1/ideas/organize?tasks='+id;
    const delayed=Promise.withResolvers();
    const cancel=AbortSignal.timeout(10000);
    cancel.addEventListener('abort',()=>delayed.reject(new Error('首份进度没有发出')),{once:true});
    await page.route(url=>url.href===progressUrl,route=>delayed.resolve(route),{times:1});
    await el(sel+' '+taskSelector).click();
    const held=await delayed.promise;
    const oldProgress=await held.fetch();
    assert.equal(oldProgress.status(),200);
    assert.equal((await oldProgress.json()).data.tasks[0].completed,false);
    await el(sel+' '+taskSelector).click();
    try{
      await external(true);
    }finally{
      // Chromium may already have cancelled this read at the transport layer.
      await held.fulfill({response:oldProgress}).catch(()=>{});
    }
    await external(false);
    await go('todos');
    await el('[data-note-origin-for="'+actual.tasks[0].id+'"] button').click();
    await el('.nw-original mark').waitFor();
    assert.match(await el('.nw-original mark').textContent(),/买花/);
    await shot('todo-origin');
    const changed=actual.tasks[0].id,habit=actual.tasks[1];
    assert.equal(await page.locator('.nw-sheet [data-nw-form], .nw-sheet [data-nw-toggle]').count(),0);
    await close();
    await el('#todo-check-'+changed).check({force:true});
    await page.waitForFunction(id=>document.getElementById('todo-check-'+id)?.checked,changed);
    await go('notes');
    await el(sel+' '+taskSelector).click();
    await el(sel+' [data-nw-toggle="'+changed+'"][aria-checked=true]').click();
    await el(sel+' [data-nw-toggle="'+changed+'"][aria-checked=false]').waitFor();
    await go('todos');
    await page.waitForFunction(id=>document.getElementById('todo-check-'+id)?.checked===false,changed);
    assert.equal((await api('todos?date='+today)).items.find(t=>t.id===changed).completed,false);
    const headers={'X-Todo-Owner':(await api('auth/me')).recordingScope};
    const goal={id:habit.id,date:today,period:'week',text:habit.text,unit:'days',target:3,item_version:habit.version};
    await api('todos/plan/goal','POST',{...goal,token:randomUUID(),active:true,version:0},headers);
    await go('notes');
    await page.waitForFunction(s=>document.querySelector(s+' [data-nw-progress]')?.textContent.includes('习惯 1'),sel);
    await el(sel+' '+taskSelector).click();
    await el('[data-nw-habit="'+habit.id+'"]').click();
    await el('#tp-list-future-habits [data-habit="'+habit.id+'"] [data-tp=log]').waitFor();
    assert.equal((await api('ideas/organize?tasks='+id)).tasks.find(t=>t.id===habit.id).completed,false);
    await page.waitForFunction(()=>document.activeElement?.dataset.tp==='log');
    assert.doesNotMatch(await el('body').innerText(),/习惯已有变化/);
    await shot('habit-return');
    await api('todos/plan/goal','POST',{...goal,token:randomUUID(),active:false,version:1},headers);
    await go('notes');
    await excerpt('想法：给小书桌做一盏小灯。','idea',other);
    await el('[data-nw-ideas]').click();
    await el('[data-nw-target] option[value="'+id+'"]').waitFor({state:'attached'});
    await el('[data-nw-target]').selectOption(id);
    await el('[data-nw-apply]').click();
    await el(open).waitFor({state:'detached'});
    await go('ideas');
    const idea='[data-idea="'+id+'"]';
    assert.equal(await page.locator('[data-nw-shelf]').count(),0);
    await el(idea+' button[data-nw-point][data-nw-source="'+id+'"]:visible').click();
    await el('.nw-original mark').waitFor();
    assert.match(await el('.nw-original mark').textContent(),/阅读灯/);
    await shot('idea-origin');await close();
    await el(idea+' .nw-related summary').click();
    assert.match(await el('.nw-related').textContent(),/一盏小灯/);
    await shot('idea-refs');
    await el('.nw-related button').click();await el('.nw-original mark').waitFor();await close();
    for(const task of actual.tasks){
      const t=(await api('ideas/organize?note='+id)).tasks.find(x=>x.id===task.id);
      await api((t.date?'todos/':'unscheduled-todos/')+t.id,'PATCH',{version:t.version,completed:true});
    }
    await page.reload();
    await el('[data-idea="'+id+'"][data-status=step]').waitFor();
    await shot('idea-step');
    await el(idea+' [data-action=idea-more]').click();
    assert.equal(await page.locator('button[data-to=parked][data-id="'+id+'"]').count(),1);
    await el('button[data-to=parked][data-id="'+id+'"]').click();
    await el('[data-idea="'+id+'"]').waitFor({state:'detached'});
    await el('[data-action="ideas-filter"][data-filter=parked]').click();
    await el('[data-idea="'+id+'"] button[data-to=active]').click();
    await el('[data-idea="'+id+'"][data-status=todo]').waitFor();
    // A new round of completion must offer a suggested step based on this
    // idea, without attaching an unrelated sentence or creating it on click.
    const firstTodo=(await api('ideas/organize?note='+id)).tasks.find(t=>t.id===changed);
    await api('todos/'+changed,'PATCH',{version:firstTodo.version,completed:false});
    await api('todos/'+changed,'PATCH',{version:firstTodo.version+1,completed:true});
    await page.reload();
    await el('[data-idea="'+id+'"][data-status=step] button[data-to=active]').click();
    await el('[data-nw-text]').waitFor();
    const proposed=await el('[data-nw-text]').inputValue();
    assert.match(proposed,/阅读灯/);
    assert.doesNotMatch(proposed,/温故而知新|寄书|植物/);
    assert.equal((await api('ideas/organize?note='+id)).tasks.length,2);
    await close();
    assert.equal((await api('ideas/organize?note='+id)).note.text,text);
    await go('notes');await noteMenu(id);
    await el('[data-nw-shelf=writing]').click();
    await el('.nw-list button').waitFor();
    assert.match(await el('.nw-list').textContent(),/植物/);
    await el('[data-nw-shelf="diary"]').click();
    await el('.nw-list button').waitFor();
    assert.match(await el('.nw-list').textContent(),/今天很开心/);
    await el('[data-nw-shelf="book"]').click();await el('.nw-list button').click();
    await el('.nw-original mark').waitFor();
    assert.equal(await el('.nw-original mark').textContent(),book);
    await shot('materials-original');await close();
    await go('diary');await el('#diary [data-nw-shelf=diary]').click();await el('.nw-list button').waitFor();await close();
    await go('review');
    assert.equal(await page.locator('.nw-writing').count(),0);
    await go('notes');
    // 电脑上平时另开标签页，见 browser-own-tab.mjs。这里走被浏览器拦下、在这一页里打开的那条路。
    if(!mobile)await page.evaluate(()=>{window.open=()=>null;});
    await el('button[data-action=open-reading]:visible').click();
    await el('#return-home').waitFor();
    assert.equal(await page.getByRole('button',{name:'读书心得',exact:true}).count(),0);
    // 上文已验证原来的读书摘录仍能从素材页查到。切换工作台后保留书房，主动返回再释放。
    await el('#return-home').click();
    await el('dialog.reading-room:not([open])').waitFor({state:'attached'});
    await el('button[data-action=open-reading]:visible').click();
    await el('#return-home').waitFor();
    await page.evaluate(()=>window.__haoduoyuBack());
    await el('dialog.reading-room').waitFor({state:'detached'});
    // Two identical titles on consecutive days and a repeating item must
    // preserve both dates, count completion today, and create the next period.
    const separate=await seed('今天寄书。明天寄书。每月浇花。');
    const pair='[data-note-actions-for="'+separate+'"]';
    await go('notes');
    await convert(separate);
    assert.equal(await el('[data-nw-day]').inputValue(),today);
    await apply();
    await convert(separate);
    assert.equal(await el('[data-nw-day]').inputValue(),shift(today,1));
    await apply();
    const choices=(await api('ideas/organize?note='+separate)).tasks;
    assert.deepEqual(choices.map(t=>[t.text,t.date]),[['寄书',today],['寄书',shift(today,1)]]);
    const recurring=await api('ideas/organize','POST',{id:separate,request_id:randomUUID(),version:1,choices:[
      {kind:'todo',start:10,end:15,date:null,text:'浇花',period:today.slice(0,7),recurrence:'month'}]});
    await go('notes');
    await el(pair+' '+taskSelector).click();
    const recurringId=recurring.tasks[0];
    await el(pair+' [data-nw-toggle="'+recurringId+'"]').click();
    await el(pair+' [data-nw-toggle="'+recurringId+'"][aria-checked=true]').waitFor();
    assert.equal((await api('todos?date='+today)).items.find(t=>t.id===recurringId).completed,true);
    assert.equal((await api('unscheduled-todos')).items.filter(t=>t.text==='浇花'&&t.period!==today.slice(0,7)).length,1);
    const reminder='交照片',sourceId=await seed(reminder),tomorrow=shift(today,1),due=shift(today,3);
    const saved=await api('ideas/organize','POST',{id:sourceId,request_id:randomUUID(),version:1,choices:[
      {kind:'todo',start:0,end:reminder.length,text:reminder,date:null,due_date:due}]});
    const scheduled=saved.tasks[0],menu='[data-action=todo-menu][data-id="'+scheduled+'"]';
    await api('unscheduled-todos/'+scheduled+'/move','POST',{date:today,version:1});
    await go('todos');
    const shiftTask=async()=>{
      await el(menu).waitFor();
      assert.equal(await page.locator('[data-tp=star][data-id="'+scheduled+'"]').count(),0);
      await el(menu).click();
      await el('[data-todo-move="'+tomorrow+'"]').click();
      await el('.toast.has-action:has-text("已改到")').waitFor();
      await el('.tp-due-row [data-tp="open-day"][data-id="'+scheduled+'"]').waitFor();
      const current=(await api('todos/plan','GET',undefined,headers)).items.find(t=>t.id===scheduled);
      assert.equal(current.date,tomorrow);
      assert.equal(current.due_date,due);
      assert.equal((await api('ideas/organize?note='+sourceId)).tasks[0].id,scheduled);
    };
    await shiftTask();
    await el('.toast.has-action:has-text("已改到") button').click();
    await el(menu).waitFor();
    await el('.tp-due-row [data-tp="open-day"][data-id="'+scheduled+'"]').waitFor({state:'detached'});
    await el('.toast.has-action:has-text("已改到")').last().waitFor({state:'detached',timeout:13000});
    let retrace=0;
    page.on('request',req=>{if(req.method()==='POST'&&req.url().endsWith('/todos/plan/schedule'))retrace++;});
    let dropped=false;
    await page.route('**/api/v1/todos/plan/schedule',async route=>{
      const response=await route.fetch();
      dropped=response.status()===200;
      await route.abort('connectionreset');
    },{times:1});
    await shiftTask();
    assert.ok(dropped);
    assert.equal(retrace,1,'recover a lost receipt with one read, without a duplicate move');
    await go('notes');
    await excerpt(book,'book');
    await el('[data-nw-preview]').click();
    assert.equal(await el('.nw-say').textContent(),book);
    await shot('excerpt-preview');
    await el('[data-nw-share=erha]').click();
    await page.waitForFunction(v=>document.querySelector('#buddy-chat[data-who=erha] .buddy-chat-text')?.value===v,book);
    await shot('excerpt-draft');
    // Excerpts are deliberately memory-only, even after edits. Clear the
    // excerpt first, then create a regular saved draft across navigation.
    assert.equal(await page.evaluate(v=>Object.keys(localStorage).some(k=>k.startsWith('hdy-buddy-chat:')&&localStorage[k].includes(v)),book),false);
    await el('.buddy-chat-text').fill('');
    await el('.buddy-chat-text').fill('已有一条草稿');
    await go('notes');await excerpt('今天很开心。','diary');
    await el('[data-nw-preview]').click();await el('[data-nw-share=erha]').click();
    await page.waitForFunction(()=>document.querySelector('#buddy-chat[data-who=erha] .buddy-chat-text')?.value==='已有一条草稿');
    await go('notes');await excerpt('温故而知新');
    await el('[data-nw-preview]').click();
    assert.equal(await el('.nw-say').textContent(),'温故而知新');
    await el('[data-nw-back]').click();
    await seed('手动修订。',id,1);
    await el('[data-nw-apply]').click();
    await page.waitForFunction(()=>document.querySelector('.nw-sheet .form-message')?.textContent.includes('变化'));
    assert.equal((await api('ideas/organize?note='+id)).note.text,'手动修订。');
    assert.ok(!writes.some(p=>/buddy|\/diary|recording|daily-score/.test(p)));
    assert.deepEqual(origins,[]);
    assert.deepEqual(errors,[]);
    console.log('通过',width,skin,'多件待办、进度、出处、片段引用、分步确认、助手草稿、并发编辑。');
  }catch(error){
    await shot('failure').catch(()=>{});
    console.error({width,errors,network:network.slice(-10),screen:(await el('body').innerText()).slice(-490)});
    throw error;
  }finally{await owner.close();}
}
try{
  browser=await chromium.launch();
  for(const [width,height,skin] of [[390,844,'sketch'],[1440,960,'journal'],[320,650,'night']]){
    if(process.env.WIDTH&&Number(process.env.WIDTH)!==width)continue;
    child=startServer();
    try{
      const fixture=JSON.parse(String((await once(child.stdout,'data'))[0]));
      assert.equal(new URL(fixture.origin).hostname,'127.0.0.1');
      await run(fixture,width,height,skin);
    }finally{child.kill('SIGTERM');child=null;}
  }
}finally{
  await browser?.close();
  child?.kill('SIGTERM');
}
