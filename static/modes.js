// 上部のタブによる機能の切り替え。各モードの未保存状態をまとめて扱う。
// 切り替えても両方の編集内容はそのまま残る。

const modes = {}; // 名前 → { title(), isDirty(), onShow?() }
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
  document.title = title;
  // デスクトップ版だけ: 題名と、閉じるときに確認が要るか（どちらかのモードが未保存か）を伝える
  const api = window.pywebview?.api;
  if (!api?.set_dirty) return;
  const dirty = anyDirty();
  if (sent.dirty !== dirty) api.set_dirty(dirty);
  if (sent.title !== title) api.set_title(title);
  sent = { dirty, title };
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

const tabs = [...document.querySelectorAll('[role="tab"]')];
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => showMode(tab.dataset.mode));
  tab.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const next = tabs[(i + 1) % tabs.length];
    showMode(next.dataset.mode);
    next.focus();
  });
});
window.addEventListener("pywebviewready", refresh);
window.addEventListener("beforeunload", (e) => {
  if (anyDirty()) { e.preventDefault(); e.returnValue = ""; }
});
