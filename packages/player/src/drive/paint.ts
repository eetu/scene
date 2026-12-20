// The drive's painters: the world in ./world.ts through a view in perspective from the car's
// side of the road. What stands at a distance is drawn at the place and depth the view gives it,
// so parallax and what covers what come from where things are. Colours are as the night shows
// them: the night's own light (`NIGHT`) is taken back out where korpi's light puts it in.

import { hash, memo, mix, rgb, type V3, weakMemo } from "@anarkisti/korpi/core";
import {
  type Ambient,
  between,
  type Light,
  type PointLight,
  rgb3,
  toward,
} from "@anarkisti/korpi/light";
import { lit, type Pen, type Raster } from "@anarkisti/korpi/paint";
import { box, floor } from "@anarkisti/korpi/shapes";
import type { Day, SkyKey } from "@anarkisti/korpi/sky";
import { paintSky, type SkyOptions } from "@anarkisti/korpi/sky/paint";
import { SMOKE_LOOK, type SmokeLook } from "@anarkisti/korpi/smoke/paint";
import type { SpriteFile, SpritePose, Sprites } from "@anarkisti/korpi/sprites";
import { skylineOf } from "@anarkisti/korpi/town";
import {
  type SkylineLook,
  type SkylineOptions,
  skylinePainterOf,
} from "@anarkisti/korpi/town/paint";
import { FLAT, floorDepths, type PerspectiveView, scaleAt } from "@anarkisti/korpi/view";

import { DEPTH, LANDMARKS, landmarkOf, PX_PER_M, TOWN } from "./world";

/** The night's own light: the city's violet cast over everything without light of its own; and
 *  under cloud, greyer and darker. */
export const NIGHT: Ambient = toward(rgb("#24166a"), 0.12);
const OVERCAST: Ambient = toward(rgb("#1c1830"), 0.35);

/** The night's light under `cover` of cloud, 0..1. */
export const nightUnder = (cover: number): Ambient => between(NIGHT, OVERCAST, cover);

export const LOOK = {
  /** The sky, night only: deep violet overhead, the city's glow low down. */
  sky: [
    { at: 0, top: rgb("#08041a"), low: rgb("#601058") },
    { at: 1, top: rgb("#08041a"), low: rgb("#601058") },
  ] as readonly SkyKey[],
  asphalt: rgb("#1a1424"),
  wet: rgb("#0e0a16"),
  line: rgb("#6e6488"),
  kerb: rgb("#3a3050"),
  pavement: rgb("#221a30"),
  ground: rgb("#120b1e"),
  rail: rgb("#3a3050"),
  rain: rgb("#b0a8e0"),
  snow: rgb("#e8e4f4"),
  /** What a sign's tubes are mounted on. */
  board: rgb("#140a20"),
  /** The air: the city's violet, as the night shows it. */
  haze: rgb("#2c1c48"),
  /** The street lamps' two colourways. */
  lamps: [rgb("#ff3bd4"), rgb("#39f6ff")],
} as const;

/** Burnt rubber: one flat pale grey silhouette for the neon to tint. */
const TYRE_GREY = rgb("#a69eb6");
export const TYRE_SMOKE: SmokeLook = {
  ...SMOKE_LOOK,
  smoke: { lit: TYRE_GREY, body: TYRE_GREY, shadow: TYRE_GREY, sigma: 200 },
  soot: { lit: TYRE_GREY, body: TYRE_GREY, shadow: TYRE_GREY },
  solid: 0.3,
};

/** A burning airship's smoke: one flat silhouette, quieter behind the flames than bands, dark
 *  as smoke is against a night sky. */
const SHIP_GREY = rgb("#2c2733");
export const SHIP_SMOKE: SmokeLook = {
  ...SMOKE_LOOK,
  smoke: { lit: SHIP_GREY, body: SHIP_GREY, shadow: SHIP_GREY, sigma: 200 },
  soot: { lit: SHIP_GREY, body: SHIP_GREY, shadow: SHIP_GREY },
  solid: 0.3,
};

/** The city as the night shows it: hazier far off, darker near; windows mostly cyan and
 *  magenta, a few the old sodium yellow, which is what keeps the other two reading as neon. */
