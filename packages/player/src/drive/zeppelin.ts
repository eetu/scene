// The airship: now and then one crosses beyond the city, and now and then one burns and comes
// apart over it. A ship is the `zeppelin` sprite flown nose first along −x out past the far town
// row, so the towers stand across it and across everything that falls from it. Its parts are the
// pieces it comes apart into: the fire runs from the tail to the nose, and each piece the fire has
// passed lets go, a burning frame falling mostly as drag, an engine not; what comes down burns on
// where it lands, behind the towers. Stepped, as the car is: a fire someone sets is no schedule.
//
// Positions are world metres, y up; a piece's box is in the sprite's own pixels as it is drawn,
// nose left. Nothing here sees a view.

import type { SpriteFile } from "@anarkisti/korpi/sprites";

import { DEPTH, PX_PER_M } from "./world";

export const ZEPPELIN = "zeppelin";
/** Its variants: the art under a night sky, and its girders cooled once the fire has passed. */
export const NIGHT = "night";
export const CHARRED = "charred";

/** How far out it flies, m: past the far town row at 170. */
export const SHIP_Z = -260;
/** Scene px a metre out there (the view's scale is `PX_PER_M` at the car's lane): an 80 px
 *  sprite is a ship of 186 m. */
export const SHIP_K = (PX_PER_M * DEPTH.car) / -SHIP_Z;

/** The heights it flies at, m, the bottom of its gondola: low enough that a fire tens of metres
 *  tall stands within the picture; the lower low enough for the tallest far towers to cut across
 *  its gondola. */
const LANES = [118, 92] as const;
/** How many can be in the sky at once, however many are asked for. */
export const MAX_SHIPS = 4;

/** Parts that are fabric over a frame: their frame 1 is what the fire leaves. */
const BURNS = new Set(["fin_top", "fin_bottom", "tail", "hull_mid", "hull_front", "nose"]);
const HEAVY = new Set(["engine_rear", "engine_front", "gondola"]);
const FINS = new Set(["fin_top", "fin_bottom"]);

/** Seconds for the fire to run from the tail to the nose; seconds a girder glows after it. */
export const RUN = 3.2;
export const HOT = 1.6;
/** Falling, m/s²: gravity, and the fastest each kind of piece falls (an engine, a burning frame,
 *  a fin), m/s. */
const G = 9.81;
const TERMINAL = { heavy: 45, frame: 22, fin: 12 };
/** Burning, a ship loses way and lift this fast (m/s², m/s² sinking, to `SINK` m/s), its stern
 *  going down to `PITCH` rad, as the stern's gas goes first. */
const SLOWS = 3.5;
const SINKS = 5.8;
const SINK = 14;
const PITCH = 0.1;
const PITCHES = 0.035;
/** A piece burns on falling for so long, s; what lands burns on the ground for so long, s. */
const FALLING_S = 5;
const LANDED_S = 22;

export type Piece = {
  name: string;
  /** Its box in the ship's grid as drawn, nose left, px. */
  x: number;
  y: number;
  w: number;
  h: number;
  burns: boolean;
  heavy: boolean;
  fin: boolean;
  /** Seconds after the fire has passed all of it before it lets go. */
  delay: number;
  /** Once loose: its middle, m; how fast it moves, m/s; turned as seen (counter-clockwise),
   *  rad, and how fast; how much of it still burns, 0..1; seconds loose. */
  loose: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    turn: number;
    spin: number;
    heat: number;
    t: number;
  } | null;
  /** Come down behind the city. */
  down: boolean;
};

/** A piece of wreck burning where it came down: across, m; how much still burns, 0..1. */
export type Blaze = { x: number; heat: number };

export type Ship = {
  /** Its own, among every ship sent over. */
  id: number;
  /** The sprite's grid, px. */
  w: number;
  h: number;
  /** The bottom middle of its grid while it holds together, m; its way along −x and its
   *  sinking, m/s; its stern down, rad. */
  x: number;
  y: number;
  speed: number;
  sink: number;
  pitch: number;
  lane: number;
  t: number;
  /** Seconds since it caught fire; negative while it has not. */
  fire: number;
  /** The blast's light, 0..1. */
  flash: number;
  /** It catches fire once its middle is this far across the picture, 0..1; never if null. */
  doomAt: number | null;
  pieces: Piece[];
  blazes: Blaze[];
  rnd: () => number;
};

