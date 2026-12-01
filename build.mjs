// Static build for the store app (step 1: local verification build).
//
// Bundles the React client with Bun (same tailwind plugin as the space
// SDK build), copies the question bank next to the bundle, and writes a
// self-contained dist/ that works fully offline. This dist/ becomes the
// Capacitor webDir in step 3 (Codemagic builds the iOS app from it).

import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import tailwindPlugin from "bun-plugin-tailwind";

const result = await Bun.build({
  entrypoints: ["./src/main.tsx"],
  outdir: "./dist",
  target: "browser",
  minify: true,
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

let scriptTag = "";
let styleTag = "";
for (const out of result.outputs) {
  const name = out.path.split("/").pop();
  if (name.endsWith(".js")) {
    scriptTag = `<script src="./${name}" type="module"></script>`;
  } else if (name.endsWith(".css")) {
    styleTag = `<link rel="stylesheet" href="./${name}" />`;
  }
}

mkdirSync("./dist", { recursive: true });
copyFileSync("./public/questions.json", "./dist/questions.json");

const html = readFileSync("./index.html", "utf8").replace(
  "<!-- BUILD_ASSETS -->",
  `${styleTag}\n    ${scriptTag}`,
);
writeFileSync("./dist/index.html", html);

console.log("build ok:", result.outputs.map((o) => o.path).join(", "));
