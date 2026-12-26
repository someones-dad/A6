// サーバとの通信。/api/ には、画面に埋め込まれた合言葉を付けて送る。
export const token = document.querySelector('meta[name="editor-token"]').content;

export async function api(path, { body, headers, ...options } = {}) {
  const raw = body instanceof Blob;
  const res = await fetch(path, {
    ...options,
    headers: { "X-Editor-Token": token, ...(raw ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined || raw ? body : JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail ?? detail; } catch {}
    throw new Error(detail);
  }
  return res.status === 204 ? null : res.json();
}
export const post = (path, body) => api(path, { method: "POST", body });

/** デスクトップ版の機能（OS のダイアログなど）。ブラウザ版では undefined */
export function desktop() {
  const app = window.pywebview?.api;
  if (!app?.pick_open) return undefined;
  const call = (name) => (...args) => app[name](token, ...args);
  return {
    set_dirty: call("set_dirty"), set_title: call("set_title"),
    pick_open: call("pick_open"), pick_save: call("pick_save"),
    take_opened: call("take_opened"), pick_folder: call("pick_folder"),
  };
}
