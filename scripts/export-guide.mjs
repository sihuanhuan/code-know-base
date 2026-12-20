import { build } from "vite";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import react from "@vitejs/plugin-react";

// Reuse the web guide for file:// so a walkthrough never needs a running API.
const { output } = await build({
  configFile: false,
  plugins: [react()],
  build: {
    write: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: "src/guide/main.tsx",
      output: { inlineDynamicImports: true, format: "iife" },
    },
  },
});
const js = output.find((f) => f.type === "chunk" && f.isEntry);
const css = output.find(
  (f) => f.type === "asset" && f.fileName.endsWith(".css"),
);
if (!js || !css || output.length !== 2)
  throw new Error("导览出现外部资源，请检查单文件构建");
const html = (await readFile("guide.html", "utf8"))
  .replace("</head>", () => "<style>" + css.source + "</style></head>")
  .replace(
    '<script type="module" src="/src/guide/main.tsx"></script>',
    () =>
      "<script>" + js.code.replaceAll("</script", "<\\/script") + "</script>",
  );
await mkdir("dist", { recursive: true });
await writeFile("dist/guide.html", html);
console.log("dist/guide.html");