const SKYLINE: SkylineLook = {
  walls: [rgb("#2e184a"), rgb("#26143e"), rgb("#22103a"), rgb("#1a0c2e")],
  dark: [rgb("#341e52"), rgb("#2c1a48"), rgb("#281642"), rgb("#201238")],
  warm: rgb("#ffd070"),
  cool: rgb("#7de8ff"),
  signs: [rgb("#ff3bd4"), rgb("#39f6ff"), rgb("#ff5fd0"), rgb("#7de8ff")],
  panel: rgb("#120818"),
  night: NIGHT,
};

/** The city from `seed`, and its painter. */
export const townOf = memo((seed: number) => {
  const skyline = skylineOf({ seed, rows: TOWN });
  return { skyline, painter: skylinePainterOf(skyline, SKYLINE) };
}, 2);

/** The sky at night: the moon `phase` (0 new, 0.5 full), high to the right. */
const nightOf = (phase: number): Day => ({
  progress: 0.92,
  sun: null,
  moon: { across: 0.72, up: 0.62, phase },
});

/** The sky down to `horizon` px: its own light, the moon at `phase`, and what `opts` adds
 *  (cloud, a storm's strikes, meteors). */
export const paintNightSky = (
  pen: Pen,
  w: number,
  horizon: number,
  phase: number,
  t: number,
  opts: SkyOptions,
) =>
  paintSky(lit(pen), { x: 0, y: 0, w, h: horizon + 1 }, nightOf(phase), {
    ...opts,
    keys: LOOK.sky,
    seed: 7,
    t,
    body: 21,
  });

/** The x range, m, `view` sees at `d` m out, and `margin` m either side. */
const seenAt = (view: PerspectiveView, d: number, margin = 0): [number, number] => {
  const s = scaleAt(view, d);
  return [view.eye.x - view.cx / s - margin, view.eye.x + (view.w - view.cx) / s + margin];
};

/**
 * The ground: the road from below the frame out to its far kerb, a kerb's height of pavement
 * to the rail, open ground under the city to the horizon. `film` (0 dry … 1 running with water)
 * darkens the road toward wet.
 */
export const paintRoad = (pen: Pen, view: PerspectiveView, film: number) => {
  const [x0, x1] = [view.eye.x - 400, view.eye.x + 400];
  floor(pen, view, { x0, x1, z0: -DEPTH.kerb, z1: -1 }, mix(LOOK.asphalt, LOOK.wet, film));
  box(
    pen,
    view,
    { x0, x1, y0: 0, y1: 0.15, z0: -DEPTH.rail, z1: -DEPTH.kerb },
    { front: LOOK.kerb, top: LOOK.pavement },
  );
  const [g0, g1] = seenAt(view, 4000);
  floor(pen, view, { x0: g0, x1: g1, z0: -4000, z1: -DEPTH.rail }, LOOK.ground);
  paintLines(pen, view);
  paintRail(pen, view);
};

/**
 * The lines across the road, each one row at the depth it lies at, laid on it: the centre line
 * whole, the others dashed 3 m in 9. A row each, not a quad 15 cm wide: past the near lane a
 * row of road is more than 15 cm deep, and a quad that thin would miss every pixel's middle.
 */
const paintLines = (pen: Pen, view: PerspectiveView) => {
  const { depths } = floorDepths(view, FLAT.marks);
  DEPTH.lines.forEach((out, n) => {
    const y = Math.floor(view.project({ x: 0, y: 0, z: -out }).sy);
    const d = depths[y];
    if (!Number.isFinite(d)) return;
    if (n === 1) {
      pen.span(LOOK.line, 0, view.w, y, d);
      return;
    }
    const [x0, x1] = seenAt(view, out, 9);
    for (let k = Math.floor(x0 / 9); k * 9 < x1; k++) {
      const a = Math.round(view.project({ x: k * 9, y: 0, z: -out }).sx);
      const b = Math.round(view.project({ x: k * 9 + 3, y: 0, z: -out }).sx);
      if (b > a) pen.span(LOOK.line, a, b, y, d);
    }
  });
};

/** The guard rail along the back of the pavement: a beam on posts every 2.5 m, a pixel wide
 *  at any distance. */
const paintRail = (pen: Pen, view: PerspectiveView) => {
  const z = -DEPTH.rail;
  const top = Math.round(view.project({ x: 0, y: 0.85, z }).sy);
  const foot = Math.round(view.project({ x: 0, y: 0.15, z }).sy);
  pen.span(LOOK.rail, 0, view.w, top, DEPTH.rail);
  const [x0, x1] = seenAt(view, DEPTH.rail, 2.5);
  for (let k = Math.floor(x0 / 2.5); k * 2.5 < x1; k++) {
    const x = Math.round(view.project({ x: k * 2.5, y: 0, z }).sx);
    pen.fill(LOOK.rail, x, top, 1, foot - top, DEPTH.rail);
  }
};

