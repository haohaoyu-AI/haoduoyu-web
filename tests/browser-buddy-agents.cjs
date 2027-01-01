// 合成环境，拦截全部请求。确认两位助手的模型设置不分裂对话，切走后旧稿和旧记录仍在。
const assert = require('node:assert/strict');
const {mkdirSync} = require('node:fs');
const {join} = require('node:path');
const {chromium} = require('playwright-core');
const {response} = require('./browser-pwa-outbox.cjs');

async function check(browser,width,height,search=false) {
  const origin='http://127.0.0.1:50124',page=await browser.newPage({viewport:{width,height},serviceWorkers:'block'});
  let pending=null,home;
  const errors=[],writes=[],aya='agent-aya',erha='agent-erha';
  const agents={[aya]:{'cli-astra':['medium','high'],'cli-opus':['high']},[erha]:{'cli-neon':['high'],'cli-carbon':['high']}};
  const msg=(text,model='cli-astra',effort='medium')=>({id:text,role:'buddy',text,at:new Date().toISOString(),model,effort});
  const messages={[aya]:[msg('我在，今天想聊点什么？')],[erha]:[msg('我是二哈。')],'cli-opus':[msg('以前的模型直聊')]};
  const tutor='agent-shutong';
  if(search){agents[tutor]={'cli-astra':['medium'],'cli-sol':['medium']};messages[tutor]=[];}
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==origin)return route.abort();
    if(path==='/')return route.fulfill({path:'public/index.html'});
    if(/^\/[\w.-]+\.(css|js|webp|svg|webmanifest)$/.test(path))return route.fulfill({path:'public'+path});
    if(!path.startsWith('/api/v1/'))return route.abort();
    const ok=data=>route.fulfill({json:{data}});
    const name=path.split('/').at(-1),agentActivity={[aya]:'idle',[erha]:name===aya?'taken':'idle'};
    const base={device:'allowed',grant:'synthetic'};
    if(!name.startsWith('cli-'))base.agents=agents;
    if([aya,erha,tutor].includes(name))base.agentActivity=agentActivity;
    if(req.method()!=='GET'){
      if(![aya,erha,tutor].includes(name)){errors.push(path);return route.abort();}
      const body=req.postDataJSON();
      writes.push({...body,who:name});
      const sent={...body,at:new Date().toISOString(),role:'me',state:'taken',stage:'working',kind:'say',cli:true};
      if(name===aya)pending=sent;
      messages[name].push({...sent,state:'done'},msg('收到第 '+writes.length+' 句话。',body.model,body.effort));
      return ok({message:sent});
    }
    if(path.endsWith('/buddy'))return ok({chat:true,tasks:[],now:new Date().toISOString(),signal:{
      at:new Date().toISOString(),desk:'ok',aya:{on:true,busy:false},erha:{on:true,busy:false}}});
    if(path.endsWith('/auth/buddy-chat-devices'))return ok({state:'allowed',grant:'synthetic',devices:[]});
    if(path.endsWith('/buddy/chat'))return ok({...base,home,desk:{on:{aya:'all',erha:'all'}},can:{aya:'',erha:''},
      chats:{aya:{epoch:0,messages:[msg('原来的阿雅对话')]},erha:{epoch:0,messages:[]}}});
    if(name===aya&&pending){
      const active=pending;pending=null;agentActivity[aya]='taken';
      return ok({...base,model:name,can:{[name]:''},desk:{on:{[name]:'all'}},
        chats:{[name]:{epoch:1,messages:[...messages[aya].slice(0,-2),active]}}});
    }
    if(messages[name])return ok({...base,model:name,can:{[name]:''},desk:{on:{[name]:'all'}},
      chats:{[name]:{epoch:1,messages:messages[name]}}});
    return ok(response(path,{url:req.url(),headers:req.headers()}));
  });
  try{
    await page.goto(origin+'/?page=buddy');
    const input=page.locator('.buddy-chat-text'),select=page.locator('#buddy-model-select');
    if(search){
      await page.locator('#buddy-chat-tab-shutong').click();
      await page.locator('#buddy-chat-form[data-who=agent-shutong]').waitFor();
      const dialogs=[];
      page.on('dialog',async d=>{dialogs.push(d.message());await (dialogs.length===1?d.dismiss():d.accept());});
      const ask=async text=>{await input.fill(text);await page.locator('.buddy-chat-send').click();};
      for(const q of ['先不搜','仅本地','密令 spring','张三 糖尿病'])await ask('联网查 '+q);
      assert.deepEqual(dialogs,[]);
      const q='苏轼 乌台诗案';
      await ask('联网查 '+q);
      assert.equal(dialogs[0].split('\n').at(-1),q);
      assert.deepEqual(writes,[]);
      await ask('联网查 '+q);
      await page.getByText('收到第 1 句话。').waitFor();
      assert.equal(writes.length,1);
      assert.equal(writes[0].webQuery,q);
      assert.equal(writes[0].who,tutor);
      assert.deepEqual(errors,[]);
      if(process.env.BUG_SCREENSHOT_DIR){
        mkdirSync(process.env.BUG_SCREENSHOT_DIR,{recursive:true});
        await page.screenshot({path:join(process.env.BUG_SCREENSHOT_DIR,'tutor-confirmed.png')});
      }
      return;
    }
    await select.waitFor();
    assert.equal(await page.locator('.buddy-chat-tab').count(),2);
    const placement=async person=>{
      assert.match(await select.getAttribute('aria-label'),new RegExp(person+'下一条'));
      const pick=await select.boundingBox(), send=await page.locator('.buddy-chat-send').boundingBox();
      const field=await input.boundingBox();
      assert.ok(pick.y>=field.y+field.height-1 && Math.abs(send.y-pick.y)<4);
      assert.ok(pick.x+pick.width<=send.x && send.x-pick.x-pick.width<16 && send.y+send.height<=height);
      assert.ok(field.width>=width*.75 || field.width>=500);
    };
    await placement('阿雅');
    for(const [index,value] of ['cli-astra:high','cli-opus:high'].entries()){
      await input.fill(['帮我看看这周的安排。','把刚才的安排再简化一点。'][index]);
      await select.selectOption(value);
      await page.locator('.buddy-chat-send').click();
      await page.locator('#buddy-chat-tab-aya[data-state=busy] small').filter({hasText:'回复中'}).waitFor();
      await page.getByText('收到第 '+(index+1)+' 句话。').waitFor();
      assert.equal(writes[index].model+':'+writes[index].effort,value);
      assert.equal(writes[index].epoch,1);
    }
    await page.getByText('收到第 1 句话。').waitFor();
    await page.locator('#buddy-chat-tabs:has(#buddy-chat-tab-aya[data-state=idle]):has(#buddy-chat-tab-erha[data-state=busy])').waitFor();
    await input.fill('阿雅的草稿');
    await page.locator('#buddy-chat-tab-erha').click();
    await page.getByText('我是二哈。').waitFor();
    await page.locator('#buddy-chat-tabs:has(#buddy-chat-tab-aya[data-state=idle]):has(#buddy-chat-tab-erha[data-state=idle])').waitFor();
    assert.equal(await select.inputValue(),'cli-neon:high');
    assert.equal(await input.inputValue(),'');
    await placement('二哈');
    await input.fill('请继续刚才的计划。');
    await select.selectOption('cli-carbon:high');
    assert.equal(await input.inputValue(),'请继续刚才的计划。');
    assert.equal(writes.length,2);
    await page.locator('.buddy-chat-send').click();
    await page.getByText('收到第 3 句话。').waitFor();
    assert.equal(writes[2].who,erha);
    assert.equal(writes[2].model,'cli-carbon');
    assert.equal(writes[2].effort,'high');
    const dir=process.env.BUG_SCREENSHOT_DIR;
    if(dir){mkdirSync(dir,{recursive:true});await page.screenshot({path:join(dir,'erha-'+width+'.png'),animations:'disabled'});}
    const direct=page.locator('#buddy-direct-select');
    assert.equal(await direct.locator('option[value^=cli-]').count(),6);
    const pos=await direct.boundingBox();
    assert.ok(pos.x>0 && pos.x+pos.width<=width && pos.y<height/2);
    await direct.selectOption('cli-opus');
    await page.getByText('以前的模型直聊').waitFor();
    assert.equal(await direct.inputValue(),'cli-opus');
    assert.equal(writes.length,3);
    if(dir)await page.screenshot({path:join(dir,'direct-'+width+'.png'),animations:'disabled'});
    await page.locator('#buddy-chat-more').click();
    await page.locator('#buddy-history-select').selectOption('aya');
    await page.getByText('原来的阿雅对话').waitFor();
    await page.reload();
    await page.getByText('原来的阿雅对话').waitFor();
    assert.equal(await page.locator('#buddy-chat-form').getAttribute('data-who'),'aya');
    await input.fill('Orca 的原草稿');
    await page.locator('#buddy-model button[data-who=agent-aya]').click();
    await page.getByText('收到第 2 句话。').waitFor();
    assert.equal(await input.inputValue(),'阿雅的草稿');
    assert.equal(await select.inputValue(),'cli-opus:high');
    await page.locator('#buddy-chat-more').click();
    await page.locator('#buddy-history-select').selectOption('aya');
    await page.getByText('原来的阿雅对话').waitFor();
    assert.equal(await input.inputValue(),'Orca 的原草稿');
    await page.locator('#buddy-chat-tab-aya').click();
    await page.getByText('收到第 2 句话。').waitFor();
    await page.reload();
    await select.waitFor();
    assert.equal(await input.inputValue(),'阿雅的草稿');
    assert.equal(await select.inputValue(),'cli-opus:high');
    assert.equal(writes.length,3);
    assert.deepEqual(errors,[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(dir){mkdirSync(dir,{recursive:true});await page.screenshot({path:join(dir,'agents-'+width+'.png'),animations:'disabled'});}
    await page.locator('#buddy-chat-tab-erha').click();
    await page.getByText('收到第 3 句话。').waitFor();
    assert.equal(await select.inputValue(),'cli-carbon:high');
    assert.equal(writes.length,3);

    // 主聊天上线后，头像回到本人，原固定助手仍能从菜单找回。只读设置不占第二排顶栏。
    const info={provider:'合成服务',version:'local',busy:false,history:false,options:[],model:'蓝山 · 长名称模型预览版',effort:'max'};
    home={aya:info,erha:{...info,version:'other',model:'湖畔',effort:'persistent'}};
    const openHistory=async who=>{
      await page.locator('#buddy-chat-more').click();
      await page.locator('#buddy-history-select').selectOption(who);
    };
    await openHistory('aya');
    const summary=page.locator('.buddy-home-info summary'),card=page.locator('.buddy-home-card');
    await summary.waitFor();
    assert.equal(await input.inputValue(),'Orca 的原草稿');
    assert.equal(await page.locator('#buddy-home-select,#buddy-model-select').count(),0);
    await summary.click();await card.waitFor();
    assert.match(await card.textContent(),/阿雅.*蓝山.*最高.*Orca.*阿雅/);
    const box=await card.boundingBox(),button=await summary.boundingBox(),send=await page.locator('.buddy-chat-send').boundingBox();
    assert.ok(box.x>=0&&box.x+box.width<=width&&box.y>=0&&box.y+box.height<=button.y);
    assert.ok(button.x+button.width<=send.x&&Math.abs(button.y-send.y)<4);
    await page.keyboard.press('Escape');await card.waitFor({state:'hidden'});
    await page.locator('#buddy-chat-tab-erha[data-who=erha]').click();
    await summary.filter({hasText:'湖畔'}).waitFor();
    assert.match(await summary.textContent(),/持续/);
    assert.equal(await input.inputValue(),'');
    await openHistory(aya);await select.waitFor();
    assert.equal(await input.inputValue(),'阿雅的草稿');
    await page.locator('#buddy-chat-tab-aya[data-who=aya]').click();await summary.waitFor();
    assert.equal(await input.inputValue(),'Orca 的原草稿');
    assert.equal(await direct.locator('option[value^=cli-]').count(),6);
    assert.equal(writes.length,3);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--disable-dev-shm-usage']});
  try{
    await check(browser,390,844,true);
    if(process.argv.includes('--search-only'))return console.log('小书童确认、取消和敏感词拦截通过');
    for(const [w,h] of [[390,844],[1280,800],[320,680]])await check(browser,w,h);
  }
  finally{await browser.close();}
  console.log('固定助手、模型切换、原对话菜单、草稿和三个屏宽通过');
})().catch(error=>{console.error(error);process.exitCode=1;});
