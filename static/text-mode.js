// 「テキスト」タブ: 任意のテキストファイルを開いて編集する。
import { createCodeEditor, detectIndent, detectLanguage, languageNames } from "./code-editor.js";
import { activeMode, registerMode } from "./modes.js";
import { textFiles } from "./text-files.js";

const $ = (id) => document.getElementById(`text-${id}`);
const languageSelect = $("language");
const ENCODING_LABELS = { "utf-8": "UTF-8", "utf-8-sig": "UTF-8（BOM 付き）", cp932: "Shift_JIS", "utf-16": "UTF-16" };

// eol: ファイルの改行。編集中は常に LF で扱い、保存時に戻す
const state = { name: null, savedText: "", eol: "\n", encoding: "utf-8", language: null };
const isDirty = () => editor.getText() !== state.savedText;

const editor = createCodeEditor($("editor"), {
  onChange: showSaved,
  onCursor: (line, column) => { $("position").textContent = `${line} 行 ${column} 列`; },
});
const shell = registerMode("text", {
  title: () => state.name ?? "無題",
  isDirty,
  onShow: () => editor.focus(),
});

let timer;
function setStatus(text, kind = "") {
  clearTimeout(timer);
  $("status").textContent = text;
  $("status").dataset.kind = kind;
}
function showSaved() {
  const dirty = isDirty();
  setStatus(dirty ? "未保存の変更あり" : state.name ? "保存済み" : "", dirty ? "dirty" : "");
  shell.refresh();
}
function showInfo() {
  $("name").textContent = state.name ?? "無題";
  $("name").title = state.path ?? "";
  $("encoding").textContent = ENCODING_LABELS[state.encoding];
  $("eol").textContent = state.eol === "\r\n" ? "CRLF" : "LF";
}

/** 言語を決めて色分けを切り替える。手動の指定があればそれを優先する */
async function applyLanguage() {
  const chosen = languageSelect.value;
  const language = chosen === "auto" ? detectLanguage(state.name ?? "") : chosen || null;
  const indent = detectIndent(editor.getText(), language);
  state.language = language;
  $("language-name").textContent = language ?? "プレーンテキスト";
  $("indent").textContent = indent === "\t" ? "タブ" : `空白 ${indent.length}`;
  try {
    await editor.setLanguage(language, indent);
  } catch (e) {
    setStatus(`色分けを読み込めませんでした: ${e.message}`, "error");
  }
}

function load({ name = null, path = null, text = "", encoding = "utf-8" }) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const normalized = text.replace(/\r\n?/g, "\n");
  Object.assign(state, { name, path, encoding, eol, savedText: normalized });
  editor.setText(normalized);
  languageSelect.value = "auto";
  applyLanguage();
  showInfo();
  showSaved();
  editor.focus();
}

const confirmDiscard = () => !isDirty() || confirm("保存していない変更があります。破棄しますか？");

// ダイアログを開いている間に、もう一度押されても重ねて実行しない
let busy = false;
async function exclusive(action) {
  if (busy) return;
  busy = true;
  try { await action(); } catch (e) { setStatus(e.message ?? String(e), "error"); } finally { busy = false; }
}

const newText = () => exclusive(async () => {
  if (!confirmDiscard()) return;
  await textFiles().reset();
  load({});
});

const openText = () => exclusive(async () => {
  if (!confirmDiscard()) return;
  const result = await textFiles().open();
  if (result.cancelled) return;
  if (result.error) setStatus(result.error, "error");
  else load(result);
});

const saveText = (saveAs = false) => exclusive(async () => {
  const text = editor.getText();
  const options = {
    encoding: state.encoding, name: state.name ?? "無題.txt", isNew: state.name === null, saveAs, force: false,
  };
  const write = () => textFiles().save(text.replaceAll("\n", state.eol), options);
  let result = await write();
  if (result.conflict) {
    if (!confirm("このファイルは、開いたあとに別のアプリで変更されています。上書きしますか？")) return;
    options.force = true;
    result = await write();
  }
  if (result.unencodable) {
    if (!confirm(`「${result.unencodable}」は ${ENCODING_LABELS[state.encoding]} で保存できません。UTF-8 に変えて保存しますか？`)) return;
    Object.assign(options, { encoding: "utf-8", saveAs: false, force: true });
    result = await write();
  }
  if (result.cancelled) return;
  if (result.error) { setStatus(result.error, "error"); return; }

  const renamed = result.name !== state.name;
  Object.assign(state, { name: result.name, path: result.path, encoding: result.encoding, savedText: text });
  if (renamed) applyLanguage(); // 拡張子が変われば言語も変わる
  showInfo();
  showSaved();
  if (!isDirty()) {
    setStatus("保存しました", "ok");
    timer = setTimeout(showSaved, 1500);
  }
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
