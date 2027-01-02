// Dev-only: the world's people side by side in one light, drawn headless (test/people.viewer.ts, bundled with esbuild and
// served from a free local port to one headless Chromium on ANGLE Metal, closed in finally). No office, no inbox data.
//
//   [PEOPLE_MODEL=<glb>] [PLAYWRIGHT_MODULE=…/playwright/index.mjs] node test/people.viewer.mjs OUT_DIR [view,view…]
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const [out, names = "lineup,faces,face,bodies,back,skiers,rider,sun"] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const model = process.env.PEOPLE_MODEL ?? new URL("../src/ui/world/models/people.glb", import.meta.url).pathname;
const site = await mkdtemp(join(tmpdir(), "people-site-"));
await build({ entryPoints: [new URL("./people.viewer.ts", import.meta.url).pathname], bundle: true, format: "esm", outfile: join(site, "viewer.js"), loader: { ".glb": "empty" }, logLevel: "error" });
await writeFile(join(site, "index.html"), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#9fc8e8}</style><script type="module" src="viewer.js"></script>`);
const files = { "/": [join(site, "index.html"), "text/html"], "/viewer.js": [join(site, "viewer.js"), "text/javascript"], "/people.glb": [model, "model/gltf-binary"], "/people-office.glb": [process.env.PEOPLE_OFFICE ?? new URL("../src/ui/world/models/people-office.glb", import.meta.url).pathname, "model/gltf-binary"] };
const server = createServer(async (req, res) => {
  const file = files[new URL(req.url, "http://x").pathname];
  if (!file || !existsSync(file[0])) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": file[1] }).end(await readFile(file[0]));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ["--use-angle=metal"] });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on("pageerror", (e) => console.error("page:", e.message));
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.error("console:", m.text().slice(0, 1500)); });
  await page.goto(`http://127.0.0.1:${server.address().port}/?agents=${process.env.PEOPLE_AGENTS ?? ""}`);
  await page.waitForFunction(() => document.title.startsWith("ready") || document.title.startsWith("failed"), null, { timeout: 60_000 });
  for (const name of names.split(",")) {
    const [view, size] = name.split("@");
    const triangles = await page.evaluate(([v, s]) => window.__shot(v, s === undefined ? undefined : Number(s)), [view, size]);
    await page.screenshot({ path: join(out, `${name}.png`) });
    console.log(name, triangles, "triangles");
  }
} finally {
  await browser?.close();
  await new Promise((r) => server.close(r));
  await rm(site, { recursive: true, force: true });
}
