// The shared BIM viewer copies its version-matched Fragments worker. This host script only owns
// the pdf.js data files (CMaps, standard fonts, wasm decoders, ICC profiles).
// The pdf.js worker itself is bundled by Vite (`pdf.worker.min.mjs?url`).
import "@sitekeephq/bim-viewer/copy-assets";
import { cpSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const pdfjsDir = path.dirname(require.resolve("pdfjs-dist/package.json"));
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  cpSync(path.join(pdfjsDir, dir), path.resolve("public", "pdfjs", dir), { recursive: true });
}
console.log(`pdf.js data -> ${path.resolve("public", "pdfjs")}`);

// CASK: MLightCAD 의 MTEXT 그리기 작업자 — 패키지 exports 밖이라 주 입구의 dist 폴더에서 찾아 public/cask/ 에 둔다.
const mlightDist = path.dirname(require.resolve("@mlightcad/cad-simple-viewer")); // 주 입구(dist/…umd.cjs)의 폴더
cpSync(path.join(mlightDist, "mtext-renderer-worker.js"), path.resolve("public", "cask", "mtext-renderer-worker.js"));
console.log(`MLightCAD mtext worker -> ${path.resolve("public", "cask")}`);
