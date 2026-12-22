import { createContext, useContext, useEffect } from "react";
import { addAfterEffect, useFrame, useThree } from "@react-three/fiber";
import { Pacer } from "./pace.ts";

/** The office's pacer, for whatever moves in it to say so. */
export const PaceContext = createContext<Pacer | null>(null);

export const usePace = () => useContext(PaceContext);

/**
 * Draws the office at the pacer's rate: the canvas renders on demand, and after each frame this
 * asks for the next one when it is due. A hidden tab asks for none until it is shown again, and
 * neither does an office under a modal dialog (its backdrop spans the view and the office is inert),
 * so a heavy modal such as the pipeline editor keeps the main thread to itself. Covered, the canvas is
 * held as well, since the library draws a frame of its own accord whenever something in the scene
 * changes (an agent comes in); only a new size is drawn once, as it empties the canvas.
 */
export function Pace({ pacer }: { pacer: Pacer }) {
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const set = useThree((s) => s.set);
  const get = useThree((s) => s.get);
  const size = useThree((s) => s.size);
  const dpr = useThree((s) => s.viewport.dpr);

  useEffect(() => {
    gl.shadowMap.autoUpdate = false;
    gl.shadowMap.needsUpdate = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      const wait = pacer.nextFrameIn(performance.now(), document.visibilityState === "visible");
      if (wait !== null) timer = setTimeout(() => invalidate(), wait);
    };
    // The store's own `frameloop`, not setFrameloop, which would start the scene's clock over. A frame already asked for
    // is dropped: drawn while held, it would set that clock to the browser's timestamp.
    const hold = () => {
      get().internal.frames = 0;
      set({ frameloop: "never" });
    };
    const release = () => {
      if (get().frameloop === "never") set({ frameloop: "demand" });
    };
    const off = addAfterEffect(() => {
      pacer.drew(performance.now());
      // An office that opened under a dialog has now been drawn once.
      if (pacer.covered) hold();
      schedule();
    });
    const shown = () => (document.visibilityState === "visible" ? invalidate() : clearTimeout(timer));
    document.addEventListener("visibilitychange", shown);
    // Modal dialogs open and close by an attribute anywhere under the body; one query per change is cheap.
    const covering = () => {
      if (pacer.cover(document.querySelector("dialog:modal") !== null)) {
        release();
        invalidate();
      } else if (pacer.covered) {
        clearTimeout(timer);
        if (pacer.lastFrame > -Infinity) hold();
      }
    };
    const modals = new MutationObserver(covering);
    modals.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    covering();
    invalidate();
    return () => {
      off();
      clearTimeout(timer);
      modals.disconnect();
      release();
      pacer.cover(false);
      document.removeEventListener("visibilitychange", shown);
      gl.shadowMap.autoUpdate = true;
    };
  }, [pacer, gl, invalidate, set, get]);

  // A new size empties the canvas, which shows round the edges of a dialog. Drawn as it stands, without a step in time.
  useEffect(() => {
    const { scene, camera, frameloop } = get();
    if (frameloop === "never") gl.render(scene, camera);
  }, [size.width, size.height, dpr, gl, get]);

  useFrame(() => {
    if (pacer.shadowsDue(performance.now())) gl.shadowMap.needsUpdate = true;
  });
  return null;
}
