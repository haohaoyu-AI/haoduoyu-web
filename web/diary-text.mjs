// 只生成阅读用的文字，详情、Drive 原件和编辑框仍用各自的原文。
export const diaryHeading = title => (title || '').replace(/\.note\.pdf$/i,'').trim();

export function diaryText(text,title='') {
  const heading = diaryHeading(title);
  return (text || '').replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')
    .replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/,'')
    .replace(/<!--[\s\S]*?(?:-->|$)/g,'')
    // 老日记结尾统一有「原件」小标题和几行 PDF 链接。详情下方已有 Drive 按钮，这里不再露出。
    .replace(/^#{1,6}[ \t]+原件[ \t]*\n(?:[ \t]*\n)*(?:[ \t]*!?\[\[[^\]\n]*\]\][ \t]*(?:\n|$))+/gm,'')
    .replace(/^[ \t]*\[\[[^\]\n]*\.(?:pdf|note)(?:\|[^\]\n]*)?\]\][ \t]*$/gim,'')
    .replace(/!\[\[[^\]\n]*\]\]/g,'')
    .replace(/\[\[([^\]\n]+)\]\]/g,(_,name) => name.split('|').at(-1))
    .replace(/^[ \t]*\[原件\]\([^\n]*\)[ \t]*$/gm,'')
    .replace(/\*\*([^*\n]+)\*\*/g,'$1')
    .replace(/^(#{1,6})[ \t]+(.+)$/gm,(_,marks,line) => {
      const name = line.trim();
      if (name === heading || /\.note\.pdf$/i.test(name)) return '';
      if (marks === '#' && /^\d{4}年\d{1,2}月\d{1,2}日/.test(name) &&
          (!heading || name.endsWith(heading) || name.split(/\s*·\s*/).includes(heading))) return '';
      return name;
    })
    .replace(/^- /gm,'').trim();
}
