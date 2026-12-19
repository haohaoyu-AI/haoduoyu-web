import {Marked} from './vendor/marked.esm.js';
import {e} from './core/dom.mjs';
import {summaryMarkdown} from '../shared/diary-voice.mjs';

// 颜色由站点按皮肤选择，输入不能指定 CSS。识别常见旧写法但绝不照抄标签。
const tones = new Map(Object.entries({红:'red',橙:'orange',绿:'green',蓝:'blue',紫:'purple',
  red:'red',orange:'orange',green:'green',blue:'blue',purple:'purple'}));
const toneExtension = {
  name:'summaryTone',level:'inline',
  start(src) { return src.search(/\[(?:红|橙|绿|蓝|紫)[:：]|<(?:font|span)\s/i); },
  tokenizer(src) {
    const m = /^\[([红橙绿蓝紫])[:：]([^\]\n]+)\]/.exec(src) ||
      /^<font +color=["']?([a-z]+)["']?>([^\n<]+)<\/font>/i.exec(src) ||
      /^<span +style=["']color: *([a-z]+);?["']>([^\n<]+)<\/span>/i.exec(src);
    const tone = m && tones.get(m[1].toLowerCase());
    if (tone) return {type:'summaryTone', raw:m[0], tone, tokens:this.lexer.inlineTokens(m[2])};
  },
  renderer({tone,tokens}) {
    return '<span class="dj-tone-' + tone + '">' + this.parser.parseInline(tokens) + '</span>';
  }
};
// 不请求站外图片，不执行 HTML。外链只允许明确的 HTTP(S) 地址，且不传来源页。
const summaryParser = new Marked({
  gfm:true, breaks:true, async:false, extensions:[toneExtension],
  renderer:{
    html({text}) { return e(text); },
    text({text,tokens}) {
      return tokens ? this.parser.parseInline(tokens) : e(text).replace(/&amp;(#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z0-9]{1,30});/gi,'&$1;');
    },
    image({text}) { return e(text || '图片'); },
    link({href,tokens}) {
      const label = this.parser.parseInline(tokens);
      if (!/^https?:\/\//i.test(href) || /[\s\\]/.test(href)) return label;
      let url;
      try { url = new URL(href); } catch { return label; }
      if (url.username || url.password) return label;
      return '<a target="_blank" rel="noopener noreferrer" href="' + e(url.href) + '">' + label + '</a>';
    }
  }
});
function summaryMarkup(text, inline) {
  try { return inline ? summaryParser.parseInline(text) : summaryParser.parse(text); }
  catch { return e(text); }
}
export function renderVoiceSummary(sections) {
  const md = summaryMarkdown(sections);
  if (md !== null) return '<div class="dj-sum dj-markdown">' + summaryMarkup(md,false) + '</div>';
  const list = sections.map(({title,points}) => (title ? '<h4>' + summaryMarkup(title.replace(/^#{1,6}\s+/,''),true) + '</h4>' : '') +
    '<ul>' + points.map(point => '<li>' + summaryMarkup(point.replace(/^[-*•]\s+/,''),true) + '</li>').join('') + '</ul>').join('');
  return '<div class="dj-sum">' + list + '</div>';
}
