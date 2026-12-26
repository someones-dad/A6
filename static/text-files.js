// テキストエディタのファイル操作。どの実装も同じ形の結果を返す。
//   開く: { name, path, text, encoding } / { cancelled } / { error }
//   保存: { name, path, encoding } / { cancelled } / { conflict } / { unencodable } / { error }

// デスクトップ版: Python 側が OS のダイアログを出して読み書きする
const desktop = {
  open: () => window.pywebview.api.open_text(),
  save: (text, { encoding, name, saveAs, force }) =>
    window.pywebview.api.save_text(text, encoding, name, saveAs, force),
  reset: () => window.pywebview.api.new_text(),
};

const MAX_BYTES = 10 * 1024 * 1024;
async function decode(file) {
  if (file.size > MAX_BYTES) return { error: "10MB を超えるファイルは開けません" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.includes(0)) return { error: "テキストファイルではないため開けません" };
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    const bom = text.startsWith("\ufeff");
    return { name: file.name, path: file.name, text: bom ? text.slice(1) : text, encoding: bom ? "utf-8-sig" : "utf-8" };
  } catch {
    return { error: "ブラウザ版で開けるのは UTF-8 だけです（Shift_JIS はアプリ版で開けます）" };
  }
}
const encode = (text, encoding) => new Blob([encoding === "utf-8-sig" ? "\ufeff" : "", text], { type: "text/plain" });
const failure = (e) => (e.name === "AbortError" ? { cancelled: true } : { error: e.message });

// Chrome / Edge: 選んだファイルに直接上書きできる
let handle = null;
let modified = null;
const chromium = {
  async open() {
    try {
      const [picked] = await window.showOpenFilePicker();
      const file = await picked.getFile();
      const result = await decode(file);
      if (!result.error) { handle = picked; modified = file.lastModified; }
      return result;
    } catch (e) { return failure(e); }
  },
  async save(text, { encoding, name, saveAs, force }) {
    try {
      const target = saveAs || !handle ? await window.showSaveFilePicker({ suggestedName: name }) : handle;
      if (target === handle && !force && (await handle.getFile()).lastModified !== modified) return { conflict: true };
      const out = await target.createWritable();
      await out.write(encode(text, encoding));
      await out.close();
      handle = target;
      modified = (await target.getFile()).lastModified;
      return { name: target.name, path: target.name, encoding };
    } catch (e) { return failure(e); }
  },
  reset() { handle = null; },
};

// Safari / Firefox: 上書きできないので、保存はダウンロードになる
const basic = {
  open: () => new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file" });
    input.addEventListener("change", () => resolve(decode(input.files[0])));
    input.addEventListener("cancel", () => resolve({ cancelled: true }));
    input.click();
  }),
  async save(text, { encoding, name, saveAs, isNew }) {
    if (saveAs || isNew) {
      name = prompt("ファイル名を入力してください", name)?.trim();
      if (!name) return { cancelled: true };
    }
    const url = URL.createObjectURL(encode(text, encoding));
    Object.assign(document.createElement("a"), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { name, path: name, encoding };
  },
  reset() {},
};

export function textFiles() {
  if (window.pywebview?.api?.open_text) return desktop;
  return window.showOpenFilePicker ? chromium : basic;
}
