import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import { spawnSync } from "node:child_process";
export default defineConfig({
  base: "./",
  plugins: [
    tailwindcss(),
    {
      name: "local-import",
      configureServer(server) {
        server.middlewares.use("/hub-import", async (req, res) => {
          res.setHeader("Content-Type", "application/json");
          res.setHeader("Cache-Control", "no-store");
          if (
            req.method !== "POST" ||
            req.headers["x-hub"] !== "local" ||
            req.headers["sec-fetch-site"] !== "same-origin"
          ) {
            res.writeHead(403).end("{}");
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 2097152) {
              res.writeHead(413).end("{}");
              return;
            }
            chunks.push(chunk);
          }
          const out = spawnSync(
            "../backend/target/debug/podkop-hub",
            [req.headers["x-source"] === "url" ? "fetch" : "import"],
            { input: Buffer.concat(chunks), maxBuffer: 2097152 },
          );
          res.writeHead(out.status === 0 ? 200 : 400).end(out.stdout || "{}");
        });
      },
    },
  ],
  build: {
    rollupOptions: {
      output: { entryFileNames: "hub.js", assetFileNames: "hub.[ext]" },
    },
  },
});
