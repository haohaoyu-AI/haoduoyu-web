// 只识别直接交代的写作工作，不能从随手写下的愿望、转述或引文取得执行许可。
const writingLead=/^(?:嗯|好的?|那个|能不能|可不可以|小鱼|ai|[，,\s：:])*(?:帮(?:助)?我|替我|给我|请(?:你)?|麻烦(?:你)?|我想请你|我想让你|你帮我|帮忙)/iu;
const writingNoun=/底稿|初稿|写作提纲|文章提纲|文章大纲|文稿|投稿稿件|文章草稿|写作大纲|发文草稿|选题稿|稿子/u;
const draftingVerb=/写|起草|拟|整(?:理)?|准备|做|出|列|生成|打|来|弄|构思|策划|创作/u;
const writingArticle=/(?:写|起草|拟|创作|构思|生成|做|整理成|准备|撰写|出).{0,30}(?:篇|文章|稿件|公众号文|图文稿|推文|头条文|长文)/u;
const writingStop=/(?:不用|不要|不必|不需要|先不|暂时不|别)(?:再|急着|你)?(?:帮|替|给我|写|起草|准备|生成|做|执行|弄|打稿)|不想写|取消|作废|暂缓|不写了|只[做要]?记录|仅记录|算了|以后再写/;
const writingOther=/翻译|提取|删掉|删除|发布|转发|查找|搜一下|找出|提醒我|记下|记住|存下|收藏|总结一下|检查|评价|分析一下|打分|审阅|润色|保存|转述|复述/;
function writingSentence(line) {
  const command=line.trim();
  if(!command||writingOther.test(command.slice(0,12)))return false;
  const bare=/^(?:给|为)?(?:V字|Z极客)?[ ，,]*(?:准备|起草|写|拟|生成|整理|做)(?:一[份篇个])?(?:写作)?(?:底稿|初稿|文章大纲|文章提纲)/iu;
  if(!writingLead.test(command)&&!bare.test(command))return false;
  return writingArticle.test(command)||writingNoun.test(command)&&draftingVerb.test(command);
}
export function writingRequest(value) {
  if(typeof value!=='string'||value.length>4000)return null;
  const text=value.normalize('NFKC').trim();
  const direct=text.replace(/[「“『"‘][^」”』"’]*[」”』"’]/gu,'');
  if(!direct||writingStop.test(direct)||!direct.split(/[。!！?？\n；;]/u).some(writingSentence))return null;
  const v=/v\s*字/i.test(text),z=/z\s*极客/i.test(text);
  return {account:v===z?'':v?'V字':'Z极客'};
}
