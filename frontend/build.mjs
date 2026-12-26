// 外部ライブラリを static/vendor/ にまとめる（オフラインでも動くようにするため）。
// ライブラリを更新したときだけ `npm ci && npm run build` を実行する。
// 出力は git に含めるので、普段の起動やアプリのビルドに Node.js は要らない。
import { build } from "esbuild";
import { readFile, rm } from "node:fs/promises";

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

await build({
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
});
