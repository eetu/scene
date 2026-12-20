// The airships drawn: each the `zeppelin` sprite at its true depth, flipped to fly nose first.
// While one burns its fabric gives way to the girders under it (each part's frame 1) column by
// column behind the fire, glowing as they go and cooling to char; each piece that has let go is
// the same sprite with all but that piece left out, turned as it tumbles. What covers what is
// the depth's: the towers stand across a ship and its wreck.

import { hash } from "@anarkisti/korpi/core";
import { masked, type Pen } from "@anarkisti/korpi/paint";
import type { PartPose, SpriteFile, Sprites } from "@anarkisti/korpi/sprites";
import type { PerspectiveView } from "@anarkisti/korpi/view";

import { CHARRED, frontAt, HOT, NIGHT, NOSE, type Piece, RUN, SHIP_Z, type Ship } from "./zeppelin";

/** What gives light of its own: the gondola's windows and the running lights; the girders
 *  while they glow. */
const WINDOWS = { Y: 255, C: 200 };
const GLOWING = { H: 255, h: 190 };

/** A column's own edge, ±1 px, so a front is ragged as fire is. */
const ragged = (gx: number, salt: number) => Math.floor(hash(gx, salt) * 3) - 1;

/** The parts' frames: `shown` at `frame` (a propeller turning by `spin`), every other left out. */
const partsOf = (
  pieces: readonly Piece[],
  shown: (p: Piece) => boolean,
  frame: number,
  spin: number,
): Record<string, PartPose> => {
  const out: Record<string, PartPose> = {};
  for (const p of pieces)
    out[p.name] = shown(p)
      ? { frame: p.heavy && p.name !== "gondola" ? spin % 3 : frame }
      : { hidden: true };
  return out;
};

export const paintShips = (
  pen: Pen,
  view: PerspectiveView,
  sprites: Sprites,
  sprite: SpriteFile,
  fleet: readonly Ship[],
) => {
  for (const s of fleet) {
    const at = view.project({ x: s.x, y: s.y, z: SHIP_Z });
    const [left, top] = [Math.round(at.sx - s.w / 2), Math.round(at.sy - s.h)];
    const spin = Math.floor(s.t * 14);
    const whole = { d: at.d, flip: "h" as const, turn: -s.pitch, about: NOSE };
    const paint = (into: Pen, parts: Record<string, PartPose>, variant?: string, keys = {}) =>
      sprites.paint(into, sprite, left, top, { ...whole, parts, variant, lit: { keys } });

    if (s.fire < 0) {
      paint(
        pen,
        partsOf(s.pieces, () => true, 0, spin),
        NIGHT,
        WINDOWS,
      );
    } else {
      const on = (p: Piece) => !p.loose;
      // What does not burn, whole while it holds on.
      paint(
        pen,
        partsOf(s.pieces, (p) => on(p) && !p.burns, 0, spin),
        NIGHT,
        WINDOWS,
      );
      // The fabric ahead of the fire; the girders behind it, glowing, then charred where the
      // fire passed `HOT` s ago.
      const front = frontAt(s);
      const cooled = s.fire > HOT ? s.w - 2 - (s.w - 4) * Math.min(1, (s.fire - HOT) / RUN) : s.w;
      const burning = (p: Piece) => on(p) && p.burns;
      const zone = (x: number) => {
        const gx = x - left;
        return gx < front + ragged(gx, 1) ? 0 : gx < cooled + ragged(gx, 2) ? 1 : 2;
      };
      paint(
        masked(pen, (x) => zone(x) === 0),
        partsOf(s.pieces, burning, 0, spin),
        NIGHT,
      );
      paint(
        masked(pen, (x) => zone(x) === 1),
        partsOf(s.pieces, burning, 1, spin),
        undefined,
        GLOWING,
      );
      paint(
        masked(pen, (x) => zone(x) === 2),
        partsOf(s.pieces, burning, 1, spin),
        CHARRED,
      );
    }

    // What has let go, each piece by itself: a burnt frame's girders cooling unevenly.
    for (const p of s.pieces) {
      const l = p.loose;
      if (!l || p.down) continue;
      const q = view.project({ x: l.x, y: l.y, z: SHIP_Z });
      const [x0, y0] = [Math.round(q.sx - p.x - p.w / 2), Math.round(q.sy - p.y - p.h / 2)];
      const parts = partsOf(s.pieces, (o) => o === p, p.burns ? 1 : 0, spin);
      const pose = { d: q.d, flip: "h" as const, turn: l.turn, parts };
      if (!p.burns) {
        sprites.paint(pen, sprite, x0, y0, { ...pose, variant: NIGHT, lit: { keys: WINDOWS } });
        continue;
      }
      const hot = (x: number) => l.heat > 0.4 + 0.3 * Math.sin(x * 1.7 + l.t * 9);
      sprites.paint(masked(pen, hot), sprite, x0, y0, { ...pose, lit: { keys: GLOWING } });
      sprites.paint(
        masked(pen, (x) => !hot(x)),
        sprite,
        x0,
        y0,
        { ...pose, variant: CHARRED },
      );
    }
  }
};
