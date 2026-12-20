// An airship's fire as korpi draws and lights it: what burns, handed to the engine's flames as
// thin pieces of fuel, each stretch of fire one piece at its own heat (korpi stands a fire as
// tall as the whole of it makes it), whose lights and smoke the engine works out from it.
//
// Hydrogen burning through a hull gives off tens of MW a metre at the front; behind it the bare
// frame only licks. What lets go burns on as it falls, and what lands burns down on the ground.

import { hash } from "@anarkisti/korpi/core";
import { type Alight, type Fuel, fireLights } from "@anarkisti/korpi/fire";
import type { PointLight } from "@anarkisti/korpi/light";
import { MATERIALS } from "@anarkisti/korpi/materials";

import { frontAt, hullAt, SHIP_K, SHIP_Z, type Ship, shipPoint } from "./zeppelin";

/** Heat given off, W a metre: at the front, along what has burnt but holds on, along a piece
 *  falling (as it still burns, 0..1), on the ground where a piece came down; at the first
 *  moment of it, at the stern, a fireball. */
const W_M = { front: 40e6, behind: 1e6, falling: 6e6, landed: 8e6, blast: 60e6 };
/** The front's width, grid px; how long the blast burns, s. */
const FRONT_PX = 9;
const BLAST_S = 0.6;
/** The hull's middle row, grid px; the flames stand on its near side, this much nearer, m. */
const MID = 9.5;
const NEAR = 18;
/** What burns is thin, so its flames stand tall: fuel this round, m. The hull's fabric burns
 *  thin; a frame or wreck burning shows embers. */
const THIN = 0.3;
const FABRIC = MATERIALS.leaves.burns;
const WRECK = MATERIALS.hardwood.burns;
/** The fire's lights this much stronger than korpi gives them: the air they light in the haze
 *  is tinted by the haze's colour, which the night here gives in its own dark tones. */
const HAZE_GAIN = 3;

type Pt = { x: number; y: number };
type At = (key: number, a: Pt, b: Pt, z: number, wm: number, wreck: boolean, age: number) => void;

/** Each stretch of each ship's fire, and how hot: the front along the hull and the frame behind
 *  it, each burning piece falling, each blaze on the ground. Keys stay with what burns. */
const fires = (s: Ship, at: At) => {
  if (s.fire < 0) return;
  const key = s.id * 100_000;
  const front = frontAt(s);
  // Along the hull while fabric holds there, in runs: the front, then each run behind it.
  let run: { from: number; hot: boolean } | null = null;
  let runs = 0;
  for (let gx = Math.floor(front); gx <= s.w; gx++) {
    const on = gx < s.w && hullAt(s, gx) !== null;
    const hot = gx < front + FRONT_PX;
    if (run && (!on || run.hot !== hot)) {
      const wm = run.hot ? W_M.front : W_M.behind;
      const [a, b] = [shipPoint(s, run.from, MID), shipPoint(s, gx, MID)];
      at(key + 10 + runs++, a, b, SHIP_Z + NEAR, wm, false, s.fire);
      run = null;
    }
    if (on && !run) run = { from: gx, hot };
  }
  if (s.fire < BLAST_S) {
    const [a, b] = [shipPoint(s, s.w - 14, 5), shipPoint(s, s.w - 4, 5)];
    at(key + 1, a, b, SHIP_Z + NEAR, W_M.blast * (1 - s.fire / BLAST_S), false, s.fire);
  }
  s.pieces.forEach((p, i) => {
    const l = p.loose;
    if (!l || p.down || l.heat <= 0.02) return;
    const half = p.w / 2 / SHIP_K;
    const [c, sn] = [Math.cos(l.turn), Math.sin(l.turn)];
    const a = { x: l.x - half * c, y: l.y - half * sn };
    const b = { x: l.x + half * c, y: l.y + half * sn };
    at(key + 100 + i, a, b, SHIP_Z + 4, W_M.falling * l.heat, true, l.t);
  });
  s.blazes.forEach((b, i) => {
    if (b.heat <= 0.02) return;
    const half = 6 + 14 * b.heat;
    const x = b.x + (hash(s.id, i, 3) - 0.5) * 6;
    const [l, r] = [
      { x: x - half, y: 0 },
      { x: x + half, y: 0 },
    ];
    at(key + 200 + i, l, r, SHIP_Z, W_M.landed * b.heat, true, 10);
  });
};

/** What of `fleet` burns, for korpi's flames and lights. */
export const alightOf = (fleet: readonly Ship[]): Alight => ({
  burning: (each) => {
    for (const s of fleet)
      fires(s, (key, a, b, z, wm, wreck, age) => {
        const fuel: Fuel = {
          ...{ ax: a.x, ay: a.y, bx: b.x, by: b.y, r: THIN, z, mass: 10 },
          material: wreck ? WRECK : FABRIC,
        };
        each(key, fuel, wm * Math.hypot(b.x - a.x, b.y - a.y), age);
      });
  },
});

/** The light `fleet`'s fires give at `t`, s. */
export const shipLights = (fleet: readonly Ship[], t: number): PointLight[] =>
  fireLights(alightOf(fleet), t).map((l) => ({ ...l, level: l.level * HAZE_GAIN }));

/** Whether anything of `fleet` burns. */
export const burning = (fleet: readonly Ship[]) => fleet.some((s) => s.fire >= 0);
