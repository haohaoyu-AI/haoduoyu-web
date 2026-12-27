import {apiNetwork} from './core/api.mjs';
import {runtime} from './core/state.mjs';
import {e} from './core/dom.mjs';
import {openModal,closeModal} from './ui/modal.mjs';
import {summaryExcerpt} from './diary-preview.mjs';
import {shiftDate} from './diary-data.mjs';
import {checkVoiceDays} from './diary-book.mjs';
import {renderVoiceSummary} from './summary-markdown.mjs';
import {markdownSections} from '../shared/diary-voice.mjs';

// 顶层名字都带前缀：打包成一个文件后，和别的模块重名会让对方的变量被改号。
const weeklyRange=week=>week.slice(5).replace('-','.')+' – '+shiftDate(week,6).slice(5).replace('-','.');
const weeklyPath='/assistant/weekly';
// 没保存的字只留在这一页的内存里：误点空白处关掉后再打开同一周还在，刷新或换账号就没了。
const weeklyUnsaved=new Map();
let weeklyUnsavedEpoch;
// 日期一律显示成「2026年12月13日」，不跟着手机或浏览器的语言变成月/日/年。真正的日期框透明地盖在上面，点了照常弹系统的日期选择。
const weeklyChinese=date=>date?date.replace('-','年').replace('-','月')+'日':'请选择日期';
const weeklyDateField=(label,value,max,min='')=>`<span class="input move-date"><span aria-hidden="true"></span>
  <input aria-label="${label}" type="date" ${min?`min="${e(min)}" `:''}max="${e(max)}" required value="${e(value)}"></span>`;
function weeklyWireDate(field) {
  const update=()=>{field.previousElementSibling.textContent=weeklyChinese(field.value);};
  field.oninput=field.onchange=update;
  field.onclick=()=>{try {field.showPicker?.();} catch { /* 系统自行打开日期选择器。 */ }};
  update();
  return update;
}

// ---- 日记列表里的周总结：一次取齐一段时间里各周的最新一版，只记在这一页的内存里 ----
const WEEKLY_FRESH_MS=5*60000,WEEKLY_SPAN=360;
const weeklyRows=new Map(),weeklyWatchers=new Set();
let weeklyRowsEpoch,weeklyCovered=null,weeklyAsking=null;
function weeklySession() {
  if(weeklyRowsEpoch===runtime.sessionEpoch)return;
  weeklyRowsEpoch=runtime.sessionEpoch; weeklyRows.clear(); weeklyCovered=weeklyAsking=null;
}
function weeklyKeep(row) {
  const {week,markdown,version}=row||{};
  if(version&&typeof markdown==='string'&&markdown.trim())weeklyRows.set(week,{week,markdown,version,preview:summaryExcerpt(markdown)});
}
/** 周一在 from 到 to 之间、已经写了的周总结，新的在前。没读过就是空的。 */
export function weeklyBetween(from,to) {
  weeklySession();
  return [...weeklyRows.values()].filter(row=>row.week>=from&&row.week<=to).sort((a,b)=>b.week.localeCompare(a.week));
}
// 只有成功读过这段日期，才能把空白显示成「暂无」。
export function weekliesLoaded(from,to) {
  weeklySession();
  return Boolean(weeklyCovered && Date.now()-weeklyCovered.at<WEEKLY_FRESH_MS && weeklyCovered.from<=from && weeklyCovered.to>=to);
}
/** 保存以后、读到新的以后叫一声，日记列表跟着重画。返回取消。 */
export function onWeeklyChange(listener) {
  weeklyWatchers.add(listener);
  return ()=>weeklyWatchers.delete(listener);
}
/** 把周一在 from 到 to 之间的周总结读回来，五分钟内读过的不再问。有变化返回 true；没登录、没连上返回 false，不报错。
 *  「全部」往下翻时只补问新露出来的那一截；一次最多问 360 天，长了分几次。 */
export function readWeeklies(from,to) {
  weeklySession();
  const epoch=runtime.sessionEpoch,had=weeklyCovered&&Date.now()-weeklyCovered.at<WEEKLY_FRESH_MS?weeklyCovered:null;
  if(weekliesLoaded(from,to))return Promise.resolve(false);
  if(weeklyAsking)return weeklyAsking.then(()=>readWeeklies(from,to));
  const grow=had&&had.to>=to&&from<had.from&&to>=shiftDate(had.from,-1);
  const end=grow?shiftDate(had.from,-1):to,before=JSON.stringify([...weeklyRows]);
  const job=weeklyAsking=(async()=>{
    const found=[];
    // 日记或月稿很早时，先看周稿目录，跳过整年没有周稿的空档。短区间仍直接读取。
    const weeks=from<shiftDate(end,-2*WEEKLY_SPAN-1) ?
      (await apiNetwork(weeklyPath)).items.map(row=>row.week).filter(week=>week>=from&&week<=end).sort():null;
    for(let last=weeks?weeks.at(-1):end;last>=from;) {
      if(epoch!==runtime.sessionEpoch)return false;
      const first=shiftDate(last,-WEEKLY_SPAN)>from?shiftDate(last,-WEEKLY_SPAN):from;
      found.push(...(await apiNetwork(weeklyPath+'?from='+first+'&to='+last)).items);
      if(first===from)break;
      if(weeks)while(weeks.length&&weeks.at(-1)>=first)weeks.pop();
      last=weeks?weeks.at(-1):shiftDate(first,-1);
    }
    if(epoch!==runtime.sessionEpoch)return false;
    // 这一段里网站上没有的（换了账号以外不会发生）也不留，免得显示已经不在的。
    for(const week of [...weeklyRows.keys()])if(week>=from&&week<=end)weeklyRows.delete(week);
    found.forEach(weeklyKeep);
    weeklyCovered={from,to:grow?had.to:to,at:grow?had.at:Date.now()};
    return JSON.stringify([...weeklyRows])!==before;
  })().catch(()=>false).finally(()=>{if(weeklyAsking===job)weeklyAsking=null;});
  return job;
}
function weeklySaved(row) {
  weeklySession();
  weeklyKeep(row);
  for(const listener of weeklyWatchers)listener();
}