/** The world x the picture's edges are at out where the ships fly. */
export type Edges = { left: number; right: number };

/** The grid's pixel (`gx`, `gy`, as drawn) the nose pivots about, its stern going down. */
export const NOSE = { x: 6, y: 11 };

/** Where pixel (`gx`, `gy`) of an unbroken ship's grid is, m: turned with its pitch. */
export const shipPoint = (s: Ship, gx: number, gy: number) => {
  const [dx, dy] = [gx - NOSE.x, NOSE.y - gy];
  const [c, sn] = [Math.cos(-s.pitch), Math.sin(-s.pitch)];
  const [px, py] = [NOSE.x + dx * c - dy * sn, NOSE.y - (dx * sn + dy * c)];
  return { x: s.x + (px - s.w / 2) / SHIP_K, y: s.y + (s.h - py) / SHIP_K };
};

let sent = 0;

const launch = (sprite: SpriteFile, x: number, lane: number, rnd: () => number): Ship => {
  const { w, h } = sprite;
  const pieces: Piece[] = [];
  for (const p of sprite.parts ?? []) {
    if (!("w" in p)) continue;
    pieces.push({
      name: p.name,
      x: w - p.x - p.w,
      y: p.y,
      w: p.w,
      h: p.h,
      burns: BURNS.has(p.name),
      heavy: HEAVY.has(p.name),
      fin: FINS.has(p.name),
      // The fins hang on to the burning stern a moment longer, so they come away with it
      // rather than ahead of it.
      delay: FINS.has(p.name) ? 0.6 + rnd() * 0.6 : rnd() * 0.5,
      loose: null,
      down: false,
    });
  }
  return {
    ...{ w, h, x, y: LANES[lane] + rnd() * 7, speed: 12 + rnd() * 6, sink: 0, pitch: 0, lane },
    ...{ id: sent++, t: 0, fire: -1, flash: 0, doomAt: null, pieces, blazes: [], rnd },
  };
};

/**
 * Send another one over from beyond the right edge, unless the sky holds `MAX_SHIPS`. It takes
 * a lane with none crossing, else the one whose last ship is furthest on; behind a ship still
 * coming in it falls in astern, at its pace, so a fleet holds station.
 */
export const addShip = (
  fleet: Ship[],
  sprite: SpriteFile,
  edges: Edges,
  rnd: () => number,
  doomAt: number | null,
): Ship | null => {
  if (fleet.length >= MAX_SHIPS) return null;
  const long = sprite.w / SHIP_K;
  const back = LANES.map((_, lane) => {
    let last: Ship | null = null;
    for (const o of fleet) if (o.fire < 0 && o.lane === lane && (!last || o.x > last.x)) last = o;
    return last;
  });
  let lane = back.indexOf(null);
  if (lane < 0) {
    lane = 0;
    for (let i = 1; i < back.length; i++) if ((back[i]?.x ?? 0) < (back[lane]?.x ?? 0)) lane = i;
  }
  const ship = launch(sprite, edges.right + long / 2 + 4, lane, rnd);
  const ahead = back[lane];
  if (ahead && ship.x < ahead.x + long * 1.12) {
    ship.x = ahead.x + long * 1.12;
    ship.speed = Math.min(ship.speed, ahead.speed);
  }
  ship.doomAt = doomAt;
  fleet.push(ship);
  return ship;
};

/** Whether grid pixel (`gx`, `gy`, as drawn) is on the ship, with a couple of pixels of grace
 *  (a fin is a fingertip wide); never once it burns. */
export const hitShip = (s: Ship, gx: number, gy: number): boolean =>
  s.fire < 0 &&
  s.pieces.some(
    (p) => !p.loose && gx >= p.x - 2 && gx < p.x + p.w + 2 && gy >= p.y - 2 && gy < p.y + p.h + 2,
  );

