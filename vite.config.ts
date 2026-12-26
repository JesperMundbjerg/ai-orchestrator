import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const ui = (path: string) => fileURLToPath(new URL(`src/ui/${path}`, import.meta.url));

const service = `http://127.0.0.1:${process.env.INBOX_PORT ?? 4870}`;

// In development Vite serves the UI and forwards the API; the service refuses other origins,
// so the proxy presents itself as the service's own origin.
const proxy = {
  target: service,
  changeOrigin: true,
  configure: (p: { on(event: "proxyReq", fn: (req: { setHeader(k: string, v: string): void }) => void): void }) =>
    p.on("proxyReq", (req) => req.setHeader("origin", service.replace("127.0.0.1", "localhost"))),
};

export default defineConfig({
  root: "src/ui",
  plugins: [react()],
  // The office view is a lazily loaded chunk of about 400 kB, with three.js (about 750 kB) beside it.
  // The page-comment composer (embed/comment.html) and a comment's conversation as cards (embed/thread.html) are small
  // entries of their own, sharing only base.css; so is the page in the office's small window (mini/panel.html); the loader is a plain script at a fixed name.
  build: {
    outDir: "../../dist", emptyOutDir: true, chunkSizeWarningLimit: 1200,
    rollupOptions: {
      input: { main: ui("index.html"), comment: ui("embed/comment.html"), thread: ui("embed/thread.html"), panel: ui("mini/panel.html"), loader: ui("embed/loader.ts") },
      output: {
        entryFileNames: (chunk) => (chunk.name === "loader" ? "embed/loader.js" : "assets/[name]-[hash].js"),
        // three.js in a chunk of its own, cached apart from the office's code, which changes far more often.
        manualChunks: (id) => (/node_modules\/three\//.test(id) ? "three" : undefined),
      },
    },
  },
  server: { port: 4871, proxy: { "/api": proxy, "/files": proxy, "/uploads": proxy } },
});
