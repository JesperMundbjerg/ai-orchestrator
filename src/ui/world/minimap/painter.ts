// The map's pictures on the main thread: asks the worker for one tile at a time and hands each to
// whoever asked. What is asked last with `first` comes next (the small map's own four tiles).
import { tileKey, type Tile } from "./frame.ts";
import type { House } from "./paint.ts";

interface Ask { tile: Tile; house: House; done: (picture: ImageBitmap) => void }
let worker: Worker | null = null;
let busy: Ask | null = null;
let queue: Ask[] = [];

function next() {
  if (busy || !queue.length) return;
  if (!worker) {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = ({ data }: MessageEvent<ImageBitmap>) => { const ask = busy; busy = null; ask?.done(data); data.close(); next(); };
    // A tile that cannot be painted is left out; the map goes on without it.
    worker.onerror = (e) => { console.error("The map could not paint a tile:", busy && tileKey(busy.tile), e.message); busy = null; worker?.terminate(); worker = null; next(); };
  }
  busy = queue.shift()!;
  worker.postMessage({ tile: busy.tile, house: busy.house });
}

/** Paints the tiles, in order, and calls `done` with each picture, which is closed right after. Returns a way to let go of those not painted yet. */
export function paintTiles(tiles: readonly Tile[], house: House, done: (tile: Tile, picture: ImageBitmap) => void, first = false): () => void {
  let live = true;
  const asks = tiles.map((tile): Ask => ({ tile, house, done: (picture) => { if (live) done(tile, picture); } }));
  queue = first ? [...asks, ...queue] : [...queue, ...asks];
  next();
  return () => { live = false; queue = queue.filter((a) => !asks.includes(a)); };
}
