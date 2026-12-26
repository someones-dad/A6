// 各タブで共通の小さな部品。

/** 状態表示。ok のときは少し待ってから idle() で通常の表示に戻す */
export function createStatus(element, idle) {
  let timer;
  return (text, kind = "") => {
    clearTimeout(timer);
    element.textContent = text;
    element.dataset.kind = kind;
    if (kind === "ok") timer = setTimeout(idle, 1500);
  };
}

/** ダイアログを開いている間などに、もう一度押されても重ねて実行しない */
export function createExclusive(onError) {
  let busy = false;
  return async (action) => {
    if (busy) return;
    busy = true;
    try { await action(); } catch (e) { onError(e.message ?? String(e)); } finally { busy = false; }
  };
}

export const confirmDiscard = (isDirty) =>
  !isDirty() || confirm("保存していない変更があります。破棄しますか？");
