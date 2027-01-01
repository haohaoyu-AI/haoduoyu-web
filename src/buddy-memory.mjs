// 只有原本已验签的东京接单台能走这里。用网站时钟、固定主人、仍有效的聊天授权。
// 来信只允许词表和问法编号，绝不接受自由正文、主人的话、办事标记或目标会话。
import {chatDevicesAllowed,chatGrantArgs,chatGrantGuard} from './ayah-devices.mjs';
import {agentEpochArgs,agentEpochSql,noteAgent,stampSql} from './buddy-cli.mjs';
import {digest,fail} from './security.mjs';
import {storeFor} from './storage.mjs';
import {beijingDay} from './lib/time.mjs';
import {legalPreference} from '../reading/preferences.mjs';
import {memoryCurrent} from '../reading/server/preferences.mjs';

// 与鱼搭子共用五分钟的暂停信号，写入瞬间也要复核。
const activeDesk=`NOT EXISTS(SELECT 1 FROM matrix_audit WHERE id='fish-buddy:signal'
  AND json_extract(detail_json,'$.desk')='paused' AND json_extract(detail_json,'$.at') BETWEEN ? AND ?)`;
const signalArgs=now=>[new Date(now-300000).toISOString(),new Date(now+300000).toISOString()];
const model='agent-shutong',actor=owner=>'reading-prefs:'+owner;
const reply=data=>Response.json({data},{headers:{'Cache-Control':'private, no-store'}});
const bad=()=>fail(400,'VALIDATION_ERROR','书童参数不对');
const denied=()=>fail(403,'CHAT_DEVICE','需要本人有效的聊天授权');
const dayId=(owner,day)=>digest('letter:'+owner+':'+day).slice(0,32).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/,'$1-$2-$3-$4-$5');
const topics='选择 坚持 放下 勇气 误会 等待 友谊 成长 告别 耐心 信任 孤独 陪伴 自由 好奇心 习惯 变化 犹豫 沟通 和解 责任 重新开始 写作 阅读 散步 旅行 故乡 照顾 理解 珍惜 休息 练习 表达 倾听 梦想 勇敢 拒绝 遗憾 边界 节奏 取舍 专注 观察'.split(' ');
const message=(topic,tone)=>[
  '你最近想到的「'+topic+'」，让我想起你读过的那段。要是换个角度看，你会怎么想？',
  '翻到前面读过的地方，又想起你最近聊到的「'+topic+'」。当时你读到这里，心里是什么感觉？',
  '前面那段也讲到了「'+topic+'」。想到你最近说的，我有点好奇，今天再读，你的看法会变吗？'
][tone];
async function tutor(db,owner){
  const row=await db.prepare("SELECT request_hash,response_json FROM matrix_idempotency WHERE actor=? AND key='tutor'").bind(actor(owner)).first();
  const value=row?JSON.parse(row.response_json):null;
  if(!legalPreference('tutor',value))throw denied();
  return {settings:value||{},revision:row?.request_hash||''};
}
// 取件时才读最新设置。手工记忆不进前台历史，只有小书童在订阅模型上能拿到。
export async function memoryFor(db,owner,engine,env,refs) {
  const reading=refs!==undefined;
  if(!['cli-sol','cli-astra'].includes(engine)||env.READING_ENABLED==='0')return {quiet:true};
  if(reading&&!await memoryCurrent({DB:db},owner,refs))throw denied();
  const {settings,revision}=await tutor(db,owner);
  if(reading&&(settings.quiet||JSON.parse(refs)[0][1]!==revision))throw denied();
  if(settings.quiet)return {quiet:true};
  const {quiet=false,notes=false,diary=false,archive=false,relate=false,style=''}=settings;
  if(reading)return {topic:true,quiet,notes,diary,archive,relate};
  const rows=await db.prepare("SELECT key,response_json FROM matrix_idempotency WHERE actor=? AND key>='memory:' AND key<'memory;' AND response_json<>'null' LIMIT 300").bind(actor(owner)).all();
  const items=rows.results.flatMap(row=>{
    const value=JSON.parse(row.response_json);
    return value&&legalPreference(row.key,value)?[value]:[];
  }).sort((a,b)=>b.at-a.at);
  return {topic:true,quiet,notes,diary,archive,relate,style,items};
}
export async function memoryDesk(db,owner,input,env) {
  const {op,day,topic,tone,stamp}=input,now=Date.now(),at=new Date(now).toISOString(),today=beijingDay(now);
  const keys=Object.keys(input).sort().join(),feed=op==='memoryFeed';
  if(keys!==(op==='letterPost'?'day,op,stamp,tone,topic':feed&&input.refs===true?'day,op,refs':'day,op')||typeof day!=='string')throw bad();
  if(env.READING_ENABLED==='0')throw denied();
  const hour=(now+28800000)%86400000/3600000;
  if(feed?(hour>=8.5&&hour<22||day!==beijingDay(now-(hour<8.5?86400000:0))):day!==today)throw bad();
  const [device]=(await chatDevicesAllowed(storeFor(db),owner,env)).values();
  if(!device)throw denied();
  if(feed){
    // 晚间云盘未更新，限定当日生活和工作两类。过零点补查上个晚间时段。
    const entries=[],refs=[];
    for(const category of ['life','work']){
      const {results}=await db.prepare(`SELECT id,version,created_at,text FROM matrix_note_entries WHERE user_id=? AND category=? AND date=?
        AND deleted_at IS NULL AND ${chatGrantGuard} ORDER BY created_at,id LIMIT 200`).bind(owner,category,day,...chatGrantArgs(device,owner)).all();
      entries.push(...results.map(r=>r.text));
      if(input.refs)refs.push(...results.map(({id,version,created_at})=>({id,version,created_at})));
    }
    return reply(input.refs?{entries,refs}:{entries});
  }
  const {settings,revision}=await tutor(db,owner),id=dayId(owner,day);
  if(settings.quiet||settings.letters===false||!(await db.prepare('SELECT '+activeDesk+' AS active').bind(...signalArgs(now)).first()).active)return reply({disabled:true,enabled:false});
  const row=await db.prepare('SELECT '+agentEpochSql+' AS epoch,EXISTS(SELECT 1 FROM matrix_buddy_chat WHERE id=?) AS sent')
    .bind(...agentEpochArgs(owner,model),'agent:'+id).first();
  const expected=digest(JSON.stringify([owner,day,revision,row.epoch,device.grant]));
  if(op==='letterGate')return reply({enabled:true,sent:!!row.sent,stamp:expected});
  if(!topics.includes(topic)||![0,1,2].includes(tone)||typeof stamp!=='string')throw bad();
  if(row.sent)return reply({sent:true});
  if(stamp!==expected)return reply({disabled:true});
  // 回执丢了、同时重试、换机、开新对话，仍共用当天唯一编号。插入瞬间复核设置、会话及设备。
  const details=JSON.stringify({model,letter:true,answer:message(topic,tone)});
  const [written,,found]=await db.batch([
    db.prepare(stampSql+` SELECT ?,?,'-',?,'buddy','agent-done','',?,?,? WHERE ${chatGrantGuard} AND ${activeDesk}
      AND COALESCE((SELECT request_hash FROM matrix_idempotency WHERE actor=? AND key='tutor'),'')=?
      AND (${agentEpochSql})=? ON CONFLICT(id) DO NOTHING`)
      .bind('agent:'+id,owner,row.epoch,details,at,at,...chatGrantArgs(device,owner),...signalArgs(now),actor(owner),revision,...agentEpochArgs(owner,model),row.epoch),
    noteAgent(db,owner,model,id,row.epoch,at),
    db.prepare('SELECT id FROM matrix_buddy_chat WHERE id=? AND user_id=?').bind('agent:'+id,owner)
  ]);
  return reply({sent:!!written.meta.changes||!!found.results.length});
}
export const latestLetter=(db,owner,now)=>db.prepare('SELECT MAX(created_at) AS at FROM matrix_buddy_chat WHERE id IN (?,?) AND user_id=?')
  .bind('agent:'+dayId(owner,beijingDay(now)),'agent:'+dayId(owner,beijingDay(now-86400000)),owner);
