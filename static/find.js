// 検索パネル（検索・置換・フォルダ内検索）。項目と動きは Notepad++ にならう。
import { desktop, token } from "./api.js";
import { dirName } from "./documents.js";
import { places } from "./explorer.js";
import { activePath, activeTarget, openDocuments } from "./modes.js";
import { addResults, moveHit } from "./results.js";
import { Cancelled, createSearcher } from "./search-client.js";
import { settings, updateSettings } from "./settings.js";

const $ = (id) => document.getElementById(`find-${id}`);
const panel = document.getElementById("find");
const form = $("form");
const tabs = [...panel.querySelectorAll('[role="tab"]')];
const status = $("status");
const CHECKS = ["backward", "word", "matchCase", "wrap", "subfolders", "hidden", "dotAll"];
const MAX_HISTORY = 10;

const saved = {
  mode: "normal", word: false, matchCase: false, backward: false, wrap: true, dotAll: false,
  filters: "*.*", folder: "", subfolders: true, hidden: false, history: [], filterHistory: [],
  ...settings.find,
};
const inDocument = createSearcher();
const inFolder = createSearcher();
let view = "find"; // find / replace / folder

function say(text, kind = "") {
  status.textContent = text;
  status.dataset.kind = kind;
}

// ---------- 入力欄 ----------
for (const name of CHECKS) $(name).checked = Boolean(saved[name]);
form.elements["find-mode"].value = saved.mode;
$("filters").value = saved.filters;
$("folder").value = saved.folder;

const query = () => ({
  text: $("text").value,
  mode: form.elements["find-mode"].value,
  word: $("word").checked,
  matchCase: $("matchCase").checked,
  dotAll: $("dotAll").checked,
});
function drawHistory() {
  $("history").replaceChildren(...saved.history.map((h) => new Option("", h)));
  const presets = ["*.*", "*.txt", "*.md", "*.py", "*.html *.css *.js", "*.* !*.log"];
  $("filter-list").replaceChildren(...[...new Set([...saved.filterHistory, ...presets])].map((h) => new Option("", h)));
}
const remember = (list, value) =>
  (value && value.length <= 200 ? [value, ...list.filter((v) => v !== value)].slice(0, MAX_HISTORY) : list);
function store() {
  for (const name of CHECKS) saved[name] = $(name).checked;
  saved.mode = query().mode;
  saved.filters = $("filters").value;
  saved.folder = $("folder").value;
  saved.history = remember(saved.history, $("text").value);
  saved.filterHistory = remember(saved.filterHistory, $("filters").value.trim());
  drawHistory();
  updateSettings({ find: { ...saved } });
}
function updateFields() {
  const regex = query().mode === "regex";
  $("word").disabled = regex; // Notepad++ と同じ。正規表現では \b などで指定する
  $("dotAll").disabled = !regex;
}

