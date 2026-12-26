// 左側のファイル一覧。フォルダを開くたびに、その中身だけを読み込む。
import { api, post } from "./api.js";
import { openPath } from "./modes.js";
import { settings, updateSettings } from "./settings.js";

const panel = document.getElementById("explorer");
const tree = document.getElementById("tree");
const message = document.getElementById("explorer-message");
const toggleButton = document.getElementById("explorer-btn");
const hiddenBox = document.getElementById("hidden-files");
const resizer = document.getElementById("explorer-resizer");

let placesPromise;
/** { library, home, roots } */
export const places = () => (placesPromise ??= api("/api/fs/roots"));

function say(text, kind = "error") {
  message.textContent = text;
  message.dataset.kind = kind;
}

// ---------- ツリー ----------
function createItem({ name, path, dir }, level) {
  const item = document.createElement("li");
  item.setAttribute("role", "none");
  const row = item.appendChild(document.createElement("div"));
  row.className = `row ${dir ? "dir" : "file"}`;
  row.setAttribute("role", "treeitem");
  row.setAttribute("aria-level", level);
  row.tabIndex = -1;
  row.dataset.path = path;
  row.title = `${path}\n（右クリックでパスのコピーなど）`;
  row.style.setProperty("--level", level - 1);
  row.append(Object.assign(document.createElement("span"), { className: "name", textContent: name }));
  if (dir) row.setAttribute("aria-expanded", "false");
  return item;
}

async function fill(row) {
  const { entries, error, truncated } = await post("/api/fs/list", {
    path: row.dataset.path, hidden: settings.hiddenFiles,
  });
  if (error) { say(`${row.textContent}: ${error}`); return false; }
  const list = document.createElement("ul");
  list.setAttribute("role", "group");
  const level = Number(row.getAttribute("aria-level")) + 1;
  list.append(...entries.map((entry) => createItem(entry, level)));
  if (!entries.length || truncated) {
    const note = list.appendChild(document.createElement("li"));
    note.className = "note";
    note.style.setProperty("--level", level - 1);
    note.textContent = truncated ? "項目が多いため、一部だけ表示しています" : "（空）";
  }
  row.parentElement.querySelector(":scope > ul")?.remove();
  row.after(list);
  return true;
}

async function expand(row, open = row.getAttribute("aria-expanded") !== "true") {
  say("");
  if (open && !(await fill(row))) return;
  if (!open) row.parentElement.querySelector(":scope > ul")?.remove();
  row.setAttribute("aria-expanded", String(open));
  markCurrent();
}

async function activate(row) {
  focusRow(row);
  if (row.classList.contains("dir")) return expand(row);
  say("");
  try { await openPath(row.dataset.path); } catch (e) { say(e.message); }
}

/** 開いているフォルダを保ったまま読み直す */
async function reload() {
  say("");
  const open = [...tree.querySelectorAll('[aria-expanded="true"]')].map((r) => r.dataset.path);
  const { roots } = await places();
  tree.replaceChildren(...roots.map((r) => createItem(r, 1)));
  for (const path of open) { // 親が先に並んでいるので、上から順に開き直せる
    const row = rows().find((r) => r.dataset.path === path && r.getAttribute("aria-expanded") === "false");
    if (row) await expand(row, true);
  }
  tree.querySelector(".row").tabIndex = 0;
}

let current = null;
function markCurrent() {
  for (const row of rows()) row.toggleAttribute("data-current", row.dataset.path === current);
}
window.addEventListener("document-changed", (e) => { current = e.detail; markCurrent(); });
window.addEventListener("file-saved", ({ detail: path }) => {
  // 新しく作ったファイルなら、開いているフォルダの一覧に加える
  if (rows().some((r) => r.dataset.path === path)) return;
  const parent = path.replace(/[\\/][^\\/]*$/, "");
  for (const row of rows()) {
    if (row.dataset.path === parent && row.getAttribute("aria-expanded") === "true") expand(row, true);
  }
});

// ---------- 操作 ----------
const rows = () => [...tree.querySelectorAll(".row")];
function focusRow(row) {
  if (!row) return;
  for (const r of tree.querySelectorAll('.row[tabindex="0"]')) r.tabIndex = -1;
  row.tabIndex = 0;
  row.focus();
}
tree.addEventListener("click", (e) => {
  const row = e.target.closest(".row");
  if (row) activate(row);
});

// ---------- パスのコピー ----------
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch { // クリップボードの機能が使えない環境向けの、昔からの方法
    const area = Object.assign(document.createElement("textarea"), { value: text });
    area.style.cssText = "position:fixed;opacity:0";
    const focused = document.activeElement;
    document.body.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    focused?.focus();
    if (!done) return say("コピーできませんでした");
  }
  say(`コピーしました: ${text}`, "info");
}

