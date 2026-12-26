// 上部のタブによる機能の切り替え。各モードの未保存状態をまとめて扱う。
// 切り替えても、それぞれの編集内容はそのまま残る。
import { desktop } from "./api.js";
import { extension, samePath } from "./documents.js";

// 名前 → { title(), path(), isDirty(), open(path), onShow?(), select?(path), target, documents() }
// target: 表示中の文書（editor.js の searchTarget）
// documents(): 開いている文書 [{ name, path, text, active }]。active は、そのモードで表示中のもの
const modes = {};
let active = "markdown";
let sent = {};

/** モードを登録する。内容や保存状態が変わったら refresh() を呼ぶこと。 */
export function registerMode(name, mode) {
  modes[name] = mode;
  return { refresh };
}
export const activeMode = () => active;

function refresh() {
  const mode = modes[active];
  if (!mode) return;
  const title = `${mode.isDirty() ? "● " : ""}${mode.title() ?? ""} - Markdown Editor`;
  const path = mode.path() ?? null;
  const dirty = anyDirty();
  document.title = title;
  if (sent.path !== path) window.dispatchEvent(new CustomEvent("document-changed", { detail: path }));
  sent.path = path;
  // デスクトップ版だけ: 題名と、閉じるときに確認が要るか（どれかのモードが未保存か）を伝える
  const app = desktop();
  if (!app) return;
  if (sent.dirty !== dirty) app.set_dirty(dirty);
  if (sent.title !== title) app.set_title(title);
  Object.assign(sent, { dirty, title });
}
const anyDirty = () => Object.values(modes).some((m) => m.isDirty());

export function showMode(name) {
  active = name;
  for (const tab of tabs) {
    const on = tab.dataset.mode === name;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
    document.getElementById(`mode-${tab.dataset.mode}`).classList.toggle("inactive", !on);
    document.querySelector(`.tools[data-for="${tab.dataset.mode}"]`).hidden = !on;
  }
  modes[name]?.onShow?.();
  refresh();
}

const MODE_BY_EXTENSION = { md: "markdown", markdown: "markdown", html: "html", htm: "html" };

/** ファイルを、種類に合ったタブで開く */
export async function openPath(path) {
  // 編集中の HTML が読み込んでいる CSS / JS なら、HTML タブの中で切り替える
  if (active === "html" && modes.html.select(path)) return;
  const name = MODE_BY_EXTENSION[extension(path)] ?? "text";
  await modes[name].open(path);
}

// ---------- 検索・置換から使う ----------
export const activeTarget = () => modes[active].target;
export const activePath = () => modes[active].path() ?? null;
export const openDocuments = () => Object.entries(modes).flatMap(([mode, m]) =>
  m.documents().map((d) => ({ ...d, mode, active: d.active && mode === active })));

/** 文書を表示して target を返す。既に開いていれば読み直さない。開くのを取り消されたら null */
export async function reveal({ mode, path }) {
  const found = openDocuments().find((d) => (path ? d.path && samePath(d.path, path) : d.mode === mode && !d.path));
  if (found) {
    if (active !== found.mode) showMode(found.mode);
    modes[active].select?.(found.path);
  } else {
    if (!path) throw new Error("この文書は、もう開かれていません");
    await openPath(path);
    if (!activePath() || !samePath(activePath(), path)) return null;
  }
  return activeTarget();
}

const tabs = [...document.querySelectorAll('.toolbar .tabs [role="tab"]')];
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => showMode(tab.dataset.mode));
  tab.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    showMode(next.dataset.mode);
    next.focus();
  });
});
window.addEventListener("pywebviewready", refresh);
window.addEventListener("beforeunload", (e) => {
  if (anyDirty()) { e.preventDefault(); e.returnValue = ""; }
});
