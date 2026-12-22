// 换了一家服务：「Claude 额度已用完，已改用 OpenAI」只说一次。说过的在网站上记成看过，别的设备也不再说。
import {toast} from './ui/toast.mjs';

const switchesTold=new Set();
let switchAsking=false;
/** request 是 apiNetwork；读不到提醒时退回 plain 那句，同一句这次打开网站只说一次。 */
export async function tellSwitch(request,plain='',wait=800) {
  if(switchAsking)return;
  switchAsking=true;
  try {
    await new Promise(done=>setTimeout(done,wait)); // 网站是答完话才记提醒的，等它记好
    const {notices}=await request('/ai-providers/notices',{suppressAuthRedirect:true});
    const fresh=notices.filter(item=>!switchesTold.has(item.id)).slice(0,3);
    for(const item of fresh){switchesTold.add(item.id);toast(item.text,false,true);}
    if(fresh.length)await request('/ai-providers/notices/seen',{method:'POST',body:{ids:fresh.map(item=>item.id)},suppressAuthRedirect:true});
  }catch {
    if(plain&&!switchesTold.has(plain)){switchesTold.add(plain);toast(plain,false,true);}
  }finally{switchAsking=false;}
}
// 录音是网站自己在后台转的，换了哪家那时没人看着：打开录音库时问一次，十分钟内不再问。
let switchesChecked=-Infinity;
export function checkSwitches(request) {
  if(Date.now()-switchesChecked<600000)return;
  switchesChecked=Date.now();
  void tellSwitch(request,'',0);
}
