// 搬到 shared/，网站服务器整理每日录音时也用同一份。
export * from '../shared/diary-text.mjs';

// 仅在阅读视图隐藏导入程序生成的结尾，正文、手动编辑、备份仍用原始文本。
export function readingBody(text) {
  if (!text || !text.includes('---')) return text;
  const at = text.lastIndexOf('\n---');
  if (at < 0) return text;
  const tail = text.slice(at+4).trimEnd();
  if (!/^[ \t]*\r?\n/.test(tail)) return text;
  const line = tail.trim().replace(/\s+/g,' ');
  const source = /^来源[：:] *(.*)$/.exec(line)?.[1];
  if (!source) return text;
  const ids = /^得到 *note_id *\d+(?: *[、,，] *\d+)*$/;
  const notes = /^网站碎碎念 *\d{4}-\d{2}-\d{2}$/;
  const parts = source.split(/ *[;；] */);
  if (parts.length === 1 ? ids.test(source) || notes.test(source) : parts.length === 2 && ids.test(parts[0]) && notes.test(parts[1])) {
    return text.slice(0,at).trimEnd();
  }
  return text;
}
