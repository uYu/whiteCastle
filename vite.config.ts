import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode }) => {
  const gateway = mode === "boardgame";
  return {
    // Absolute asset URLs keep the worker and Wasm paths valid when the
    // module runs in the document instead of the assets directory.
    base: gateway ? "/boardgame/white-castle/" : "./",
    plugins: [
      react(),
      gateway && {
        name: "boardgame-inline-entry",
        apply: "build",
        transformIndexHtml: {
          order: "post",
          handler(html, { bundle }) {
            const entry = Object.values(bundle ?? {}).find(
              chunk => chunk.type === "chunk" && chunk.isEntry,
            );
            if (!entry || entry.type !== "chunk" || entry.imports.length ||
                /<\/script/i.test(entry.code)) {
              throw Error("Expected a self-contained game entry module");
            }
            const tag = /<script type="module"[^>]* src="([^"]+)"><\/script>/;
            if (!html.match(tag)?.[1].endsWith("/" + entry.fileName))
              throw Error("Game entry script missing from HTML");
            return html.replace(tag, "").replace("</body>", () =>
              `<script type="module">\n${entry.code}\n</script>\n  </body>`);
          },
        },
      },
    ],
  };
});
