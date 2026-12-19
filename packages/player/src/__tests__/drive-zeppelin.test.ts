// The airship's fire and fall are pure arithmetic over the sprite's parts, so the
// run can be stepped to its end here instead of watched for it.
import { isPartBody, variantNames } from "@anarkisti/dab/core";
import { describe, expect, test } from "vitest";

import { rng } from "../drive-scene";
import { SPRITES } from "../drive-sprites";
import {
  addZeppelin,
  hitZeppelin,
  ignite,
  launch,
  MAX_ZEPPELINS,
  stepZeppelin,
  ZEP_BURNS,
  ZEP_CHARRED,
  ZEP_NIGHT,
  ZEPPELIN,
  type Zeppelin,
  type ZepSheet,
} from "../drive-zeppelin";

const sprite = SPRITES[ZEPPELIN];
const bodies = (sprite.parts ?? []).filter(isPartBody);

/** The sizes and placements the atlas would bake, without a canvas. */
const sheet: ZepSheet = {
  rect: (key) => {
    if (key === ZEPPELIN) return { w: sprite.w, h: sprite.h };
    const body = bodies.find((b) => `${ZEPPELIN}/${b.name}` === key);
    return body ? { w: body.w, h: body.h } : null;
  },
  parts: () =>
    bodies.map((b) => ({
      key: `${ZEPPELIN}/${b.name}`,
      name: b.name,
      x: b.x,
      y: b.y,
      behind: false,
      frames: b.frames.length,
    })),
};

const view = { off: 0, bw: 256, ground: 93, horizon: 92, motion: 1, haze: 0 };
const DT = 1 / 60;

/** Step until it is gone, or give up; returns the seconds it took. */
function runOut(z: Zeppelin, limit: number, each?: (t: number) => void): number {
  let t = 0;
  while (t < limit && stepZeppelin(z, DT, view, 0.3)) {
    t += DT;
    each?.(t);
  }
  return t;
}

describe("the art the fire needs", () => {
  test("every fabric part has a burnt frame and a charred look", () => {
    for (const name of ZEP_BURNS) {
      const body = bodies.find((b) => b.name === name);
      expect(body, name).toBeDefined();
      expect(body?.frames.length, name).toBeGreaterThan(1);
      expect(variantNames(body!), name).toContain(ZEP_CHARRED);
    }
  });

  test("every part has a night look", () => {
    for (const body of bodies) expect(variantNames(body), body.name).toContain(ZEP_NIGHT);
  });
});

describe("a crossing", () => {
  test("one that does not burn crosses the frame and leaves it", () => {
    const z = launch(sheet, view, rng(1), false);
    expect(z.u).toBeGreaterThan(view.bw);
    const t = runOut(z, 120);
    expect(t).toBeLessThan(120);
    expect(z.fire).toBeLessThan(0);
  });

  test("a doomed one catches fire on the right half of the frame", () => {
    const z = launch(sheet, view, rng(2), true);
    let caught = -1;
    runOut(z, 120, () => {
      if (caught < 0 && z.fire >= 0) caught = z.u + z.w / 2;
    });
    expect(caught).toBeGreaterThan(view.bw * 0.5);
    expect(caught).toBeLessThan(view.bw * 0.8);
  });
});

