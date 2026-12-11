import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {assessRecordingSpeech,UNCLEAR} from '../src/recording-speech.mjs';

const pem=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({format:'pem',type:'pkcs8'});
function speech(primary,check) {
  const calls=[];
  return {calls,GCP_SPEECH_SERVICE_ACCOUNT:JSON.stringify({project_id:'test',client_email:'provider@example.test',private_key:pem}),
    SPEECH_FETCH:async(url,init)=>{
      if(url.endsWith('/token'))return Response.json({access_token:'synthetic',expires_in:3600});
      const body=JSON.parse(init.body),bytes=Buffer.from(body.content,'base64');
      const result=body.config.model==='long'?primary:check;
      calls.push({model:body.config.model,size:bytes.length});
      return Response.json({metadata:{},results:[{languageCode:'cmn-Hans-CN',alternatives:[result]}]});
    }};
}
test('acoustic disagreement, missing confidence and empty alternatives never produce a note',async()=>{
  const input=Buffer.from('short fixture');
  for(const [a,b] of [[{transcript:'咳咳',confidence:0.94},{}],[{}, {transcript:'好'}],
    [{transcript:'十一、十二。',confidence:0.96},{transcript:'听不清。'}],[{transcript:'好的'},{transcript:'好的'}]]) {
    const r=await assessRecordingSpeech(speech(a,b),input,1000);
    assert.equal(r.error,UNCLEAR);assert.equal(r.transcript,undefined);
  }
  for(const text of ['好','好的']) {
    const r=await assessRecordingSpeech(speech({transcript:text+'。',confidence:0.93},{transcript:text}),input,30000);
    assert.equal(r.transcript,text+'。');
  }
});
test('a 70-second WAV is remuxed into complete bounded speech requests with the original intact',async()=>{
  const input=Buffer.alloc(44+8000*2*70);
  input.write('RIFF');input.writeUInt32LE(input.length-8,4);input.write('WAVEfmt ',8);input.writeUInt32LE(16,16);
  input.writeUInt16LE(1,20);input.writeUInt16LE(1,22);input.writeUInt32LE(8000,24);input.writeUInt32LE(16000,28);
  input.writeUInt16LE(2,32);input.writeUInt16LE(16,34);input.write('data',36);input.writeUInt32LE(input.length-44,40);
  const env=speech({},{}),before=Buffer.from(input);let windows=0;
  const result=await assessRecordingSpeech(env,input,70000,async()=>{windows++;});
  assert.equal(result.error,'没听到说话');assert.equal(windows,2);
  assert.deepEqual(env.calls.map(x=>x.model),['long','chirp_3','long','chirp_3']);
  assert.ok(env.calls.every(x=>x.size<16000*55));assert.deepEqual(input,before);
});
