import {e} from "./core/dom.mjs";
import {marker, parseCitations} from "../reading/citations.mjs";

export function buddyCitations(row, who, rich) {
  const text = String(row.text || "");
  if (who !== "agent-shutong" || row.from || row.fromHome || row.isLiveProgress) return rich(text);
  const found = parseCitations(text);
  if (!found) return rich(text);
  const {body, sources} = found;
  const anchor = ({href, line}, word = line) =>
    `<a href="${e(href)}" target="_blank" rel="noopener noreferrer" title="回到原文 · ${e(line)}">${e(word)}</a>`;
  const words = body.split(/(\[\d{1,2}\])/).map(part => sources.has(part) ? anchor(sources.get(part), part) : rich(part));
  return words.join("") + marker + [...sources.values()].map(source => anchor(source)).join("\n");
}
