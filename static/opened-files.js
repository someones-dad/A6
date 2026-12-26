// デスクトップ版で、ファイルのダブルクリックなど OS から渡されたファイルを開く。
import { desktop } from "./api.js";
import { baseName } from "./documents.js";
import { openPath } from "./modes.js";

let queue = Promise.resolve();

/** 渡されたファイルを受け取って、順に開く。続けて呼ばれても重ねて実行しない */
function openAll() {
  queue = queue.then(async () => {
    for (const path of (await desktop()?.take_opened()) ?? []) {
      try { await openPath(path); } catch (e) { alert(`${baseName(path)} を開けませんでした: ${e.message}`); }
    }
  }).catch(() => {});
}

/** 起動時の文書を表示し終えてから呼ぶこと（先に開くと、起動時の表示と競合する） */
export function watchOpenedFiles() {
  window.addEventListener("files-opened", openAll); // app/desktop.py が知らせる
  window.addEventListener("pywebviewready", openAll);
  openAll();
}
