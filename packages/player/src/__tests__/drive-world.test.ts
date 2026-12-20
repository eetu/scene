// The drive's world: where its landmarks stand along the road.
import { describe, expect, test } from "vitest";

import { SPRITES } from "../drive/sprites";
import { LANDMARKS, landmarkOf } from "../drive/world";

describe("the drive's landmarks", () => {
  test("one in the middle third of each stretch, all of them, never the same twice running", () => {
    for (const seed of [1, 7, 42]) {
      const seen = new Set<number>();
      let last = -1;
      for (let k = 0; k < 200; k++) {
        const { x, tower } = landmarkOf(seed, k);
        const at = x / LANDMARKS.every - k;
        expect(at).toBeGreaterThanOrEqual(1 / 3);
        expect(at).toBeLessThan(2 / 3);
        expect(tower).not.toBe(last);
        seen.add(tower);
        last = tower;
      }
      expect(seen.size).toBe(LANDMARKS.towers.length);
    }
  });

  test("each is in the sheet, its aircraft light lit and out", () => {
    for (const { name } of LANDMARKS.towers) expect(SPRITES[name]?.frames.length).toBe(2);
  });
});