// 从日记列表点开的那一条周总结：先看全文，点「编辑」能改。known 是列表已经读到的那一版，有它就不再问网站。
// 写周总结、挑往期的面板 2026-12-20 起不放在网页上，助理走接口。
export async function openWeekly(week,known=null) {
  openModal('周小结 · '+weeklyRange(week),'<div id="weekly" class="dj-summary-reader">正在读取…</div>');
  const box=document.querySelector('#weekly'),epoch=runtime.sessionEpoch;
  const active=()=>box.isConnected&&epoch===runtime.sessionEpoch;
  if(weeklyUnsavedEpoch!==epoch) { weeklyUnsaved.clear(); weeklyUnsavedEpoch=epoch; }
  try {
    const data=known?{week,markdown:known.markdown,version:known.version}:await apiNetwork(weeklyPath+'?week='+week);
    if(!active())return;
    // 刚读到的和列表里记着的不是同一版：列表跟着换。
    if(!known&&data.version&&(weeklySession(),weeklyRows.get(week)?.version!==data.version))weeklySaved(data);
    function edit() {
      box.innerHTML=`<form><textarea class="input" rows="12" aria-label="周总结" placeholder="写下这一周，支持 Markdown" required></textarea>
        <p role="alert"></p><div class="form-actions"><button type="button" class="btn">取消</button><button class="btn primary">保存</button></div></form>`;
      const field=box.querySelector('textarea'),save=box.querySelector('.primary');
      const kept=weeklyUnsaved.get(week);
      field.value=kept?kept.text:data.markdown;
      if(kept&&kept.version!==data.version)box.querySelector('[role=alert]').textContent='这是上次没存上的字。网站上已有更新的一版，核对后再保存。';
      field.oninput=()=>weeklyUnsaved.set(week,{version:data.version,text:field.value});
      box.querySelector('button').onclick=()=>{
        weeklyUnsaved.delete(week);
        if(data.version)show(data);
        else closeModal();
      };
      box.querySelector('form').onsubmit=async event=>{
        event.preventDefault();
        if(!active()||save.disabled)return;
        save.disabled=field.readOnly=true;
        try {
          const saved=await apiNetwork(weeklyPath,{method:'POST',body:{week,markdown:field.value,version:data.version}});
          weeklyUnsaved.delete(week);
          weeklySaved(saved);
          if(active())show(saved);
        } catch(error) {
          if(!active())return;
          // 列表里那一版旧了（别处刚改过）：重新读最新的，没存上的字留着，核对后再存。
          if(known&&error.status===409)void openWeekly(week);
          else box.querySelector('[role=alert]').textContent=error.message;
        } finally {save.disabled=field.readOnly=false;}
      };
    }
    function show(row) {
      Object.assign(data,row);
      box.innerHTML=renderVoiceSummary(markdownSections(data.markdown))+'<div class="form-actions"><button class="btn primary">编辑</button></div>';
      box.querySelector('.primary').onclick=edit;
    }
    if(data.version&&!weeklyUnsaved.has(week))show(data);else edit();
  } catch(error) {if(active())box.textContent=error.message;}
}

// 只能记在录制当天或前一天：和录音时的规则一样，归档到 Drive 的程序也只认这两天。
export function moveVoice(item,done,written=false) {
  const started=typeof item.started_at==='number'?item.started_at:Date.parse(item.started_at);
  if(!Number.isFinite(started))return;
  const recorded=new Date(started+8*3600000).toISOString().slice(0,10);
  const epoch=runtime.sessionEpoch;
  openModal('改归属日期',`<form id="move-voice">
    <label class="form-field">归属日期${weeklyDateField('归属日期',item.business_day,recorded,shiftDate(recorded,-1))}</label>
    <button type="button" class="btn small">选回录制当天 · ${weeklyChinese(recorded)}</button>
    <p class="hint">只能记在录制当天或前一天。${written?'这段已经写进这天的日记正文，改期后正文里那份不会搬走，两天都会看到。':''}</p>
    <p role="alert"></p><div class="form-actions"><button class="btn primary">保存</button></div></form>`);
  const form=document.querySelector('#move-voice'),field=form.querySelector('input'),save=form.querySelector('.primary');
  const update=weeklyWireDate(field);
  form.querySelector('button').onclick=()=>{field.value=recorded;update();};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(save.disabled||epoch!==runtime.sessionEpoch)return;
    save.disabled=true;
    try {
      const {date}=await apiNetwork('/assistant/recording-date',{method:'POST',body:{id:item.id,version:item.version,date:field.value}});
      if(!form.isConnected||epoch!==runtime.sessionEpoch)return;
      closeModal();
      void checkVoiceDays(true).catch(()=>{});
      done(date);
    } catch(error) {form.querySelector('[role=alert]').textContent=error.message;}
    finally {save.disabled=false;}
  };
}
