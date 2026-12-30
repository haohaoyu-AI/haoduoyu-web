import test from 'node:test';
import assert from 'node:assert/strict';
import {localTranscriptionFirst,setLocalTranscriptionFirst,localTranscriptionSetting} from '../web/local-transcription-pref.mjs';
import {localTranscriptionButton} from '../web/local-transcription-dialog.mjs';
import worker from '../dist/server/index.js';
test('local default and explicit API choice are device-only, with no backing provider change',()=>{
 const map=new Map(),storage={getItem:key=>map.get(key),setItem:(key,v)=>map.set(key,v)};
 assert.equal(localTranscriptionFirst(storage),true);
 assert.equal(setLocalTranscriptionFirst(false,storage),true);
 assert.equal(localTranscriptionFirst(storage),false);
 assert.equal(setLocalTranscriptionFirst(true,storage),true);
 assert.equal(localTranscriptionFirst(storage),true);
 assert.match(localTranscriptionSetting(),/TinyASR 本地转写（首选，不扣 API）/);
 assert.match(localTranscriptionSetting(),/后台自动转写目前维持原设置/);
 assert.match(localTranscriptionButton(),/本地转文字（首选）/);
 assert.equal(setLocalTranscriptionFirst(false,{setItem(){throw new Error('disabled')}}),false);
});
test('the dedicated page and worker have scoped CSP, the main website remains unchanged',async()=>{
 const response=await worker.fetch(new Request('https://example.test/tinyasr-local.html'),{});
 assert.equal(response.status,200);const csp=response.headers.get('Content-Security-Policy');
 assert.match(csp,/frame-ancestors 'self'/);assert.match(csp,/connect-src 'self' https:\/\/raw\.githubusercontent\.com/);
 const engine=await worker.fetch(new Request('https://example.test/tinyasr-engine-worker.js'),{});
 assert.equal(engine.status,200);assert.match(engine.headers.get('Content-Security-Policy'),/wasm-unsafe-eval/);
 assert.match(engine.headers.get('Content-Security-Policy'),/connect-src 'none'/);
 const main=await worker.fetch(new Request('https://example.test/'),{});
 assert.doesNotMatch(main.headers.get('Content-Security-Policy'),/raw\.githubusercontent|wasm-unsafe-eval/);
 for(const name of ['tinyasr-local.js','tinyasr-local.css','tinyasr-license.txt'])assert.equal((await worker.fetch(new Request('https://example.test/'+name),{})).status,200);
});