describe("a fleet", () => {
  /** No two ships share sky: apart by a hull's height, or by a hull's length. */
  const apart = (fleet: Zeppelin[]) => {
    for (const a of fleet) {
      for (const b of fleet) {
        if (a === b) continue;
        const clear = Math.abs(a.y - b.y) >= 22 || Math.abs(a.u - b.u) >= a.w;
        expect(clear, `ships at (${a.u}, ${a.y}) and (${b.u}, ${b.y})`).toBe(true);
      }
    }
  };

  test("holds at most MAX_ZEPPELINS, and none on top of another", () => {
    const fleet: Zeppelin[] = [];
    const rnd = rng(7);
    for (let i = 0; i < MAX_ZEPPELINS + 3; i++) addZeppelin(fleet, sheet, view, rnd, false);
    expect(fleet).toHaveLength(MAX_ZEPPELINS);
    apart(fleet);
  });

  test("two sent together cross together, one above the other", () => {
    const fleet: Zeppelin[] = [];
    const rnd = rng(8);
    addZeppelin(fleet, sheet, view, rnd, false);
    addZeppelin(fleet, sheet, view, rnd, false);
    expect(fleet[1].u).toBe(fleet[0].u);
    expect(Math.abs(fleet[1].y - fleet[0].y)).toBeGreaterThanOrEqual(22);
  });

  test("a fleet keeps its spacing all the way across", () => {
    const fleet: Zeppelin[] = [];
    const rnd = rng(9);
    for (let i = 0; i < MAX_ZEPPELINS; i++) addZeppelin(fleet, sheet, view, rnd, false);
    for (let i = 0; i < 1200; i++) {
      for (const z of fleet) stepZeppelin(z, DT, view, 0);
      if (i % 60 === 0) apart(fleet);
    }
  });
});

describe("a touch", () => {
  test("hits the hull, and misses the sky beside it", () => {
    const z = launch(sheet, view, rng(9), false);
    z.u = 100;
    const mid = z.u + z.w / 2;
    expect(hitZeppelin(z, mid, z.y + 10, view)).toBe(true);
    expect(hitZeppelin(z, mid, z.y + 40, view)).toBe(false);
    expect(hitZeppelin(z, z.u - 20, z.y + 10, view)).toBe(false);
  });

  test("goes through the layer's scroll", () => {
    const z = launch(sheet, view, rng(10), false);
    z.u = 300;
    const scrolled = { ...view, off: 200 };
    expect(hitZeppelin(z, 300 - 200 + z.w / 2, z.y + 10, scrolled)).toBe(true);
  });

  test("a burning ship has nothing left to hit", () => {
    const z = launch(sheet, view, rng(11), false);
    z.u = 100;
    ignite(z);
    expect(hitZeppelin(z, z.u + z.w / 2, z.y + 10, view)).toBe(false);
  });
});

describe("a burn", () => {
  test("comes apart stern first, and every piece comes down", () => {
    const z = launch(sheet, view, rng(3), false);
    z.u = 100; // well inside the frame
    ignite(z);
    const order: string[] = [];
    const t = runOut(z, 90, () => {
      for (const p of z.parts) if (p.loose && !order.includes(p.name)) order.push(p.name);
    });
    expect(t).toBeLessThan(90);
    expect(order).toHaveLength(z.parts.length);
    expect(order.indexOf("tail")).toBeLessThan(order.indexOf("hull_mid"));
    expect(order.indexOf("hull_mid")).toBeLessThan(order.indexOf("hull_front"));
    expect(order.indexOf("hull_front")).toBeLessThan(order.indexOf("nose"));
    expect(z.parts.every((p) => p.landed)).toBe(true);
  });

  test("the sections are all falling within a few seconds of the spark", () => {
    const z = launch(sheet, view, rng(4), false);
    ignite(z);
    runOut(z, 6);
    expect(z.parts.every((p) => p.loose)).toBe(true);
  });

  test("a second spark changes nothing", () => {
    const z = launch(sheet, view, rng(5), false);
    ignite(z);
    runOut(z, 1);
    const fire = z.fire;
    ignite(z);
    expect(z.fire).toBe(fire);
  });

  test("never holds more than its cap of flame and smoke", () => {
    const z = launch(sheet, view, rng(6), false);
    ignite(z);
    let most = 0;
    runOut(z, 90, () => {
      most = Math.max(most, z.motes.length);
    });
    expect(most).toBeGreaterThan(50);
    expect(most).toBeLessThanOrEqual(600);
  });
});
