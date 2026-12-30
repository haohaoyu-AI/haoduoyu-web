import {resolve} from 'node:path';

// The one definition of how the Worker is bundled. scripts/build.mjs writes it and
// scripts/deploy-review.mjs rebuilds it byte for byte, so both must use these options.
// charset: Chinese text stays UTF-8 instead of \uXXXX. minify: only the server code is
// compacted; embedded pages, scripts and API documents are string data and keep every byte.
// keepNames: error and class names stay as written.
export const workerBuildOptions=(root,outfile)=>({
  absWorkingDir:root,entryPoints:[resolve(root,'src/worker.mjs')],bundle:true,format:'esm',platform:'neutral',
  external:['node:*'],target:'es2022',charset:'utf8',minify:true,keepNames:true,outfile
});
