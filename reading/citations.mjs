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
