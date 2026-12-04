// Restore the private one-page release (#271) only from the exact approved candidate deployment named by the release receipt.
import assert from 'node:assert/strict';
const source='7fcfa8b1edfa0022b76f2dae79409a17c16508c4', previous='5f227ed2-73c2-4a2f-a175-312376273274', priorDeployment='b6bb9449-2868-4d3e-bdff-98a0ff0fc8ff';
const rejected=process.env.EXPECTED_CURRENT_VERSION, failedDeployment=process.env.EXPECTED_DEPLOYMENT;
async function restore(){
 const e=process.env;
 assert.match(failedDeployment,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
 assert.equal(e.GITHUB_REF,'refs/heads/main');assert.equal(e.GITHUB_EVENT_NAME,'workflow_dispatch');assert.equal(e.GITHUB_REPOSITORY,'haohaoyu-AI/haoduoyu-web');assert.equal(e.CLOUDFLARE_WORKER_NAME,'haoduoyu-prod');
 assert.equal(e.LOCAL_UPLOAD_STOPPED,'true');assert.match(rejected,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);assert.match(e.CLOUDFLARE_ACCOUNT_ID,/^[0-9a-f]{32}$/);
 async function api(endpoint,data){
  const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+e.CLOUDFLARE_ACCOUNT_ID+'/workers/scripts/haoduoyu-prod'+endpoint,{method:data?'POST':'GET',headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN,...data?{'Content-Type':'application/json'}:{}},...data?{body:JSON.stringify(data)}:{},redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!r.ok)throw new Error('Cloudflare read/write status '+r.status);const x=await r.json();assert.equal(x.success,true);return x.result;
 }
 const at=(d,id,v)=>{assert.equal(d.id,id);assert.equal(d.versions.length,1);assert.equal(d.versions[0].version_id,v);assert.equal(d.versions[0].percentage,100);};
 const [old,current]=await Promise.all([api('/versions/'+previous),api('/versions/'+rejected)]);
 assert.equal(old.id,previous);assert.equal(current.id,rejected);assert.equal(current.annotations?.['workers/commit_sha'],source);assert.ok(Number.isSafeInteger(old.number)&&current.number===old.number+1);
 async function before(){const [d,v]=await Promise.all([api('/deployments?per_page=2'),api('/versions?page=1&per_page=1')]);assert.equal(v.items[0].id,rejected);at(d.deployments[0],failedDeployment,rejected);at(d.deployments[1],priorDeployment,previous);}
 await before();const d=await api('/deployments',{strategy:'percentage',versions:[{version_id:previous,percentage:100}]});assert.match(d.id,/^[0-9a-f-]{36}$/);
 const rows=await api('/deployments?per_page=1');at(rows.deployments[0],d.id,previous);
 console.log(JSON.stringify({status:'restored',deployment:d.id,active:previous,at:new Date().toISOString()}));
}
restore().catch(()=>{console.error('Rollback not confirmed. Use GET diagnostics and do not repeat a write.');process.exitCode=1;});