// ---------- 開く・閉じる ----------
export function openFind(next = "find", { folder } = {}) {
  const wasHidden = panel.hidden;
  view = next;
  panel.hidden = false;
  for (const tab of tabs) {
    const on = tab.dataset.view === view;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  for (const el of panel.querySelectorAll("[data-views]")) el.hidden = !el.dataset.views.split(" ").includes(view);
  const target = activeTarget();
  const { from, to } = target.selection();
  // 数文字〜1 行を選択しているときは、それを検索する文字列にする
  const picked = to - from <= 1000 ? target.getText().slice(from, to) : "";
  if (picked && !picked.includes("\n") && !panel.contains(document.activeElement)) $("text").value = picked;
  if (folder) $("folder").value = folder;
  if (view === "folder" && !$("folder").value) useDocumentFolder();
  if (wasHidden || !inFolder.busy()) say("");
  updateFields();
  $("text").focus();
  $("text").select();
}
function close() {
  panel.hidden = true;
  activeTarget().focus();
}
async function useDocumentFolder() {
  const path = activePath();
  $("folder").value = path ? dirName(path) : (await places()).library;
}

// ---------- 文書内 ----------
/** 失敗は画面に表示し、undefined を返す */
async function attempt(action) {
  if (!$("text").value) { openFind(view); return say("検索する文字列を入力してください", "error"); }
  if (inDocument.busy()) return undefined;
  store();
  try { return await action(); } catch (e) {
    if (!(e instanceof Cancelled)) { panel.hidden = false; say(e.message, "error"); }
    return undefined;
  }
}
const rangeOf = (target) => {
  const { from, to } = target.selection();
  return $("inSelection").checked && !$("inSelection").closest("[hidden]") && from !== to ? { from, to } : undefined;
};
async function scan({ range, replacement } = {}) {
  const target = activeTarget();
  const text = target.getText();
  const { found, inserts } = await inDocument.run("scan", { text, query: query(), range, replacement });
  if (target !== activeTarget() || target.getText() !== text) throw new Cancelled();
  return { target, found, inserts, total: found.length / 2 };
}

function selectNext({ target, found, total }, backward) {
  if (!total) { panel.hidden = false; return say("見つかりません", "error"); }
  const { from, to } = target.selection();
  let index = -1;
  if (backward) {
    for (let i = total - 1; i >= 0 && index < 0; i--) {
      if (found[i * 2 + 1] <= from && !(from === to && found[i * 2] === to)) index = i;
    }
  } else {
    // 長さ 0 の一致（^ など）に止まっているときは、同じ場所を選び続けない
    for (let i = 0; i < total && index < 0; i++) {
      if (found[i * 2] >= to && !(from === to && found[i * 2 + 1] === from)) index = i;
    }
  }
  const wrapped = index < 0;
  if (wrapped) {
    if (!$("wrap").checked) {
      panel.hidden = false;
      return say(`${backward ? "先頭" : "末尾"}まで検索しました。これより先にはありません`, "error");
    }
    index = backward ? total - 1 : 0;
  }
  target.select(found[index * 2], found[index * 2 + 1]);
  say(`${index + 1} / ${total} 件目${wrapped ? `（${backward ? "末尾" : "先頭"}に戻りました）` : ""}`);
}
const findNext = (backward = $("backward").checked) => attempt(async () => selectNext(await scan(), backward));

const count = () => attempt(async () => {
  const { total } = await scan({ range: rangeOf(activeTarget()) });
  say(`${total} 件`);
});

/** 選択中の一致を置き換えて、次へ進む。一致を選択していなければ、次の一致を選ぶだけ */
const replaceOne = () => attempt(async () => {
  const result = await scan({ replacement: $("replacement").value });
  const { target, found, inserts, total } = result;
  const { from, to } = target.selection();
  for (let i = 0; i < total; i++) {
    if (found[i * 2] !== from || found[i * 2 + 1] !== to) continue;
    const backward = $("backward").checked;
    target.replace([{ from, to, insert: inserts[i] }]);
    const after = backward ? from : from + inserts[i].length;
    target.select(after, after);
    const next = await scan();
    if (next.total) selectNext(next, backward);
    else say("1 件置換しました。残りはありません", "ok");
    return;
  }
  selectNext(result, $("backward").checked);
});
const replaceAll = () => attempt(async () => {
  const range = rangeOf(activeTarget());
  const { target, found, inserts, total } = await scan({ range, replacement: $("replacement").value });
  if (total) target.replace(inserts.map((insert, i) => ({ from: found[i * 2], to: found[i * 2 + 1], insert })));
  say(total ? `${total} 件置換しました` : "見つかりません", total ? "ok" : "error");
});

const listDocuments = (all) => attempt(async () => {
  const documents = openDocuments().filter((d) => all || d.active).map(({ active, ...d }) => d);
  const results = addResults(query());
  const range = all ? undefined : rangeOf(activeTarget());
  try {
    results.finish(await inDocument.run("documents", { documents, query: query(), range }, (e) => results.add(e.groups)));
    say(results.summary(), results.total() ? "ok" : "error");
  } catch (e) { results.fail(e.message); throw e; }
});

// ---------- フォルダ内 ----------
async function searchFolder() {
  if (inFolder.busy()) return inFolder.cancel();
  if (!$("text").value) return say("検索する文字列を入力してください", "error");
  if (!$("folder").value.trim()) await useDocumentFolder();
  store();
  const results = addResults(query(), $("folder").value);
  const button = $("folder-btn");
  button.textContent = "中止";
  say("検索中…");
  try {
    const edited = openDocuments().filter((d) => d.path).map(({ path, text }) => ({ path, text }));
    const request = {
      folder: $("folder").value, filters: $("filters").value,
      subfolders: $("subfolders").checked, hidden: $("hidden").checked,
    };
    results.finish(await inFolder.run("folder", { request, token, query: query(), edited }, (e) => {
      if (e.type === "hits") results.add(e.groups);
      else if (e.type === "progress") say(`検索中… ${e.files} ファイル / ${results.total()} 件`);
    }));
    say(results.summary(), results.total() ? "ok" : "error");
  } catch (e) {
    const message = e instanceof Cancelled ? "中止しました" : e.message;
    results.fail(message);
    say(message, "error");
  } finally {
    button.textContent = "すべて検索";
  }
}

// ---------- 操作 ----------
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => openFind(tab.dataset.view));
  tab.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    openFind(next.dataset.view);
    next.focus();
  });
});
const actions = {
  "next-btn": () => findNext(),
  "count-btn": count,
  "list-btn": () => listDocuments(false),
  "list-all-btn": () => listDocuments(true),
  "replace-btn": replaceOne,
  "replace-all-btn": replaceAll,
  "folder-btn": searchFolder,
  "close-btn": close,
  "here-btn": useDocumentFolder,
};
for (const [id, action] of Object.entries(actions)) $(id).addEventListener("click", () => action());
$("pick-btn").addEventListener("click", async () => {
  const path = await desktop()?.pick_folder($("folder").value.trim());
  if (path) $("folder").value = path;
});
const showPicker = () => { $("pick-btn").hidden = !desktop(); }; // ブラウザ版ではフォルダを選ぶ画面を出せない
showPicker();
window.addEventListener("pywebviewready", showPicker);
form.addEventListener("submit", (e) => e.preventDefault());
form.addEventListener("change", updateFields);
panel.addEventListener("keydown", (e) => {
  if (e.isComposing || e.keyCode === 229) return; // 日本語入力の確定
  if (e.key === "Escape") { e.preventDefault(); close(); }
  if (e.key === "Enter" && e.target.matches('input[type="text"]')) {
    e.preventDefault();
    if (view === "folder") { if (!inFolder.busy()) searchFolder(); } else findNext(e.shiftKey !== $("backward").checked);
  }
});
document.getElementById("search-btn").addEventListener("click", () => (panel.hidden ? openFind(view) : close()));
window.addEventListener("find-in-folder", (e) => openFind("folder", { folder: e.detail }));

