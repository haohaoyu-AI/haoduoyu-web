// 假的专注接口，只给页面走查用。规则照 src/focus.mjs：同时只有一条，版本对不上就回 409，到点以后收尾不多记。
// 真接口和书房合在一起的走查在根目录 tests/browser-reading-timer.mjs。
export function simulatedFocus(){
  const all=[],log=[],box={all,log,status:0,wait:0,skew:0};
  const now=()=>Date.now()+box.skew;
  const done=row=>{
    const ms=row.parts.reduce((sum,[a,b])=>sum+(b??now())-a,0);
    return Math.floor(Math.min(ms,(row.planned_seconds||86400)*1000)/1000);
  };
  const view=row=>({id:row.id,status:row.status,version:row.version,planned_seconds:row.planned_seconds,focused_seconds:done(row),todo_text:row.todo_text||null,todo_id:null,segments:[]});
  const active=()=>all.find(r=>r.status!=='finished');
  const no=(status,code,message)=>({status,body:{error:{code,message}}});
  box.active=()=>active()&&view(active());
  /** 别处（工作台、手机）动了这一条。 */
  box.act=(action,row=active())=>{
    if(row.status==='running')row.parts.at(-1)[1]=now();
    if(action==='resume')row.parts.push([now(),null]);
    row.status={pause:'paused',resume:'running',finish:'finished'}[action];
    row.version++;
    return view(row);
  };
  box.start=({id=crypto.randomUUID(),planned_minutes,todo_text}={})=>{
    all.push({id,status:'running',version:1,planned_seconds:planned_minutes?planned_minutes*60:null,todo_text,parts:[[now(),null]]});
    return view(all.at(-1));
  };
  box.reply=async(method,path,body,headers)=>{
    log.push({method,path,body,csrf:!!headers['x-csrf-token'],check:headers['x-focus-check']});
    if(box.wait)await new Promise(ok=>setTimeout(ok,box.wait));
    if(box.status)return no(box.status,'BUSY','网站暂时没有回应');
    if(path==='current'&&method==='GET')return {status:200,body:{data:{session:box.active()||null,today:{date:'2026-01-01',total_seconds:all.reduce((n,r)=>n+done(r),0)},server_time:new Date(now()).toISOString()}}};
    if(path==='sessions'&&method==='POST')return active()?no(409,'FOCUS_ACTIVE','已有一个专注正在进行，请先继续或结束它'):{status:200,body:{data:box.start(body)}};
    const [,id,action]=/^sessions\/([^/]+)\/(pause|resume|finish)$/.exec(path)||[],row=all.find(r=>r.id===id);
    if(!row)return no(404,'NOT_FOUND','专注记录不存在');
    if(row.version===body.version+1&&row.status===({pause:'paused',resume:'running',finish:'finished'}[action]))return {status:200,body:{data:view(row)}};
    if(row.version!==body.version)return no(409,'VERSION_CONFLICT','专注已在其他设备上变化，请刷新');
    const open=row.parts.at(-1)[1]===null;
    box.act(action,row);
    if(action==='finish'&&body.end_at&&open){
      const part=row.parts.at(-1);
      part[1]=Math.max(part[0],Math.min(part[1],Date.parse(body.end_at)));
    }
    return {status:200,body:{data:view(row)}};
  };
  return box;
}
