import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { AVATARS, avatarById, avatarChoice, type AvatarId } from "./registry.ts";

/**
 * The founder's choice of picker: a dropdown, "Avatar: Eagle ▾", beside Controls, the eagle first
 * (and the default), the butterfly next: which animal the founder is (avatars/registry.ts), remembered in this
 * browser. Picking one switches it at once, in place: same spot, same view, no reload. A menu button
 * as the Areas menu is (and drawn with its styles): Enter, Space or the down arrow opens it on the
 * current animal; the arrows, Home and End move; Enter picks; Escape or Tab closes. The keys it handles
 * stop here, so the arrows never also fly the animal and Escape never also closes a panel.
 */
export function AvatarMenu({ disabled }: { disabled: boolean }) {
  const chosen = useSyncExternalStore(avatarChoice.subscribe, avatarChoice.get);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const [focus, setFocus] = useState(0);
  const current = AVATARS.findIndex((a) => a.id === chosen);

  useEffect(() => {
    if (open) items.current[focus]?.focus();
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
  // Picked: closed, and the focus off the button, so the arrows fly the new animal at once.
  const pick = (id: AvatarId) => (setOpen(false), button.current?.blur(), avatarChoice.set(id));

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopPropagation();
      show(e.key === "ArrowDown" ? Math.max(0, current) : AVATARS.length - 1);
    }
  };
  const onMenuKey = (e: KeyboardEvent) => {
    const at = items.current.indexOf(document.activeElement as HTMLButtonElement);
    const move = (to: number) => setFocus((to + AVATARS.length) % AVATARS.length);
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(AVATARS.length - 1);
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
        aria-controls="world-avatar-menu"
        disabled={disabled}
        title={`Choose your animal (now the ${avatarById(chosen).noun})`}
        onClick={() => (open ? setOpen(false) : show(Math.max(0, current)))}
        onKeyDown={onButtonKey}
      >
        Avatar: {avatarById(chosen).short} ▾
      </button>
      {open ? (
        <div className="world-areas-menu" id="world-avatar-menu" role="menu" aria-label="Avatar" onKeyDown={onMenuKey}>
          {AVATARS.map((a, i) => (
            <button
              key={a.id}
              ref={(el) => void (items.current[i] = el)}
              type="button"
              role="menuitemradio"
              aria-checked={a.id === chosen}
              tabIndex={i === focus ? 0 : -1}
              aria-label={a.label}
              aria-describedby={`world-avatar-${a.id}`}
              title={a.moves}
              onClick={() => pick(a.id)}
            >
              <span className="world-areas-label">{a.id === chosen ? "✓ " : ""}{a.label}</span>
              <span className="world-areas-hint" id={`world-avatar-${a.id}`}>{a.blurb}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
