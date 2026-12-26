import { createEditor } from "./editor.js";
import { enhancePreview } from "./rich.js";
import { createScrollSync } from "./scroll-sync.js";

const $ = (id) => document.getElementById(id);
const preview = $("preview");
const fileSelect = $("file-select");
const statusEl = $("status");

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

const state = { name: null, savedText: "", loading: false };

// ---------- API ----------
async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail ?? detail; } catch {}
    throw new Error(detail);
  }
  return res.status === 204 ? null : res.json();
}

// ---------- ステータス表示 ----------
let statusTimer;
function setStatus(text, kind = "") {
  statusEl.textContent = text;
  statusEl.dataset.kind = kind;
  clearTimeout(statusTimer);
  if (kind === "ok") statusTimer = setTimeout(updateDirtyStatus, 1500);
}
const isDirty = () => editor.getText() !== state.savedText;
function updateDirtyStatus() {
  setStatus(isDirty() ? "未保存の変更あり" : "保存済み", isDirty() ? "dirty" : "");
  document.title = `${isDirty() ? "● " : ""}${state.name ?? ""} - Markdown Editor`;
  notifyDesktop();
}
// デスクトップ版だけ: 未保存かどうかを伝え、ウィンドウを閉じるときに確認を出してもらう
let notifiedDirty = false;
function notifyDesktop() {
  const setDirty = window.pywebview?.api?.set_dirty;
  if (!setDirty || isDirty() === notifiedDirty) return;
  notifiedDirty = isDirty();
  setDirty(notifiedDirty);
}
window.addEventListener("pywebviewready", notifyDesktop);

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
      body: JSON.stringify({ markdown: text }),
    });
    if (seq !== renderSeq) return; // 古いレスポンスは捨てる
    preview.innerHTML = html; // サーバ側で nh3 によりサニタイズ済み
    scrollSync.refresh();
    await enhancePreview(preview); // 数式・Mermaid 図を描画
    if (seq === renderSeq) scrollSync.refresh(); // 図の高さが変わるので合わせ直す
  } catch (e) {
    setStatus(`プレビュー失敗: ${e.message}`, "error");
  }
}

// ---------- ファイル操作 ----------
async function refreshFileList() {
  const names = await api("/api/files");
  fileSelect.replaceChildren(...names.map((n) => new Option(n, n, false, n === state.name)));
  return names;
}
function confirmDiscard() {
  return !isDirty() || confirm("保存していない変更があります。破棄しますか？");
}
async function openFile(name) {
  const { content } = await api(`/api/files/${encodeURIComponent(name)}`);
  state.name = name;
  state.savedText = content;
  editor.setText(content);
  fileSelect.value = name;
  updateDirtyStatus();
  renderPreview(content);
}
async function saveFile() {
  if (!state.name) return;
  const text = editor.getText();
  try {
    await api(`/api/files/${encodeURIComponent(state.name)}`, {
      method: "PUT",
      body: JSON.stringify({ content: text }),
    });
    state.savedText = text;
    setStatus("保存しました", "ok");
    document.title = `${state.name} - Markdown Editor`;
    notifyDesktop();
  } catch (e) {
    setStatus(`保存失敗: ${e.message}`, "error");
  }
}
async function newFile() {
  if (!confirmDiscard()) return;
  let name = prompt("ファイル名を入力してください", "untitled.md");
  if (!name) return;
  name = name.trim();
  if (!name.endsWith(".md")) name += ".md";
  const existing = await api("/api/files");
  if (existing.includes(name)) {
    setStatus(`${name} は既にあります`, "error");
    return;
  }
  try {
    await api(`/api/files/${encodeURIComponent(name)}`, {
      method: "PUT",
      body: JSON.stringify({ content: `# ${name.replace(/\.md$/, "")}\n\n` }),
    });
  } catch (e) {
    setStatus(e.message, "error");
    return;
  }
  state.name = name;
  await refreshFileList();
  await openFile(name);
  editor.focus();
}
async function deleteFile() {
  if (!state.name || !confirm(`${state.name} を削除します。元に戻せません。よろしいですか？`)) return;
  await api(`/api/files/${encodeURIComponent(state.name)}`, { method: "DELETE" });
  state.savedText = editor.getText(); // 削除後の確認ダイアログを出さない
  const names = await refreshFileList();
  if (names.length) await openFile(names[0]);
  else await bootstrap();
}

// ---------- 画像 ----------
const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
let uploadCounter = 0;
// ![代替テキスト] を壊す文字を除き、ファイル名から拡張子を外す
const altFromName = (name) =>
  (name || "image").replace(/\.[^.]+$/, "").replace(/[\[\]\\\n]/g, "").trim() || "image";

async function uploadImage(file) {
  const res = await fetch("/api/images", {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: file,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail ?? detail; } catch {}
    throw new Error(detail);
  }
  return (await res.json()).path;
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
  onImageFiles: insertImages,
});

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

async function bootstrap() {
  let names = await refreshFileList();
  if (!names.length) {
    await api("/api/files/welcome.md", { method: "PUT", body: JSON.stringify({ content: WELCOME }) });
    names = await refreshFileList();
  }
  await openFile(names[0]);
}

fileSelect.addEventListener("change", async () => {
  const target = fileSelect.value;
  if (!confirmDiscard()) { fileSelect.value = state.name; return; }
  await openFile(target);
});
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
window.addEventListener("beforeunload", (e) => {
  if (isDirty()) { e.preventDefault(); e.returnValue = ""; }
});

bootstrap().catch((e) => setStatus(`起動失敗: ${e.message}`, "error"));
