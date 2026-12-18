import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const asset = name => readFile(new URL('../public/' + name, import.meta.url), 'utf8');
test('网页开屏只改变水面，起止帧和安装标志一致，减少动态效果时保留静态图', async () => {
  const [svg,css,index,manifest] = await Promise.all(['favicon.svg','style.css','index.html','manifest.webmanifest'].map(asset));
  const motion = decodeURIComponent(css.match(/background-image:url\("data:image\/svg\+xml,([^"]+)"/)[1]).replaceAll("'",'"');
  const [animation] = motion.match(/<animate [^>]+\/>/);
  const compact = value => value.replace(/>\s+</g,'><').trim();
  assert.equal(compact(motion.replace('>' + animation + '</path>','/>')),compact(svg));
  assert.match(animation,/attributeName="d" dur="2.4s"/);
  const frames = animation.match(/values="([^"]+)"/)[1].split(';');
  assert.equal(frames[0], 'M16 24 C24 33 31 16 41 20 V38 H16Z');
  assert.equal(frames.at(-1),frames[0]);
  assert.equal(frames.length,4);
  assert.match(svg,/clip-path="url\(#fishBody\)"/);
  for (const frame of frames.slice(1,-1)) {
    const [,a,b] = frame.match(/^M16 24 C24 ([\d.]+) 31 ([\d.]+) 41 20 V38 H16Z$/);
    assert.equal(Math.abs(Number(a)-33),1.5);
    assert.equal(Math.abs(Number(b)-16),1.5);
  }
  assert.match(css,/@media \(prefers-reduced-motion:no-preference\)\s*\{[^}]*data:image\/svg\+xml/);
  const [logo,...png] = JSON.parse(manifest).icons;
  assert.ok(index.includes(logo.src) && css.includes(logo.src));
  for (const icon of png) assert.equal(icon.src.split('?')[1], logo.src.split('?')[1]);
});

test('网页和其他内嵌浏览器保留开屏，好多鱼桥在首帧前或稍后就绪都能避免重复开屏', async () => {
  const script = await asset('skin-init.js');
  for (const bridge of [{HaoduoyuApp:{version:'5.3.3',nativeLecture:true}},{HaoduoyuApp:{version:'5.3.4',nativeLecture:false}},
    {HaoduoyuVoicePort:{postMessage(){}}},{chrome:{webview:{}}}]) {
    const ctx = {document:{documentElement:{dataset:{}}},navigator:{userAgent:'Android; wv)'},addEventListener:(event,fn)=>{ctx[event]=fn;}};
    const root = ctx.document.documentElement;
    runInNewContext(script,ctx);
    assert.equal(root.dataset.nativeLaunch,undefined);
    Object.assign(ctx,bridge);
    ctx['haoduoyu-app-ready']();
    assert.equal(root.dataset.nativeLaunch,'true');
    delete root.dataset.nativeLaunch;
    runInNewContext(script,ctx);
    assert.equal(root.dataset.nativeLaunch,'true');
  }
});
