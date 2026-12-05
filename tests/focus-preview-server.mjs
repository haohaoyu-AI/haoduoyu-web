// 本地预览专注功能：合成数据，公开工作区模式，不连生产。node tests/focus-preview-server.mjs
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {fixture} from './harness.mjs';
import worker from '../dist/server/index.js';

const port=Number(process.env.PORT||8790),origin='http://127.0.0.1:'+port;
const app=await fixture(undefined,{origin});
const session=await app.login(),owner=(await app.request('/api/v1/auth/me',{session})).data.id;
const env={DB:app.db,SITE_ORIGIN:origin,DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_MODE:'1',PUBLIC_BUSINESS_USER_ID:owner,PUBLIC_BUSINESS_ACCOUNT_IDS:'[]'};
const call=async(method,path,body)=>{
  const r=await worker.fetch(new Request(origin+'/api/v1'+path,{method,headers:{Origin:origin,'X-Public-Business':'1',...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined}),env);
  return (await r.json()).data;
};
const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
for(const name of ['读书','运动'])await app.db.prepare('INSERT INTO matrix_note_labels(user_id,name,created_at) VALUES(?,?,?)').bind(owner,name,new Date().toISOString()).run();
const todos=[];
for(const text of ['写周报','整理桌面端反馈','读《置身事内》第三章'])todos.push(await call('POST','/todos',{id:randomUUID(),date:today,text}));
await call('PUT','/todo-tags/'+todos[0].id,{tag:'工作'});
await call('PUT','/todo-tags/'+todos[2].id,{tag:'读书'});
const now=Date.now();
const rec=(hoursAgo,minutes,label,todo,device)=>call('POST','/focus/records',{id:randomUUID(),label,device,started_at:new Date(now-hoursAgo*3600000).toISOString(),
  ended_at:new Date(now-hoursAgo*3600000+minutes*60000).toISOString(),focused_seconds:minutes*60,...(todo?{todo_id:todo.id,todo_text:todo.text}:{})});
await rec(5,45,'工作',todos[0],'公司电脑');await rec(3,25,'读书',todos[2],'手机');await rec(26,90,'工作',todos[1],'家里电脑');
await rec(50,60,'生活',null,'网页');await rec(75,30,'工作',todos[0],'公司电脑');await rec(150,120,'运动',null,'手机');
createServer(async(req,res)=>{
  const chunks=[];for await(const c of req)chunks.push(c);
  const r=await worker.fetch(new Request(origin+req.url,{method:req.method,headers:req.headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)}),env);
  res.writeHead(r.status,Object.fromEntries(r.headers));res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port,'127.0.0.1',()=>console.log('focus preview on '+origin));
