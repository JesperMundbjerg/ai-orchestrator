// Dev-only: the world's people side by side in one light, drawn headless (test/people.viewer.ts, bundled with esbuild and
// served from a free local port to one headless Chromium on ANGLE Metal, closed in finally). No office, no inbox data.
//
//   [PEOPLE_MODEL=<glb>] [PLAYWRIGHT_MODULE=…/playwright/index.mjs] node test/people.viewer.mjs OUT_DIR [view,view…]
//
// PEOPLE_MIXES=1 draws the office's people instead: every mix of hair, hat and clothes, as contact sheets, and counts the
// holes and what shows through (test/people.mixes.ts).
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const [out, names = "lineup,faces,face,bodies,back,skiers,rider,sun"] = process.argv.slice(2);
const mixes = !!process.env.PEOPLE_MIXES;
await mkdir(out, { recursive: true });
const model = process.env.PEOPLE_MODEL ?? new URL("../src/ui/world/models/people.glb", import.meta.url).pathname;
const site = await mkdtemp(join(tmpdir(), "people-site-"));
await build({ entryPoints: [new URL(mixes ? "./people.mixes.ts" : "./people.viewer.ts", import.meta.url).pathname], bundle: true, format: "esm", outfile: join(site, "viewer.js"), loader: { ".glb": "empty" }, logLevel: "error" });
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
  if (mixes) {
    const all = await page.evaluate(() => ({ mixes: window.__mixes, poses: window.__poses, sides: window.__sides }));
    const heads = all.mixes.map((name, i) => ({ name, i })).filter((m) => m.name.split(" ")[2] in { none: 1, glasses: 1, headphones: 1, cap: 1, beanie: 1 }), clothes = all.mixes.map((name, i) => ({ name, i })).filter((m) => !heads.some((h) => h.i === m.i));
    const sheet = async (name, cells, across, size) => { await page.evaluate(([c, a, s]) => window.__sheet(c, a, s), [cells, across, size]); await page.screenshot({ path: join(out, `${name}.png`) }); };
    // A sheet a side: eight hairs across, the five things on the head down, and with a beard.
    for (const side of ["front", "behind", "above", "left"]) for (const who of ["m", "w"]) await sheet(`heads-${who}-${side}`, heads.filter((h) => h.name.startsWith(who) && !h.name.endsWith("beard")).map((h) => [h.i, "stand", side]), 8, 0);
    for (const pose of all.poses) for (const side of ["front", "behind", "above behind"]) await sheet(`clothes-${pose}-${side.replace(" ", "-")}`, clothes.map((c) => [c.i, pose, side]), 8, 0);
    const found = new Map();
    for (const m of all.mixes.map((name, i) => ({ name, i }))) for (const pose of heads.some((h) => h.i === m.i) ? ["stand"] : all.poses) for (const size of [0, 1, 2]) for (const side of all.sides)
      for (const f of await page.evaluate((a) => window.__audit(...a), [m.i, pose, side, size])) {
        const key = `${f.kind} in ${f.round}`, k = `${key} | ${m.name} | ${pose} | size ${size}`, was = found.get(k) ?? { key, n: 0, cm2: 0 };
        found.set(k, { key, n: was.n + 1, cm2: Math.max(was.cm2, f.cm2), at: f.cm2 > was.cm2 ? `${side} ${f.x},${f.y}` : was.at });
      }
    await writeFile(join(out, "found.json"), JSON.stringify([...found].map(([k, v]) => ({ k, ...v })), null, 1));
    // The worst of each kind that can be seen: a size of person is drawn only from as far off as makes its faults a pixel or so.
    const worst = [...found].filter(([k, v]) => v.cm2 > [0.15, 1, 6][k.at(-1)]).map(([k, v]) => { const [, name, pose, size] = k.split(" | "), [, side, x, y] = /^(.*) (\d+),(\d+)$/.exec(v.at); return { ...v, name, pose, size: Number(size.at(-1)), cell: [all.mixes.indexOf(name), pose, side, Number(x), Number(y)] }; });
    for (const size of [0, 1]) for (const [key, list] of Map.groupBy(worst.filter((w) => w.size === size), (w) => w.key)) {
      // One of each picture: the same spot on people who differ elsewhere is one fault.
      const each = [...Map.groupBy(list.sort((a, b) => b.cm2 - a.cm2), (w) => `${w.name[0]} ${w.pose} ${w.cell[2]} ${Math.round(w.cell[3] / 24)} ${Math.round(w.cell[4] / 24)}`).values()].map((g) => g[0]).slice(0, 15);
      await sheet(`spots-${key.replaceAll(" ", "-")}-${size}`, each.map((w) => w.cell), 5, size);
      console.log(`size ${size} ${key}: ${list.length}; ${each.map((w) => `${w.name}, ${w.pose}, ${w.cell[2]} ${w.cm2}`).join(" | ")}`);
    }
    const by = Map.groupBy([...found.entries()], ([, v]) => v.key);
    for (const [key, list] of [...by].sort((a, b) => b[1].length - a[1].length)) { const [worst, v] = list.sort((a, b) => b[1].cm2 - a[1].cm2)[0]; console.log(`${key}: ${list.length} mixes, worst ${v.cm2} cm2 at ${worst} (${v.at})`); }
  } else for (const name of names.split(",")) {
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
