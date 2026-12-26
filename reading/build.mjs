import {build} from 'esbuild';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('./',import.meta.url)));
const out = 'dist/reading';
await mkdir(out+'/pdfjs', {recursive:true});
await build({
  entryPoints:['ui/app.mjs'], format:'esm', target:'es2022', bundle:true, outdir:out,
  splitting:true, charset:'utf8', minify:true, legalComments:'eof', chunkNames:'[name]-[hash]'
});
for (const f of ['index.html','style.css','fish.svg','landscape.svg']) await cp('ui/'+f,out+'/'+f);
for (const f of ['cmaps','iccs','standard_fonts','wasm','legacy/build/pdf.worker.min.mjs','LICENSE']) {
  await cp('node_modules/pdfjs-dist/'+f,out+'/pdfjs/'+f.replace('legacy/build/',''),{recursive:true});
}
const licenses = await Promise.all(['fflate','saxes','xmlchars'].map(async name =>
  name+'\n'+await readFile(name==='saxes'?'LICENSE-saxes.txt':'node_modules/'+name+'/LICENSE','utf8')));
await writeFile(out+'/licenses.txt',licenses.join('\n\n'));
for (const f of ['LICENSE','LICENSES','THIRD_PARTY_LICENSES.md']) {
  await cp('node_modules/opencc-js/'+f,out+'/opencc/'+f,{recursive:true});
}
