// An upstream tool (herdr, Pi) answered in a shape its parser does not recognise. The office then keeps
// its safe default; this says so once per shape and process, so a tool upgrade that drifts shows in the log.
const reported = new Set<string>();

export function reportUnknownShape(parser: string, sample: string, log: (line: string) => void = console.warn): void {
  if (reported.has(parser)) return;
  reported.add(parser);
  log(`upstream: ${parser} did not recognise ${JSON.stringify(sample.slice(0, 200))}; keeping the safe default (see src/server/upstream/)`);
}
