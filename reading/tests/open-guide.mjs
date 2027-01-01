import assert from 'node:assert/strict';

// Exercise the visible control on each device, including the touch hold and release.
export async function openGuide(page){
  const menu=page.locator('#guide-options'),button=page.locator('#translate');
  if(!await page.evaluate(()=>matchMedia('(pointer:coarse)').matches&&document.querySelector('#reader').clientWidth<=860)){
    await menu.click();
    return;
  }
  assert.equal(await menu.isVisible(),false);
  const before=await button.getAttribute('aria-pressed');
  await button.click({trial:true});
  const {x,y,width,height}=await button.boundingBox();
  const cdp=await page.context().newCDPSession(page);
  try{
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x+width/2,y:y+height/2}]});
    await page.locator('#panel .guide-options').waitFor();
  }finally{
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
  }
  assert.equal(await button.getAttribute('aria-pressed'),before);
}
