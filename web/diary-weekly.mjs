import {apiNetwork} from './core/api.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {runtime} from './core/state.mjs';
import {e} from './core/dom.mjs';
import {openModal,closeModal} from './ui/modal.mjs';
import {shiftDate} from './diary-data.mjs';
import {checkVoiceDays} from './diary-book.mjs';
import {renderVoiceSummary} from './summary-markdown.mjs';
import {markdownSections} from '../shared/diary-voice.mjs';

// 顶层名字都带前缀：打包成一个文件后，和别的模块重名会让对方的变量被改号。
const weeklyMonday=date=>shiftDate(date,-((new Date(date).getUTCDay()+6)%7));
const weeklyRange=week=>week+' 至 '+shiftDate(week,6);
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

export async function openWeekly(week='') {
  const today=dailyNotesToday();
  openModal(week?weeklyRange(week):'周总结','<div id="weekly">正在读取…</div>');
  const box=document.querySelector('#weekly'),epoch=runtime.sessionEpoch;
  const active=()=>box.isConnected&&epoch===runtime.sessionEpoch;
  if(weeklyUnsavedEpoch!==epoch) { weeklyUnsaved.clear(); weeklyUnsavedEpoch=epoch; }
  try {
    const data=await apiNetwork(weeklyPath+(week?'?week='+week:''));
    if(!active())return;
    if(!week) {
      box.innerHTML=`<form class="form-actions">${weeklyDateField('选这一周的任一天',today,today)}
        <button class="btn primary">查看或写总结</button></form>
        <div class="dj-menu">${data.items.map(row=>`<button class="dj-menu-item" data-week="${row.week}">${weeklyRange(row.week)}</button>`).join('')}</div>`;
      weeklyWireDate(box.querySelector('input'));
      box.querySelector('form').onsubmit=event=>{
        event.preventDefault();
        void openWeekly(weeklyMonday(box.querySelector('input').value));
      };
      box.onclick=event=>{if(event.target.dataset.week)void openWeekly(event.target.dataset.week);};
      return;
    }
    function edit() {
      box.innerHTML=`<form><textarea class="input" rows="12" aria-label="周总结" placeholder="写下这一周，支持 Markdown" required></textarea>
        <p role="alert"></p><div class="form-actions"><button type="button" class="btn">取消</button><button class="btn primary">保存</button></div></form>`;
      const field=box.querySelector('textarea'),save=box.querySelector('.primary');
      const kept=weeklyUnsaved.get(week);
      field.value=kept?kept.text:data.markdown;
      if(kept&&kept.version!==data.version)box.querySelector('[role=alert]').textContent='这是上次没存上的字。网站上已有更新的一版，核对后再保存。';
      field.oninput=()=>weeklyUnsaved.set(week,{version:data.version,text:field.value});
      box.querySelector('button').onclick=()=>{weeklyUnsaved.delete(week);void openWeekly(data.version?week:'');};
      box.querySelector('form').onsubmit=async event=>{
        event.preventDefault();
        if(!active()||save.disabled)return;
        save.disabled=field.readOnly=true;
        try {
          const saved=await apiNetwork(weeklyPath,{method:'POST',body:{week,markdown:field.value,version:data.version}});
          weeklyUnsaved.delete(week);
          if(active())show(saved);
        } catch(error) {
          if(active())box.querySelector('[role=alert]').textContent=error.message;
        } finally {save.disabled=field.readOnly=false;}
      };
    }
    function show(row) {
      Object.assign(data,row);
      box.innerHTML=renderVoiceSummary(markdownSections(data.markdown))+
        '<div class="form-actions"><button class="btn">往期</button><button class="btn primary">编辑</button></div>';
      box.querySelector('.form-actions .btn').onclick=()=>openWeekly();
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