/** Street lamps along the far kerb: one every so many m, alternate colourways; each a sprite
 *  whose head is lit (`N`), and a light under it. */
const LAMPS = { every: 24, z: -(DEPTH.kerb + 0.4), head: 3 };

const lampsSeen = (view: PerspectiveView) => {
  const [x0, x1] = seenAt(view, -LAMPS.z, 12);
  const out: { k: number; x: number }[] = [];
  for (let k = Math.floor(x0 / LAMPS.every); k * LAMPS.every < x1; k++) {
    out.push({ k, x: k * LAMPS.every + 6 });
  }
  return out;
};

export const paintLamps = (
  scene: Raster,
  view: PerspectiveView,
  sprites: Sprites,
  lamp: SpriteFile,
) => {
  for (const { k, x } of lampsSeen(view)) {
    sprites.draw(
      scene,
      view,
      lamp,
      { x, y: 0, z: LAMPS.z },
      { variant: k & 1 ? "cyan" : undefined, lit: { keys: { N: 255 } } },
    );
  }
};

/** A landmark's aircraft light is on this long, s, of each turn of this long. */
const BEACON = { on: 0.45, every: 1.6 };

/**
 * The landmarks in sight, each stood as far out as its drawing is its true height, so the city's
 * nearer rows cover its foot as they would the building's: its windows lit, and its aircraft
 * light blinking (the drawing's second frame is the light out).
 */
export const paintLandmarks = (
  scene: Raster,
  view: PerspectiveView,
  sprites: Sprites,
  art: Readonly<Record<string, SpriteFile>>,
  seed: number,
  t: number,
) => {
  const outOf = (s: SpriteFile, tall: number) => (PX_PER_M * DEPTH.car * s.h) / tall;
  const deepest = Math.max(...LANDMARKS.towers.map((w) => outOf(art[w.name], w.tall)));
  const [x0, x1] = seenAt(view, deepest, LANDMARKS.every / 3);
  const frame = t % BEACON.every < BEACON.on ? 0 : 1;
  for (let k = Math.floor(x0 / LANDMARKS.every); k * LANDMARKS.every < x1; k++) {
    const { x, tower } = landmarkOf(seed, k);
    const { name, tall } = LANDMARKS.towers[tower];
    const s = art[name];
    const out = outOf(s, tall);
    const [a, b] = seenAt(view, out, s.w / 2 / scaleAt(view, out));
    if (x < a || x > b) continue;
    sprites.draw(
      scene,
      view,
      s,
      { x, y: 0, z: -out },
      { frame, lit: { keys: { R: 255, W: 200 } } },
    );
  }
};

/** The street lamps' light: each shines down in a cone, seen in the air under it. */
export const lampLights = (view: PerspectiveView): PointLight[] =>
  lampsSeen(view).map(({ k, x }) => ({
    p: { x: x + 0.4, y: LAMPS.head, z: LAMPS.z },
    colour: rgb3(LOOK.lamps[k & 1]),
    level: 1.4,
    radius: 9,
    aim: { x: 0, y: -1, z: 0 },
    cone: 0.7,
    soft: 0.5,
    air: { visibility: 60 },
  }));

/**
 * The city's signs are its own art, hung in the skyline's panels: a blade takes a kana column,
 * a board one of the wide or box signs; a big face one of the bigger that fit it, and a face too
 * small for any goes bare. Biggest first.
 */
const BLADES = ["signKanaTall", "signKanaHotel", "signKanaHang", "signKanaShort", "signBar"];
const BOARDS = ["signHeart", "signKanaWide", "signKanaMilk", "signBlock", "signArrow", "signBar"];
/** Of the signs hung, this share is out; a lit one shorts out once in so many s, for a second
 *  of stutter and a second dark; it lights what is this near, m. */
const SIGN = { dead: 0.45, short: 260, reach: 5 };

/** Each sign sprite with its tubes out: the dim tube colour where the lit one is. */
const darkOf = weakMemo((s: SpriteFile): SpriteFile => ({
  ...s,
  variants: {
    ...s.variants,
    dead: { N: s.palette.n },
    "cyan dead": { N: s.variants?.cyan?.n ?? s.palette.n },
  },
}));

