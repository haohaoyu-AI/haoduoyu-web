// The report's evidence loop owns the tool budget and validates the final JSON.
// Translate only the wire format so every provider sees the same evidence and instructions.
import {withKeys,checkedFetch} from './ai-keys.mjs';

function chatBody(body,model){
  const messages=[];
  if(body.instructions)messages.push({role:'system',content:body.instructions});
  for(const item of typeof body.input==='string'?[{role:'user',content:body.input}]:body.input){
    if(item.type==='function_call')messages.push({role:'assistant',tool_calls:[{id:item.call_id,type:'function',function:{name:item.name,arguments:item.arguments}}]});
    else if(item.type==='function_call_output')messages.push({role:'tool',tool_call_id:item.call_id,content:item.output});
    else if(item.role)messages.push({role:item.role==='developer'?'system':item.role,content:typeof item.content==='string'?item.content:item.content.map(p=>p.text).join('')});
  }
  const payload={model,messages,max_tokens:body.max_output_tokens};
  if(body.tools&&body.tool_choice!=='none')payload.tools=body.tools.map(({name,description,parameters})=>({type:'function',function:{name,description,parameters}}));
  if(body.text?.format)payload.response_format={type:'json_schema',json_schema:{name:body.text.format.name,schema:body.text.format.schema,strict:true}};
  return payload;
}
const spent=(model,usage)=>({aiUsage:{model,input_tokens:usage?.input_tokens??usage?.prompt_tokens,
  output_tokens:usage?.output_tokens??usage?.completion_tokens}});
export function reviewTransport(db,env,fetcher){
  return async (url,init)=>{
    const body=JSON.parse(init.body);
    // 报告这一步只发一次：没连上时结果未知，不换钥匙重发。钥匙不对的，照原样告诉报告页是验证问题。
    const {response}=await withKeys(db,env,'text',async k=>{
      const headers=new Headers(init.headers);headers.set('Authorization','Bearer '+k.key);
      if(k.type==='openai') {
        const response=await checkedFetch(fetcher,url,{...init,headers});
        // 另读一份只为记用量；回答原样交回去。
        const usage=response.ok?(await response.clone().json().catch(()=>null))?.usage:null;
        return {response,...(response.ok?spent(body.model,usage):{})};
      }
      const base=k.type==='gemini'?'https://generativelanguage.googleapis.com/v1beta/openai':k.baseUrl;
      const model=k.model||env.GEMINI_FLASH_MODEL||'gemini-3.1-flash-lite';
      const res=await checkedFetch(fetcher,base+'/chat/completions',{...init,headers,body:JSON.stringify(chatBody(body,model))});
      if(!res.ok)return {response:res};
      const data=await res.json(),choice=data.choices?.[0],msg=choice?.message;
      if(!msg||JSON.stringify(msg).includes(k.key))return {response:new Response(null,{status:422}),...spent(model,data.usage)};
      const output=msg.tool_calls?.map(c=>({type:'function_call',name:c.function.name,arguments:c.function.arguments,call_id:c.id}))
        ||[{type:'message',content:[{type:'output_text',text:msg.content}]}];
      return {response:Response.json({status:choice.finish_reason==='length'?'incomplete':'completed',output}),...spent(model,data.usage)};
    },'openai',2,{failover:false}).catch(error=>{
      if(error.code==='AI_KEYS_UNAVAILABLE'&&[401,403].includes(error.httpStatus))return {response:new Response(null,{status:error.httpStatus})};
      throw error;
    });
    return response;
  };
}
