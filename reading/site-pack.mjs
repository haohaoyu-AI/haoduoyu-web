// The release builder installs the root lock only. Generate the reader with its own
// locked dependencies, including the PDF worker. Only flags and maps ship on first open.
import {readdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {basename,join} from 'node:path';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('./',import.meta.url));
const pdfDir=join(root,'node_modules/pdfjs-dist');
const pdfVersion=JSON.parse(await readFile(join(pdfDir,'package.json'),'utf8')).version;
const files={},extra={};
const binary=/\.(?:bcmap|ttf|pfb|icc|wasm)$/i;
function add(path,bytes){
  const hash=createHash('sha256').update(bytes).digest('hex');
  // The China maps are local. Less common PDF resources are allowed by exact
  // filename, package version, length and hash. No PDF or reader data leaves the device.
  if(binary.test(path)&&!/(?:GB|CNS1-UCS2|B5pc|ETen-B5|iccs)/.test(path)){
    extra[path]=[bytes.length,hash];
    return;
  }
  files[path]=[bytes.toString(binary.test(path)||/\.(?:jpg|png|webp)$/.test(path)?'base64':'utf8'),hash];
}
const bundle=await build({
  absWorkingDir:root,entryPoints:['ui/app.mjs'],format:'esm',target:'es2022',bundle:true,outdir:'dist/reading',
  splitting:true,charset:'utf8',minify:true,legalComments:'eof',chunkNames:'[name]-[hash]',write:false
});
for(const output of bundle.outputFiles)add(basename(output.path),Buffer.from(output.contents));
for(const file of ['index.html','fish.svg','book.svg','su-shi.jpg','wang-anshi.jpg','shenzong.png','kitten.webp'])add(file,await readFile(join(root,'ui',file)));
add('style.css',Buffer.concat([await readFile(join(root,'ui/style.css')),Buffer.from('\n'),await readFile(join(root,'ui/guide.css')),Buffer.from('\n'),await readFile(join(root,'ui/resume.css')),Buffer.from('\n'),await readFile(join(root,'ui/tutor-283.css')),Buffer.from('\n'),await readFile(join(root,'ui/studio.css'))]));
add('pdfjs/pdf.worker.min.mjs',Buffer.concat([await readFile(join(root,'formats/old-browser.mjs')),
  await readFile(join(pdfDir,'legacy/build/pdf.worker.min.mjs'))]));
add('pdfjs/LICENSE',await readFile(join(pdfDir,'LICENSE')));
for (const dir of ['cmaps','iccs','standard_fonts','wasm']) {
  for(const name of (await readdir(join(pdfDir,dir))).sort()) {
    if(name.endsWith('.wasm')||name==='quickjs-eval.js')continue;
    add('pdfjs/'+dir+'/'+name,await readFile(join(pdfDir,dir,name)));
  }
}
const licenses=[];
for(const lib of ['fflate','xmlchars','saxes','opencc-js']) {
  licenses.push(lib,await readFile(lib==='saxes'?join(root,'LICENSE-saxes.txt'):join(root,'node_modules',lib,'LICENSE'),'utf8'));
}
const cc=join(root,'node_modules/opencc-js');
for(const name of ['THIRD_PARTY_LICENSES.md',...(await readdir(join(cc,'LICENSES'))).sort().map(k=>'LICENSES/'+k)])
  licenses.push(await readFile(join(cc,name),'utf8'));
add('licenses.txt',Buffer.from(licenses.join('\n\n')));
const data=JSON.stringify({pdfVersion,files,extra},null,1)+'\n';
const dest=join(root,'site-assets.json');
if(process.argv.includes('--check')){
  if(await readFile(dest,'utf8')!==data) throw Error('Rebuild reading/site-assets.json via node reading/site-pack.mjs');
}else await writeFile(dest,data);
console.log('Reader UI bytes',Buffer.byteLength(data),'files',Object.keys(files).length,'optional PDF assets',Object.keys(extra).length);
