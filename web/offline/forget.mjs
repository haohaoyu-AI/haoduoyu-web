import {localCopies} from '../core/local-first.mjs';

// 碎碎念另外存的那份网站答复（notes-phone-copy.mjs），身份失效时一起删。
export const NOTE_COPIES = 'notes/';
// 内容复盘上次读到的那份（review-controller.mjs），同样随时能从网站再读到。
export const REVIEW_COPIES = 'review/';

const settled = row => ['acked', 'done', 'archived'].includes(row.status);
/**
 * 身份失效或换了人：把存在手机里、随时能从网站再读到的内容删掉。不写 scope 就不分身份全删：
 * 某个接口先报过「只有本人能用」时，上次的身份已经忘了，认不出该删哪一份。
 * 还没传上去的修改、没处理完的冲突、没发出去的草稿都不动，等本人回来再处理。
 */
export async function dropReadCopies(db, scope = null) {
  const ours = row => scope === null || row.scope === scope;
  await localCopies.clear(NOTE_COPIES);
  await localCopies.clear(REVIEW_COPIES);
  await db.transaction(['entities', 'outbox', 'conflicts', 'meta'], 'readwrite', async tx => {
    const [entities, outbox, conflicts, meta] = await Promise.all(['entities', 'outbox', 'conflicts', 'meta'].map(store => tx.getAll(store)));
    const waiting = new Set([...outbox.filter(row => ours(row) && !settled(row)).map(row => row.entity_id),
      ...conflicts.filter(row => ours(row) && row.resolved_at === null).map(row => row.operation?.entity_id || row.entity_id)]);
    for (const row of entities) if (ours(row) && !row.dirty && !row.conflict && !waiting.has(row.entity_id)) await tx.delete('entities', row.key);
    for (const row of meta) {
      const [, owner, name] = /^\["([^"]+)","(get:|snapshot)/.exec(row.key) || [];
      if (name && (scope === null || owner === scope)) await tx.delete('meta', row.key);
    }
  });
}
