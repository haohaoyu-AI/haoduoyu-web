// 东京翻书后加在回答末尾的出处。正文编号和末尾清单必须一一对应。
export const marker = "\n\n出处\n";
export function parseCitations(text) {
  const at = text.lastIndexOf(marker);
  if (at <= 0) return null;
  const body = text.slice(0, at), lines = text.slice(at + marker.length).split("\n");
  const sources = new Map();
  for (const line of lines) {
    const match = /^\[([1-9]\d?)\] 《([^《》\r\n]{1,300})》第 ([1-9]\d{0,5}) 章(?: (.{1,300}))?$/u.exec(line);
    if (!match || +match[1] !== sources.size + 1) return null;
    const [, number, title, chapter, heading = ""] = match, label = "[" + number + "]";
    if (!body.includes(label) || !title.trim()) return null;
    const href = "/reading/#" + new URLSearchParams({cite:title, chapter, heading});
    sources.set(label, {line, title, chapter:Number(chapter)-1, heading, href});
  }
  return {body, sources};
}

// 只比较连续原文，忽略换行、全半角、引号和标点排版差异，不做近似匹配。
const plain = text => text.normalize("NFKC").replace(/[\s\u200b\u00ad]/gu, "")
  .replace(/(\d[.,:/-](?=\d))|\p{P}/gu, "$1");
export function verifiedCitations(text, book, chapters) {
  const found = parseCitations(text);
  if (!found || !book?.id || !chapters) return null;
  const passages = new Map();
  for (const [label, source] of found.sources) {
    const part = chapters[source.chapter];
    if (!part?.paragraphs?.length || !(source.title === book.title || book.titles?.includes(source.title)) ||
        (source.heading && source.heading !== part.title)) return null;
    passages.set(label, plain(part.paragraphs.join("\n")));
    source.href += "&book=" + encodeURIComponent(book.id);
  }
  // 每处编号都要有自己的引文。重复使用同一编号也不能借另一处真引文通过。
  let start = 0;
  for (const hit of found.body.matchAll(/\[\d{1,2}\]/g)) {
    const before = found.body.slice(start, hit.index).trimEnd();
    start = hit.index + hit[0].length;
    const quoted = /(?:「([^「」]+)」|“([^“”]+)”|『([^『』]+)』|"([^"]+)")[。.!！?？,，;；:：]*$/u.exec(before);
    const words = plain(quoted ? quoted.slice(1).find(Boolean) : before);
    if (Array.from(words).length < 4 || !passages.get(hit[0])?.includes(words)) return null;
  }
  return found;
}
