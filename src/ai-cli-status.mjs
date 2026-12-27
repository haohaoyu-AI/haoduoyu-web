// 只看已经验签的直聊报到行。目录表示服务可达，无法证明某个账号、可用余额或费用保障。
import {chatGeneration} from './ayah-devices.mjs';
const registry=new Map([
  ['cli-astra',['openai','gpt-6.3-astra']],['cli-sol',['openai','gpt-6.2-sol']],
  ['cli-opus',['claude','claude-opus']],['cli-sonnet',['claude','claude-sonnet']],
  ['cli-neon',['gemini','gemini-4-neon-high']],['cli-carbon',['gemini','gemini-4-carbon-high']],
]);

export function reportedCli(db,owner,env) {
  return {async list(context) {
    if(!owner||owner!==context?.owner||owner!==env.DAILY_NOTES_OWNER_ID?.toLowerCase())return [];
    const generation=chatGeneration(env);
    if(!generation)return [];
    try {
      const row=await db.prepare(`SELECT meta_json,updated_at FROM matrix_buddy_chat
        WHERE id=? AND user_id=? AND who='-' AND role='state' AND state='cli-live'`)
        .bind('cli:desk:'+owner,owner).first();
      const checkedAt=Date.parse(row?.updated_at);
      if(!(Math.abs(Date.now()-checkedAt)<95000))return [];
      const m=JSON.parse(row.meta_json);
      if(m.generation!==generation||!Array.isArray(m.models)||m.models.length>registry.size)return [];
      const rows=[];
      for(const [sourceId,[provider,model]] of registry)if(m.models.includes(sourceId)) {
        rows.push({kind:'cli',provider,model,reported:true,sourceId,owner,checkedAt,features:[],
          verified:false,authorized:false,noExtraCharge:false,hardLimit:false});
      }
      return rows;
    }catch {return [];}
  }};
}
