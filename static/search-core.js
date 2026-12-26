// 検索の中身。ファイル内検索とフォルダ内検索で共通に使う（search-worker.js の中で動く）。
// 改行は、文書も検索条件も \n にそろえて扱う。
// query: { text, mode: "normal" | "extended" | "regex", word, matchCase, dotAll }

const code = (digits, base) => String.fromCodePoint(parseInt(digits, base));
/** Notepad++ の「拡張」の記法（\n \t \x41 など）を実際の文字にする */
const unescape = (text) => text
  .replace(/\\(?:([nrt0\\])|x([\da-f]{2})|u([\da-f]{4})|d(\d{3})|o([0-7]{3})|b([01]{8}))/gi, (all, c, x, u, d, o, b) => {
    if (c) return { n: "\n", r: "\r", t: "\t", 0: "\0", "\\": "\\" }[c] ?? all;
    return x ? code(x, 16) : u ? code(u, 16) : d ? code(d, 10) : o ? code(o, 8) : code(b, 2);
  })
  .replace(/\r\n?/g, "\n");

/** 普通の文字列として探すときの、実際の文字列。正規表現なら null */
export const literalOf = ({ text, mode }) =>
  mode === "regex" ? null : mode === "extended" ? unescape(text) : text;

export function compile(query) {
  if (!query.text) throw new Error("検索する文字列を入力してください");
  const flags = `gm${query.matchCase ? "" : "i"}`;
  const literal = literalOf(query);
  if (literal !== null) return new RegExp(literal.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), `${flags}u`);
  // 改行をそろえてあるので、\r\n や \R と書かれていても \n として探す
  const source = query.text.replace(/\\(r\\n|[^])/g, (all, c) => (["r\\n", "r", "R"].includes(c) ? "\\n" : all));
  const all = flags + (query.dotAll ? "s" : "");
  try {
    return new RegExp(source, `${all}u`);
  } catch { // u を付けると、不要な \ などが誤りになる。ない場合の解釈で動くならそれでよい
    try { return new RegExp(source, all); } catch (e) {
      throw new Error(`正規表現に誤りがあります（${e.message.replace(/^Invalid regular expression:\s*/, "")}）`);
    }
  }
}

// 「単語単位」の区切り。Notepad++ と同じく、文字の種類が変わるところを境目とする
const kind = (char) => (char === undefined || /\s/.test(char) ? 0 : /[\p{L}\p{N}\p{M}_\ud800-\udfff]/u.test(char) ? 1 : 2);
const isWord = (text, from, to) =>
  kind(text[from]) !== 0 && kind(text[from]) !== kind(text[from - 1])
  && kind(text[to - 1]) !== 0 && kind(text[to - 1]) !== kind(text[to]);

/** 一致するたびに visit(from, to, match) を呼ぶ。false が返ったらやめる */
export function eachMatch(text, query, visit, { from: start, to: end } = { from: 0, to: text.length }) {
  const regex = compile(query);
  const word = query.word && query.mode !== "regex";
  regex.lastIndex = start;
  for (let match; (match = regex.exec(text));) {
    const from = match.index;
    const to = from + match[0].length;
    if (from > end) return;
    if (to > end || (word && !isWord(text, from, to))) { regex.lastIndex = from + 1; continue; }
    if (visit(from, to, match) === false) return;
    if (from === to) regex.lastIndex = to + (text.codePointAt(to) > 0xffff ? 2 : 1);
  }
}

/** 置換後の文字列。正規表現では \1 $1 ${1} $& $<名前> で一致した部分を使える */
export function expand(replacement, match, { mode }) {
  if (mode === "normal") return replacement;
  if (mode === "extended") return unescape(replacement);
  return replacement
    .replace(/\\([nrt\\])|\\x([\da-f]{2})|[\\$](\d)|\$\{(\d+)\}|\$([$&])|\$<([^>]+)>/gi, (all, c, x, n, braced, s, name) => {
      if (c) return { n: "\n", r: "\r", t: "\t", "\\": "\\" }[c] ?? all;
      if (x) return code(x, 16);
      if (s) return s === "$" ? "$" : match[0];
      if (name) return match.groups?.[name] ?? "";
      return match[Number(n ?? braced)] ?? "";
    })
    .replace(/\r\n?/g, "\n");
}

const MAX_SHOWN = 300;
const MAX_MARKS = 50;
/**
 * 一致した行の一覧 { count, lines: [{ line, from, to, needle, text, marks }] } を返す。
 * from / to / needle は行内で最初の一致。text は表示用に切り詰めた行、marks はその中で一致した範囲
 */
export function collectLines(text, query, { limit = Infinity, range } = {}) {
  const lines = [];
  let count = 0;
  let line = 1;
  let start = 0;
  const endOf = (pos) => { const i = text.indexOf("\n", pos); return i < 0 ? text.length : i; };
  let end = endOf(0);
  let shown = null;
  eachMatch(text, query, (from, to) => {
    if (count >= limit) return false;
    count++;
    while (from > end) { start = end + 1; end = endOf(start); line++; shown = null; }
    if (!shown) {
      const cut = from - start > 100 ? from - 60 : start;
      const last = Math.min(end, cut + MAX_SHOWN);
      shown = { cut, last };
      lines.push({
        line, from, to, needle: text.slice(from, Math.min(to, from + 200)), marks: [],
        text: (cut > start ? "…" : "") + text.slice(cut, last) + (last < end ? "…" : ""),
      });
    }
    const { marks } = lines.at(-1);
    const shift = (shown.cut > start ? 1 : 0) - shown.cut;
    if (from < shown.last && to > from && marks.length < MAX_MARKS) {
      marks.push([from + shift, Math.min(to, shown.last) + shift]);
    }
  }, range);
  return { count, lines };
}
