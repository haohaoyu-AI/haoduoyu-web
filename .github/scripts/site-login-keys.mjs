// 网站要登录以后（2026-12-17）：登记主人的一次性设置链接（第一次打开登录 first-setup、以后忘了密码 reset）、
// 后台程序的专用钥匙，或撤销一把（做法见 docs/site-login.md）。
// 这里只收钥匙的 SHA-256（64 位小写十六进制）。钥匙和链接本身在东京生成、只放在东京的私有文件里，不经过 GitHub。
// 仓库是公开的：输入从事件文件里读，不放进步骤的环境变量（那会显示在运行记录里）；日志里只打印编号、种类、到期时间和改了几行。
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const API='https://api.cloudflare.com/client/v4';
const HASH=/^[a-f0-9]{64}$/,ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SETUP_NAME='主人设置链接';
// 和 src/site-login.mjs 的 SERVICE_KINDS 一致（测试核对）：小小鱼、二哈写作、美国服务器备份、东京放日记的工具、美国服务器归档和工作台镜像。
export const SCOPES=Object.freeze(['xiaoxiaoyu','erha','server','diary','recording','replay','archive']);
const INSERT="INSERT INTO matrix_api_keys(id,name,token_hash,account_ids_json,permissions_json,created_at) VALUES(?,?,?,'[]',?,?)";
const audit=(at,action,id,detail)=>({sql:'INSERT INTO matrix_audit(id,actor,action,entity_id,detail_json,created_at) VALUES(?,?,?,?,?,?)',
  params:[randomUUID(),'ops:site-login-keys',action,id,JSON.stringify(detail),at]});

function setupLink(input,now,id,kind) {
  if(!HASH.test(input.sha256||''))throw new Error('TOKEN_SHA256');
  const hours=Number(input.hours||6);
  if(!Number.isInteger(hours)||hours<1||hours>24)throw new Error('HOURS');
  const at=now.toISOString(),expires=new Date(now.getTime()+hours*3600000).toISOString();
  return {expires,statements:[
    // 同一时间只留一个没用过的设置链接：发新的，旧的作废。
    {sql:"UPDATE matrix_api_keys SET revoked_at=? WHERE revoked_at IS NULL AND permissions_json LIKE '[\"owner-setup\"%'",params:[at]},
    {sql:INSERT,params:[id,SETUP_NAME,input.sha256,JSON.stringify(['owner-setup',expires,kind]),at],expect:1},
    audit(at,'auth.setup_link_created',id,{expires_at:expires,kind})]};
}
// 主人核准留下的 AI 连接：逗号或空格隔开的编号，一个都不留写 none。
function keepList(value) {
  const text=String(value||'').trim().toLowerCase();
  if(text==='none')return [];
  const ids=[...new Set(text.split(/[\s,]+/).filter(Boolean))];
  if(!ids.length||ids.some(id=>!ID.test(id)))throw new Error('KEEP');
  return ids;
}

/** 把一次登记变成几条带参数的 SQL；输入不对就抛错（不发任何请求）。 */
export function plan(input,{now=new Date(),id=randomUUID()}={}) {
  const at=now.toISOString(),action=input.action;
  if(action==='first-setup') {
    // 第一次打开登录：先冻住，再发链接。一条一条执行，中途出错时已经做了的只会更严，原样重跑一次就行。
    const keep=keepList(input.keep),link=setupLink(input,now,id,'first');
    return {action,id,expires:link.expires,kept:keep.length,statements:[
      // 旧密码作废（不是 scrypt 格式，怎么输都不对），直到主人用链接设好新的。网站只有一个用户，不是一个就停。
      {sql:"UPDATE matrix_users SET password_hash=? WHERE (SELECT count(*) FROM matrix_users)=1",params:['setup-pending:'+id],expect:1},
      // 以前所有设备的登录、没兑换的授权码作废。
      {sql:'DELETE FROM matrix_sessions',params:[]},
      {sql:"DELETE FROM matrix_api_keys WHERE permissions_json LIKE '[\"mcp-pending\"%'",params:[]},
      // 只留主人核准的 AI 连接；以前在设置页建的老 API 凭证一律作废（真要用再让主人在网站上重建）。
      {sql:"UPDATE matrix_api_keys SET revoked_at=? WHERE revoked_at IS NULL AND permissions_json LIKE '[\"mcp\"%' AND id NOT IN (SELECT value FROM json_each(?))",
        params:[at,JSON.stringify(keep)]},
      {sql:"UPDATE matrix_api_keys SET revoked_at=? WHERE revoked_at IS NULL AND (permissions_json LIKE '[\"read\"%' OR permissions_json LIKE '[\"write\"%')",params:[at]},
      audit(at,'auth.first_setup_frozen',id,{kept_connectors:keep.length}),
      ...link.statements]};
  }
  if(action==='reset') {
    // 以后忘了密码：只发链接，不冻结；主人用链接设好时，以前的登录才一起作废。
    const link=setupLink(input,now,id,'reset');
    return {action,id,expires:link.expires,statements:link.statements};
  }
  if(action==='service') {
    if(!HASH.test(input.sha256||''))throw new Error('TOKEN_SHA256');
    if(!SCOPES.includes(input.scope))throw new Error('SCOPE');
    const name=String(input.name||'').trim();
    if(!name||[...name].length>40||/[\u0000-\u001f\u007f<>]/.test(name))throw new Error('NAME');
    return {action,id,scope:input.scope,statements:[
      {sql:INSERT,params:[id,name,input.sha256,JSON.stringify(['service:'+input.scope]),at],expect:1},
      audit(at,'api_key.created',id,{kind:'service:'+input.scope})]};
  }
  if(action==='revoke') {
    const key=String(input.id||'').trim().toLowerCase();
    if(!ID.test(key))throw new Error('KEY_ID');
    return {action,id:key,statements:[
      {sql:'UPDATE matrix_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL',params:[at,key],expect:1},
      audit(at,'api_key.revoked',key,{})]};
  }
  throw new Error('ACTION');
}