/** Set it alight, at the top of its stern. */
export const ignite = (s: Ship) => {
  if (s.fire >= 0) return;
  s.fire = 0;
  s.flash = 1;
};

/** The grid column the fire has reached, px: the tail is on the right. */
export const frontAt = (s: Ship) => s.w - 2 - (s.w - 4) * Math.min(1, s.fire / RUN);
/** When the fire reaches grid column `x`, s after it caught. */
export const frontTime = (s: Ship, x: number) => ((s.w - 2 - x) / (s.w - 4)) * RUN;

/** The piece of fabric at grid column `x` still on the ship, if any. */
export const hullAt = (s: Ship, x: number): Piece | null =>
  s.pieces.find((p) => p.burns && !p.fin && !p.loose && x >= p.x && x < p.x + p.w) ?? null;

const release = (s: Ship, p: Piece) => {
  const mid = p.x + p.w / 2;
  const at = shipPoint(s, mid, p.y + p.h / 2);
  // The stern goes down tail first and the nose nose first; the middle just falls, a fin
  // tumbles, and the heavy pieces drop level.
  const spin = p.heavy
    ? 0
    : p.fin
      ? (s.rnd() < 0.5 ? -1 : 1) * (1 + s.rnd())
      : mid > s.w * 0.7
        ? -0.1 - s.rnd() * 0.1
        : mid < s.w * 0.25
          ? 0.08 + s.rnd() * 0.08
          : (s.rnd() - 0.5) * 0.16;
  p.loose = {
    ...at,
    vx: -s.speed + (s.rnd() - 0.5) * 18,
    vy: -s.sink - (s.rnd() - 0.6) * 14,
    turn: -s.pitch,
    spin,
    heat: p.burns ? 1 : 0.5,
    t: 0,
  };
};

/** On by `dt` s. Returns false once there is nothing left of it to draw. */
export const stepShip = (s: Ship, dt: number, edges: Edges): boolean => {
  s.t += dt;
  s.flash *= Math.exp(-dt / 0.3);
  s.x -= s.speed * dt;
  const across = (s.x - edges.left) / (edges.right - edges.left);
  if (s.fire < 0 && s.doomAt !== null && across < s.doomAt) ignite(s);

  if (s.fire >= 0) {
    s.fire += dt;
    s.speed = Math.max(0, s.speed - SLOWS * dt);
    s.sink = Math.min(SINK, s.sink + SINKS * dt);
    s.y -= s.sink * dt;
    s.pitch = Math.min(PITCH, s.pitch + PITCHES * dt);
    for (const p of s.pieces) if (!p.loose && s.fire > frontTime(s, p.x) + p.delay) release(s, p);
  }

  for (const p of s.pieces) {
    const l = p.loose;
    if (!l || p.down) continue;
    l.t += dt;
    const most = p.heavy ? TERMINAL.heavy : p.fin ? TERMINAL.fin : TERMINAL.frame;
    l.vy = Math.max(-most, l.vy - G * dt);
    l.vx *= Math.exp(-dt / 1.8);
    if (p.fin) l.vx += Math.sin(l.t * 3 + p.x) * 20 * dt; // a fin flutters
    l.x += l.vx * dt;
    l.y += l.vy * dt;
    l.turn += l.spin * dt;
    if (!p.fin) l.turn = Math.max(-0.6, Math.min(0.6, l.turn));
    l.heat = Math.max(0, l.heat - dt / FALLING_S);
    // Down behind the city: it burns on where it came down.
    if (l.y - p.h / 2 / SHIP_K <= 0) {
      p.down = true;
      const size = Math.min(1, (p.w * p.h) / 220) * (p.burns ? 1 : 0.6);
      s.blazes.push({ x: l.x, heat: size });
    }
  }
  for (const b of s.blazes) b.heat = Math.max(0, b.heat - dt / LANDED_S);

  if (s.fire < 0) return s.x + s.w / SHIP_K / 2 > edges.left - 4;
  return s.pieces.some((p) => !p.down) || s.blazes.some((b) => b.heat > 0);
};
