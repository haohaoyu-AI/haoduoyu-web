// Shared by the native client walkthroughs. Only run with the disposable test harness and its signed-in session.
import {randomUUID} from 'node:crypto';
import {digest} from '../src/security.mjs';
import {shift} from '../src/lib/time.mjs';

export async function seedNavigationExamples(worker,app,env,session,today){
  if (!app.db || app.db!==env.DB || !session?.cookie || !env.DAILY_NOTES_OWNER_ID ||
      !app.request || app.origin!==env.SITE_ORIGIN || !worker?.fetch) throw Error('Expected an isolated fixture');
  const root=env.DAILY_NOTES_OWNER_ID;
  const auth={Origin:app.origin,Cookie:session.cookie,'Content-Type':'application/json','X-Public-Business':'1',
    'X-Todo-Owner':digest('recording-owner:'+root),'X-Note-Labels-Version':'3','X-CSRF-Token':session.csrfToken};
  async function seed(path,body,method='POST'){
    const request=new Request(app.origin+'/api/v1/'+path,{method,headers:auth,body:JSON.stringify(body)});
    const result=await worker.fetch(request,{...env,LOGIN_REQUIRED:'1'});
    if(!result.ok)throw Error('Synthetic seed failed '+path.split('/')[0]+' '+result.status);
    return (await result.json()).data;
  }
  const id=randomUUID(),words=['读完《论语》，记下温故知新。','今天去花市挑一束花。','还要寄书。'];
  const text=words.join('')+'夜里，花市仍然很热闹。沿着石板路走到尽头，有一家点着暖灯的旧书店。'
    +'看完窗边的画册，又沿着河岸慢慢走回家。路过桥头，听见一只鸟落在树梢。'.repeat(4);
  await seed('note-entries/'+id,{category:'life',date:today,labels:['生活'],text,version:0,save_id:randomUUID()},'PUT');
  const start=words[0].length,end=start+words[1].length;
  const result=await seed('ideas/organize',{id,version:1,request_id:randomUUID(),choices:[
    {kind:'book',start:0,end:start},
    {kind:'todo',start,end,text:'花市挑一束花',date:today},
    {kind:'todo',start:end,end:end+words[2].length,text:'给朋友寄书',date:null,due_date:shift(today,3)}
  ]});
  if(result.tasks?.length!==2||result.refs?.length!==1)throw Error('Synthetic associations not saved');
  await seed('todos/plan/star',{date:today,source:'manual',token:randomUUID(),changes:[{id:result.tasks[0],on:true,version:0}]});
  const previous=shift(today.slice(0,7)+'-01',-1);
  for(const [date,title,detail] of [[today,'窗边的读书笔记','沿河访书，整理了三条阅读心得。'],
      [previous,'上月书店走访','次月补交的记录。']]){
    await app.db.prepare('INSERT INTO matrix_ai_reports(user_id,id,author,content,created_at) VALUES(?,?,?,?,?)')
      .bind(root,randomUUID(),'二哈',date+'\n# '+title+'\n\n'+detail,new Date().toISOString()).run();
  }
  return {note:id,day:today};
}
