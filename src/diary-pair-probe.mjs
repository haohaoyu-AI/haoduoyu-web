// 日记录音接回（每小时自动、归档回执后自动、助理手动）的诊断记录：这一次走到哪一步、Google 回的数字状态或超时类别。
// 只记下面这些固定的阶段名、类别名和数字。录音编号、路径、文件名和摘要、身份、地址、请求头、错误原文一概不进来，
// 所以这里的函数只收阶段名、状态数字和错误对象的 name / status / code，别的字段不读。
// 写在 matrix_audit 的固定几行里（覆盖，不累加，不动全站改动号）。能读的只有主人登录：浏览器里登录着打开
// /api/v1/audit?only=diary-pair-probe（仅管理员，只回这几行）；连接器、后台钥匙、匿名都读不到。
// 归档回执后自动那一行只在真去问了 Drive 以后才写：长录音也会来回执，在库里就被挡下，不能让它盖掉日记那次的记录。
// 没有记录不等于开关没开：没有待接的、早就接上的、库里就挡下的回执、列清单时出错、回话后的后台时间用完、
// 诊断本身写不成，都不会留下行。开关开没开要另外查，别用「一行都没有」来下结论。
// 写不成就算了，不影响接回、归档回执和回话。查清原因、修好以后，这个文件和各处的 probe 可以整个拿掉。
const STAGES={select:'选取和库内预检',token:'换令牌',root:'根目录元数据',acl:'读共享名单',list:'列目录',check:'比对文件',write:'最终写入',done:'完成'};
const ROUTES={hourly:'每小时自动',receipt:'归档回执后自动',manual:'助理手动'};
const REASONS={DIARY_TRANSFER_CONFLICT:'conflict',DIARY_AUDIO_RESTRICTED:'restricted',AUDIO_NOT_FOUND:'mismatch',DRIVE_UNAVAILABLE:'unavailable'};
const SLOTS=8; // 每小时自动那一路按「从新往旧第几条」各留一行，第 8 条以后的合用最后一行。
// 只认自己写在上面的名字（'toString'、'__proto__' 这类不算）。
const own=(table,key)=>typeof key==='string'&&Object.hasOwn(table,key);
const count=value=>Number.isSafeInteger(value)&&value>=0&&value<1000?value:null;

/** 一次接回尝试的记录本。route 只认上面三种；open 是这一趟还没配上的条数，pick 是这次试的那条从新往旧排第几（从 0 数）。 */
export function pairProbe(route,{open=null,pick=null}={}) {
  if(!own(ROUTES,route))throw new TypeError('unknown pairing route');
  const state={route,stage:'select',http:null,lost:null,ok:0,open:count(open),pick:count(pick),started:Date.now()};
  const probe={
    /** 进到哪一步了。 */
    at(stage) {if(own(STAGES,stage))state.stage=stage;},
    /** Google 回了话：成功的只数个数，不成功的只留头一个数字状态。 */
    seen(status) {
      if(!Number.isInteger(status)||status<100||status>599)return;
      if(status>=200&&status<300)state.ok++;
      else state.http??=status;
    },
    /** 没等到回话：只分「超时」和「连不上」。 */
    lost(error) {state.lost??=['TimeoutError','AbortError'].includes(error?.name)?'timeout':'network';},
    /** 这一次的结果。outcome 是 'paired'（接上了），或者抛出来的错误（只取 status 和 code 两样）。 */
    record(outcome) {
      const failed=outcome!=='paired';
      const code=failed?(Number.isInteger(outcome?.status)&&outcome.status>=400&&outcome.status<=599?outcome.status:500):null;
      return {v:1,route:state.route,result:failed?'failed':'paired',stage:failed?state.stage:'done',code,
        reason:failed?(own(REASONS,outcome?.code)?REASONS[outcome.code]:'other'):null,http:state.http,lost:state.lost,ok:state.ok,
        open:state.open,pick:state.pick,ms:Math.min(Math.max(Date.now()-state.started,0),600000)};
    },
    /** 写进固定那一行。任何失败都吞掉。 */
    async save(db,outcome) {
      try {
        const detail=probe.record(outcome),id='diary-pair-probe:'+detail.route+(detail.route==='hourly'?':'+Math.min(detail.pick??0,SLOTS-1):'');
        await db.prepare(`INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,NULL,?,?)
          ON CONFLICT(id) DO UPDATE SET action=excluded.action,detail_json=excluded.detail_json,created_at=excluded.created_at`)
          .bind(id,'diary-pair-probe',probeText(detail),JSON.stringify(detail),new Date().toISOString()).run();
      } catch {/* 诊断写不成不算事 */}
    },
  };
  return probe;
}

/** 给人看的一句话，直接当动作名存下来，读的人不用查表。只由固定词和数字拼成。 */
export function probeText(detail) {
  const head='日记录音接回 · '+ROUTES[detail.route]+
    (detail.open!==null&&detail.pick!==null?' · 待接 '+detail.open+' 条，这次试从新往旧第 '+(detail.pick+1)+' 条':'');
  if(detail.result==='paired')return head+' · 已接上';
  const what=detail.lost==='timeout'?'等 Google 超时':detail.lost==='network'?'连不上 Google':
    detail.http!==null?'Google 回 '+detail.http:
    detail.reason==='mismatch'?'和登记的规矩对不上':detail.reason==='conflict'?'库内核对没过':
    detail.reason==='restricted'?'可能含敏感字样':detail.reason==='unavailable'?'没拿到可用的应答':'出错';
  return head+' · 停在「'+STAGES[detail.stage]+'」：'+what+'（网站回 '+detail.code+'，之前 Google 答对 '+detail.ok+' 次）';
}

/** 读出那几行（最多 10 行，按主键范围取）。只给管理员接口用：GET /audit?only=diary-pair-probe。 */
export async function pairProbeRows(store) {
  const rows=await store.all("SELECT id,actor,action,detail_json,created_at FROM audit WHERE id>='diary-pair-probe:' AND id<'diary-pair-probe;' ORDER BY created_at DESC,id LIMIT 20");
  return rows.filter(row=>row.actor==='diary-pair-probe').map(row=>{
    let detail=null;
    try {detail=JSON.parse(row.detail_json);} catch {/* 坏行只给时间和那句话 */}
    return {id:row.id,action:row.action,created_at:row.created_at,detail};
  });
}
