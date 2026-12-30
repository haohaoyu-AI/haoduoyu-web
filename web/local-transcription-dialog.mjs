import {localTranscriptionFirst} from './local-transcription-pref.mjs';
let opened = null;
export function localTranscriptionButton({compact=false}={}) {
  const first=localTranscriptionFirst();
  return `<button type="button" class="btn ${first?'primary':''}" data-rl-action="local-transcribe">${compact?'本地转文字':first?'本地转文字（首选）':'本地转文字（备用）'}</button>`;
}
export function closeLocalTranscription() {
  if(!opened)return;
  const dialog=opened;
  opened=null;
  try{dialog.close();}catch{}
  dialog.remove();
}
export function openLocalTranscription({title='',urls=[]}={}) {
  closeLocalTranscription();
  const dialog=document.createElement('dialog');
  dialog.className='local-asr-dialog';
  dialog.setAttribute('aria-label','TinyASR 本地转写');
  const bar=document.createElement('div');bar.className='local-asr-dialog-bar';
  const heading=document.createElement('strong');heading.textContent='本地转写（TinyASR）';
  const close=document.createElement('button');close.className='btn';close.type='button';close.textContent='关闭';
  close.addEventListener('click',closeLocalTranscription);bar.append(heading,close);
  const frame=document.createElement('iframe');frame.title='本地录音转写';
  frame.setAttribute('referrerpolicy','no-referrer');
  frame.addEventListener('load',()=>{
    if(opened!==dialog||!frame.contentWindow)return;
    frame.contentWindow.postMessage({type:'hdy-local-asr-source-v1',title:String(title).slice(0,150),urls},location.origin);
  },{once:true});
  frame.src='/tinyasr-local.html';
  dialog.append(bar,frame);document.body.append(dialog);opened=dialog;
  dialog.addEventListener('cancel',event=>{event.preventDefault();closeLocalTranscription();});
  dialog.addEventListener('close',()=>{if(opened===dialog)closeLocalTranscription();});
  if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
}
