import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { birdFraming } from "../src/ui/world/flight.ts";
import { AVATAR_KEY, AVATARS, DEFAULT_AVATAR, avatarById, avatarFraming, choiceStore, readAvatar, writeAvatar } from "../src/ui/world/avatars/registry.ts";

// The founder's choice of animal (src/ui/world/avatars/registry.ts): the eagle by default, the
// butterfly second, remembered per browser, and safe when storage is missing or blocked.
const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};
const blocked = { getItem: (): string | null => { throw new Error("SecurityError"); }, setItem: (): void => { throw new Error("QuotaExceededError"); } };

test("the eagle is the default and the butterfly the second animal, each with its model on disk", () => {
  assert.equal(DEFAULT_AVATAR, "eagle");
  assert.deepEqual(AVATARS.map((a) => a.id), ["eagle", "butterfly"]);
  assert.equal(new Set(AVATARS.map((a) => a.id)).size, AVATARS.length, "ids are unique");
  for (const a of AVATARS) {
    assert.ok(a.label && a.noun && a.short && a.blurb && a.moves, `${a.id} is described for the picker`);
    assert.ok(existsSync(new URL(`../src/ui/world/${a.model}`, import.meta.url)), `${a.model} exists`);
  }
  assert.equal(avatarById("nonsense").id, "eagle");
  assert.equal(avatarById(undefined).id, "eagle");
});

test("the stored choice is read back, and anything else falls back to the eagle", () => {
  assert.equal(readAvatar(memory({ [AVATAR_KEY]: "butterfly" })), "butterfly");
  assert.equal(readAvatar(memory({ [AVATAR_KEY]: "dragon" })), "eagle");
  assert.equal(readAvatar(memory()), "eagle");
  assert.equal(readAvatar(null), "eagle");
  assert.equal(readAvatar(blocked), "eagle", "blocked storage does not throw");
  assert.equal(writeAvatar(blocked, "butterfly"), false);
  assert.equal(writeAvatar(null, "butterfly"), false);
  const s = memory();
  assert.equal(writeAvatar(s, "butterfly"), true);
  assert.equal(s.data.get(AVATAR_KEY), "butterfly");
});

test("picking an animal switches at once, tells its watchers and is remembered for the next page", () => {
  const storage = memory();
  const store = choiceStore(() => storage);
  assert.equal(store.get(), "eagle");
  let told = 0;
  const off = store.subscribe(() => told++);
  store.set("butterfly");
  assert.equal(store.get(), "butterfly");
  assert.equal(told, 1);
  store.set("butterfly");
  assert.equal(told, 1, "the same animal again changes nothing");
  off();
  store.set("eagle");
  assert.equal(told, 1, "no word after unsubscribing");
  store.set("butterfly");
  assert.equal(choiceStore(() => storage).get(), "butterfly", "a new page reads it back");
});

test("with storage blocked the choice still switches for this page, and a new page starts on the eagle", () => {
  const store = choiceStore(() => blocked);
  let told = 0;
  store.subscribe(() => told++);
  assert.equal(store.get(), "eagle");
  store.set("butterfly");
  assert.equal(store.get(), "butterfly");
  assert.equal(told, 1);
  assert.equal(choiceStore(() => blocked).get(), "eagle");
  assert.equal(choiceStore(() => null).get(), "eagle");
});

test("the eagle's follow camera is exactly as before; the butterfly's comes in closer at the same drawn scale", () => {
  const eagle = avatarById("eagle"), butterfly = avatarById("butterfly");
  for (const fov of [18, 40, 62, 80]) {
    assert.deepEqual(avatarFraming(eagle, fov), birdFraming(fov));
    const b = avatarFraming(butterfly, fov), e = birdFraming(fov);
    // The same scale keeps the chair, the skis and the jetpack the sizes they are for the eagle.
    assert.equal(b.scale, e.scale);
    assert.ok(b.distance < e.distance && b.drop <= e.drop);
  }
});
