// The drive's airship: stepped to the end of its fire here instead of watched for it.
import { describe, expect, test } from "vitest";

import { alightOf, shipLights } from "../drive/zeppelin-fire";
import {
  addShip,
  frontTime,
  hitShip,
  ignite,
  MAX_SHIPS,
  type Ship,
  stepShip,
  ZEPPELIN,
} from "../drive/zeppelin";
import { SPRITES } from "../drive/sprites";

const SPRITE = SPRITES[ZEPPELIN];
const EDGES = { left: -400, right: 400 };

/** A fixed stream of numbers in 0..1. */
const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

describe("the airship", () => {
  test("comes in past the right edge, up to a sky's worth, astern of one in its lane", () => {
    const fleet: Ship[] = [];
    for (let i = 0; i < MAX_SHIPS + 2; i++) addShip(fleet, SPRITE, EDGES, rng(i), null);
    expect(fleet).toHaveLength(MAX_SHIPS);
    for (const s of fleet) expect(s.x).toBeGreaterThan(EDGES.right);
    // None overlaps another in its lane.
    for (const a of fleet)
      for (const b of fleet)
        if (a !== b && a.lane === b.lane) expect(Math.abs(a.x - b.x)).toBeGreaterThan(150);
  });

  test("is hit where its pieces are, and not once it burns", () => {
    const fleet: Ship[] = [];
    const s = addShip(fleet, SPRITE, EDGES, rng(1), null) as Ship;
    const gondola = s.pieces.find((p) => p.name === "gondola");
    expect(gondola).toBeDefined();
    if (!gondola) return;
    expect(hitShip(s, gondola.x + 2, gondola.y + 2)).toBe(true);
    expect(hitShip(s, -10, -10)).toBe(false);
    ignite(s);
    expect(hitShip(s, gondola.x + 2, gondola.y + 2)).toBe(false);
  });

  test("burns from the tail to the nose, comes down, and burns out behind the city", () => {
    const fleet: Ship[] = [];
    const s = addShip(fleet, SPRITE, EDGES, rng(2), null) as Ship;
    ignite(s);
    const letGo = new Map<string, number>();
    let t = 0;
    let lit = 0;
    while (stepShip(s, 1 / 30, EDGES) && t < 120) {
      t += 1 / 30;
      for (const p of s.pieces) if (p.loose && !letGo.has(p.name)) letGo.set(p.name, t);
      let n = 0;
      alightOf([s]).burning(() => n++);
      lit = Math.max(lit, n);
    }
    // All of it let go, the tail before the nose, and all of it came down and burnt out.
    expect(letGo.size).toBe(s.pieces.length);
    expect(letGo.get("tail")).toBeLessThan(letGo.get("nose") ?? 0);
    const nose = s.pieces.find((p) => p.name === "nose")?.x ?? 0;
    expect(letGo.get("nose")).toBeGreaterThan(frontTime(s, nose));
    expect(s.pieces.every((p) => p.down)).toBe(true);
    expect(t).toBeLessThan(120);
    expect(lit).toBeGreaterThan(3);
    expect(shipLights([s], t)).toHaveLength(0);
  });

  test("an unburnt one leaves past the left edge", () => {
    const fleet: Ship[] = [];
    const s = addShip(fleet, SPRITE, EDGES, rng(3), null) as Ship;
    let t = 0;
    while (stepShip(s, 0.1, EDGES) && t < 600) t += 0.1;
    expect(s.x).toBeLessThan(EDGES.left);
    expect(s.fire).toBeLessThan(0);
  });
});
