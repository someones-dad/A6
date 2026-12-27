// 「表示」メニューから開く、アプリの情報とライセンス
import { api } from "./api.js";

const $ = (id) => document.getElementById(id);
const dialog = $("about");
let loaded = false;

export async function showAbout() {
  dialog.showModal();
  if (loaded) return;
  try {
    const { version, license, notices } = await api("/api/about");
    $("about-version").textContent = version;
    $("about-license").textContent = license;
    $("about-notices").textContent = notices;
    loaded = true;
  } catch (e) {
    $("about-license").textContent = $("about-notices").textContent = `読み込めませんでした: ${e.message}`;
  }
}
// 枠の外側をクリックしたら閉じる
dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });
