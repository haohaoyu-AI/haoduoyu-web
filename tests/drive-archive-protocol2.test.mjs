import test from 'node:test';
import assert from 'node:assert/strict';
import {handleDriveArchive} from '../src/drive-archive.mjs';
import {mkdtemp,writeFile,readFile,unlink,rmdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {inventory} from '../scripts/drive-archive-files.mjs';
import {apiClient,planAudio} from '../scripts/drive-archive-sync.mjs';
import {playArchiveAudio} from '../src/drive-archive-audio.mjs';
import {roots} from '../shared/drive-archive.mjs';
import {createHash,randomBytes} from 'node:crypto';

const token=randomBytes(32).toString('hex');
const env={PUBLIC_BUSINESS_MODE:'1',DRIVE_ARCHIVE_SYNC_TOKEN:token};
const origin='https://fixture.invalid';
const unused=new Proxy({},{get(){assert.fail('旧协议不能访问数据库');}});

test('两个写入口先鉴权和核协议，错误版本不读取正文或访问数据库',async()=>{
  for(const suffix of ['/sync','/sync/v2']) {
    const route='/drive-archive'+suffix;
    for(const version of [null,'1','2, 1','02','3']) {
      const headers=new Headers({'content-type':'application/json'});
      if(version!==null)headers.set('X-Archive-Audio-Version',version);
      const request={url:origin+'/api/v1'+route,method:'POST',headers,get body(){assert.fail('不应读取正文');}};
      await assert.rejects(handleDriveArchive(unused,request,route,env),{status:401});
      headers.set('authorization','Bearer '+token);
      await assert.rejects(handleDriveArchive(unused,request,route,env),{status:409,code:'AUDIO_SYNC_UPGRADE'});
    }
    const missing=new Request(origin+'/api/v1'+route,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json','X-Archive-Audio-Version':'2'},
      body:JSON.stringify({items:[{kind:'recording',audio:[{id:'a',name:'音频.mp3'}]}]})});
    await assert.rejects(handleDriveArchive(unused,missing,route,env),{status:409,code:'AUDIO_SYNC_UPGRADE'});
  }
});

test('新工具先识别网站，站点中途退版不重试旧写入口',async()=>{
  for(const [v,recordingLinks,links] of [[undefined],[1,true,[]],[2,undefined,[]],[2,false,[]],[2,true],[2,true,[]]]) {
    const ready=v===2&&recordingLinks===true&&Array.isArray(links);
    const calls=[];
    const api=apiClient(origin,token,async(url,init)=>{
      assert.equal(init.headers['X-Archive-Audio-Version'],'2');
      calls.push([init.method,url.pathname]);
      if(init.method==='GET')return Response.json({data:{items:[],next:null,links,audioProtocol:v,recordingLinks}});
      return Response.json({error:{code:'NOT_FOUND'}},{status:404});
    });
    await assert.rejects(api(null,JSON.stringify({action:'withdraw',id:'r001'})),ready?/404/:/统一升级/);
    assert.deepEqual(calls,[['GET','/api/v1/drive-archive/sync'],...(ready?[['POST','/api/v1/drive-archive/sync/v2']]:[])]);
  }
});