export async function call(token,path,{method='GET',body}={}) {
  const headers={authorization:'Bearer '+token,accept:'application/json',...(body?{'content-type':'application/json'}:{})};
  const response=await fetch(API+path,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(60000)});
  let json=null;try {json=JSON.parse(await response.text());} catch {}
  if(!response.ok||json?.success===false)throw Object.assign(new Error('CLOUDFLARE_'+response.status),{codes:(json?.errors||[]).map(e=>e.code)});
  return json.result;
}
// 正式站现在用的那个版本绑的 D1（不写死库编号，跟着线上走）。
export async function database(token,account,worker) {
  const deployments=await call(token,`/accounts/${account}/workers/scripts/${worker}/deployments?per_page=1`);
  const versions=deployments?.deployments?.[0]?.versions||[];
  if(versions.length!==1)throw new Error('ACTIVE_VERSION');
  const version=await call(token,`/accounts/${account}/workers/scripts/${worker}/versions/${versions[0].version_id}`);
  const db=(version?.resources?.bindings||[]).find(b=>b.type==='d1'&&b.name==='DB');
  if(!db?.id)throw new Error('DB_BINDING');
  return `/accounts/${account}/d1/database/${db.id}/query`;
}

async function main() {
  const env=process.env,out=line=>console.log(JSON.stringify(line));
  const token=env.CLOUDFLARE_API_TOKEN||'',account=env.CLOUDFLARE_ACCOUNT_ID||'',worker=env.CLOUDFLARE_WORKER_NAME||'';
  try {
    if(!token||!/^[a-f0-9]{32}$/.test(account)||!/^[A-Za-z0-9_-]+$/.test(worker))throw new Error('CONFIGURATION');
    const inputs=JSON.parse(readFileSync(env.GITHUB_EVENT_PATH||'','utf8')).inputs||{};
    const work=plan({action:inputs.action,sha256:String(inputs.token_sha256||'').trim(),hours:inputs.hours,scope:inputs.scope,name:inputs.name,
      id:inputs.key_id,keep:inputs.keep});
    const path=await database(token,account,worker);
    const changes=[];
    for(const statement of work.statements) {
      const [result]=await call(token,path,{method:'POST',body:JSON.stringify({sql:statement.sql,params:statement.params})});
      const changed=result?.meta?.changes??null;
      if(result?.success===false||statement.expect!==undefined&&changed!==statement.expect)throw new Error(work.action==='revoke'?'NOT_FOUND':'NOT_WRITTEN');
      changes.push(changed);
    }
    out({step:work.action,ok:true,id:work.id,...(work.expires?{expires_at:work.expires}:{}),...(work.scope?{scope:work.scope}:{}),
      ...(work.kept!==undefined?{kept:work.kept}:{}),changes});
  } catch(error) {
    out({step:'error',code:error.message,...(error.codes?.length?{cloudflare:error.codes}:{})});
    process.exitCode=1;
  }
}
if(import.meta.url===pathToFileURL(process.argv[1]||'').href)await main();
