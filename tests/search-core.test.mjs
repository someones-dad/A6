// node で動かす（tests/test_search.py から呼ばれる）
import assert from "node:assert/strict";
import { collectLines, eachMatch, expand } from "../static/search-core.js";

const find = (text, query, range) => {
  const found = [];
  eachMatch(text, { mode: "normal", ...query }, (from, to) => { found.push([from, to]); }, range);
  return found;
};
const replaced = (text, query, replacement) => {
  let out = "", at = 0;
  eachMatch(text, query, (from, to, m) => { out += text.slice(at, from) + expand(replacement, m, query); at = to; });
  return out + text.slice(at);
};
const regex = (text, more) => ({ text, mode: "regex", ...more });

// 大文字と小文字、記号
assert.equal(find("Foo foo FOO", { text: "foo" }).length, 3);
assert.deepEqual(find("Foo foo", { text: "foo", matchCase: true }), [[4, 7]]);
assert.deepEqual(find("a.c abc", { text: "a.c" }), [[0, 3]]);
assert.equal(find("[x](y) $1 a-b /", { text: "$1 a-b /" }).length, 1);
// 単語単位
assert.deepEqual(find("cat concat cat_x (cat)", { text: "cat", word: true }), [[0, 3], [18, 21]]);
assert.deepEqual(find("検索機能 検索", { text: "検索", word: true }), [[5, 7]]);
assert.deepEqual(find("a == b === c", { text: "==", word: true }), [[2, 4]]);
assert.equal(find("concat", regex("cat", { word: true })).length, 1); // 正規表現では無効
// 拡張
assert.deepEqual(find("a\tb\nc", { text: "b\\r\\nc", mode: "extended" }), [[2, 5]]);
assert.deepEqual(find("A\\n", { text: "\\x41\\\\n", mode: "extended" }), [[0, 3]]);
assert.equal(find("a\\nb", { text: "\\n" }).length, 1);
// 正規表現
assert.deepEqual(find("ab\ncd", regex("^.")), [[0, 1], [3, 4]]);
assert.equal(find("a\nb", regex("a.b")).length, 0);
assert.equal(find("a\nb", regex("a.b", { dotAll: true })).length, 1);
assert.equal(find("a\nb", regex("a\\r\\nb")).length, 1);
assert.equal(find("a\nb", regex("a[\\r\\n]b")).length, 1);
assert.deepEqual(find("a\n😀", regex("^")), [[0, 0], [2, 2]]);
assert.equal(find("a-b", regex("a\\-b")).length, 1); // 不要な \ があっても動く
assert.throws(() => find("a", regex("(")), /正規表現に誤り/);
assert.throws(() => find("a", { text: "" }), /入力してください/);
// 範囲
assert.deepEqual(find("aXaXa", { text: "a" }, { from: 1, to: 4 }), [[2, 3]]);
// 置換
assert.equal(replaced("a1 b2", regex("(\\w)(\\d)"), "$2\\1"), "1a 2b");
assert.equal(replaced("x", regex("(?<n>x)"), "[$<n>${1}$&$$]"), "[xxx$]");
assert.equal(replaced("a,b", { text: ",", mode: "extended" }, "\\n"), "a\nb");
assert.equal(replaced("a", { text: "a", mode: "normal" }, "$&\\n"), "$&\\n");
assert.equal(replaced("a\nb", regex("^"), "> "), "> a\n> b");
// 行の一覧
const { count, lines } = collectLines("x\nfoo Foo\n\nfoo", { text: "foo", mode: "normal" });
assert.equal(count, 3);
assert.deepEqual(lines.map((l) => [l.line, l.from, l.marks]), [[2, 2, [[0, 3], [4, 7]]], [4, 11, [[0, 3]]]]);
const long = collectLines(`${"a".repeat(5000)}foo${"b".repeat(5000)}`, { text: "foo", mode: "normal" }).lines[0];
assert.ok(long.text.length <= 302);
assert.equal(long.text.slice(...long.marks[0]), "foo");
assert.equal(collectLines("aaaa", { text: "a", mode: "normal" }, { limit: 3 }).count, 3);
// 1 行が長く、一致が多くても遅くならない
const started = Date.now();
collectLines("a ".repeat(500000), { text: "a", mode: "normal" });
assert.ok(Date.now() - started < 3000);
