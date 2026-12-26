// 検索を画面とは別のスレッドで行う。終わらない正規表現でも、画面側から止められる。
import { collectLines, compile, eachMatch, expand, literalOf } from "./search-core.js";

const MAX_HITS = 10000;
const send = (type, data = {}) => self.postMessage({ type, ...data });

const jobs = {
  /** 文書内の一致箇所 [from, to, from, to, …]。replacement があれば、それぞれの置換後の文字列も返す */
  scan({ text, query, range, replacement = null }) {
    send("matching");
    const found = [];
    const inserts = replacement === null ? null : [];
    eachMatch(text, query, (from, to, match) => {
      found.push(from, to);
      inserts?.push(expand(replacement, match, query));
    }, range);
    return { found, inserts };
  },

  /** 開いている文書の一覧から探す */
  documents({ documents, query, range }) {
    send("matching");
    let left = MAX_HITS;
    const groups = [];
    for (const { text, ...doc } of documents) {
      const { count, lines } = collectLines(text, query, { limit: left, range });
      left -= count;
      if (count) groups.push({ ...doc, count, lines });
    }
    send("hits", { groups });
    return { files: documents.length, truncated: left <= 0 };
  },

  /** フォルダ内を探す。edited: 画面で編集中の文書。ディスク上の内容の代わりに使う */
  async folder({ request, token, query, edited }) {
    compile(query); // 条件の誤りは、ファイルを読み始める前に知らせる
    const texts = new Map(edited.map((d) => [d.path, d.text]));
    const response = await fetch("/api/search", {
      method: "POST",
      headers: { "X-Editor-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...request, literal: literalOf(query), match_case: query.matchCase, always: [...texts.keys()],
      }),
    });
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.detail ?? response.statusText);

    let left = MAX_HITS;
    let stats = null;
    let groups = [];
    let sent = 0;
    const flush = () => { if (groups.length) send("hits", { groups }); groups = []; sent = Date.now(); };
    const receive = (item) => {
      if (item.error) throw new Error(item.error);
      if (item.done) stats = item.done;
      if (item.progress !== undefined) { flush(); send("progress", { files: item.progress }); }
      if (item.path === undefined) return;
      if (query.mode === "regex") send("matching", { path: item.path });
      const { count, lines } = collectLines(texts.get(item.path) ?? item.text, query, { limit: left });
      if (query.mode === "regex") send("waiting");
      left -= count;
      if (count) groups.push({ path: item.path, count, lines });
      if (Date.now() - sent > 200) flush();
    };

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let parts = []; // 1 行は最大で約 10MB。届くたびに連結し直さない
    while (left > 0) {
      const { done, value } = await reader.read();
      if (done) break;
      const pieces = decoder.decode(value, { stream: true }).split("\n");
      for (const [i, piece] of pieces.entries()) {
        parts.push(piece);
        if (i === pieces.length - 1) break;
        receive(JSON.parse(parts.join("")));
        parts = [];
        if (left <= 0) break;
      }
    }
    flush();
    if (left <= 0) { reader.cancel().catch(() => {}); return { truncated: true }; }
    if (!stats) throw new Error("検索が途中で切れました");
    return stats;
  },
};

self.onmessage = async ({ data }) => {
  try { send("done", { result: await jobs[data.job](data) }); } catch (e) { send("error", { message: e.message }); }
};
