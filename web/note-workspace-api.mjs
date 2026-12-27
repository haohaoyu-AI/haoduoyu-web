import {state,runtime} from './core/state.mjs';
import {apiNetwork} from './core/api.mjs';
import {requestAbort} from './core/requests.mjs';

export function noteScope(){
  const me=state.me;
  return me?.login&&me.publicBusiness&&me.recordingScope?
    [runtime.sessionEpoch,me.id,me.recordingScope].join(':'):'';
}
export function assertNoteScope(scope){
  if(!scope||scope!==noteScope())throw requestAbort();
}
export const validNoteId=id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
export async function workspaceCall(query,body,{scope=noteScope(),context,signal,silent=false}={}) {
  assertNoteScope(scope);
  const result=await apiNetwork('/ideas/organize'+(query?'?'+new URLSearchParams(query):''),{
    headers:{'X-Note-Owner':state.me.recordingScope},context,signal,silent,cache:'no-store',
    ...(body?{method:'POST',body}:{})});
  assertNoteScope(scope);
  return result;
}
let opener=null;
export function installNoteOpener(fn){opener=fn;}
export function organizeSource(id,options={}){
  if(!validNoteId(id)||!noteScope()||!opener)return false;
  opener(id,options);
  return true;
}
