// 編集中の HTML のどこが、表示中のどの要素・文字にあたるかを調べる。
//
// 表示用の HTML にだけ、各開始タグへ元の位置を示す属性を付ける (annotate)。
// 表示側では preview-helper.js が、ページの JavaScript が動く前にこの属性を読み取って消す。
export const POSITION = "data-md-editor-pos";

const TOKEN = /<!--[\s\S]*?(?:-->|$)|<!(?!--)[^>]*>|<\/([a-z][^\s/>]*)[^>]*>|<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;
const VOID = new Set("area base br col embed hr img input link meta source track wbr".split(" "));
// 中身をタグとして扱わない要素
const RAW = new Set("script style textarea title template noscript iframe xmp noembed noframes".split(" "));

/**
 * 返り値の tags は開始タグ、texts はタグとタグの間の文字。
 * texts の場所は「要素 pos の最初の子（after なら直後）から skip 個進んだところ」で表す。
 */
export function scan(html) {
  const tags = [];
  const texts = [];
  const stack = [];
  let anchor = null;
  let end = 0;
  const addText = (to) => {
    if (to > end && anchor) texts.push({ from: end, to, ...anchor, skip: anchor.skip++ });
  };
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(html); m; m = TOKEN.exec(html)) {
    const [whole, close, open, attributes] = m;
    addText(m.index);
    end = m.index + whole.length;
    if (close) {
      const at = stack.findLastIndex((e) => e.name === close.toLowerCase());
      if (at >= 0) {
        anchor = { pos: stack[at].pos, after: true, skip: 0 };
        stack.length = at;
      }
    } else if (open) {
      const name = open.toLowerCase();
      const tag = { pos: m.index, from: m.index, to: end, insertAt: m.index + 1 + open.length };
      tags.push(tag);
      const inSvg = name === "svg" || stack.some((e) => e.name === "svg" || e.name === "math");
      if (VOID.has(name) || (inSvg && attributes.endsWith("/"))) {
        anchor = { pos: tag.pos, after: true, skip: 0 };
        continue;
      }
      stack.push({ name, pos: tag.pos });
      anchor = { pos: tag.pos, after: false, skip: 0 };
      if (RAW.has(name) && !inSvg) {
        const rest = html.slice(end).search(new RegExp(`</${name}`, "i"));
        end = rest < 0 ? html.length : end + rest;
        tag.to = end; // 中身の選択は、その要素の選択とみなす
        TOKEN.lastIndex = end;
      }
    } else if (whole.startsWith("<!--") && anchor) {
      anchor.skip++;
    }
  }
  addText(html.length);
  return { html, tags, texts };
}

/** 目印を付けた表示用の HTML。改行は増やさないので、エラーの行番号はずれない */
export function annotate({ html, tags }) {
  let result = "";
  let end = 0;
  for (const { pos, insertAt } of tags) {
    result += `${html.slice(end, insertAt)} ${POSITION}="${pos}"`;
    end = insertAt;
  }
  return result + html.slice(end);
}

const inert = document.implementation.createHTMLDocument("").createElement("div");
function decode(raw) { // &amp; などを文字に直す
  if (!raw.includes("&")) return raw;
  inert.innerHTML = raw.replaceAll("<", "&lt;");
  return inert.textContent;
}

/** 選択範囲を、表示側で光らせるものの一覧にする */
export function locate({ html, tags, texts }, selections) {
  const found = { texts: [], elements: [] };
  for (const s of selections) {
    for (const { from, to, pos, after, skip } of texts) {
      if (from >= s.to || to <= s.from) continue;
      const raw = html.slice(from, to);
      let a = Math.max(s.from - from, 0);
      let b = Math.min(s.to - from, raw.length);
      if (!raw.slice(a, b).trim()) continue;
      for (const m of raw.matchAll(/&#?\w+;?/g)) { // &amp; の途中で切らない
        const stop = m.index + m[0].length;
        if (m.index < a && a < stop) a = m.index;
        if (m.index < b && b < stop) b = stop;
      }
      found.texts.push({ pos, after, skip, text: decode(raw), a: decode(raw.slice(0, a)).length, b: decode(raw.slice(0, b)).length });
    }
    for (const { from, to, pos } of tags) {
      if (from < s.to && to > s.from) found.elements.push({ pos, only: from <= s.from && s.to <= to });
    }
  }
  return found;
}
