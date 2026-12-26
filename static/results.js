// 画面下の検索結果。検索ごと → ファイルごと → 行ごとに並べ、選ぶとその場所を開く。
import { baseName } from "./documents.js";
import { reveal } from "./modes.js";
import { settings, updateSettings } from "./settings.js";

const panel = document.getElementById("results");
const list = document.getElementById("results-list");
const message = document.getElementById("results-message");
const resizer = document.getElementById("results-resizer");
const MAX_SETS = 5;
const hits = new WeakMap(); // 行の要素 → { group, line }

const element = (tag, className, text = "") =>
  Object.assign(document.createElement(tag), { className, textContent: text });

function setVisible(visible) {
  panel.hidden = resizer.hidden = !visible;
}

/** 新しい検索結果の枠を一番上に作る */
export function addResults({ text }, folder = "") {
  for (const old of list.children) old.open = false;
  while (list.children.length >= MAX_SETS) list.lastElementChild.remove();
  const set = element("details", "result-set");
  set.open = true;
  const title = set.appendChild(element("summary", "", `「${text}」 検索中…`));
  title.title = folder;
  list.prepend(set);
  list.scrollTop = 0;
  message.textContent = "";
  setVisible(true);

  let total = 0;
  let files = 0;
  let line = "";
  const skipped = (s) => [
    s.large && `10MB 超 ${s.large}`, s.binary && `文字データ以外 ${s.binary}`,
    s.denied && `読み取り不可 ${s.denied}`, s.cloud && `クラウドにあり未ダウンロード ${s.cloud}`,
  ].filter(Boolean).join("、");
  const finish = (text_) => { line = text_; title.textContent = `「${text}」 ${line}`; };
  return {
    total: () => total,
    summary: () => line,
    add(groups) {
      for (const group of groups) {
        total += group.count;
        files++;
        const file = element("details", "result-file");
        file.open = true;
        const name = group.path ?? group.name ?? "無題";
        const head = file.appendChild(element("summary", ""));
        head.append(element("strong", "", baseName(name)), ` ${group.count} 件 `, element("span", "place", name));
        file.append(...group.lines.map((hit) => createHit(group, hit)));
        set.append(file);
      }
    },
    finish(stats) {
      const others = skipped(stats);
      finish([
        `${total}${stats.truncated ? " 件以上（多いため途中まで）" : " 件"} / ${files} ファイル`,
        stats.files !== undefined && `検索したファイル ${stats.files}`,
        others && `対象外: ${others}`,
      ].filter(Boolean).join("　"));
      if (!total) set.append(element("p", "none", "見つかりません"));
    },
    fail: (reason) => finish(`${total} 件（${reason || "中止しました"}）`),
  };
}

function createHit(group, line) {
  const row = element("button", "hit");
  row.type = "button";
  row.tabIndex = -1;
  row.append(element("span", "line", line.line));
  const text = row.appendChild(element("span", "text"));
  let at = 0;
  for (const [from, to] of line.marks) {
    text.append(line.text.slice(at, from), element("mark", "", line.text.slice(from, to)));
    at = to;
  }
  text.append(line.text.slice(at));
  hits.set(row, { group, line });
  return row;
}

let busy = false;
async function jump(row, { focus = true } = {}) {
  if (busy) return;
  busy = true;
  for (const el of list.querySelectorAll(".hit[data-current]")) el.removeAttribute("data-current");
  row.toggleAttribute("data-current", true);
  row.scrollIntoView({ block: "nearest" });
  message.textContent = "";
  try {
    const { group, line } = hits.get(row);
    const target = await reveal(group);
    if (!target) return;
    const place = locate(target.getText(), line);
    if (place.moved) message.textContent = "検索したあとに内容が変わっているため、位置がずれている可能性があります";
    target.select(place.from, place.to);
    if (focus) target.focus();
  } catch (e) {
    message.textContent = e.message;
  } finally {
    busy = false;
  }
}
/** 検索したあとに編集されていたら、元の位置に一番近い同じ文字列を探す */
function locate(text, { from, to, needle }) {
  if (text.startsWith(needle, from) && to <= text.length) return { from, to };
  const before = text.lastIndexOf(needle, from);
  const after = text.indexOf(needle, from);
  const near = before < 0 || (after >= 0 && after - from < from - before) ? after : before;
  if (near < 0) return { from: Math.min(from, text.length), to: Math.min(from, text.length), moved: true };
  return { from: near, to: near + needle.length, moved: true };
}

/** 次（前）の結果へ。端まで来たら反対側に戻る */
export function moveHit(step) {
  const rows = [...(list.querySelector(".result-set[open]")?.querySelectorAll(".hit") ?? [])];
  if (!rows.length) return;
  setVisible(true);
  const now = rows.findIndex((r) => r.hasAttribute("data-current"));
  const row = rows[now < 0 ? (step > 0 ? 0 : rows.length - 1) : (now + step + rows.length) % rows.length];
  row.closest(".result-file").open = true;
  jump(row);
}

list.addEventListener("click", (e) => {
  const row = e.target.closest(".hit");
  if (row) jump(row);
});
list.addEventListener("keydown", (e) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step) return;
  const rows = [...list.querySelectorAll("summary, .hit")].filter((r) => r.checkVisibility?.() ?? r.offsetParent);
  const next = rows[rows.indexOf(document.activeElement) + step];
  if (next) { e.preventDefault(); next.focus(); }
});
document.getElementById("results-prev").addEventListener("click", () => moveHit(-1));
document.getElementById("results-next").addEventListener("click", () => moveHit(1));
document.getElementById("results-clear").addEventListener("click", () => { list.replaceChildren(); setVisible(false); });
document.getElementById("results-close").addEventListener("click", () => setVisible(false));

const resizeTo = (height) => {
  const resultsHeight = Math.round(Math.min(Math.max(height, 90), innerHeight * 0.7));
  updateSettings({ resultsHeight });
  panel.style.height = `${resultsHeight}px`;
};
panel.style.height = `${settings.resultsHeight ?? 220}px`;
resizer.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  resizer.setPointerCapture(e.pointerId);
  const { bottom } = panel.getBoundingClientRect();
  const move = (ev) => resizeTo(bottom - ev.clientY);
  resizer.addEventListener("pointermove", move);
  resizer.addEventListener("lostpointercapture", () => resizer.removeEventListener("pointermove", move), { once: true });
});
resizer.addEventListener("keydown", (e) => {
  const step = { ArrowUp: 20, ArrowDown: -20 }[e.key];
  if (step) { e.preventDefault(); resizeTo(panel.offsetHeight + step); }
});
