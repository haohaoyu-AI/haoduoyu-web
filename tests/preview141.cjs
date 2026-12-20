// GitHub Actions, synthetic local server only. Current build and clean Chromium profile, then 211 -> current Service Worker.
const {chromium,devices}=require('playwright-core');
const {createServer}=require('node:http');
const {readFileSync,mkdirSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
let old=false,session=null;
const writes=[];
const head='bf47b06d17f3f38d65dd622322804c5c169064ab';
for(const folder of ['public','web']){
 const tree=rev=>execFileSync('git',['rev-parse',rev+':'+folder]).toString().trim();
 assert.equal(tree('HEAD'),tree(head));
 console.log('verified tree',head,folder,tree(head));
}
const scope='a'.repeat(64);
function data(path,req){
 const params = new URL(req.url,'http://localhost').searchParams;
 const date=params.get('date'),category=params.get('category')||'life';
 if(path.endsWith('/daily-notes'))return {date,category,version:0,text:'',deleted:false,can_edit:false};
 if(path.endsWith('/note-entries'))return {date,category,entries:[],can_edit:true,labels_version:Number(req.headers['x-note-labels-version'])||3};
 if(path.endsWith('/note-entries/labels'))return {labels:[],labels_version:3,archived_labels:[]};
 if(path.endsWith('/auth/me')) return {id:'fixture',username:'合成测试',login:true,csrfToken:'fixture',recordingScope:scope};
 if(path.endsWith('/accounts'))return [];
 if(path.endsWith('/recordings/enabled'))return {enabled:true,diaryPage:true,diaryScope:scope,diaryArchive:true};
 if(path.includes('/workbench-snapshot/'))return {scope_id:scope,complete:true,projection:'current'};
 if(path.endsWith('/diaries/catalog'))return {version:'1',items:[['a','2026-09-16','秋天的第一阵桂花香',9,'1'],['b','2026-09-15','把书搬到了窗边',8,'1']]};
 if(path.endsWith('/diaries/texts'))return {items:[{id:'a',mark:'1',body:'早上绕着小区走了一圈。'},{id:'b',mark:'1',body:'把桌面整理干净。'}]};
 if(path.endsWith('/focus/summary'))return {total_seconds:70,days:[{date:'2026-12-20',seconds:70}]};
 if(path.endsWith('/focus/current')) return {session,today:{total_seconds:0}};
 return {items:[],days:[],entries:[],has_more:false};
}
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
 res.setHeader('Cache-Control','no-store');
 if(req.method==='POST'&&path.includes('/focus/sessions')){
 let raw='';req.on('data',ch=>raw+=ch);req.on('end',()=>{
 const body=JSON.parse(raw), action=path.split('/').at(-1);writes.push(action);
 if(action==='sessions'){
 assert.equal(session,null);session={id:body.id,started_at:new Date().toISOString(),planned_seconds:body.planned_minutes*60,
 status:'running',focused_seconds:0,version:1,device:body.device};
 }else{
 assert.equal(body.version,session.version);assert.equal(session.id,path.split('/').at(-2));
 session={...session,version:session.version+1,device:body.device,status:action==='pause'?'paused':action==='resume'?'running':'finished'};
 }
 res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:session}));
 if(action==='finish')session=null;
 });return;
 }
 if(path.startsWith('/api/')) {res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({data:data(path,req)}));return;}
 const name='public/'+(path==='/'?'index.html':path.slice(1));
 try{ const buf=old?execFileSync('git',['show','0cba31e1:'+name],{maxBuffer:5000000}):readFileSync(name);
 res.setHeader('Content-Type',({'js':'application/javascript','css':'text/css','html':'text/html','webmanifest':'application/manifest+json','svg':'image/svg+xml'})[name.split('.').pop()]||'image/png');res.end(buf);}
 catch { res.writeHead(404).end(); }
});
(async()=>{
 mkdirSync('shots',{recursive:true});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
 const ctx=await browser.newContext({...devices['Pixel 7'],serviceWorkers:'block',deviceScaleFactor:1});
 const page=await ctx.newPage();page.setDefaultTimeout(8500);
 const users=['甲的合成待办','乙的合成待办'];
 const access=[],posts=[];
 const loginNeeded={error:{code:'LOGIN_REQUIRED',message:'请重新登录'}};
 let owner=-1,expire=false,received=false,forced=0;
 try{
  await page.addInitScript(()=>{
    window.HaoduoyuApp={nativeLecture:true,version:'fixture'};
    window.HaoduoyuVoicePort={postMessage(){}};
  });
  await page.route('**/api/v1/**',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname.slice(7);
    const send=data=>route.fulfill({json:{data}});
    const auth=()=>route.fulfill({status:401,json:loginNeeded});
    if(path==='/auth/login'&&req.method()==='POST'){
     owner=['甲','乙'].indexOf(req.postDataJSON().username);
     access.push('login '+owner);return send({ok:true});
    }
    if(owner===-1)return auth();
    const scope=['a','b'][owner].repeat(64);
    if(path==='/auth/me'){access.push('me '+owner);return send({id:'public-business',username:'公开编辑',publicBusiness:true,login:true,recordingScope:scope});}
    if(path==='/workbench-snapshot/scope'){access.push('scope '+owner);return send({scope_id:scope,complete:true,projection:'current'});}
    if(path==='/recordings/enabled'){
     if(expire){forced++;expire=false;owner=-1;access.push('LOGIN_REQUIRED');return auth();}
     access.push('grant '+owner);return send({enabled:true,diaryPage:true,diaryScope:scope,diaryArchive:true});
    }
    if(path==='/todos'&&req.method()==='GET'){
     access.push('read '+owner);const date=url.searchParams.get('date'),stamp=new Date().toISOString();
     return send({date,today:date,completed_mode:'strike',preferences_version:1,items:[{
        id:'00000000-0000-4000-8000-00000000000'+(owner+1),date,text:users[owner],completed:false,version:1,created_at:stamp,updated_at:stamp,deleted_at:null}]});
    }
    if(req.method()!=='GET'){
     posts.push([path,owner,req.postDataJSON()?.text]);
     if(path==='/todo-carry'){assert.equal(req.method(),'POST');assert.deepEqual(req.postDataJSON(),{});return send({carried:[]});}
     const stamp=new Date().toISOString();
     return send({...req.postDataJSON(),completed:false,version:1,created_at:stamp,updated_at:stamp,deleted_at:null});
    }
    return send(data('/api/v1'+path,{url:req.url(),headers:req.headers()}));
  });
  const signIn=async index=>{
    await page.locator('#login-form').waitFor();
    for(const item of users)assert.equal(await page.getByText(item,{exact:true}).count(),0);
    await page.locator('#username').fill(['甲','乙'][index]);await page.locator('#password').fill('fixture');
    await page.locator('#login-form button').click();
    await page.locator('.nav-record:visible').first().waitFor();
    if(!await page.locator('#todo-text').count())await page.goto(origin+'/?page=todos');
    await page.getByText(users[index],{exact:true}).waitFor();
    assert.equal(await page.getByText(users[1-index],{exact:true}).count(),0);
    await page.screenshot({path:'shots/account-'+index+'.png'});
  };
  await page.goto(origin+'/?page=todos');
  await signIn(0);
  expire=true;
  await page.reload();
  await page.locator('#login-form').waitFor();assert.equal(forced,1);
  assert.equal(await page.locator('.nav-record').count(),0);
  await page.screenshot({path:'shots/expired.png'});
  await signIn(1);
  await page.locator('#todo-text').fill('乙的新合成待办');
  await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/todos')&&r.ok()),page.locator('#todo-form button[type=submit]').click()]);
  assert.deepEqual(posts,[['/todo-carry',0,undefined],['/todo-carry',1,undefined],['/todos',1,'乙的新合成待办']]);
  console.log('Reauthentication, identical public alias, different verified owners',access,posts);
 }catch(err){
   console.log('Auth flow',access,posts,await page.evaluate(()=>document.body.innerText.slice(0,200)));
   await page.screenshot({path:'shots/debug.png'});throw err;
 }finally{await browser.close();server.close()}
})().catch(e=>{console.error(e);process.exit(1)});
