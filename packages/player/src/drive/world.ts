// The drive's world, in metres: a road along x, the car driving +x down its near lane, the city
// behind the road in rows at their true distances, and the weather over it. The eye is at z = 0
// looking along −z, so a distance out from it is −z. Nothing here sees a view; ./paint.ts draws
// it. Everything is korpi's but the numbers: the city is a `town` skyline, the weather spells of
// a forecast, the car a body on wheels.

import { hash, memo } from "@anarkisti/korpi/core";
import {
  type Forcing,
  type Forecast,
  forced,
  type SpellKind,
  spellsOf,
  spellWeather,
} from "@anarkisti/korpi/sky";
import type { RowSpec } from "@anarkisti/korpi/town";

/** How far out from the eye things stand, m, and how high it is. The car's picture is its near
 *  side, standing at `car`, the plane the view is scaled at (`PX_PER_M` there), so it is drawn at
 *  its sprite's size; its middle, where its tyres are about, is half its width farther. */
export const DEPTH = {
  eye: 2.2,
  car: 7,
  carMiddle: 7.9,
  /** The lines across the road: between our two lanes, the centre, between theirs. */
  lines: [8.75, 12.25, 15.75],
  kerb: 19.25,
  rail: 20.5,
} as const;

/** Scene px a metre at the car's lane: a 4.3 m car is its sprite's 72 px. */
export const PX_PER_M = 16;

/** The city, farthest first: towers far off, blocks nearer, signs on the nearer two rows. */
export const TOWN: readonly RowSpec[] = [
  { z: -170, wide: [12, 26], high: [28, 62], lit: 0.22, signs: 0 },
  { z: -115, wide: [10, 20], high: [16, 36], lit: 0.28, signs: 0.1 },
  { z: -56, wide: [8, 15], high: [10, 26], lit: 0.32, signs: 0.3 },
  { z: -42, wide: [7, 13], high: [6, 20], lit: 0.36, signs: 0.45 },
];

/**
 * Real buildings among the generated ones, drawn as themselves: Näsinneula, Haukilahti's water
 * tower and the Olympic stadium's tower, each `tall` m. One stands in each stretch of road
 * `every` m long, somewhere in its middle third, never the same one twice running: at the car's
 * speeds, one every couple of minutes.
 */
export const LANDMARKS = {
  every: 2000,
  towers: [
    { name: "nasinneula", tall: 168 },
    { name: "vesitorni", tall: 66 },
    { name: "stadion", tall: 72 },
  ],
} as const;

/** The landmark of stretch `k` of the road: where along it, m, and which of `LANDMARKS.towers`. */
export const landmarkOf = (seed: number, k: number): { x: number; tower: number } => {
  const n = LANDMARKS.towers.length;
  // From the drive's start, each stretch steps on from the one before, so none follows itself.
  let tower = Math.floor(hash(seed, Math.min(k, 0), 61) * n);
  for (let j = 1; j <= k; j++) tower = (tower + 1 + Math.floor(hash(seed, j, 63) * (n - 1))) % n;
  return { x: (k + 1 / 3 + hash(seed, k, 62) / 3) * LANDMARKS.every, tower };
};

export const MOODS = ["clear", "drizzle", "rain", "storm", "snow"] as const;
export type Mood = (typeof MOODS)[number];

/** A mood eases in over this long, s, its cloud ahead of it over this long. */
const EASE = 6;
const LEAD = 10;

/** Each mood as a spell: rain or snow, mm/h (of water), at its height; a storm passing; and how
 *  often it comes, by weight. A drizzle you can see the moon through, a rain, a downpour with the
 *  storm in it, snow. */
export const MOOD: Record<Mood, SpellKind> = {
  clear: { weight: 3, ease: EASE, lead: LEAD },
  drizzle: { weight: 1.5, rain: 1.2, ease: EASE, lead: LEAD },
  rain: { weight: 1.5, rain: 6, ease: EASE, lead: LEAD },
  storm: { weight: 1, rain: 14, storm: true, ease: EASE, lead: LEAD },
  snow: { weight: 1, snow: 1.5, ease: EASE, lead: LEAD },
};

/** A mood holds this long, s: from, to. */
export const HOLD: readonly [number, number] = [45, 90];

/**
 * How long an hour lasts here, s. A spell of a minute or so has to leave the road wet and
 * puddled, or lay snow on it, which real hours of rain at these rates would take: the weather's
 * amounts run sixty times faster than its look.
 */
export const HOUR = 60;

/** Snow lying on the road melts this fast once none falls, mm of its water an hour: twice open
 *  ground's, a road being warm, salted and driven on. */
const MELT = 4;

/** The weather from `seed`: moods one after another, each held a while. */
const baseOf = memo(
  (seed: number): Forecast =>
    spellWeather(spellsOf({ seed, hold: HOLD, kinds: MOODS.map((m) => MOOD[m]) }), {
      seed,
      hour: HOUR,
      melt: MELT,
    }),
  2,
);

/** The weather from `seed` with the moods put in by hand (`n`), the first first. */
export const weatherOf = (seed: number, inputs: readonly Forcing[]): Forecast =>
  inputs.length ? forced(baseOf(seed), inputs, { melt: MELT }) : baseOf(seed);

/** `mood` put in at `t`, s, held a while. */
export const forcing = (mood: Mood, t: number): Forcing => {
  const { weight: _, ...spell } = MOOD[mood];
  return { t, spell: { ...spell, to: t + HOLD[1] } };
};

/** `mood` for good, come in fully by t = 0: its cloud built, its storm overhead. */
export const pinned = (mood: Mood): Forcing => {
  const { weight: _, ...spell } = MOOD[mood];
  return { t: -3 * LEAD, spell: { ...spell, to: Number.POSITIVE_INFINITY } };
};
