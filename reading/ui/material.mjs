// 摘抄送进工作台已有的「我的素材」。不新建写作模块，也不碰写作流程：
// 先按原来的办法存成一条碎碎念（编号就是笔记编号，不会重复），再引用其中本人划的和写的那部分。
// 每一步都能重来：碎碎念查得到回执，引用过的先查出来，不再引用第二次。
import {publish} from './companion-publish.mjs';

export const material='写作素材';
export const refusals={
  absent:'碎碎念没有存上',pending:'网络不稳，结果还不确定',long:'这一条太长，存不进碎碎念',invalid:'这一条的内容或日期不符合要求',
  denied:'登录或权限有变化',limited:'操作太频繁，请稍等一分钟',gone:'对应的碎碎念已经删掉了'
};
async function call(path,signal,body,csrf){
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,15000);
  try{
    return await fetch('/api/v1/'+path,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:controller.signal,
      headers:{Accept:'application/json','X-Public-Business':'1',...(body?{'Content-Type':'application/json','X-CSRF-Token':csrf}:{})},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})}).then(async r=>({status:r.status,data:(await r.json().catch(()=>null))?.data}));
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
}
// 本人划的和写的到哪里为止，后面是 AI 写的。
const own=text=>{const cut=text.indexOf('\n\nAI 整理\n');return cut<0?text.length:cut;};
const refused=status=>[401,403].includes(status)?'denied':status===429?'limited':'pending';
/** keep(改动) 把进度记回笔记。返回 saved 或上面的一种原因。 */
export async function toMaterial({note,text,csrf,signal,keep}){
  try{
    if(note.delivery!=='saved'){
      const verify=note.delivery==='pending';
      if(!verify)await keep({delivery:'pending'});
      let result=await publish(note,text,csrf,signal,verify);
      // 上次确实没存进去，就按原编号再存一次。
      if(result==='absent')result=await publish(note,text,csrf,signal,false);
      if(result!=='pending')await keep({delivery:result});
      if(result!=='saved')return result;
    }
    // 先看它是不是已经在素材里。在工作台改过那条碎碎念以后，服务端认不出是同一段，这里不查就会再多一条。
    const {status,data}=await call('ideas/organize?note='+note.id,signal),row=data?.note;
    if(status===404)return 'gone';
    if(status!==200||typeof row?.text!=='string')return refused(status);
    // 书房送的总是从头引用到本人写完的地方。本人在工作台只引用过其中一小句的不算，整条照送，那一小句也不动。
    const end=own(row.text),whole=Math.min(end,own(text));
    if(data.references?.some(r=>r.kind==='writing'&&r.start===0&&(r.changed||r.end>=whole)))return 'saved';
    const sent=await call('ideas/organize',signal,{id:note.id,version:row.version,request_id:crypto.randomUUID(),choices:[{kind:'writing',start:0,end}]},csrf);
    return sent.status===200&&(sent.data?.refs?.length||sent.data?.skipped)?'saved':refused(sent.status);
  }catch(error){
    if(signal.aborted)throw error;
    return 'pending';
  }
}
