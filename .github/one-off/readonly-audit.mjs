// 一次性只读查询（2026-12-17）：最近 10 天正式库各表的增删改时间分布、登录与凭证情况、流量来源。
// 只发 SELECT 和只读的统计查询；整份结果先压缩再加密（RSA-OAEP 包 AES-256-GCM），公开日志里只有密文和状态码。
// 这个文件和整个临时分支用完就删。
import {createCipheriv,publicEncrypt,randomBytes,constants} from 'node:crypto';
import {gzipSync} from 'node:zlib';

const API='https://api.cloudflare.com/client/v4';
const env=process.env;
const account=env.CLOUDFLARE_ACCOUNT_ID||'',token=env.CLOUDFLARE_API_TOKEN||'',worker=env.CLOUDFLARE_WORKER_NAME||'';
const PUB=`-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAtugBvZulHCkbokk9Wlv1
Gkh8Te09wgnqzoQHt8Sc8Bso2//FPYlqhEg15lZFEufxhUWugwwiLCvM5SOpVd6I
GTxXQOkzdGOz6ev74M09Tso6vNkKHlb9PiqMXZyC8QWVaP7rq9S9zJOnFBAZp7hO
BZ1MxfL1Dk1yarpuUnHoPJGTd5GSbUgZ+ywjY2FA1KPh2LCQf8LvHGD7sF90Z5YW
7Zd7vKMIaeiAiUzXMfa8QbALVYc2xynBi9THFIl+r4ZTKBPobVVMrSG+66YYINXi
4E8qsF0jNp9FHwp72G0XiSKtN+tDg3Dp0ipNXTnP86/i5OvE3Q4JRO+IikUWMn5w
EfpVTtNNM+4yQy4tp19HXZ68wZmnnaJ2A3/Lu4uG4cQBc1tgRORLvfXY/zdj2Um0
qoACRUuUADcpXrZ1trxJNHugZNHPTia3gYrjyuojxv7CqiV/CQCJAxqA6YMrbi30
H7C+a2qiwwcZT3umM+cam8OHQardZHq5vBEqfE/w1k+RAgMBAAE=
-----END PUBLIC KEY-----`;
const SINCE_BJ='2026-12-07 00:00:00';
const SINCE_UTC_ISO='2026-12-06T16:00:00.000Z';
const out={started:new Date().toISOString(),errors:[],d1:{},cf:{}};
let d1Path=null,allowed=()=>false;
const status=[];

