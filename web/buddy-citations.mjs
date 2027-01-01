import {e} from "./core/dom.mjs";
import {marker, parseCitations} from "../reading/citations.mjs";

export function buddyCitations(row, who, rich) {
  const text = String(row.text || "");
  if (who !== "agent-shutong" || row.from || row.fromHome || row.isLiveProgress) return rich(text);
  const found = parseCitations(text);
  if (!found) return rich(text);
  return `<span data-book-candidate>${rich(text)}</span>`;
}

function linked(found, rich) {
  const {body, sources} = found;
  const anchor = ({href, line}, word = line) =>
    `<a href="${e(href)}" target="_blank" rel="noopener noreferrer" title="回到原文 · ${e(line)}">${e(word)}</a>`;
  const words = body.split(/(\[\d{1,2}\])/).map(part => sources.has(part) ? anchor(sources.get(part), part) : rich(part));
  return words.join("") + marker + [...sources.values()].map(source => anchor(source)).join("\n");
}

// 只核对屏幕上的候选回答。轮询重画时复用这个聊天框里已核过的结果。
const logs = new WeakMap();
export function watchBuddyCitations(log, rich) {
  if (!log || typeof IntersectionObserver !== "function") return;
  const candidates = log.querySelectorAll("[data-book-candidate]");
  if (!candidates.length) return;
  let state = logs.get(log);
  if (!state) {
    const cache = new Map();
    const observer = new IntersectionObserver(async entries => {
      const visible = entries.filter(entry => entry.isIntersecting && entry.target.isConnected).map(entry => entry.target);
      if (!visible.length) return;
      for (const node of visible) {
        observer.unobserve(node);
        node.dataset.bookCandidate = "checking";
      }
      const texts = [...new Set(visible.map(node => node.textContent))].filter(text => !cache.has(text));
      if (texts.length) {
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 30000);
        const path = "/reading/app.js?v=416";
        const checked = import(path).then(mod => mod.checkBookCitations(texts, controller.signal))
          .catch(() => new Map()).finally(() => clearTimeout(timer));
        for (const text of texts) cache.set(text, checked.then(result => result.get(text)));
        while (cache.size > 80) cache.delete(cache.keys().next().value);
      }
      for (const node of visible) {
        const text = node.textContent, found = await cache.get(text);
        if (!node.isConnected || !log.contains(node) || node.textContent !== text) continue;
        if (found) node.innerHTML = linked(found, rich);
        node.removeAttribute("data-book-candidate");
      }
    }, {root:log});
    state = {observer};
    logs.set(log, state);
  }
  for (const node of candidates) if (!node.dataset.bookCandidate) state.observer.observe(node);
}
