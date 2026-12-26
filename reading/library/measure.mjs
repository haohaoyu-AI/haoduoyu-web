// Opt-in verification of the two fixed mirrors. Store offsets and checksums only.
// The pinned normalized text must already have been independently reviewed.
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {catalog} from './index.mjs';
import {extractBody,fingerprint} from './edition.mjs';
import {fingerprints} from './fingerprints.mjs';
import {mirrors} from './source.mjs';

const output={};
for(const {id} of catalog){
  const number=Number(id.slice(4));
  const ranges=[];
  for(const url of mirrors(number)){
    await delay(1400);
    try{
      const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(9000)});
      if(response.status!==200||!response.headers.get('content-type')?.startsWith('text/plain'))continue;
      const bytes=Buffer.from(await response.arrayBuffer());
      if(bytes.length>4194304)continue;
      const raw=new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(bytes);
      const text=extractBody(raw,number);
      if(await fingerprint(text)!==fingerprints[number])continue;
      const start=raw.search(/^\*\*\* START OF (?:THIS|THE) PROJECT GUTENBERG EBOOK .+$/im);
      const end=raw.search(/^(?:\*\*\* END OF (?:THIS|THE) PROJECT GUTENBERG EBOOK |End of (?:the )?Project Gutenberg)/im);
      if(start===-1||end<=start)continue;
      const body=raw.slice(raw.indexOf('\n',start)+1,end).trim();
      if(body.replace(/\r\n?/g,'\n').normalize('NFC')!==text)continue;
      const offset=bytes.indexOf(body);
      if(offset<0)continue;
      ranges.push([offset,Buffer.byteLength(body),createHash('sha256').update(body).digest('hex')]);
    }catch{/* A mirror can be down. The regular slow path remains available. */}
  }
  console.error(number,ranges.length);
  if(ranges.length)output[number]=ranges;
}
console.log(JSON.stringify(output,null,2));