/** Hangs the city's signs from `art` for a frame at `t`, the lit ones' light into `lights`. */
export const signHanger =
  (
    sprites: Sprites,
    art: Readonly<Record<string, SpriteFile>>,
    seed: number,
    lights: PointLight[],
  ): NonNullable<SkylineOptions["sign"]> =>
  (pen, b, at, t) => {
    const sign = b.sign;
    if (!sign) return;
    const u = (k: number) => hash(seed, b.row, b.id, k);
    const room = at.face.x1 - at.face.x0 - 2;
    const fits = (at.h > 2 * at.w ? BLADES : BOARDS).filter(
      (n) => art[n].w <= room && art[n].h <= at.face.foot - at.y - 2,
    );
    if (!fits.length) return;
    const from = room >= 26 && fits.length > 2 ? fits.slice(0, Math.ceil(fits.length / 2)) : fits;
    const s = darkOf(art[from[Math.floor(u(40) * from.length)]]);
    const x = Math.max(
      at.face.x0 + 1,
      Math.min(at.face.x1 - 1 - s.w, Math.round(at.x + (at.w - s.w) / 2)),
    );
    const y = Math.max(at.face.top + 1, at.y);
    // Its tubes on a board, a hair in front of the wall: what is behind it never shows through.
    pen.fill(LOOK.board, x, y, s.w, s.h, at.d);
    const d = at.d - 0.01;
    const cyan = (sign.colour & 1) === 1;
    const dark = { d, variant: cyan ? "cyan dead" : "dead" };
    if (u(41) < SIGN.dead) return sprites.paint(pen, s, x, y, dark);
    // A tired one blinks at its own rate; any lit one shorts out now and then: a stutter, off
    // more than on, then a second out cold, then back at once, as a tube strikes.
    const fu = (t + u(42) * SIGN.short) % SIGN.short;
    const shorting = fu < 2.2;
    const blink = sign.tired ? Math.sin(t * (0.6 + 3.4 * u(43)) + u(44) * 2 * Math.PI) : 1;
    if ((shorting && (fu > 1.3 || Math.sin(fu * 47) < 0.1)) || blink < -0.8)
      return sprites.paint(pen, s, x, y, dark);
    sprites.paint(pen, s, x, y, {
      d,
      variant: cyan ? "cyan" : undefined,
      frame: shorting || blink < -0.55 ? Math.min(1, s.frames.length - 1) : 0,
      lit: { keys: { N: shorting ? 150 : 255 } },
    });
    lights.push({
      p: {
        x: b.x + (x - at.face.x0 + s.w / 2) / at.s,
        y: b.h - (y - at.face.top + s.h / 2) / at.s,
        z: TOWN[b.row].z + 1,
      },
      colour: rgb3(LOOK.lamps[cyan ? 1 : 0]),
      level: shorting ? 0.3 : 0.7,
      radius: SIGN.reach,
    });
  };

/** The car's picture is its near side, this much nearer than its middle, m: what is within its
 *  width (its tyres' smoke) is behind it. */
const CAR_SIDE = 0.9;

/** The car, its middle standing at `at`: its lamps and trim lit. */
export const paintCar = (
  scene: Raster,
  view: PerspectiveView,
  sprites: Sprites,
  car: SpriteFile,
  at: V3,
  parts: SpritePose["parts"],
) =>
  sprites.draw(scene, view, car, at, {
    parts,
    dd: -CAR_SIDE,
    lit: { keys: { L: 255, T: 255, H: 170, M: 170 } },
  });

/** The car's lights with its nose at `nose` and its tail at `tail`, its headlights raised `up`
 *  (0 flush to 1 up): a spot down the road ahead, its beam seen in the air, and the tail
 *  lights' glow behind. */
export const carLights = (nose: V3, tail: V3, up: number): PointLight[] => {
  const out: PointLight[] = [{ p: tail, colour: [1, 0.15, 0.25], level: 0.6, radius: 2.5 }];
  if (up > 0) {
    out.push({
      p: nose,
      colour: [1, 0.94, 0.78],
      level: 2.2 * up,
      radius: 26,
      aim: { x: 0.985, y: -0.17, z: 0 },
      cone: 0.32,
      soft: 0.5,
      air: { visibility: 80 },
    });
  }
  return out;
};

/** The world's light at `t`: the night's, greyed by the cloud and flashed by lightning, the
 *  air's haze, and what is lit. */
export const lightOf = (
  open: (t: number) => Ambient,
  haze: Light["haze"],
  points: readonly PointLight[],
): Light => ({ open, haze, points: () => points });
