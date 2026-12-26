// 「テキスト」タブ: 任意のテキストファイルを開いて編集する。
import { createCodeEditor, detectIndent, detectLanguage, languageNames } from "./code-editor.js";
import { confirmDiscard, createExclusive, createStatus } from "./common.js";
import { ENCODING_LABELS, newDocument, pickPath, readDocument, saveDocument } from "./documents.js";
import { activeMode, registerMode, showMode } from "./modes.js";

const $ = (id) => document.getElementById(`text-${id}`);
const languageSelect = $("language");

let doc = newDocument();
let savedText = "";
const isDirty = () => editor.getText() !== savedText;

const editor = createCodeEditor($("editor"), {
  onChange: showSaved,
  onCursor: (line, column) => { $("position").textContent = `${line} 行 ${column} 列`; },
});
const shell = registerMode("text", {
  title: () => doc.name ?? "無題",
  path: () => doc.path,
  isDirty,
  open,
  target: editor.target,
  documents: () => (doc.path || isDirty()
    ? [{ name: doc.name, path: doc.path, text: editor.getText(), active: true }] : []),
  onShow: () => editor.focus(),
});
const setStatus = createStatus($("status"), showSaved);
const exclusive = createExclusive((text) => setStatus(text, "error"));

function showSaved() {
  const dirty = isDirty();
  setStatus(dirty ? "未保存の変更あり" : doc.path ? "保存済み" : "", dirty ? "dirty" : "");
  shell.refresh();
}
function showInfo() {
  $("name").textContent = doc.name ?? "無題";
  $("name").title = doc.path ?? "";
  $("encoding").textContent = ENCODING_LABELS[doc.encoding];
  $("eol").textContent = doc.eol === "\r\n" ? "CRLF" : "LF";
}

/** 言語を決めて色分けを切り替える。手動の指定があればそれを優先する */
async function applyLanguage() {
  const chosen = languageSelect.value;
  const language = chosen === "auto" ? detectLanguage(doc.name ?? "") : chosen || null;
  const indent = detectIndent(editor.getText(), language);
  $("language-name").textContent = language ?? "プレーンテキスト";
  $("indent").textContent = indent === "\t" ? "タブ" : `空白 ${indent.length}`;
  try {
    await editor.setLanguage(language, indent);
  } catch (e) {
    setStatus(`色分けを読み込めませんでした: ${e.message}`, "error");
  }
}

function load(next, text) {
  doc = next;
  savedText = text;
  editor.setText(text);
  languageSelect.value = "auto";
  applyLanguage();
  showInfo();
  showMode("text");
  showSaved();
}

async function open(path) {
  const opened = await readDocument(path);
  if (confirmDiscard(isDirty)) load(opened.doc, opened.text);
}
const openText = () => exclusive(async () => {
  const path = await pickPath(doc);
  if (path) await open(path);
});
const newText = () => exclusive(async () => {
  if (confirmDiscard(isDirty)) load(newDocument(), "");
});
const saveText = (saveAs = false) => exclusive(async () => {
  const text = editor.getText();
  const { name } = doc;
  if (!(await saveDocument(doc, text, { saveAs }))) return;
  savedText = text;
  if (doc.name !== name) applyLanguage(); // 拡張子が変われば言語も変わる
  showInfo();
  showSaved();
  if (!isDirty()) setStatus("保存しました", "ok");
});

languageSelect.append(
  new Option("言語: 自動判定", "auto"),
  new Option("プレーンテキスト", ""),
  ...languageNames.map((n) => new Option(n, n)),
);
languageSelect.addEventListener("change", () => { applyLanguage(); editor.focus(); });
$("new-btn").addEventListener("click", newText);
$("open-btn").addEventListener("click", openText);
$("save-btn").addEventListener("click", () => saveText());
$("save-as-btn").addEventListener("click", () => saveText(true));
window.addEventListener("keydown", (e) => {
  if (activeMode() !== "text" || !(e.metaKey || e.ctrlKey) || e.altKey) return;
  const key = e.key.toLowerCase();
  if (key === "s") { e.preventDefault(); saveText(e.shiftKey); }
  else if (key === "o" && !e.shiftKey) { e.preventDefault(); openText(); }
});

applyLanguage();
showInfo();
