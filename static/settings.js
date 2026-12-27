// 表示設定（配色・デザイン・ファイル一覧の開閉など）。サーバ側のファイルに保存する。
import { showAbout } from "./about.js";
import { api } from "./api.js";

const THEMES = {
  system: { name: "OS に合わせる" },
  light: { name: "ライト", scheme: "light" },
  dark: { name: "ダーク", scheme: "dark" },
  sepia: { name: "セピア", scheme: "light" },
  sakura: { name: "さくら", scheme: "light" },
  midnight: { name: "ミッドナイト", scheme: "dark" },
  forest: { name: "フォレスト", scheme: "dark" },
  contrast: { name: "ハイコントラスト", scheme: "dark" },
};
const DESIGNS = { standard: "標準", compact: "コンパクト", relaxed: "ゆったり" };

const root = document.documentElement;
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
export const settings = {
  theme: "system", design: "standard", explorer: true, explorerWidth: 240, hiddenFiles: false,
  ...JSON.parse(root.dataset.settings || "{}"),
};
if (!THEMES[settings.theme]) settings.theme = "system";
if (!DESIGNS[settings.design]) settings.design = "standard";

let timer;
export function updateSettings(changes) {
  Object.assign(settings, changes);
  apply();
  clearTimeout(timer);
  timer = setTimeout(() => api("/api/settings", { method: "PUT", body: settings }).catch(() => {}), 300);
}

function apply() {
  const theme = settings.theme === "system" ? (prefersDark.matches ? "dark" : "light") : settings.theme;
  const changed = root.dataset.theme !== theme;
  root.dataset.theme = theme;
  root.dataset.scheme = THEMES[theme].scheme;
  if (root.dataset.design !== settings.design) {
    root.dataset.design = settings.design;
    window.dispatchEvent(new Event("resize")); // 文字の大きさが変わるので、エディタに測り直してもらう
  }
  if (changed) window.dispatchEvent(new CustomEvent("theme-changed"));
}
prefersDark.addEventListener("change", apply);
apply();

// ---------- 「表示」メニュー ----------
const button = document.getElementById("view-btn");
const menu = document.getElementById("view-menu");

function choices(key, title, options) {
  const group = document.createElement("fieldset");
  const legend = group.appendChild(document.createElement("legend"));
  legend.textContent = title;
  for (const [value, name] of options) {
    const label = group.appendChild(document.createElement("label"));
    const input = Object.assign(document.createElement("input"), {
      type: "radio", name: key, value, checked: settings[key] === value,
    });
    input.addEventListener("change", () => updateSettings({ [key]: value }));
    label.append(input);
    if (key === "theme") {
      const swatch = label.appendChild(document.createElement("span"));
      swatch.className = "swatch";
      swatch.dataset.theme = value;
    }
    label.append(name);
  }
  return group;
}
menu.append(
  choices("theme", "配色", Object.entries(THEMES).map(([k, t]) => [k, t.name])),
  choices("design", "デザイン", Object.entries(DESIGNS)),
);
const aboutButton = menu.appendChild(document.createElement("button"));
Object.assign(aboutButton, { type: "button", className: "about-btn", textContent: "Mitsuba について" });
aboutButton.addEventListener("click", () => { toggle(false); showAbout(); });

function toggle(open) {
  menu.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  if (open) menu.querySelector("input:checked")?.focus();
}
button.addEventListener("click", () => toggle(menu.hidden));
document.addEventListener("pointerdown", (e) => {
  if (!menu.hidden && !menu.contains(e.target) && !button.contains(e.target)) toggle(false);
});
window.addEventListener("blur", () => toggle(false)); // プレビューの枠をクリックしたとき
menu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { toggle(false); button.focus(); }
});
