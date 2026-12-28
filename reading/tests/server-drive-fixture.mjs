import {createHash,generateKeyPairSync} from 'node:crypto';

// 只使用这里生成的账号、临时密钥和虚构文件。所有请求由本地函数接收，不会碰到真实云盘。
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
export const ownerId='synthetic-owner';
export const config={type:'service_account',client_email:'books@synthetic.iam.gserviceaccount.com',dedao:'fake_dedao',haoduoyu:'fake_recordings',
  private_key:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
export const secret=JSON.stringify(config);
export {publicKey};
export const folderType='application/vnd.google-apps.folder';
const mimes={epub:'application/epub+zip',pdf:'application/pdf',txt:'text/plain',json:'application/json',mobi:'application/x-mobipocket-ebook',
  azw3:'application/octet-stream',md:'text/markdown'};
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export function simulatedDrive(){
  const drive={
    calls:[],tokens:[],nodes:new Map(),
    add(id,patch={}){
      const node={id,trashed:false,parents:[],owners:[{permissionId:'me'}],version:'1',capabilities:{canDownload:true},...patch};
      drive.nodes.set(id,node);
      return node;
    },
    folder:(id,name,parent,patch)=>drive.add(id,{name,mimeType:folderType,parents:parent?[parent]:[],...patch}),
    file(id,name,content,parent='shelf',patch){
      const body=Buffer.from(content);
      return drive.add(id,{name,body,mimeType:mimes[name.split('.').at(-1).toLowerCase()]||'application/octet-stream',parents:[parent],
        size:String(body.length),sha256Checksum:sha(body),...patch});
    },
    grant:()=>Response.json({access_token:'fixture-only',expires_in:3600}),
    media(node,range){
      const [,from,to]=/^bytes=(\d+)-(\d+)$/.exec(range||'')||[];
      if(from===undefined)return new Response(node.body,{headers:{'content-length':String(node.body.length)}});
      const part=node.body.subarray(+from,+to+1);
      return new Response(part,{status:206,headers:{'content-length':String(part.length),'content-range':'bytes '+from+'-'+to+'/'+node.body.length}});
    },
    // 只认测试里会用到的几种查询写法，写错了直接 400。
    match(q){
      const parents=[...q.matchAll(/'([\w-]+)' in parents/g)].map(m=>m[1]),name=[...q.matchAll(/name = '([^']+)'/g)].map(m=>m[1]),type=/mimeType = '([^']+)'/.exec(q)?.[1];
      if(!q.startsWith('trashed = false and (')||!parents.length&&!name.length)return null;
      return [...drive.nodes.values()].filter(n=>!n.trashed&&(!parents.length||parents.includes(n.parents[0]))&&(!name.length||name.includes(n.name))&&(!type||n.mimeType===type));
    },
    size:1000,
    async reply(request){
      const url=new URL(request.url);
      drive.calls.push({url,method:request.method,range:request.headers.get('range'),authorization:request.headers.get('authorization')});
      if(url.href==='https://oauth2.googleapis.com/token'){
        drive.tokens.push(new URLSearchParams(await request.text()));
        return drive.grant();
      }
      if(url.origin!=='https://www.googleapis.com')return drive.other?drive.other(request):new Response(null,{status:404});
      const shown=({body,...node})=>node;
      const last=decodeURIComponent(url.pathname.split('/').at(-1));
      if(last==='files'){
        const found=drive.match(url.searchParams.get('q')||'');
        if(!found)return new Response(null,{status:400});
        const at=Number(url.searchParams.get('pageToken')||0),page=found.slice(at,at+drive.size);
        return Response.json({incompleteSearch:false,files:page.map(shown),...(at+drive.size<found.length?{nextPageToken:String(at+drive.size)}:{})});
      }
      const node=drive.nodes.get(last);
      if(!node)return new Response(null,{status:404});
      return url.searchParams.get('alt')==='media'?drive.media(node,request.headers.get('range')):Response.json(shown(node));
    }
  };
  drive.folder('fake_recordings','好多鱼录音');
  drive.folder('shelf','好多鱼书房');
  return drive;
}
