import {homedir} from 'node:os';
import {join,dirname,relative,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,readFile,writeFile,rename,realpath,lstat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';

const digest=value=>createHash('sha256').update(value).digest('hex');
const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');

// 清单只写路径与类别。匹配版本单独保存摘要，放行只对刚检查过的那一版有效。
export async function localReview(dir=join(homedir(),'.local/state/haoduoyu-drive-archive')) {
  // 读清单（包括试算）不建目录。第一次写入前再创建并核对权限。
  async function checkDir(create) {
    if(create)await mkdir(dir,{recursive:true,mode:0o700});
    const info=await lstat(dir);
    if(!info.isDirectory()||info.mode&0o077||info.uid!==process.getuid()||
      !relative(project,await realpath(dir)).startsWith('..'+'/'))throw new Error('清单目录必须在项目外且仅本人可用');
  }
  try{await checkDir(false);}catch(error){if(error.code!=='ENOENT')throw error;}
  async function read(name,fallback) {
    const path=join(dir,name+'.json');
    try {
      const stat=await lstat(path);
      if(!stat.isFile()||stat.mode&0o077||stat.uid!==process.getuid())throw new Error('清单文件权限不安全');
      return JSON.parse(await readFile(path,'utf8'));
    } catch(error) {if(error.code==='ENOENT')return fallback;throw error;}
  }
  async function write(name,value) {
    await checkDir(true);
    const tmp=join(dir,randomUUID()+'.tmp');
    await writeFile(tmp,JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
    await rename(tmp,join(dir,name+'.json'));
  }
  const approved=new Set(await read('approved',[]));
  return {
    approved,
    // 独立待核账只留目录号及网站号的摘要，不允许用文字放行命令解除关联冲突。
    async readLinks() {
      const prior=await read('recording-link-review',{ambiguous:[],conflicts:[]});
      // 旧数组没有区分临时等待和重号，不能凭某个目录消失就解锁；只认可网站已核实的配对。
      const {ambiguous,conflicts}=Array.isArray(prior)?{ambiguous:prior,conflicts:[]}:prior;
      const valid=list=>Array.isArray(list)&&list.every(key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key));
      if(!valid(ambiguous)||!valid(conflicts))throw new Error('请核对录音归属待核账');
      return {ambiguous:new Set(ambiguous),conflicts:new Set(conflicts)};
    },
    async saveLinks(ambiguous,conflicts) {
      await write('recording-link-review',{ambiguous:[...ambiguous].sort(),conflicts:[...conflicts].sort()});
    },
    // 另一次制单开始时先使旧摘要失效。失败或中断后不得误交上次的授权。
    async invalidateAudio() {await write('audio-plan',null);},
    async saveAudio(plan) {
      await write('audio-plan',plan);
      return digest(JSON.stringify(plan));
    },
    async readAudio(batch) {
      const plan=await read('audio-plan',null);
      if(!plan||digest(JSON.stringify(plan))!==batch)throw new Error('请重新核对音频批次');
      return plan;
    },
    async save(source,entries) {
      const list=entries.map(({path,types})=>({path,types}));
      const versions=entries.map(({path,fingerprint})=>[digest(path),fingerprint]);
      await write(source+'-versions',versions);
      await write(source+'-review',list);
    },
    async approve(source,line) {
      const list=await read(source+'-review',[]),versions=await read(source+'-versions',[]);
      const entry=list[line-1],pair=versions[line-1];
      if(!entry||!pair||digest(entry.path)!==pair[0]||!/^[a-f0-9]{64}$/.test(pair[1]))
        throw new Error('请重新核对本机清单');
      approved.add(pair[1]);
      await write('approved',[...approved]);
    },
  };
}
