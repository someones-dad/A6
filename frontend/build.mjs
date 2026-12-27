// 外部ライブラリを static/vendor/ にまとめる（オフラインでも動くようにするため）。
// ライブラリを更新したときだけ `npm ci && npm run build` を実行する。
// 出力は git に含めるので、普段の起動やアプリのビルドに Node.js は要らない。
import { build } from "esbuild";
import { readFile, readdir, rm, writeFile } from "node:fs/promises";

const outdir = "../static/vendor";
await rm(outdir, { recursive: true, force: true });

const woff2Only = {
  name: "katex-woff2-only", // 対象ブラウザは woff2 だけで足りる
  setup(b) {
    b.onLoad({ filter: /katex\.min\.css$/ }, async ({ path }) => ({
      contents: (await readFile(path, "utf8"))
        .replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[^"]*"\)/g, ""),
      loader: "css",
    }));
  },
};

const { metafile } = await build({
  entryPoints: {
    codemirror: "src/codemirror.js",
    katex: "src/katex.js",
    mermaid: "src/mermaid.js",
    "katex-style": "node_modules/katex/dist/katex.min.css",
  },
  bundle: true,
  splitting: true, // 言語定義や図の種類ごとに分け、使うときだけ読み込む
  format: "esm",
  target: ["es2022", "safari16"],
  minify: true,
  outdir,
  chunkNames: "chunks/[name]-[hash]",
  assetNames: "fonts/[name]-[hash]",
  loader: { ".woff2": "file" },
  plugins: [woff2Only],
  logLevel: "info",
  metafile: true,
});
await writeFile(`${outdir}/LICENSES.txt`, await collectLicenses(metafile));

/** 実際に束ねたパッケージの著作権表示とライセンス文をまとめる */
async function collectLicenses({ outputs }) {
  const used = Object.values(outputs).flatMap(({ inputs }) => Object.entries(inputs))
    .filter(([, { bytesInOutput }]) => bytesInOutput > 0).map(([path]) => path);
  const folders = new Set(used.map((path) => path.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]).filter(Boolean));
  const mit = (await readFile("../LICENSE", "utf8")).split("\n\n").slice(2).join("\n\n");
  const rule = "=".repeat(78);
  const sections = [];
  for (const folder of folders) {
    const { name, version, license, author, repository } = JSON.parse(await readFile(`${folder}/package.json`, "utf8"));
    const files = (await readdir(folder)).filter((file) => /^(licen[cs]e|copying|notice)/i.test(file)).sort();
    const texts = await Promise.all(files.map((file) => readFile(`${folder}/${file}`, "utf8")));
    if (/GPL/.test(license)) throw new Error(`${license} のため、確認するまで同梱できません: ${name}`);
    if (!texts.length) {
      if (license !== "MIT") throw new Error(`ライセンス文が見つかりません: ${name} (${license})`);
      texts.push(`Copyright (c) ${author?.name ?? author ?? `${name} contributors`}\n\n${mit}`);
    }
    const url = (repository?.url ?? repository ?? "").replace(/^git\+/, "");
    sections.push([`${name} ${version} (${license ?? "MIT"}) ${url}`.trim(), texts.join("\n\n")]);
  }
  sections.push(["KaTeX fonts (OFL-1.1) https://github.com/KaTeX/katex-fonts", await readFile("licenses/KaTeX-fonts.txt", "utf8")]);
  sections.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return sections.map(([title, text]) => `${rule}\n${title}\n${rule}\n\n${text.replaceAll("\r\n", "\n").trim()}\n`).join("\n");
}
