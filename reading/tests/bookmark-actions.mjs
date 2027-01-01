export async function addSpot(page){
  await page.click('#mark-spot');
  await page.locator('.resume-section button').filter({hasText:'收藏此处'}).click();
  await page.locator('#mark-spot[aria-pressed=true]').waitFor();
}
export async function removeSpot(page,title=''){
  await page.click('#mark-spot');
  await page.locator('.contents-row').filter({hasText:title}).locator('.contents-off').first().click();
  await page.locator('#mark-spot[aria-pressed=false]').waitFor();
  await page.click('#close');
}
