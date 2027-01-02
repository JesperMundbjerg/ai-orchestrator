import { TILE, type Tile } from "./frame.ts";
import { paint, type House } from "./paint.ts";

// One tile at a time, painted off the main thread and handed over as a picture.
const sheet = new OffscreenCanvas(TILE, TILE), pen = sheet.getContext("2d")!;
self.onmessage = ({ data }: MessageEvent<{ tile: Tile; house: House }>) => {
  paint(pen, data.tile, data.house);
  const picture = sheet.transferToImageBitmap();
  self.postMessage(picture, { transfer: [picture] });
};
