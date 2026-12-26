// ファイルの読み書き。各タブで共通に使う。
// doc: { name, path, encoding, eol, mtime }  path と mtime は、まだ保存していなければ null
import { desktop, post } from "./api.js";
import { places, showExplorer } from "./explorer.js";

export const ENCODING_LABELS = {
  "utf-8": "UTF-8", "utf-8-sig": "UTF-8（BOM 付き）", cp932: "Shift_JIS", "utf-16": "UTF-16",
};
export const newDocument = (path = null) => ({
  name: path ? baseName(path) : null, path, encoding: "utf-8", eol: "\n", mtime: null,
});

export const baseName = (path) => path.split(/[\\/]/).pop();
export const dirName = (path) => path.replace(/[\\/][^\\/]*$/, "") || "/";
/** Windows では大文字と小文字、/ と \ を区別しない */
export const samePath = (a, b) => {
  const plain = (p) => (/^[a-z]:|^\\\\/i.test(p) ? p.replaceAll("/", "\\").toLowerCase() : p);
  return plain(a) === plain(b);
};
export const extension = (name) => name.match(/\.([^.\\/]+)$/)?.[1].toLowerCase() ?? "";

/** { doc, text } を返す。改行は LF にそろえ、元の改行は doc.eol に残す。missing: ファイルがない */
export async function readDocument(path) {
  const { text, error, missing, ...info } = await post("/api/fs/read", { path });
  if (error) throw Object.assign(new Error(error), { missing });
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  return { doc: { ...info, eol }, text: text.replace(/\r\n?/g, "\n") };
}

/** 開くファイルを選んでもらい、パスを返す。ブラウザ版ではツリーから選んでもらう */
export async function pickPath(doc) {
  if (desktop()) return desktop().pick_open(doc?.path ? dirName(doc.path) : "");
  showExplorer("開くファイルを一覧から選んでください");
  return null;
}

async function pickSavePath(doc, suggested) {
  if (desktop()) return desktop().pick_save(doc.path ? dirName(doc.path) : "", doc.name ?? suggested);
  const { library } = await places();
  const separator = library.includes("\\") ? "\\" : "/";
  return prompt("保存先のパスを入力してください", doc.path ?? library + separator + suggested)?.trim() || null;
}

/** 保存して doc を更新する。取り消されたら false、失敗したら例外 */
export async function saveDocument(doc, text, { saveAs = false, suggested = "無題.txt" } = {}) {
  const request = {
    path: doc.path, mtime: doc.mtime, encoding: doc.encoding, force: false,
    text: text.replaceAll("\n", doc.eol),
  };
  if (saveAs || !doc.path) {
    request.path = await pickSavePath(doc, suggested);
    if (!request.path) return false;
    // OS のダイアログは上書きの確認まで済ませてくれる
    request.mtime = null;
    request.force = Boolean(desktop());
  }
  for (;;) {
    const result = await post("/api/fs/write", request);
    if (result.error) throw new Error(result.error);
    if (result.exists) {
      if (!confirm(`${baseName(request.path)} は既にあります。上書きしますか？`)) return false;
      request.force = true;
    } else if (result.conflict) {
      if (!confirm(`${doc.name} は、開いたあとに別のアプリで変更されています。上書きしますか？`)) return false;
      request.force = true;
    } else if (result.unencodable) {
      const label = ENCODING_LABELS[request.encoding];
      if (!confirm(`「${result.unencodable}」は ${label} で保存できません。UTF-8 に変えて保存しますか？`)) return false;
      request.encoding = "utf-8";
    } else {
      Object.assign(doc, result);
      window.dispatchEvent(new CustomEvent("file-saved", { detail: doc.path }));
      return true;
    }
  }
}

// ---------- 相対パスの解決（Windows のパスにも対応） ----------
const fileUrl = (path) =>
  `file:///${path.replaceAll("\\", "/").replace(/^\//, "").split("/").map(encodeURIComponent).join("/").replace("%3A", ":")}`;

/** HTML などに書かれた参照 ref を絶対パスにする。Web 上のものなどは null */
export function resolvePath(fromPath, ref) {
  if (!ref || /^([a-z][a-z0-9+.-]*:|[/#?])/i.test(ref.trim())) return null;
  try {
    const path = decodeURIComponent(new URL(ref.trim(), fileUrl(fromPath)).pathname);
    return fromPath.includes("\\") ? path.slice(1).replaceAll("/", "\\") : path;
  } catch {
    return null;
  }
}
