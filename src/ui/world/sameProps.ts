// When a person in the office is drawn again. Every world refetch and every plan rebuilds the
// agents, spots and tags as new objects with the same contents, so comparing by identity would draw
// everyone again on every change; these compare what is in them.

/** Same contents: plain data (numbers, strings, arrays, plain objects), as the office's props are. */
export function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Props equal for drawing: data by contents, functions and everything else by identity. Names in
 * `ignore` are read only in the effect that a change of the spot starts, so the render that change
 * brings always carries the newest one.
 */
export function sameProps<P extends object>(ignore: ReadonlyArray<keyof P> = []) {
  return (a: P, b: P): boolean => {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof P>) {
      if (ignore.includes(key)) continue;
      const x = a[key], y = b[key];
      if (x === y) continue;
      if (typeof x === "function" || typeof y === "function" || !sameValue(x, y)) return false;
    }
    return true;
  };
}
