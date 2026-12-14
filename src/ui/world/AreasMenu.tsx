import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AREAS, type Area } from "./areas.ts";

/**
 * "Areas ▾" beside the Front door button: a menu of named places (areas.ts) the eagle goes to.
 * A menu button: Enter, Space or the down arrow opens it on the first place, the up arrow on the
 * last; the arrows, Home and End move; Enter picks; Escape or Tab closes. The keys it handles stop
 * here, so the arrows never also fly the eagle and Escape never also closes a panel.
 */
export function AreasMenu({ onGo, disabled }: { onGo: (area: Area) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  // Which item to focus once the menu has opened.
  const [focus, setFocus] = useState(0);

  useEffect(() => {
    if (!open) return;
    items.current[focus]?.focus();
  }, [open, focus]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    addEventListener("pointerdown", onPointerDown);
    return () => removeEventListener("pointerdown", onPointerDown);
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const show = (at: number) => (setFocus(at), setOpen(true));
  const close = () => (setOpen(false), button.current?.focus());
  const pick = (area: Area) => (close(), onGo(area));

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopPropagation();
      show(e.key === "ArrowDown" ? 0 : AREAS.length - 1);
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const at = items.current.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => setFocus((to + AREAS.length) % AREAS.length);
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(AREAS.length - 1);
    else if (e.key === "Escape") close();
    else if (e.key === "Tab") return setOpen(false);
    else return;
    e.preventDefault(); e.stopPropagation();
  };

  return (
    <div className="world-areas" ref={root}>
      <button
        ref={button}
        className="ghost small"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="world-areas-menu"
        disabled={disabled}
        title="Go to a place: the office, the front door, the mountain"
        onClick={() => (open ? setOpen(false) : show(0))}
        onKeyDown={onButtonKey}
      >
        Areas ▾
      </button>
      {open ? (
        <div className="world-areas-menu" id="world-areas-menu" role="menu" aria-label="Areas" onKeyDown={onMenuKey}>
          {AREAS.map((area, i) => (
            <button
              key={area.id}
              ref={(el) => void (items.current[i] = el)}
              type="button"
              role="menuitem"
              tabIndex={i === focus ? 0 : -1}
              aria-label={area.label}
              aria-describedby={`world-area-${area.id}`}
              onClick={() => pick(area)}
            >
              <span className="world-areas-label">{area.label}</span>
              <span className="world-areas-hint" id={`world-area-${area.id}`}>{area.hint}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