const isMac = /Mac/.test(navigator.platform);
window.addEventListener("keydown", (e) => {
  const command = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
  let action;
  if (e.key === "F3" && plain) action = () => findNext(e.shiftKey);
  else if (e.key === "F4" && plain) action = () => moveHit(e.shiftKey ? -1 : 1);
  else if (command && e.code === "KeyG" && !e.altKey) action = () => findNext(e.shiftKey);
  else if (command && e.code === "KeyF") {
    if (e.shiftKey && !e.altKey) action = () => openFind("folder");
    else if (!e.shiftKey && !e.altKey) action = () => openFind("find");
    else if (isMac && !e.shiftKey) action = () => openFind("replace"); // Cmd+H は macOS がアプリを隠すのに使う
  } else if (!isMac && command && e.code === "KeyH" && !e.shiftKey && !e.altKey) action = () => openFind("replace");
  if (!action) return;
  e.preventDefault();
  e.stopPropagation(); // CodeMirror に付属の検索欄を開かせない
  action();
}, true);

// 見出しをつかんで動かす
$("head").addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return;
  e.preventDefault();
  const box = panel.getBoundingClientRect();
  const [dx, dy] = [e.clientX - box.left, e.clientY - box.top];
  $("head").setPointerCapture(e.pointerId);
  const move = (ev) => {
    panel.style.left = `${Math.max(0, Math.min(ev.clientX - dx, innerWidth - box.width))}px`;
    panel.style.top = `${Math.max(0, Math.min(ev.clientY - dy, innerHeight - 40))}px`;
    panel.style.right = "auto";
  };
  $("head").addEventListener("pointermove", move);
  $("head").addEventListener("lostpointercapture", () => $("head").removeEventListener("pointermove", move), { once: true });
});
drawHistory();
updateFields();