test('网站取完每一块都独立核对原声的父目录、长度和 SHA-256，中途换过就不发',async()=>{
  const approvedSha256=createHash('sha256').update('demo').digest('hex');
  const file={id:'a1',name:'音频.mp3',approvedSha256};
  const row={id:'r1',source:'dedao',drive_path:roots.dedao+'/01-语音速记/2032-01/2032-01-01_示例'};
  const names={r1:'2032-01-01_示例',m:'2032-01',c:'01-语音速记',root:roots.dedao};
  const parent={r1:'m',m:'c',c:'root'};
  const config={DRIVE_ARCHIVE_AUDIO:JSON.stringify({dedao:'root',client_id:'offline',
    client_secret:'synthetic',refresh_token:'synthetic'})};
  for(const mode of ['ok','missing','parent','checksum','short']) {
    let downloads=0;
    const fake=async url=>{
      if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'fixture'});
      const u=new URL(url),id=u.pathname.split('/').at(-1);
      assert.equal(u.origin,'https://www.googleapis.com');
      if(u.searchParams.has('alt')) {
        downloads++;
        return new Response('de',{status:206,headers:{'Content-Range':'bytes 0-1/4'}});
      }
      if(id==='a1')return Response.json({name:file.name,parents:[mode==='parent'?'wrong':'r1'],
        trashed:false,mimeType:'audio/mpeg',capabilities:{canDownload:true},
        size:mode==='short'?'3':'4',version:'7',
        sha256Checksum:mode==='missing'?undefined:mode==='checksum'&&downloads?'0'.repeat(64):approvedSha256});
      return Response.json({name:names[id],parents:[parent[id]],mimeType:'application/vnd.google-apps.folder',trashed:false});
    };
    const play=()=>playArchiveAudio(new Request(origin,{headers:{range:'bytes=0-1'}}),config,row,file,fake);
    if(mode==='ok') {
      const response=await play();
      assert.equal(response.status,206);
      assert.equal(await response.text(),'de');
    } else await assert.rejects(play(),{status:mode==='short'?503:404});
    assert.equal(downloads,['missing','parent'].includes(mode)?0:1);
  }
});

test('缺 SHA-256 时仅取选中的段一次，拒绝变更、损坏和子进程失败',async()=>{
  // 仅子进程的替身有 cat 能力，测试过程中不能搜索系统同名命令。
  const dir=await mkdtemp(join(tmpdir(),'archive-protocol2-')),command=join(dir,'rclone');
  const previous=process.env.PATH;
  const folder='01-语音速记/2032-01/2032-01-01_示例',path=folder+'/音频.mp3';
  const hash=(algo,body)=>createHash(algo).update(body).digest('hex');
  const file={ID:'a1',Name:'音频.mp3',Path:path,Size:3,ModTime:'2032-01-02T00:00:00Z',Hashes:{md5:hash('md5','abc')}};
  const listing=[{ID:'r1',Name:folder.split('/').at(-1),Path:folder,IsDir:true},file];
  const row={id:'r1',version:'v1',drive_path:roots.dedao+'/'+folder,source:'dedao',
    fingerprint:inventory('dedao',listing)[0].fingerprint,audio:[{id:'a1',name:file.Name,state:'pending'}]};
  const api=async(after,body,media)=>{
    assert.ok(!after&&!body&&media);
    return {items:[row],next:null};
  };
  let plan;
  const review={async invalidateAudio(){plan=null;},async saveAudio(next){plan=next;return 'test';}};
  try {
    process.env.PATH=dir;
    for(const testCase of ['good','bad','short','extra','fail','changed','native']){
      const bytes=({bad:'xyz',short:'ab',extra:'abcd'})[testCase]??'abc';
      const run=['#!/bin/sh','read -r name','[ "$1" = cat ] && [ "$2" = "gdrive:'+roots.dedao+'" ] || exit 8',
        '[ "$name" = "'+path+'" ] || exit 9','printf x >> "$0.log"','printf '+bytes,testCase==='fail'?'exit 7':'exit 0'];
      await writeFile(command,run.join('\n')+'\n',{mode:0o700});
      await writeFile(command+'.log','',{mode:0o600});
      let scans=0;
      const scanSource=async source=>{
        assert.equal(source,'dedao');
        const data=structuredClone(listing);
        if(testCase==='native')data[1].Hashes.sha256=hash('sha256','abc');
        if(++scans===2&&testCase==='changed')data[1].ModTime='2032-01-03T00:00:00Z';
        return data;
      };
      const make=()=>planAudio({api,review,scanSource,action:'audio-approve',scope:'ids:r1'});
      if(['good','native'].includes(testCase)){
        assert.equal((await make()).segments,1);
        assert.equal(plan.items[0].audio[0].sha256,hash('sha256','abc'));
        assert.equal(plan.items[0].audio[0].size,3);
      } else {
        await assert.rejects(make());
        assert.equal(plan,null);
      }
      assert.equal(await readFile(command+'.log','utf8'),testCase==='native'?'':'x');
    }
  } finally {
    if(previous===undefined)delete process.env.PATH;
    else process.env.PATH=previous;
    await unlink(command);
    await unlink(command+'.log');
    await rmdir(dir);
  }
});
