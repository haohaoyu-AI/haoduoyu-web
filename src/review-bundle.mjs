import {consistentRead} from './storage.mjs';
import {fail} from './security.mjs';
import {reviewSpecs} from './content-review-validation.mjs';

// 内容复盘一次读完：GET /api/v1/review/bundle?account=V字&resources=articles,snapshots,reports
// 只读，不改任何记录。要的每一类，给出的记录、顺序和每条的样子，都等于原来那一类的列表接口（只带 account）
// 从第一页读到最后一页接起来；手册和列表接口一样不分账号。整次读在同一个修改号下完成（read_revision），
// 中途有人保存就整次重读，和分页读要求「每页同一个修改号」是一回事。
// 网页打开内容复盘时用它：原来二十多个分页请求、每个四五个来回，现在每组资料一个请求，查询同时发出。
export const REVIEW_BUNDLE_RESOURCES=Object.freeze(['articles','snapshots','reports','playbooks','benchmark-accounts','benchmark-articles','notes',
  'account-health','prompts/current']);
export const isReviewBundleRoute=route=>route==='/review/bundle';
export async function handleReviewBundle(db,request,env,origin,initialRevision,{owner,actorFor,lists}) {
  if(request.method!=='GET')throw fail(404,'NOT_FOUND','内容复盘接口不存在');
  const query=new URL(request.url).searchParams;
  if([...query.keys()].some(key=>!['account','resources'].includes(key)||query.getAll(key).length!==1)||!query.has('account')||!query.has('resources'))
    throw fail(400,'VALIDATION_ERROR','查询参数无效');
  const account=reviewSpecs.articles.fields.account(query.get('account'));
  const resources=query.get('resources').split(',');
  if(resources.some(name=>!REVIEW_BUNDLE_RESOURCES.includes(name))||new Set(resources).size!==resources.length)
    throw fail(400,'VALIDATION_ERROR','资料类型无效');
  return consistentRead(db,async(store,revision)=>{
    await actorFor(store,request,owner,env,origin);
    const found=await lists(store,owner,account,resources);
    return Response.json({data:{read_revision:revision,resources:Object.fromEntries(resources.map(name=>[name,found[name]]))}});
  },initialRevision);
}