const menu = document.getElementById("explorer-menu");
let menuRow = null;
function openMenu(row, x, y) {
  menuRow = row;
  focusRow(row);
  menu.hidden = false;
  menu.querySelector("[data-search]").hidden = !row.classList.contains("dir");
  menu.style.left = `${Math.min(x, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(y, innerHeight - menu.offsetHeight - 8)}px`;
  menu.querySelector("button").focus();
}
function closeMenu({ refocus = false } = {}) {
  if (menu.hidden) return;
  menu.hidden = true;
  if (refocus) menuRow?.focus();
}
tree.addEventListener("contextmenu", (e) => {
  const row = e.target.closest(".row");
  if (!row) return;
  e.preventDefault();
  const box = row.getBoundingClientRect(); // キーボードから開いたときは座標がない
  openMenu(row, e.clientX || box.left + 24, e.clientY || box.bottom);
});
menu.addEventListener("click", (e) => {
  if (e.target.closest("[data-search]")) {
    closeMenu();
    window.dispatchEvent(new CustomEvent("find-in-folder", { detail: menuRow.dataset.path }));
    return;
  }
  const what = e.target.closest("button")?.dataset.copy;
  if (!what) return;
  const { path } = menuRow.dataset;
  closeMenu({ refocus: true });
  copy(what === "name" ? path.split(/[\\/]/).filter(Boolean).pop() ?? path : path);
});
menu.addEventListener("keydown", (e) => {
  const buttons = [...menu.querySelectorAll("button:not([hidden])")];
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (step) buttons[(buttons.indexOf(document.activeElement) + step + buttons.length) % buttons.length].focus();
  else if (e.key === "Escape") closeMenu({ refocus: true });
  else return;
  e.preventDefault();
});
document.addEventListener("pointerdown", (e) => { if (!menu.contains(e.target)) closeMenu(); });
window.addEventListener("blur", () => closeMenu());
tree.addEventListener("scroll", () => closeMenu());

tree.addEventListener("keydown", (e) => {
  const row = e.target.closest(".row");
  if (row && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "c") {
    e.preventDefault();
    copy(row.dataset.path);
    return;
  }
  if (row && e.shiftKey && e.key === "F10") {
    e.preventDefault();
    const box = row.getBoundingClientRect();
    openMenu(row, box.left + 24, box.bottom);
    return;
  }
  if (!row || e.metaKey || e.ctrlKey || e.altKey) return;
  const all = rows();
  const index = all.indexOf(row);
  const open = row.getAttribute("aria-expanded");
  const parent = row.parentElement.parentElement.closest("li")?.querySelector(":scope > .row");
  const actions = {
    ArrowDown: () => focusRow(all[index + 1]),
    ArrowUp: () => focusRow(all[index - 1]),
    ArrowRight: () => (open === "false" ? expand(row, true) : open && focusRow(all[index + 1])),
    ArrowLeft: () => (open === "true" ? expand(row, false) : focusRow(parent)),
    Home: () => focusRow(all[0]),
    End: () => focusRow(all.at(-1)),
    Enter: () => activate(row),
    " ": () => activate(row),
  };
  if (!actions[e.key]) return;
  e.preventDefault();
  actions[e.key]();
});

// ---------- 表示・幅 ----------
function applyLayout() {
  panel.hidden = resizer.hidden = !settings.explorer;
  toggleButton.setAttribute("aria-pressed", String(settings.explorer));
  panel.style.width = `${settings.explorerWidth}px`;
}
function setVisible(explorer) {
  updateSettings({ explorer });
  applyLayout();
}
export function showExplorer(text) {
  setVisible(true);
  say(text, "info");
  tree.querySelector('.row[tabindex="0"]')?.focus();
}
toggleButton.addEventListener("click", () => setVisible(!settings.explorer));
document.getElementById("explorer-reload").addEventListener("click", reload);
hiddenBox.checked = settings.hiddenFiles;
hiddenBox.addEventListener("change", () => { updateSettings({ hiddenFiles: hiddenBox.checked }); reload(); });
const isMac = /Mac/.test(navigator.platform);
window.addEventListener("keydown", (e) => {
  if ((isMac ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
    e.preventDefault();
    setVisible(!settings.explorer);
  }
}, true);

const resizeTo = (width) => {
  updateSettings({ explorerWidth: Math.round(Math.min(Math.max(width, 160), 600)) });
  applyLayout();
};
resizer.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  resizer.setPointerCapture(e.pointerId); // プレビューの枠の上でも追従させる
  const offset = panel.getBoundingClientRect().left;
  const move = (ev) => resizeTo(ev.clientX - offset);
  resizer.addEventListener("pointermove", move);
  resizer.addEventListener("lostpointercapture", () => resizer.removeEventListener("pointermove", move), { once: true });
});
resizer.addEventListener("keydown", (e) => {
  const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
  if (step) { e.preventDefault(); resizeTo(settings.explorerWidth + step); }
});

applyLayout();
reload().catch((e) => say(e.message));
