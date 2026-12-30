// 鱼搭子聊天几份测试共用的合成网站：登录、开通设备、接单台签名。全部合成数据。
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import worker from '../dist/server/index.js';
import {fixture,PASSWORD,USERNAME} from './harness.mjs';

export const pair=()=>{const keys=generateKeyPairSync('ed25519');return {keys,pub:keys.publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('base64')};};
export const approverKeys=pair(),chatApprover=pair(),deskKeys=pair(),DESK_PATH='/api/v1/buddy/chat/desk';
export const ON={aya:'all',erha:'all'};

export async function chatSite(t,more={}) {
  const app=await fixture(t),origin=app.origin,owner=(await app.db.prepare('SELECT id FROM matrix_users LIMIT 1').first()).id;
  const env={DB:app.db,SITE_ORIGIN:origin,LOGIN_REQUIRED:'1',DAILY_NOTES_OWNER_ID:owner,MEMOS_OWNER_ID:owner,PUBLIC_BUSINESS_USER_ID:owner,
    PUBLIC_BUSINESS_ACCOUNT_IDS:'[]',AYAH_APPROVER_PUBLIC:approverKeys.pub,BUDDY_CHAT_APPROVER_PUBLIC:chatApprover.pub,BUDDY_CHAT_DESK_PUBLIC:deskKeys.pub,...more};
  const call=async(path,{method='GET',body,raw,headers={}}={})=>{
    const h=new Headers(headers);if(body!==undefined||raw!==undefined)h.set('Content-Type','application/json');
    const r=await worker.fetch(new Request(origin+path,{method,headers:h,redirect:'manual',body:raw??(body===undefined?undefined:JSON.stringify(body))}),env);
    const text=await r.text();let json;try {json=JSON.parse(text);} catch {}
    return {status:r.status,headers:r.headers,json,data:json?.data,code:json?.error?.code,text};
  };
  const approve=async(code,action='approve',scope,challenge,key=scope==='buddy-chat'?chatApprover:approverKeys)=>{
    if(scope==='buddy-chat'&&action==='approve'&&challenge===undefined) {
      const show=await approve(code,'show',scope);
      if(show.status!==200)return show;
      challenge=show.data.challenge;
    }
    const raw=JSON.stringify({action,code,...(scope?{scope}:{}),...(challenge?{challenge}:{})}),at=Date.now(),target=origin+'/api/v1/auth/ayah-devices/approver';
    return call('/api/v1/auth/ayah-devices/approver',{method:'POST',raw,headers:{'X-Ayah-Signature':'t='+at+',sig='+
      sign(null,Buffer.from(['POST',target,at,raw].join('\n')),key.keys.privateKey).toString('base64')}});
  };
  /** 一次网页登录就是一台设备。chat：顺手把「鱼搭子聊天」这个范围开通。 */
  const device=async({chat=false,ayah=false}={})=>{
    const r=await call('/api/v1/auth/login',{method:'POST',headers:{Origin:origin},body:{username:USERNAME,password:PASSWORD}});assert.equal(r.status,200,r.text);
    const cookie=r.headers.get('set-cookie').split(';')[0];
    const web=(method,path,body,extra={})=>call('/api/v1'+path,{method,body,headers:{Origin:origin,Cookie:cookie,'X-Public-Business':'1',...extra}});
    const me={cookie,web,
      chat:(method,path='',body,grant=me.grant,extra={})=>web(method,'/buddy/chat'+path,body,{'X-Buddy-Chat':'1','X-Buddy-Grant':grant||'',...extra}),
      say:(who,text,id=randomUUID())=>me.chat('POST','/'+who,{id,text}),
      open:async(base='/auth/buddy-chat-devices')=>{const code=(await web('POST',base+'/apply',{})).data.code;
        assert.equal((await approve(code,'approve',base.includes('chat')?'buddy-chat':undefined)).status,200);
        if(base.includes('chat'))me.grant=(await web('GET',base)).data.grant;
        return code;}};
    if(chat)await me.open();
    if(ayah)await me.open('/auth/ayah-devices');
    return me;
  };
  let clock=0;
  const desk=(body,{at=clock=Math.max(clock+1,Date.now()),key=deskKeys.keys.privateKey,target=origin+DESK_PATH,sent,headers={}}={})=>{
    const raw=JSON.stringify(body);
    return call(DESK_PATH,{method:'POST',raw:sent??raw,headers:{'X-Buddy-Desk-Signature':'t='+at+',sig='+
      sign(null,Buffer.from(['POST',target,at,raw].join('\n')),key).toString('base64'),...headers}});
  };
  const pull=(on=ON,slots={aya:[0,1],erha:[0,1]})=>desk({op:'pull',on,slots});
  /** 接单台取走一句：返回轮次编号。 */
  const take=async id=>{const turn=randomUUID(),r=await desk({op:'claim',id,turn});assert.equal(r.status,200,r.text);return turn;};
  const rows=async()=>(await app.db.prepare("SELECT * FROM matrix_buddy_chat WHERE role IN ('me','buddy','mark') ORDER BY created_at,rowid").all()).results;
  const revision=async()=>(await app.db.prepare('SELECT revision FROM matrix_control WHERE id=1').first()).revision;
  return {app,env,origin,owner,call,approve,device,desk,pull,take,rows,revision};
}
