import { createEditor } from "./editor.js";
import { enhancePreview } from "./rich.js";
import { createScrollSync } from "./scroll-sync.js";
import { createSelectionMark } from "./selection-mark.js";
import "./settings.js";
import { api, post } from "./api.js";
import { confirmDiscard, createExclusive, createStatus } from "./common.js";
import { dirName, readDocument, saveDocument } from "./documents.js";
import { places } from "./explorer.js";
import { registerMode, showMode } from "./modes.js";
import { watchOpenedFiles } from "./opened-files.js";
import "./find.js";
import "./html-mode.js";
import "./text-mode.js";

const $ = (id) => document.getElementById(id);
const preview = $("preview");
const fileSelect = $("file-select");

const WELCOME = `# ようこそ

左に Markdown を書くと、右にプレビューが表示されます。

- **太字**、*斜体*、~~取り消し線~~、\`インラインコード\`
- [リンク](https://example.com)
- [x] タスクリスト
- [ ] 未完了のタスク

| 機能 | ショートカット |
|---|---|
| 保存 | Ctrl+S / Cmd+S |
| 検索 | Ctrl+F / Cmd+F |

\`\`\`python
def hello(name: str) -> str:
    return f"Hello, {name}!"
\`\`\`

> 引用もこのとおり。

数式は $E = mc^2$ のように書けます。

$$
\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}
$$

\`\`\`mermaid
flowchart LR
  A[左で入力] --> B[Python で変換]
  B --> C[右に表示]
\`\`\`

脚注も書けます[^1]。

[^1]: これが脚注です。
`;

// doc: 文書フォルダの外にあるファイルを開いているときの情報。フォルダ内の文書なら null
const state = { name: null, savedText: "", doc: null, library: null };

// ---------- ステータス表示 ----------
const setStatus = createStatus($("status"), updateDirtyStatus);
const exclusive = createExclusive((text) => setStatus(text, "error"));
const isDirty = () => editor.getText() !== state.savedText;
function updateDirtyStatus() {
  setStatus(isDirty() ? "未保存の変更あり" : "保存済み", isDirty() ? "dirty" : "");
  shell.refresh();
}
const libraryPath = (name) => state.library + (state.library.includes("\\") ? "\\" : "/") + name;
const currentPath = () => state.doc?.path ?? (state.library && state.name ? libraryPath(state.name) : null);
const shell = registerMode("markdown", {
  title: () => state.name,
  path: currentPath,
  isDirty,
  open,
  get target() { return editor.target; },
  documents: () => (state.name
    ? [{ name: state.name, path: currentPath(), text: editor.getText(), active: true }] : []),
});

// ---------- プレビュー ----------
let renderTimer;
let renderSeq = 0;
function scheduleRender(text) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => renderPreview(text), 150);
}
async function renderPreview(text) {
  const seq = ++renderSeq;
  try {
    const { html } = await api("/api/render", {
      method: "POST",
      body: { markdown: text },
    });
    const content = document.createElement("template");
    content.innerHTML = html; // サーバ側で nh3 によりサニタイズ済み
    await locateImages(content.content, html);
    if (seq !== renderSeq) return; // 古いレスポンスは捨てる
    preview.replaceChildren(content.content);
    scrollSync.refresh();
    await enhancePreview(preview); // 数式・Mermaid 図を描画
    if (seq !== renderSeq) return;
    selectionMark.rendered(text);
    scrollSync.refresh(); // 図の高さが変わるので合わせ直す
  } catch (e) {
    setStatus(`プレビュー失敗: ${e.message}`, "error");
  }
}

// 文書フォルダの外のファイルでは、相対パスの画像をそのファイルの場所から読み込む
let imageSession;
async function locateImages(content, html) {
  if (!state.doc) return;
  const images = [...content.querySelectorAll("img[src]")]
    .filter((img) => !/^([a-z][a-z0-9+.-]*:|\/)/i.test(img.getAttribute("src")));
  if (!images.length) return;
  const { id, url } = await post("/api/preview", { id: imageSession, path: state.doc.path, html, page: false });
  imageSession = id;
  for (const img of images) img.src = new URL(img.getAttribute("src"), url).href;
}
// 図は配色ごとに描き直す
window.addEventListener("theme-changed", () => { if (state.name) renderPreview(editor.getText()); });

// ---------- ファイル操作 ----------
async function refreshFileList() {
  const names = await api("/api/files");
  const options = names.map((n) => new Option(n, n));
  if (state.doc) options.unshift(new Option(`${state.doc.name}（${dirName(state.doc.path)}）`, ""));
  fileSelect.replaceChildren(...options);
  fileSelect.value = state.doc ? "" : state.name;
  $("delete-btn").hidden = Boolean(state.doc); // 文書フォルダの外のファイルは消させない
  return names;
}
async function load(name, doc, text) {
  Object.assign(state, { name, doc, savedText: text });
  editor.setText(text);
  await refreshFileList();
  updateDirtyStatus();
  renderPreview(text);
}
/** 文書フォルダ内の文書を開く */
async function openFile(name) {
  const { content } = await api(`/api/files/${encodeURIComponent(name)}`);
  await load(name, null, content.replace(/\r\n?/g, "\n"));
}
/** ツリーで選ばれたファイルを開く */
async function open(path) {
  const { doc, text } = await readDocument(path);
  if (!confirmDiscard(isDirty)) return;
  showMode("markdown");
  if (path === libraryPath(doc.name) && doc.name.endsWith(".md")) await openFile(doc.name);
  else await load(doc.name, doc, text);
}
const saveFile = () => exclusive(async () => {
  if (!state.name) return;
  const text = editor.getText();
  if (state.doc) {
    if (!(await saveDocument(state.doc, text))) return;
  } else {
    await api(`/api/files/${encodeURIComponent(state.name)}`, { method: "PUT", body: { content: text } });
  }
  state.savedText = text;
  updateDirtyStatus();
  if (!isDirty()) setStatus("保存しました", "ok");
});
const newFile = () => exclusive(async () => {
  if (!confirmDiscard(isDirty)) return;
  let name = prompt("ファイル名を入力してください", "untitled.md");
  if (!name) return;
  name = name.trim();
  if (!name.endsWith(".md")) name += ".md";
  if ((await api("/api/files")).includes(name)) throw new Error(`${name} は既にあります`);
  await api(`/api/files/${encodeURIComponent(name)}`, {
    method: "PUT",
    body: { content: `# ${name.replace(/\.md$/, "")}\n\n` },
  });
  window.dispatchEvent(new CustomEvent("file-saved", { detail: libraryPath(name) }));
  await openFile(name);
  editor.focus();
});
const deleteFile = () => exclusive(async () => {
  if (state.doc || !state.name || !confirm(`${state.name} を削除します。元に戻せません。よろしいですか？`)) return;
  await api(`/api/files/${encodeURIComponent(state.name)}`, { method: "DELETE" });
  await openFirst();
});

