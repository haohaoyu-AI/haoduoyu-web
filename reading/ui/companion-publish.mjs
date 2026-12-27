// 与碎碎念的普通新增共用编号和收据。只有本人点确认才会 PUT，核对只查收据。
export function entryText(note,citation){
  return [citation,note.source.quote&&'书中原文\n'+note.source.quote,
    note.thought&&'我的感悟\n'+note.thought,note.ai&&'AI 整理\n'+note.ai].filter(Boolean).join('\n\n');
}
export async function publish(note,text,csrf,signal,verify){
  const {id}=note;
  if(!csrf||!/^\w{8}-(?:\w{4}-){3}\w{12}$/.test(id))throw new Error('登录或笔记编号无效');
  const headers={'X-CSRF-Token':csrf,'X-Note-Labels-Version':'3',Accept:'application/json'};
  const options={headers,credentials:'same-origin',cache:'no-store',redirect:'error'};
  if(!verify){
    headers['Content-Type']='application/json';
    options.method='PUT';
    const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    options.body=JSON.stringify({category:'life',date,text,labels:[],version:0,save_id:id});
  }
  const controller=new AbortController();
  const abort=()=>controller.abort();
  signal.throwIfAborted();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,15000);
  try{
    options.signal=controller.signal;
    const response=await fetch('/api/v1/note-entries/'+(verify?'operations/':'')+id,options);
    if(!verify){
      if(response.status===413)return 'long';
      if(response.status===400)return 'invalid';
      if([401,403].includes(response.status))return 'denied';
      if(response.status===429)return 'limited';
    }
    if(response.ok){
      const {data}=await response.json();
      if(verify&&data?.found===false)return 'absent';
      if(data?.id===id&&data.version===1&&(verify?data.found===true:data.text===text))return 'saved';
    }
    return 'pending';
  }finally{
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
  }
}