async function call(path,{method='GET',body,base=API}={}) {
  if(method!=='GET'&&!allowed(path,method,body))throw new Error('WRITE_GUARD');
  const headers={authorization:'Bearer '+token,accept:'application/json'};
  if(typeof body==='string')headers['content-type']='application/json';
  let response;
  try {response=await fetch(base+path,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(90000)});}
  catch(error) {return {ok:false,http:0,detail:String(error?.name||'fetch')};}
  let json;try {json=JSON.parse(await response.text());} catch {return {ok:false,http:response.status};}
  if(json?.success===false||json?.errors?.length&&!json?.data)return {ok:false,http:response.status,errors:json?.errors};
  return {ok:response.ok,http:response.status,result:json.result??json.data??json,json};
}
let queries=0,rowsRead=0;
async function select(sql,params=[]) {
  if(!/^\s*SELECT\s/i.test(sql)||sql.includes(';'))throw new Error('SELECT_ONLY');
  const body=JSON.stringify({sql,params});
  allowed=(p,m,b)=>p===d1Path&&m==='POST'&&b===body;
  try {
    queries++;
    const r=await call(d1Path,{method:'POST',body});
    if(!r.ok)return {error:{http:r.http,errors:r.errors}};
    const first=r.result?.[0];
    rowsRead+=first?.meta?.rows_read||0;
    return {rows:first?.results||[],rows_read:first?.meta?.rows_read??null};
  } finally {allowed=()=>false;}
}
const bj=col=>`(CASE WHEN typeof(${col}) IN ('integer','real') THEN (CASE WHEN ${col}>100000000000 THEN datetime(${col}/1000,'unixepoch','+8 hours') ELSE datetime(${col},'unixepoch','+8 hours') END) WHEN typeof(${col})='text' THEN datetime(${col},'+8 hours') END)`;
const CATEGORICAL=['id','user_id','category','source','mode','status','kind','device','actor','action','visibility','platform','type','audio_store','period','recurrence','completed','date','group_id','label_id','note_entry_id','account_id','entity_id'];
function columnsOf(sql) {
  const cols=[];
  for(const line of String(sql||'').split(/\n|,(?=\s*[`"]?[a-z_]+[`"]?\s+(?:text|integer|real|blob|numeric))/i)) {
    const m=/^\s*[`"]?([a-z_][a-z0-9_]*)[`"]?\s+(text|integer|real|blob|numeric)\b/i.exec(line);
    if(m&&!['constraint','primary','unique','check','foreign'].includes(m[1].toLowerCase()))cols.push(m[1]);
  }
  return [...new Set(cols)];
}

async function d1() {
  const deployments=await call(`/accounts/${account}/workers/scripts/${worker}/deployments?per_page=1`);
  const dep=deployments.result?.deployments?.[0];
  const active=dep?.versions?.length===1?dep.versions[0].version_id:null;
  status.push({step:'deployment',http:deployments.http,ok:Boolean(active)});
  const version=await call(`/accounts/${account}/workers/scripts/${worker}/versions/${active}`);
  const bindings=version.result?.resources?.bindings||[];
  const db=bindings.find(b=>b.type==='d1'&&b.name==='DB');
  out.version={id:active,number:version.result?.number,commit:version.result?.annotations?.['workers/commit_sha']||null,
    switches:Object.fromEntries(bindings.filter(b=>b.type==='plain_text').map(b=>[b.name,b.text])),
    secrets:bindings.filter(b=>b.type==='secret_text').map(b=>b.name),other:bindings.filter(b=>!['plain_text','secret_text'].includes(b.type)).map(b=>b.type+':'+b.name)};
  const settings=await call(`/accounts/${account}/workers/scripts/${worker}/script-settings`);
  out.scriptSettings={http:settings.http,observability:settings.result?.observability??null,logpush:settings.result?.logpush??null};
  if(!db?.id)throw new Error('DB_BINDING');
  d1Path=`/accounts/${account}/d1/database/${db.id}/query`;
  const master=await select("SELECT name,sql FROM sqlite_master WHERE type='table' AND name LIKE 'matrix_%' ORDER BY name");
  const tables=master.rows||[];
  out.d1.tables=tables.map(t=>t.name);
  // 固定的几张：账号、会话、凭证、登录尝试、控制行。
  out.d1.users=await select("SELECT id,username,created_at,substr(password_hash,1,instr(password_hash,'$')) AS algo FROM matrix_users");
  out.d1.sessions=await select('SELECT user_id,expires_at FROM matrix_sessions');
  out.d1.api_keys=await select('SELECT id,name,account_ids_json,permissions_json,created_at,revoked_at,last_used_at FROM matrix_api_keys');
  out.d1.login_attempts=await select('SELECT bucket,attempts,window_start FROM matrix_login_attempts');
  out.d1.control=await select('SELECT initialized,revision FROM matrix_control');
  const top=(await select('SELECT max(rowid) AS top FROM matrix_audit')).rows?.[0]?.top??0;
  out.d1.audit_top=top;
  out.d1.audit_recent=await select(`SELECT rowid AS rid,actor,action,entity_id,created_at,length(detail_json) AS dlen,
    (SELECT group_concat(key) FROM json_each(CASE WHEN json_valid(detail_json) AND json_type(detail_json)='object' THEN detail_json ELSE '{}' END)) AS dkeys
    FROM matrix_audit WHERE rowid>? AND created_at>=? ORDER BY rowid LIMIT 20000`,[Math.max(0,top-60000),SINCE_UTC_ISO]);
  if(top<=500000)out.d1.audit_auth_all=await select("SELECT rowid AS rid,actor,action,entity_id,created_at FROM matrix_audit WHERE action LIKE 'auth.%' OR action LIKE 'api_key.%' OR action LIKE 'ai-keys%' ORDER BY rowid");
  out.d1.idempotency_recent=await select(`SELECT actor,substr(key,1,instr(key,':')) AS key_prefix,status,${bj('created_at')} AS bj_created FROM matrix_idempotency WHERE ${bj('created_at')}>=? ORDER BY created_at LIMIT 20000`,[SINCE_BJ]);
  out.d1.per_table={};
  for(const {name,sql} of tables) {
    if(['matrix_audit','matrix_idempotency','matrix_sessions','matrix_users','matrix_api_keys','matrix_login_attempts','matrix_control'].includes(name))continue;
    if(!/^matrix_[a-z0-9_]+$/.test(name))continue;
    const cols=columnsOf(sql),times=cols.filter(c=>/_at$/.test(c));
    if(!times.length){out.d1.per_table[name]={skipped:'no _at columns',cols};continue;}
    const picks=cols.filter(c=>CATEGORICAL.includes(c));
    const features=[];
    for(const c of ['text','body','content','title','transcript','note'])if(cols.includes(c))features.push(`length(${c}) AS len_${c}`,`instr(lower(${c}),'http')>0 AS link_${c}`);
    const selectList=[...picks.map(c=>'"'+c+'"'),...features,...times.map(c=>bj('"'+c+'"')+' AS "bj_'+c+'"')].join(',');
    const where=times.map(c=>bj('"'+c+'"')+'>=?').join(' OR ');
    out.d1.per_table[name]=await select(`SELECT ${selectList} FROM "${name}" WHERE ${where} LIMIT 6000`,times.map(()=>SINCE_BJ));
  }
}

async function cf() {
  const zones=await call('/zones?name=haoduoyu.xyz');
  const zone=Array.isArray(zones.result)?zones.result[0]:null;
  out.cf.zone={http:zones.http,found:Boolean(zone?.id),plan:zone?.plan?.legacy_id||zone?.plan?.name||null,errors:zones.errors||null};
  if(!zone?.id)return;
  const gql=async(query,variables)=>{
    if(/\bmutation\b/i.test(query))throw new Error('READ_ONLY_GRAPHQL');
    const body=JSON.stringify({query,variables});
    allowed=(p,m,b)=>p==='/graphql'&&m==='POST'&&b===body;
    try {return await call('/graphql',{method:'POST',body});} finally {allowed=()=>false;}
  };
  const settings=await gql(`query($z:String!){viewer{zones(filter:{zoneTag:$z}){settings{httpRequestsAdaptiveGroups{enabled maxDuration notOlderThan maxPageSize availableFields}}}}}`,{z:zone.id});
  const s=settings.result?.viewer?.zones?.[0]?.settings?.httpRequestsAdaptiveGroups;
  out.cf.adaptive={http:settings.http,errors:settings.errors||settings.json?.errors||null,enabled:s?.enabled??null,maxDuration:s?.maxDuration??null,notOlderThan:s?.notOlderThan??null,maxPageSize:s?.maxPageSize??null,fields:s?.availableFields??null};
  if(!s?.enabled)return;
  const now=Date.now(),oldest=now-Math.max(3600,(s.notOlderThan||86400)-600)*1000,step=Math.max(3600,(s.maxDuration||86400))*1000;
  const want=['clientIP','clientCountryName','clientAsn','userAgent','clientRequestHTTPMethodName','clientRequestPath','datetimeHour','edgeResponseStatus'];
  const fields=want.filter(f=>!s.availableFields||s.availableFields.includes(f));
  const limit=Math.min(5000,s.maxPageSize||1000);
  out.cf.windows=[];
  for(let from=Math.max(oldest,now-10*86400000);from<now;from+=step) {
    const to=Math.min(now,from+step);
    const q=`query($z:String!,$from:Time!,$to:Time!){viewer{zones(filter:{zoneTag:$z}){
      writes:httpRequestsAdaptiveGroups(limit:${limit},filter:{datetime_geq:$from,datetime_lt:$to,clientRequestHTTPMethodName_in:["POST","PUT","PATCH","DELETE"]},orderBy:[count_DESC]){count dimensions{${fields.join(' ')}}}
      visitors:httpRequestsAdaptiveGroups(limit:${limit},filter:{datetime_geq:$from,datetime_lt:$to},orderBy:[count_DESC]){count dimensions{${fields.filter(f=>!['clientRequestPath','datetimeHour','edgeResponseStatus','clientRequestHTTPMethodName'].includes(f)).join(' ')}}}
    }}}`;
    const r=await gql(q,{z:zone.id,from:new Date(from).toISOString(),to:new Date(to).toISOString()});
    const z=r.result?.viewer?.zones?.[0];
    out.cf.windows.push({from:new Date(from).toISOString(),to:new Date(to).toISOString(),http:r.http,errors:r.errors||r.json?.errors||null,writes:z?.writes??null,visitors:z?.visitors??null});
  }
}

function seal(value) {
  const key=randomBytes(32),iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);
  const data=Buffer.concat([c.update(gzipSync(Buffer.from(JSON.stringify(value)))),c.final()]),tag=c.getAuthTag();
  const wrapped=publicEncrypt({key:PUB,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},key);
  const head=Buffer.alloc(2);head.writeUInt16BE(wrapped.length);
  return Buffer.concat([head,wrapped,iv,tag,data]).toString('base64');
}
try {await d1();} catch(error) {out.errors.push('d1:'+String(error?.message||error));}
try {await cf();} catch(error) {out.errors.push('cf:'+String(error?.message||error));}
out.finished=new Date().toISOString();out.queries=queries;out.rows_read=rowsRead;
console.log(JSON.stringify({status,queries,rows_read:rowsRead,errors:out.errors.length}));
const blob=seal(out),size=8000,n=Math.ceil(blob.length/size);
for(let i=0;i<n;i++)console.log('ENC '+(i+1)+'/'+n+' '+blob.slice(i*size,(i+1)*size));
