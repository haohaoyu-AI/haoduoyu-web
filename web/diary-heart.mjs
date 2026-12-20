// Private journal entries are never sent to the offline outbox or persisted in local storage.
import {apiNetwork} from './core/api.mjs';
import {state} from './core/state.mjs';
import {openModal,closeModal} from './ui/modal.mjs';

const path='/assistant/heart-dialogue';
const headers=() => ({'X-Diary-Owner':state.me?.recordingScope || 'unverified'});
export const readHeart=(date,signal) => apiNetwork(path+'?date='+date,{signal,headers:headers()});
export const readHeartDates=signal => apiNetwork(path+'?index=1',{signal,headers:headers()});

export function openHeartEditor({date,active,pending,keep,accept}) {
  openModal(date+' · 添加心灵交流',`<form id="heart-editor">
    <label class="form-field">标题（可选）<input class="input" name="title" maxlength="80" autocomplete="off"></label>
    <label class="form-field">内容<textarea class="input" name="text" rows="8" maxlength="8000" required></textarea></label>
    <p class="hint">单独记在这一天，不会修改日记原文。</p>
    <p role="alert"></p><div class="form-actions"><button class="btn primary" type="submit">保存</button></div>
  </form>`);
  const form=document.querySelector('#heart-editor'),{title,text}=form.elements,save=form.querySelector('.primary');
  const errorLine=form.querySelector('[role=alert]');
  const here=()=>form.isConnected&&active();
  let attempt=pending;
  if(attempt) {
    title.value=attempt.title;
    text.value=attempt.text;
    title.readOnly=text.readOnly=true;
    save.textContent='核对并重试';
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    if(!here()||save.disabled)return;
    if(!attempt) {
      if(!text.value.trim()) {errorLine.textContent='请先写下内容。'; text.focus(); return;}
      attempt={date,title:title.value.trim(),text:text.value.trim(),save_id:crypto.randomUUID()};
      keep(attempt);
    }
    save.disabled=title.readOnly=text.readOnly=true;
    errorLine.textContent='';
    try {
      const entry=await apiNetwork(path,{method:'POST',body:attempt,headers:headers()});
      if(!active())return;
      if(entry?.id!==attempt.save_id || entry.date!==date)throw new Error('没收到完整回执');
      keep(null);
      if(here())closeModal();
      accept(entry);
    } catch(error) {
      // A timeout or missing response never means the write did not land.
      // Keep the exact attempted text/UUID for a manual retry, even if the editor was closed.
      if(!here())return;
      if(error.status===400||error.status===413) {
        keep(null); attempt=null;
        title.readOnly=text.readOnly=false;
        save.textContent='保存';
        errorLine.textContent=error.message;
      } else {
        save.textContent='核对并重试';
        errorLine.textContent='还没确认保存结果。请联网后用原内容重试，不会重复添加。';
      }
    } finally {if(here())save.disabled=false;}
  };
  return form;
}
