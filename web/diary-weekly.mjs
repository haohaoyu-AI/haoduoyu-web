import {apiNetwork} from './core/api.mjs';
import {dailyNotesToday} from './core/daily-notes-state.mjs';
import {runtime} from './core/state.mjs';
import {e} from './core/dom.mjs';
import {openModal,closeModal} from './ui/modal.mjs';
import {shiftDate} from './diary-data.mjs';
import {checkVoiceDays} from './diary-book.mjs';
import {renderVoiceSummary} from './summary-markdown.mjs';
import {markdownSections} from '../shared/diary-voice.mjs';

const monday=date=>shiftDate(date,-((new Date(date).getUTCDay()+6)%7));
const range=week=>week+' 至 '+shiftDate(week,6);
const path='/assistant/weekly';

export async function openWeekly(week='') {
  const today=dailyNotesToday();
  openModal(week?range(week):'周总结','<div id="weekly">正在读取…</div>');
  const box=document.querySelector('#weekly'),epoch=runtime.sessionEpoch;
  const active=()=>box.isConnected&&epoch===runtime.sessionEpoch;
  try {
    const data=await apiNetwork(path+(week?'?week='+week:''));
    if(!active())return;
    if(!week) {
      box.innerHTML=`<form class="form-actions"><input class="input" aria-label="选这一周的任一天" type="date" required max="${today}" value="${today}">
        <button class="btn primary">查看或写总结</button></form>
        <div class="dj-menu">${data.items.map(row=>`<button class="dj-menu-item" data-week="${row.week}">${range(row.week)}</button>`).join('')}</div>`;
      box.querySelector('form').onsubmit=event=>{
        event.preventDefault();
        void openWeekly(monday(box.querySelector('input').value));
      };
      box.onclick=event=>{if(event.target.dataset.week)void openWeekly(event.target.dataset.week);};
      return;
    }
    function edit() {
      box.innerHTML=`<form><textarea class="input" rows="12" aria-label="周总结" placeholder="写下这一周，支持 Markdown" required></textarea>
        <p role="alert"></p><div class="form-actions"><button type="button" class="btn">取消</button><button class="btn primary">保存</button></div></form>`;
      const field=box.querySelector('textarea'),save=box.querySelector('.primary');
      field.value=data.markdown;
      box.querySelector('button').onclick=()=>openWeekly(data.version?week:'');
      box.querySelector('form').onsubmit=async event=>{
        event.preventDefault();
        if(!active()||save.disabled)return;
        save.disabled=field.readOnly=true;
        try {
          const saved=await apiNetwork(path,{method:'POST',body:{week,markdown:field.value,version:data.version}});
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
      box.querySelector('button').onclick=()=>openWeekly();
      box.querySelector('.primary').onclick=edit;
    }
    if(data.version)show(data);else edit();
  } catch(error) {if(active())box.textContent=error.message;}
}

export function moveVoice(item,done) {
  const chinese=date=>date?date.replace("-", "年").replace("-", "月")+"日":"请选择日期";
  const recorded=new Date(item.started_at+8*3600000).toISOString().slice(0,10);
  const epoch=runtime.sessionEpoch;
  openModal('改归属日期',`<form id="move-voice">
    <label class="form-field">归属日期<span class="input move-date"><span aria-hidden="true"></span>
      <input aria-label="归属日期" type="date" max="${dailyNotesToday()}" required value="${e(item.business_day)}"></span></label>
    <button type="button" class="btn small">选回录制当天 · ${chinese(recorded)}</button>
    <p role="alert"></p><div class="form-actions"><button class="btn primary">保存</button></div></form>`);
  const form=document.querySelector('#move-voice'),field=form.querySelector('input'),save=form.querySelector('.primary');
  const update=()=>{field.previousElementSibling.textContent=chinese(field.value);};
  field.oninput=field.onchange=update;
  field.onclick=()=>{try {field.showPicker?.();} catch { /* 系统自行打开日期选择器。 */ }};
  update();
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
