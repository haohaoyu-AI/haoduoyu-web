import test from 'node:test';
import assert from 'node:assert/strict';
import {digest} from '../src/security.mjs';
import {uploadOwner} from '../src/drive-archive-audio.mjs';

const owner={type:'user',id:'owner',role:'owner'};
const audio={type:'user',id:'playback',role:'reader'};
const sync={type:'user',id:'sync',role:'reader'};
const readers=new Set([audio,sync].map(p=>digest('diary-upload-reader:'+p.id)));
const check=permissions=>uploadOwner({permissions},readers);

test('录音绑定仅接受主人及两个指定只读身份的任意子集，不依赖邮箱展示',()=>{
  for(const list of [[owner],[audio,owner],[owner,sync],[sync,owner,audio],[owner,audio,sync]]){
    assert.equal(check(list),'owner');
  }
  assert.equal(uploadOwner({permissions:[owner]}),'owner');
  assert.throws(()=>uploadOwner({permissions:[owner,sync]}));
});

test('额外共享、伪装的同名用户、提权、临时授权和不完整权限清单均拒绝',()=>{
  const other={...sync,id:'other',displayName:'sync',emailAddress:'sync@example.invalid'};
  for(const list of [[],[sync,audio],[owner,owner],[owner,sync,sync],[owner,sync,audio,other],
    [owner,other],[owner,{...other,role:'owner'}],[{...sync,role:'owner'}],[owner,null],
    ...[{type:'anyone'},{type:'group'},{type:'domain'},{role:'writer'},{role:'commenter'},
        {pendingOwner:true},{deleted:true},{expirationTime:'2027-01-01'},{id:''},{id:1},{id:'owner'}]
      .map(change=>[owner,audio,{...sync,...change}])]){
    assert.throws(()=>check(list),{code:'AUDIO_NOT_FOUND'});
  }
  for(const page of [null,{}, {permissions:[owner],nextPageToken:'more'}]){
    assert.throws(()=>uploadOwner(page,readers),{code:'AUDIO_NOT_FOUND'});
  }
});