// ---------- 画像 ----------
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
let uploadCounter = 0;
// ![代替テキスト] を壊す文字を除き、ファイル名から拡張子を外す
const altFromName = (name) =>
  (name || "image").replace(/\.[^.]+$/, "").replace(/[\[\]\\\n]/g, "").trim() || "image";

async function uploadImage(file) {
  const beside = state.doc ? `?beside=${encodeURIComponent(state.doc.path)}` : "";
  const { path } = await api(`/api/images${beside}`, {
    method: "POST", headers: { "Content-Type": file.type }, body: file,
  });
  return path;
}

/**
 * 画像をアップロードして Markdown の画像記法を挿入する。
 * アップロード中は仮の文字列を入れておき、終わったら置き換える
 * （その間に入力が続いても、挿入位置がずれない）。
 */
async function insertImages(files, at) {
  // 明らかに受け付けられないものは挿入前に弾く（最終的な判定はサーバ側で行う）
  const rejected = files.filter((f) => !ACCEPTED_TYPES.includes(f.type) || f.size > MAX_IMAGE_BYTES);
  files = files.filter((f) => !rejected.includes(f));
  const errors = rejected.map((f) => `${f.name}: PNG / JPEG / GIF / WebP（10MB まで）だけ追加できます`);
  if (!files.length) {
    setStatus(errors.join(" / "), "error");
    return;
  }

  const items = files.map((file) => ({
    file,
    alt: altFromName(file.name),
    placeholder: `![アップロード中… #${++uploadCounter}]()`,
  }));
  editor.insertBlock(items.map((i) => i.placeholder).join("\n"), at);
  setStatus(`画像をアップロード中（${items.length} 件）…`);

  const results = await Promise.allSettled(items.map((i) => uploadImage(i.file)));
  results.forEach((r, n) => {
    const { alt, placeholder } = items[n];
    if (r.status === "fulfilled") {
      editor.replaceFirst(placeholder, `![${alt}](${r.value})`);
    } else {
      editor.replaceFirst(placeholder, "");
      errors.push(`${items[n].file.name}: ${r.reason.message}`);
    }
  });
  // 文書の変更で「未保存」表示に上書きされるので、結果の表示は最後に行う
  if (errors.length) setStatus(`画像の追加に失敗: ${errors.join(" / ")}`, "error");
  else setStatus(`画像を ${items.length} 件追加しました`, "ok");
}

// ---------- 起動 ----------
const editor = createEditor($("editor"), {
  onChange(text) {
    updateDirtyStatus();
    scheduleRender(text);
  },
  onSave: saveFile,
  onScroll: (line) => scrollSync.fromEditor(line),
  onSelect: () => selectionMark.changed(),
  onImageFiles: insertImages,
});
const selectionMark = createSelectionMark({ preview, editor });

const scrollSync = createScrollSync({
  editorEl: $("editor"),
  preview,
  lineCount: () => editor.lineCount(),
  scrollEditorToLine: (line) => editor.scrollToLine(line),
});

const imageInput = $("image-input");
$("image-btn").addEventListener("click", () => imageInput.click());
imageInput.addEventListener("change", () => {
  const files = [...imageInput.files];
  imageInput.value = ""; // 同じファイルをもう一度選べるようにする
  if (files.length) insertImages(files, editor.selection());
  editor.focus();
});

async function openFirst() {
  let names = await api("/api/files");
  if (!names.length) {
    await api("/api/files/welcome.md", { method: "PUT", body: { content: WELCOME } });
    names = ["welcome.md"];
  }
  await openFile(names[0]);
}

fileSelect.addEventListener("change", () => exclusive(async () => {
  const target = fileSelect.value;
  if (!confirmDiscard(isDirty)) fileSelect.value = state.doc ? "" : state.name;
  else if (target) await openFile(target);
}));
$("save-btn").addEventListener("click", saveFile);
$("new-btn").addEventListener("click", newFile);
$("delete-btn").addEventListener("click", deleteFile);
// プレビューのリンクでエディタ画面ごと移動してしまわないよう、外部リンクは別に開く
preview.addEventListener("click", (e) => {
  const href = e.target.closest("a")?.getAttribute("href");
  if (!href || href.startsWith("#")) return;
  e.preventDefault();
  if (/^(https?:|mailto:)/i.test(href)) window.open(href, "_blank", "noopener");
});

(async () => {
  state.library = (await places()).library;
  await openFirst();
})().catch((e) => setStatus(`起動失敗: ${e.message}`, "error")).finally(watchOpenedFiles);
