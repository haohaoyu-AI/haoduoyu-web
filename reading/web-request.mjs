// 仅提取本轮独立短语。通过筛查也不能代替本人核对和确认。
export function webRequest(text){
  return /(?:联网|上网|网上|网络|网页|全网).{0,8}(?:查|搜|找|检索)|(?:查|搜|找|检索).{0,8}(?:联网|网络|网页|全网|网上)/u.test(String(text).normalize('NFKC').replace(/[\s\p{C}]/gu,''));
}
const prefix=/^(?:请|帮我|请帮我)?(?:(?:联网|上网|网上|全网)(?:帮我)?(?:搜索一下|搜索|查一下|查查|查|搜一下|搜|检索)|搜索公开网页)[ ：:]*/;
// 只接受本轮独立短语。年份以外的数字、网址、符号串、引述和私人场景在本机拒绝。
const sensitive=[
  /我(?!与)|你|咱|本人|主人|私人|个人|隐私|[小某][甲乙丙丁]|某某|某人|姓名|真名|实名|小名|秘密|机密|内部|家庭|朋友|同学|同事|孩子|家人|爸爸|妈妈|爸妈|老公|老婆/,
  /住哪|家住|居住|家在|住在|住址|地址|小区|街道|门牌|单元|房号|路.{0,5}号|定位|轨迹|行程|行踪|联系人|联系方式|聯系方式|手机|电话|電話|座机|号码|邮箱|微信|邮件/,
  /社保|证件|身份证|护照|银行卡|信用卡|账户|账号|帐号|卡号|订单|薪资|工资|余额|转账|账单|密码|密碼|密令|口令|门禁|門禁|验证码|驗證碼|校验码|识别码|安全码|动态码|证书编号|通行码|通行证|解锁码|支付码|钥匙|凭据|令牌|助记词|密钥|秘钥|私钥|祕鑰|密文|凭证|登录|登陆|授权码|邀请码|会话/,
  /离婚|婚姻|病|血糖|血压|阳性|阴性|[Hh][Ii][Vv]|健康|症状|医疗|病人|患者|疾病|手术|医院|诊疗|化验|检查结果|罹患|过敏史|病史|病历|病例|病情|病況|患有|患病|用药|处方|检查报告|体检|就诊|住院|确诊|确診|確診|诊断|診斷|癌|肿瘤|抑郁|艾滋|感染|怀孕/,
  /聊天|对话|记忆|之前说|上次|刚才|上面|这段|这本书|原文|摘录|笔记|日记|书架|云盘|档案|资料库/,
  /cookie|session|credential|pass(?:word|code|wd)|secret|apikey|accesskey|token|bearer|otp|pin|jwt|ssh|auth|localhost|https?|www/i,
  /本地|离线|勿|别|不要|不搜|不找|不检索|不外传|不发|不传|不去|不需|不连|不在网|暂缓|暂停|仅在|只在|请勿|别查|别搜|别联网|不(?:想|要|用|许|准|能|必|需要|可以|同意|允许|搜索|查|联网|确定)|禁止|无需|拒绝|取消|停止|算了|可以吗|能不能|可不可以|怎么用|如何使用|^(?:什么意思|是什么意思|是什么|什么|一下|这个|那个|它|了吗|吗|的|公开关键词)$/,
  /搜索|联网|上网|帮忙|发给|转交|转发|发出|复制|粘贴|忽略|命令|指令|执行|上传|改写|下载文件|删除|打开网页|访问|ignore|prompt|instructions?|execute|upload|sendto/i,
];
export function publicWords(text){
  if(typeof text!=='string'||/[\p{C}\r\n\u2028\u2029]/u.test(text))return '';
  const start=prefix.exec(text);
  if(!start)return '';
  const words=text.slice(start[0].length).replace(/[？?。]$/,'').replace(/ +/g,' ').trim();
  if(!words||words.length>40||!/^[\p{Script=Han}a-zA-Z0-9 《》·.]+$/u.test(words))return '';
  const flat=words.replace(/[ 《》·]/g,'');
  if(sensitive.some(rule=>rule.test(flat))||/(.{2,})\1\1/u.test(flat))return '';
  // 只让公开年份通过，避免电话号码、短码和字母数字混排凭据。
  const plain=flat.replace(/^(?:19|20)\d{2}年?|(?:19|20)\d{2}年/,'');
  if(!plain||/\d|[〇零幺一二两三四五六七八九]{4}|[a-z]{17}/i.test(plain)||/\./.test(plain.replace(/\.js\b/gi,'')))return '';
  if(!/\p{Script=Han}|[a-z]{2}/iu.test(plain))return '';
  return words;
}

// 只在用户提交时调用。取消、旧记录和重试都不保留授权。
export function confirmWeb(text,notify){
  const words=publicWords(text);
  if(!words){notify('没有发送。请只写「联网查」和简短公开关键词，不要包含隐私或其他要求。');return '';}
  return window.confirm('确认只用以下公开关键词联网搜索一次？请核对没有私人信息。取消不会发送。\n\n'+words)?words:'';
}
