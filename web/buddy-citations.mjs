import {e} from "./core/dom.mjs";

// 东京翻书后加在回答末尾的出处。单独的书名、普通编号和查日记的出处都不当作书房位置。
export function buddyCitations(row, who, rich) {
  const text = String(row.text || ""), marker = "\n\n出处\n";
  const at = text.lastIndexOf(marker);
  if (who !== "agent-shutong" || row.from || row.fromHome || row.isLiveProgress || at <= 0) return rich(text);
  const body = text.slice(0, at), lines = text.slice(at + marker.length).split("\n");
  const links = new Map(), sources = [];
  for (const line of lines) {
    const match = /^\[([1-9]\d?)\] 《([^《》\r\n]{1,300})》第 ([1-9]\d{0,5}) 章(?: (.{1,300}))?$/u.exec(line);
    if (!match || +match[1] !== sources.length + 1) return rich(text);
    const [, number, title, chapter, heading = ""] = match, label = "[" + number + "]";
    if (!body.includes(label) || !title.trim()) return rich(text);
    const hash = new URLSearchParams({cite:title, chapter, heading});
    const anchor = word => `<a href="/reading/#${e(hash)}" target="_blank" rel="noopener noreferrer" title="回到原文 · ${e(line)}">${e(word)}</a>`;
    links.set(label, anchor(label));
    sources.push(anchor(line));
  }
  return body.split(/(\[\d{1,2}\])/).map(part => links.get(part) || rich(part)).join("") + marker + sources.join("\n");
}
