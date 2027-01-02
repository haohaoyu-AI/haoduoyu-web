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
for (const f of ['index.html','book.svg','fish.svg','su-shi.jpg','wang-anshi.jpg','shenzong.png','kitten.webp']) await cp('ui/'+f,out+'/'+f);
await writeFile(out+'/style.css',await readFile('ui/style.css','utf8')+'\n'+await readFile('ui/guide.css','utf8')+'\n'+await readFile('ui/resume.css','utf8')+'\n'+await readFile('ui/tutor-283.css','utf8')+'\n'+await readFile('ui/studio.css','utf8'));
for (const f of ['cmaps','iccs','standard_fonts','wasm','LICENSE']) {
  await cp('node_modules/pdfjs-dist/'+f,out+'/pdfjs/'+f,{recursive:true});
}
// 和 site-pack.mjs 一样，把旧内核缺的函数拼在线程文件最前面。
await writeFile(out+'/pdfjs/pdf.worker.min.mjs',
  await readFile('formats/old-browser.mjs','utf8')+await readFile('node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs','utf8'));
const licenses = await Promise.all(['fflate','saxes','xmlchars'].map(async name =>
  name+'\n'+await readFile(name==='saxes'?'LICENSE-saxes.txt':'node_modules/'+name+'/LICENSE','utf8')));
await writeFile(out+'/licenses.txt',licenses.join('\n\n'));
for (const f of ['LICENSE','LICENSES','THIRD_PARTY_LICENSES.md']) {
  await cp('node_modules/opencc-js/'+f,out+'/opencc/'+f,{recursive:true});
}
