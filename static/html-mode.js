// 「HTML」タブ: HTML と、そこから読み込んでいる CSS / JavaScript を編集し、右側に表示する。
import { post } from "./api.js";
import { createCodeEditor, detectIndent, detectLanguage } from "./code-editor.js";
import { confirmDiscard, createExclusive, createStatus } from "./common.js";
import { baseName, extension, newDocument, pickPath, readDocument, resolvePath, saveDocument } from "./documents.js";
import { annotate, locate, scan } from "./html-map.js";
import { activeMode, registerMode, showMode } from "./modes.js";

const $ = (id) => document.getElementById(`html-${id}`);
const MAX_LINKED = 30;
const TEMPLATE = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <title>新しいページ</title>
  <style>
    body { font-family: sans-serif; margin: 2rem; }
    h1 { color: #534ab7; }
  </style>
</head>
<body>
  <h1>こんにちは</h1>
  <p>左で編集すると、ここに反映されます。</p>
  <button id="count">0 回</button>

  <script>
    let count = 0;
    const button = document.getElementById("count");
    button.addEventListener("click", () => {
      count += 1;
      button.textContent = count + " 回";
    });
  </script>
</body>
</html>
`;

// buffer: { doc, text, saved, snapshot }。先頭が HTML、以降はそこから読み込んでいる CSS / JS。
// text は表示していないときの内容、snapshot は「元に戻す」の履歴やカーソル位置を含む状態
const createBuffer = (doc, text) => ({ doc, text, saved: text, snapshot: null });
let buffers = [createBuffer(newDocument(), TEMPLATE)];
let current = buffers[0];
let generation = 0; // 別の HTML を開くたびに増やし、遅れて届いた結果を捨てる

const editor = createCodeEditor($("editor"), { onChange: onEdit, onCursor() {}, onSelect });
const textOf = (b) => (b === current ? editor.getText() : b.text);
const isBufferDirty = (b) => textOf(b) !== b.saved;
const isDirty = () => buffers.some(isBufferDirty);

const shell = registerMode("html", {
  title: () => buffers[0].doc.name ?? "無題.html",
  path: () => current.doc.path,
  isDirty,
  open,
  select(path) {
    const found = buffers.find((b) => b.doc.path === path);
    if (found && found !== current) show(found);
    return Boolean(found);
  },
  target: editor.target,
  // 手を付けていない見本は、検索の対象にしない
  documents: () => buffers.filter((b) => b.doc.path || isBufferDirty(b))
    .map((b) => ({ name: b.doc.name ?? "無題.html", path: b.doc.path, text: textOf(b), active: b === current })),
  onShow() {
    editor.focus();
    if (!frame) refreshPreview({ run: true });
  },
});
const setStatus = createStatus($("status"), showSaved);
const exclusive = createExclusive((text) => setStatus(text, "error"));

// ---------- 編集するファイルの切り替え ----------
function show(buffer, { store = true } = {}) {
  if (store) {
    current.text = editor.getText();
    current.snapshot = editor.snapshot();
  }
  current = buffer;
  if (buffer.snapshot) editor.restore(buffer.snapshot);
  else editor.setText(buffer.text);
  // 読み込み途中で切り替えた場合もあるので、言語は毎回指定し直す
  const language = detectLanguage(buffer.doc.name ?? "a.html");
  editor.setLanguage(language, detectIndent(buffer.text, language)).catch((e) => setStatus(e.message, "error"));
  drawFiles();
  showSaved();
  highlight();
  editor.focus();
}

function drawFiles() {
  $("files").replaceChildren(...buffers.map((b) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = b.doc.name ?? "無題.html";
    button.title = b.doc.mtime || !b.doc.path ? b.doc.path ?? "" : `${b.doc.path}（まだありません。編集して保存すると作成されます）`;
    button.setAttribute("aria-pressed", String(b === current));
    button.classList.toggle("dirty", isBufferDirty(b));
    button.classList.toggle("missing", Boolean(b.doc.path && !b.doc.mtime));
    button.addEventListener("click", () => { if (b !== current) show(b); });
    return button;
  }));
}

/** HTML が読み込んでいる CSS / JS を調べ、編集できるようにする */
async function syncLinkedFiles() {
  const mine = generation;
  const [main] = buffers;
  if (!main.doc.path) return;
  const page = new DOMParser().parseFromString(textOf(main), "text/html");
  const paths = [...page.querySelectorAll('link[rel~="stylesheet" i][href], script[src]')]
    .map((el) => resolvePath(main.doc.path, el.getAttribute("href") ?? el.getAttribute("src")))
    .filter((p) => p && ["css", "js", "mjs"].includes(extension(p)));
  const wanted = [...new Set(paths)].slice(0, MAX_LINKED);

  const added = new Map(await Promise.all(
    wanted.filter((p) => !buffers.some((b) => b.doc.path === p)).map(async (path) => {
      try {
        const { doc, text } = await readDocument(path);
        // 一覧やツリーと照合できるよう、パスの表記は HTML 側の計算結果にそろえる
        return [path, createBuffer({ ...doc, path }, text)];
      } catch (e) {
        return [path, e.missing ? createBuffer(newDocument(path), "") : null];
      }
    }),
  ));
  if (mine !== generation) return;
  const linked = wanted.map((p) => buffers.find((b) => b.doc.path === p) ?? added.get(p)).filter(Boolean);
  // 参照が消えても、編集中・未保存のものは残す
  const kept = buffers.slice(1).filter((b) => !linked.includes(b) && (b === current || isBufferDirty(b)));
  const next = [main, ...linked, ...kept];
  if (next.length === buffers.length && next.every((b, i) => b === buffers[i])) return;
  buffers = next;
  drawFiles();
}

// ---------- プレビュー ----------
const host = $("preview");
let session = null; // { id, origin }
let frame = null; // 表示中の iframe
let revision = 0;
let appliedScripts = null;

/** ページ内で動く JavaScript をすべて集めたもの。前回の実行時と変わったかの判定に使う */
function collectScripts() {
  const page = new DOMParser().parseFromString(textOf(buffers[0]), "text/html");
  const parts = [...page.querySelectorAll("script")].map((s) => s.outerHTML);
  for (const el of page.querySelectorAll("*")) {
    for (const { name, value } of el.attributes) {
      if (name.startsWith("on") || /^\s*javascript:/i.test(value)) parts.push(`${name}=${value}`);
    }
  }
  for (const b of buffers.slice(1)) if (extension(b.doc.path) !== "css") parts.push(textOf(b));
  return parts.join("\n");
}

/**
 * 書きかけの JavaScript（条件が未完成のループなど）を動かすと、アプリごと固まることがある。
 * そのため JavaScript が変わったときは自動更新を止め、保存か「更新」で実行する（run: true）。
 */
async function refreshPreview({ run = false } = {}) {
  const scripts = collectScripts();
  const waiting = !run && scripts !== appliedScripts;
  $("pending").hidden = !waiting;
  if (waiting) return;
  appliedScripts = scripts;
  const mine = ++revision;
  const map = scan(textOf(buffers[0]));
  try {
    const { id, origin, url } = await post("/api/preview", {
      id: session?.id,
      path: buffers[0].doc.path,
      html: annotate(map),
      files: Object.fromEntries(
        buffers.slice(1).filter((b) => b.doc.mtime || isBufferDirty(b)).map((b) => [b.doc.path, textOf(b)]),
      ),
    });
    if (mine !== revision) return;
    session = { id, origin };
    showFrame(`${url}?v=${mine}`, mine, map);
  } catch (e) {
    setStatus(`プレビュー失敗: ${e.message}`, "error");
  }
}

// 新しい枠を裏で読み込み、終わってから入れ替える（更新のたびに白く光るのを防ぐ）
function showFrame(url, mine, map) {
  for (const stale of host.querySelectorAll("iframe.loading")) stale.remove();
  const next = document.createElement("iframe");
  next.className = "loading";
  next.title = "HTML プレビュー";
  // 別オリジンなのでアプリ本体には触れない。画面全体の移動も許可しない
  next.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-modals allow-popups");
  next.src = url;
  next.map = map;
  errors = [];
  drawErrors();
  const swap = () => {
    if (mine !== revision || !next.isConnected || !next.classList.contains("loading")) return;
    next.classList.remove("loading");
    frame?.remove();
    frame = next;
    highlight();
  };
  next.addEventListener("load", swap);
  setTimeout(swap, 1500); // 大きな画像などを待ち続けない
  host.append(next);
}

let errors = [];
function drawErrors() {
  $("errors").hidden = !errors.length;
  $("errors").textContent = errors.slice(-5).join("\n");
}
window.addEventListener("message", (e) => {
  if (e.origin !== session?.origin || e.data?.source !== "md-editor-preview") return;
  if (e.source !== [...host.querySelectorAll("iframe")].at(-1)?.contentWindow) return;
  if (e.data.type === "load") { host.dataset.title = e.data.text; highlight(); }
  if (e.data.type === "error") { errors.push(String(e.data.text).slice(0, 300)); drawErrors(); }
});

// ---------- 選択箇所のハイライト ----------
/** HTML で選択している箇所を、表示側で光らせる。表示が古い間は位置が合わないので消す */
function highlight({ scroll = false } = {}) {
  const target = [...host.querySelectorAll("iframe")].at(-1);
  if (!target || !session) return;
  const fresh = current === buffers[0] && target.map.html === textOf(current);
  const found = fresh ? locate(target.map, editor.selections()) : { texts: [], elements: [] };
  target.contentWindow?.postMessage({ source: "md-editor", ...found, scroll }, session.origin);
}
let selectTimer;
function onSelect() {
  clearTimeout(selectTimer);
  selectTimer = setTimeout(() => highlight({ scroll: true }), 60);
}

// ---------- 編集・保存 ----------
let timer;
function onEdit() {
  showSaved();
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (current === buffers[0]) await syncLinkedFiles();
    refreshPreview();
  }, 300);
}
function showSaved() {
  const dirty = isDirty();
  setStatus(dirty ? "未保存の変更あり" : buffers[0].doc.path ? "保存済み" : "", dirty ? "dirty" : "");
  [...$("files").children].forEach((el, i) => el.classList.toggle("dirty", isBufferDirty(buffers[i])));
  shell.refresh();
}

async function load(doc, text) {
  clearTimeout(timer);
  generation++;
  buffers = [createBuffer(doc, text)];
  appliedScripts = null;
  delete host.dataset.title;
  showMode("html");
  show(buffers[0], { store: false });
  await syncLinkedFiles();
  await refreshPreview({ run: true });
}
async function open(path) {
  const opened = await readDocument(path);
  if (confirmDiscard(isDirty)) await load(opened.doc, opened.text);
}
const openHtml = () => exclusive(async () => {
  const path = await pickPath(buffers[0].doc);
  if (path) await open(path);
});
const newHtml = () => exclusive(async () => {
  if (confirmDiscard(isDirty)) await load(newDocument(), TEMPLATE);
});
/** 変更した HTML / CSS / JS をまとめて保存する */
const saveHtml = (saveAs = false) => exclusive(async () => {
  const [main] = buffers;
  const targets = buffers.filter((b) => (b === main ? saveAs || !b.doc.path || isBufferDirty(b) : isBufferDirty(b)));
  for (const b of targets) {
    const text = textOf(b);
    const { path } = b.doc;
    if (!(await saveDocument(b.doc, text, { saveAs: saveAs && b === main, suggested: "無題.html" }))) return;
    if (b !== main) b.doc.path = path;
    b.saved = text;
  }
  await syncLinkedFiles(); // 保存先が決まると、相対パスの CSS / JS を読めるようになる
  drawFiles();
  showSaved();
  if (!isDirty()) setStatus("保存しました", "ok");
  await refreshPreview({ run: true });
});

$("new-btn").addEventListener("click", newHtml);
$("open-btn").addEventListener("click", openHtml);
$("save-btn").addEventListener("click", () => saveHtml());
$("save-as-btn").addEventListener("click", () => saveHtml(true));
$("run-btn").addEventListener("click", () => refreshPreview({ run: true }));
window.addEventListener("keydown", (e) => {
  if (activeMode() !== "html" || !(e.metaKey || e.ctrlKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === "s") { e.preventDefault(); saveHtml(e.shiftKey); }
  else if (key === "o" && !e.shiftKey) { e.preventDefault(); openHtml(); }
  else if (key === "enter") { e.preventDefault(); e.stopPropagation(); refreshPreview({ run: true }); }
}, true);

editor.setText(current.text);
editor.setLanguage("HTML", "  ");
drawFiles();
