// 云端字幕里只管算的两样：什么时候在停顿处提交一句，和各句话按先后怎么排。不碰麦克风、网络和页面。
// OpenAI 文档：gpt-live-transcribe 边听边出字，没有停顿检测，要由页面看着停顿、一句一句提交，提交后才给这一句的定稿。
// 开发者论坛有人报过：一句拖到 35 秒左右还不提交，后面就不再出字。所以一句最长 25 秒，没有停顿也提交。
const BLOCK = 1600, BLOCK_MS = 100, FLOOR_BLOCKS = 30;
const TURN_MIN_MS = 4000, TURN_LONG_MS = 12000, TURN_MAX_MS = 25000, PAUSE_MS = 600, SHORT_PAUSE_MS = 300, SPOKE_MS = 300, TALKED_MS = 1500;
const FINAL_WAIT_MS = 15000;

const loudness = block => {
  let sum = 0;
  for (const value of block) sum += value * value;
  return Math.sqrt(sum / block.length) * 32768;
};

/** 听着送出去的声音，说出该做什么：commit 提交这一句；clear 这一段一直很静，清掉；null 接着听。拿不准就提交，不丢人说的话。 */
export function captionTurns() {
  let since = 0, spoke = 0, quiet = 0, loudest = 0, heard = false, talkedLast = false;
  const levels = [];
  const reset = () => { since = spoke = loudest = 0; heard = false; };
  return {
    /** 已经停了多久没人说话。 */
    get quietMs() { return quiet; },
    /** 刚提交的那一句里，确实有人说了一阵话（不是一声响动）。 */
    get talked() { return talkedLast; },
    /** 这一句已经出过字：不管声音多小，都算有人说话。 */
    words() { heard = true; },
    /** block 是 100 毫秒左右的一小段（最后一段可以短）。 */
    hear(block) {
      const ms = block.length / BLOCK * BLOCK_MS, level = loudness(block);
      levels.push(level);
      if (levels.length > FLOOR_BLOCKS) levels.shift();
      const speech = level >= 40 && level >= Math.min(...levels) * 2.5;
      since += ms;
      loudest = Math.max(loudest, level);
      if (speech) { spoke += ms; quiet = 0; } else quiet += ms;
      const talked = spoke >= SPOKE_MS || heard;
      const act = talked && (quiet >= PAUSE_MS && since >= TURN_MIN_MS || quiet >= SHORT_PAUSE_MS && since >= TURN_LONG_MS) ? 'commit'
        : since >= TURN_MAX_MS ? talked || loudest >= 100 ? 'commit' : 'clear' : null;
      if (act) { talkedLast = spoke >= TALKED_MS; reset(); }
      return act;
    },
  };
}
/** 切成 100 毫秒一段。各是各的一份：交给声音线程时整块内存会被拿走。 */
export function captionBlocks(samples) {
  const blocks = [];
  for (let at = 0; at < samples.length; at += BLOCK) blocks.push(samples.slice(at, at + BLOCK));
  return blocks;
}

const flat = text => String(text || '').replace(/\s*\n\s*/g, ' ').trim();
/** 一段字幕里的每一句。换连接时前后两条各记各的，仍按先后接上；定稿按顺序交出去，每句只交一次。 */
export function captionText() {
  const legs = [];
  return {
    leg() { const leg = { order: [], items: new Map(), over: false }; legs.push(leg); return leg; },
    /** 收到一条转写事件。出了新字返回 true。 */
    apply(leg, event, now = Date.now()) {
      const { item_id: id, type = '' } = event;
      if (!id || leg.over) return false;
      const name = /^conversation\.item\.input_audio_transcription\.(delta|completed|failed)$/.exec(type)?.[1] ||
        (type === 'input_audio_buffer.committed' ? 'committed' : '');
      if (!name) return false;
      let item = leg.items.get(id);
      if (!item) {
        // 提交时可能换了编号：这时只有一句正在出字，就是它，别当成两句。
        const open = name === 'committed' ? leg.order.filter(key => leg.items.get(key).text && !leg.items.get(key).committedAt) : [];
        if (open.length === 1) {
          item = leg.items.get(open[0]);
          leg.items.delete(open[0]);
          leg.order[leg.order.indexOf(open[0])] = id;
        } else { item = { text: '', final: false, committedAt: 0 }; leg.order.push(id); }
        leg.items.set(id, item);
      }
      if (item.final) return false;
      if (name === 'committed') { item.committedAt ||= now; return false; }
      if (name === 'delta') { item.text += event.delta || ''; return Boolean(event.delta); }
      item.committedAt ||= now;
      item.final = true;
      if (name === 'completed') item.text = flat(event.transcript) || item.text; // 定稿是空的：已经给人看过的字留着
      return true;
    },
    /** 提交很久还没等到定稿的，就用已经出的字。 */
    sweep(now = Date.now()) {
      let changed = false;
      for (const leg of legs) for (const item of leg.items.values())
        if (!item.final && item.committedAt && now - item.committedAt > FINAL_WAIT_MS) changed = item.final = true;
      return changed;
    },
    settled: leg => [...leg.items.values()].every(item => item.final),
    /** 这条连接不会再来字了。 */
    end(leg) { leg.over = true; for (const item of leg.items.values()) item.final = true; },
    /** 新定下来的几句，加上还在变的那一截。 */
    take() {
      const final = [];
      let partial = '', open = false;
      for (const leg of legs) {
        while (!open && leg.order.length) {
          const item = leg.items.get(leg.order[0]);
          if (!item.final) break;
          leg.order.shift();
          if (flat(item.text)) final.push(flat(item.text));
          item.text = '';
        }
        partial += leg.order.map(id => leg.items.get(id).text).join('');
        if (leg.order.length || !leg.over) open = true;
      }
      return { final, partial: flat(partial) };
    },
  };
}
