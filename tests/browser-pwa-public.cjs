// Public workbench after an Android widget return. Recording access still belongs to the owner.
const assert=require('node:assert/strict');
const {devices}=require('playwright-core');
exports.checkPublicWorkbench=async(browser,origin)=>{
  const ctx=await browser.newContext({...devices['Pixel 7'],serviceWorkers:'block'});
  const page=await ctx.newPage();
  page.setDefaultTimeout(9000);
  const probes=[],writes=[],scope='b'.repeat(64);
  let denied=false,submitted=null;
  const sample='公共工作台合成待办';
  try {
    await page.addInitScript(()=>{
      window.HaoduoyuApp={nativeLecture:true,version:'fixture'};
      window.lecture=[];
      window.HaoduoyuVoicePort={postMessage(raw){
        const {type,action}=JSON.parse(raw);
        if(type==='lecture')window.lecture.push(action);
      }};
    });
    await page.route('**/api/v1/**',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname.slice('/api/v1'.length);
      let data={items:[],has_more:false};
      if(path==='/auth/me')data={id:'public-business',username:'公开编辑',publicBusiness:true};
      if(path==='/workbench-snapshot/scope')data={scope_id:scope,complete:true,projection:'current'};
      if(path==='/accounts')data=[];
      if(path==='/focus/current')data={session:null,today:{total_seconds:0}};
      if(path==='/recordings/enabled'){
        probes.push([req.headers()['x-recording-client'],denied?401:200]);
        if(denied)return route.fulfill({status:401,json:{error:{code:'UNAUTHORIZED',message:'请先登录'}}});
        data={enabled:false,lecture:null};
      }
      if(req.method()==='GET'&&path==='/todos'){
        const date=url.searchParams.get('date'),stamp=new Date().toISOString();
        data={date,today:date,completed_mode:'strike',preferences_version:1,items:[{
          id:'00000000-0000-4000-8000-000000000001',date,text:sample,completed:false,version:1,created_at:stamp,updated_at:stamp,deleted_at:null}]};
        if(submitted&&submitted.date===date)data.items.push(submitted);
      }
      if(req.method()==='POST'&&path==='/todos'){
        const stamp=new Date().toISOString();
        data={...req.postDataJSON(),completed:false,version:1,created_at:stamp,updated_at:stamp,deleted_at:null};
        submitted=data;
      }
      if(req.method()!=='GET'&&/^\/(todos|recordings|diary-inputs|note-entries)/.test(path))writes.push(path);
      await route.fulfill({json:{data}});
    });
    await page.goto(origin+'/?page=todos');
    await page.getByText(sample,{exact:true}).waitFor();
    denied=true;
    await page.reload();
    await page.waitForFunction(()=>window.lecture.includes('logout'));
    await page.waitForFunction(text=>document.body.innerText.includes(text)||document.body.innerText.includes('请先联网核实当前身份'),sample);
    const input=page.locator('#todo-text');
    await input.fill('挂件返回后可输入');
    assert.equal(await input.inputValue(),'挂件返回后可输入');
    assert.ok(!await page.getByText('请先联网核实当前身份',{exact:false}).count());
    assert.ok(await page.getByText(sample,{exact:true}).isVisible());
    assert.deepEqual(probes,[['android-v1',200],['android-v1',401]]);
    assert.deepEqual(writes,[]);
    assert.equal(await page.locator('.nav-record:visible,[data-nav=diary]:visible').count(),0);
    const [sent]=await Promise.all([
      page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v1/todos'&&r.request().method()==='POST'&&r.ok()),
      page.locator('#todo-form button[type=submit]').click()
    ]);
    assert.equal(sent.request().headers()['x-public-business'],'1');
    assert.equal(sent.request().postDataJSON().text,'挂件返回后可输入');
    await page.getByText('挂件返回后可输入',{exact:true}).waitFor();
    assert.deepEqual(writes,['/todos']);
    console.log('Public Android after optional recording denial: verified workbench, editable input, recording unbound',probes);
  } catch(error) {
    console.log('Public fixture',probes,await page.evaluate(()=>({lecture:window.lecture,ui:document.body.innerText.slice(0,400)})));
    throw error;
  } finally {
    await page.close();await ctx.unrouteAll({behavior:'wait'});await ctx.close();
  }
};
