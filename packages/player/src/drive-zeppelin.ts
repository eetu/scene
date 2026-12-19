// The airship: a rare fly-by over the city, and once in a while a fire that takes
// it apart.
//
// It flies behind the far city, so the towers cut across whatever falls and stand
// black against the fire. Everything here is in that layer's coordinates: `u` is a buffer x plus the layer's scroll, which is what keeps a
// wreck burning on its own patch of ground while the city slides past.
//
// The art is the `zeppelin` sprite, drawn nose right and flown nose left — the
// shot travels right, so a thing on its own course comes in from the right and the
// parallax helps it across. Its hull and fins have a second frame, the girders the
// fabric was stretched over, and the fire is the switch from one frame to the
// other, column by column. Flame, smoke and light are drawn here: they have state,
// not a shape.
import type { Atlas, Rect } from "./drive-sprites";

export const ZEPPELIN = "zeppelin";

/** Parts that are fabric over a frame: their frame 1 is what the fire leaves. */
export const ZEP_BURNS: readonly string[] = [
  "fin_top",
  "fin_bottom",
  "tail",
  "hull_mid",
  "hull_front",
  "nose",
];
/** The art is drawn in daylight; this is it under a night sky. */
export const ZEP_NIGHT = "night";
/** The look a burnt frame cools to once its girders stop glowing. */
export const ZEP_CHARRED = "charred";

const HEAVY = new Set(["engine_rear", "engine_front", "gondola"]);
const FINS = new Set(["fin_top", "fin_bottom"]);

/** Seconds for the fire to run from the tail to the nose. */
const RUN = 3.2;
/** Seconds a girder glows after the fire has passed it. */
const HOT = 1.6;
/** Gravity, px/s². The terminal speeds below matter more: a burning frame is mostly drag. */
const G = 18;
/** Where along the ship the pitch pivots: the nose, which holds its lift longest. */
const NOSE = 6;
const MAX_MOTES = 600;

type Part = {
  key: string;
  name: string;
  /** Its box in the ship, mirrored so the nose is on the left. */
  sx: number;
  sy: number;
  w: number;
  h: number;
  frames: number;
  burns: boolean;
  loose: boolean;
  landed: boolean;
  /** Once loose: its own top-left, velocity and tilt (a column shear, px per px). */
  u: number;
  y: number;
  vu: number;
  vy: number;
  tilt: number;
  tiltRate: number;
  /** 0..1, how much of it is still alight. */
  heat: number;
  /** Seconds after the fire passes it before it lets go. */
  delay: number;
  t: number;
};

/** Flame (0), smoke (1) or an ember (2). */
type Mote = {
  u: number;
  y: number;
  vu: number;
  vy: number;
  t: number;
  life: number;
  kind: 0 | 1 | 2;
  r: number;
};

/** A piece of wreck burning where it came down. */
type Blaze = { u: number; heat: number };

export type Zeppelin = {
  w: number;
  /** The ship's top-left, in layer coordinates, while it holds together. */
  u: number;
  y: number;
  speed: number;
  vy: number;
  /** Stern-down shear of what is still attached, px per px from the nose. */
  pitch: number;
  t: number;
  /** Seconds since it caught fire; negative while it has not. */
  fire: number;
  flash: number;
  /** Whether it is going to burn, and the buffer x its middle has to pass first. */
  doomed: boolean;
  igniteAt: number;
  parts: Part[];
  motes: Mote[];
  blazes: Blaze[];
  rnd: () => number;
};

/**
 * What the layer looks like this frame. `off` is the layer's scroll (a screen x is
 * `u - off`), `ground` the y a falling part is gone behind the city at, `horizon`
 * the y a fire on the ground burns at. `motion` is the reduced-motion factor, and
 * `haze` the sky's cloud cover, which the ship sits behind like the far city does.
 */
export type ZepView = {
  off: number;
  bw: number;
  ground: number;
  horizon: number;
  motion: number;
  haze: number;
};

/** The part of an atlas the ship needs: sizes and placements. */
export type ZepSheet = Pick<Atlas, "parts"> & { rect(key: string): Pick<Rect, "w" | "h"> | null };

/** Enter at the right edge, at a height above most of the near city. */
export function launch(
  sheet: ZepSheet,
  view: ZepView,
  rnd: () => number,
  doomed: boolean,
): Zeppelin {
  const w = sheet.rect(ZEPPELIN)?.w ?? 0;
  const parts: Part[] = sheet.parts(ZEPPELIN).map((p) => {
    const r = sheet.rect(p.key);
    const pw = r?.w ?? 0;
    return {
      key: p.key,
      name: p.name,
      sx: w - p.x - pw,
      sy: p.y,
      w: pw,
      h: r?.h ?? 0,
      frames: p.frames,
      burns: ZEP_BURNS.includes(p.name),
      loose: false,
      landed: false,
      u: 0,
      y: 0,
      vu: 0,
      vy: 0,
      tilt: 0,
      tiltRate: 0,
      heat: 0,
      // The fins hang on to the burning stern a moment longer, so they come away
      // with it rather than ahead of it.
      delay: FINS.has(p.name) ? 0.6 + rnd() * 0.6 : rnd() * 0.5,
      t: 0,
    };
  });
  return {
    w,
    u: view.bw + 2 + view.off,
    y: LANES[0] + rnd() * 3,
    speed: 4 + rnd() * 3,
    vy: 0,
    pitch: 0,
    t: 0,
    fire: -1,
    flash: 0,
    doomed,
    // On the right half: the layer carries the wreck left as it falls, so it comes
    // down in the middle of the frame rather than off its edge.
    igniteAt: view.bw * (0.55 + rnd() * 0.2),
    parts,
    motes: [],
    blazes: [],
    rnd,
  };
}

/** How many can be in the sky at once, however many are asked for. */
export const MAX_ZEPPELINS = 4;

/**
 * The heights a fleet flies at: a hull apart, so two can cross together. The lower
 * one is low enough for the tallest towers to cut across a gondola, which is the
 * point — it is behind them.
 */
const LANES = [3, 28];

/**
 * Send another one over, unless the sky already holds `MAX_ZEPPELINS`. It takes
 * whichever lane has the most room at the entry; behind a ship still coming in on
 * that lane it falls in astern, at its pace, so a fleet holds station rather than
 * flying through itself.
 */
export function addZeppelin(
  fleet: Zeppelin[],
  sheet: ZepSheet,
  view: ZepView,
  rnd: () => number,
  doomed: boolean,
): Zeppelin | null {
  if (fleet.length >= MAX_ZEPPELINS) return null;
  const z = launch(sheet, view, rnd, doomed);
  // Each lane's back marker: the rearmost ship still crossing in it.
  const back = LANES.map((y) => {
    let last: Zeppelin | null = null;
    for (const o of fleet) {
      if (o.fire < 0 && Math.abs(o.y - y) < 12 && (!last || o.u > last.u)) last = o;
    }
    return last;
  });
  // An empty lane if there is one; else the one whose last ship is furthest in.
  let lane = back.indexOf(null);
  if (lane < 0) {
    lane = 0;
    for (let i = 1; i < back.length; i++) if (back[i]!.u < back[lane]!.u) lane = i;
  }
  z.y = LANES[lane] + rnd() * 3;
  const ahead = back[lane];
  if (ahead && z.u < ahead.u + ahead.w + 10) {
    z.u = ahead.u + ahead.w + 10;
    z.speed = Math.min(z.speed, ahead.speed);
  }
  fleet.push(z);
  return z;
}

/** Whether buffer point (x, y) is on the ship, while there is still a ship to hit. */
export function hitZeppelin(z: Zeppelin, x: number, y: number, view: ZepView): boolean {
  if (z.fire >= 0) return false;
  const u = x + view.off;
  // A couple of pixels of grace: at this resolution a fin is a fingertip wide.
  return z.parts.some(
    (p) =>
      u >= z.u + p.sx - 2 &&
      u < z.u + p.sx + p.w + 2 &&
      y >= z.y + p.sy - 2 &&
      y < z.y + p.sy + p.h + 2,
  );
}

/** Set it alight: a burst at the top of the stern, which is where the fire starts. */
export function ignite(z: Zeppelin): void {
  if (z.fire >= 0) return;
  z.fire = 0;
  z.flash = 1;
  const u = z.u + z.w - 14;
  const y = z.y + 5;
  for (let i = 0; i < 70; i++) {
    const a = z.rnd() * Math.PI * 2;
    const s = 8 + z.rnd() * 26;
    mote(z, {
      u,
      y,
      vu: Math.cos(a) * s,
      vy: Math.sin(a) * s * 0.7 - 6,
      life: 0.3 + z.rnd() * 0.6,
      kind: 0,
      r: z.rnd() < 0.3 ? 2 : 1,
    });
  }
  for (let i = 0; i < 12; i++) smoke(z, u + (z.rnd() - 0.5) * 10, y, 3);
}

/** The ship-local x the fire has reached: the tail is on the right. */
function frontAt(z: Zeppelin): number {
  return z.w - 2 - (z.w - 4) * Math.min(1, z.fire / RUN);
}

/** When the fire reaches ship-local column `x`, in seconds after ignition. */
function frontTime(z: Zeppelin, x: number): number {
  return ((z.w - 2 - x) / (z.w - 4)) * RUN;
}

/** The stern-down offset of an attached column at ship-local `x`. */
const pitchAt = (z: Zeppelin, x: number) => Math.round(z.pitch * (x - NOSE));

function mote(z: Zeppelin, m: Omit<Mote, "t">) {
  if (z.motes.length >= MAX_MOTES) return;
  z.motes.push({ ...m, t: 0 });
}

function smoke(z: Zeppelin, u: number, y: number, rise: number) {
  mote(z, {
    u,
    y,
    vu: (z.rnd() - 0.5) * 4,
    vy: -rise - z.rnd() * 3,
    life: 2.5 + z.rnd() * 3,
    kind: 1,
    r: 2 + z.rnd() * 1.5,
  });
}

function flame(z: Zeppelin, u: number, y: number, vu: number, big = 0.2) {
  mote(z, {
    u,
    y,
    vu: vu + (z.rnd() - 0.5) * 6,
    vy: -4 - z.rnd() * 10,
    life: 0.25 + z.rnd() * 0.45,
    kind: 0,
    r: z.rnd() < big ? 2 : 1,
  });
}

function ember(z: Zeppelin, u: number, y: number, vu: number, vy: number) {
  mote(z, { u, y, vu, vy, life: 1.2 + z.rnd() * 1.8, kind: 2, r: 1 });
}

/** How many of something to make this frame at `rate` a second, without a clock per source. */
const count = (z: Zeppelin, rate: number, dt: number) => Math.floor(rate * dt + z.rnd());

function release(z: Zeppelin, p: Part, motion: number) {
  p.loose = true;
  p.u = z.u + p.sx;
  p.y = z.y + p.sy + pitchAt(z, p.sx + p.w / 2);
  p.tilt = z.pitch;
  p.vu = -z.speed * motion + (z.rnd() - 0.5) * 8;
  p.vy = z.vy + (z.rnd() - 0.6) * 6;
  // The stern goes down tail first and the nose nose first; the middle sections
  // just fall, and the heavy pieces drop level.
  const mid = p.sx + p.w / 2;
  p.tiltRate = HEAVY.has(p.name)
    ? 0
    : mid > z.w * 0.7
      ? 0.06 + z.rnd() * 0.06
      : mid < z.w * 0.25
        ? -0.05 - z.rnd() * 0.05
        : (z.rnd() - 0.5) * 0.1;
  p.heat = p.burns ? 1 : 0.5;
}

/** Fastest a part falls: a burning frame is mostly drag, an engine is not. */
const terminal = (p: Part) => (HEAVY.has(p.name) ? 34 : FINS.has(p.name) ? 10 : 20);

/** The attached part that is fabric at ship-local column `x`, if any. */
function hullAt(z: Zeppelin, x: number): Part | null {
  for (const p of z.parts) {
    if (p.burns && !p.loose && !FINS.has(p.name) && x >= p.sx && x < p.sx + p.w) return p;
  }
  return null;
}

/**
 * Advance the ship by `dt` seconds. `wind` is the scene's 0..1. Returns false once
 * there is nothing left of it to draw.
 */
export function stepZeppelin(z: Zeppelin, dt: number, view: ZepView, wind: number): boolean {
  z.t += dt;
  z.flash *= Math.exp(-dt / 0.3);
  z.u -= z.speed * dt * view.motion;
  if (z.fire < 0 && z.doomed && z.u - view.off + z.w / 2 < z.igniteAt) ignite(z);

  if (z.fire >= 0) {
    z.fire += dt;
    // Losing way and lift: the stern's gas goes first, so it sinks stern down.
    z.speed = Math.max(0, z.speed - dt * 1.5);
    z.vy = Math.min(6, z.vy + dt * 2.5);
    z.y += z.vy * dt;
    z.pitch = Math.min(0.1, z.pitch + dt * 0.035);
    for (const p of z.parts) {
      if (!p.loose && z.fire > frontTime(z, p.sx) + p.delay) release(z, p, view.motion);
    }
    // Flames: thickest at the front, and still licking along what has burnt but
    // not yet fallen.
    const front = frontAt(z);
    const vu = -z.speed * view.motion;
    for (let n = count(z, 220, dt); n > 0; n--) {
      const x = front + z.rnd() * 9;
      const p = hullAt(z, Math.floor(x));
      if (!p) continue;
      const y = z.y + p.sy + 1 + z.rnd() * (p.h - 3) + pitchAt(z, x);
      flame(z, z.u + x, y, vu, 0.4);
      if (z.rnd() < 0.18) smoke(z, z.u + x, y - 2, 4);
    }
    for (let n = count(z, 40, dt); n > 0; n--) {
      const x = front + 9 + z.rnd() * (z.w - front);
      const p = hullAt(z, Math.floor(x));
      if (!p) continue;
      flame(z, z.u + x, z.y + p.sy + z.rnd() * 4 + pitchAt(z, x), vu);
      if (z.rnd() < 0.15) ember(z, z.u + x, z.y + p.sy + p.h, vu, 4);
    }
  }

  for (const p of z.parts) {
    if (!p.loose || p.landed) continue;
    p.t += dt;
    p.vy = Math.min(terminal(p), p.vy + G * dt);
    p.vu *= Math.exp(-dt / 1.8);
    if (FINS.has(p.name)) p.vu += Math.sin(p.t * 3 + p.sx) * 10 * dt; // a fin flutters
    p.u += p.vu * dt;
    p.y += p.vy * dt;
    p.tilt = Math.max(-0.4, Math.min(0.4, p.tilt + p.tiltRate * dt));
    p.heat = Math.max(0, p.heat - dt / 5);
    // A falling part trails its fire upward.
    for (let n = count(z, 45 * p.heat * (p.w / 20), dt); n > 0; n--) {
      const c = z.rnd() * p.w;
      flame(z, p.u + c, p.y + 1 + z.rnd() * (p.h - 2) + p.tilt * (c - p.w / 2), p.vu * 0.5);
    }
    for (let n = count(z, 8 * p.heat, dt); n > 0; n--) smoke(z, p.u + z.rnd() * p.w, p.y, 3);
    for (let n = count(z, 5 * p.heat, dt); n > 0; n--)
      ember(z, p.u + z.rnd() * p.w, p.y + p.h, p.vu, p.vy * 0.5);
    // Gone behind the near city: it burns on where it came down.
    if (p.y > view.ground) {
      p.landed = true;
      z.blazes.push({
        u: p.u + p.w / 2,
        heat: Math.min(1, (p.w * p.h) / 220) * (p.burns ? 1 : 0.6),
      });
    }
  }

  for (const b of z.blazes) {
    if (b.heat <= 0) continue;
    b.heat = Math.max(0, b.heat - dt / 22);
    for (let n = count(z, 24 * b.heat, dt); n > 0; n--) {
      flame(z, b.u + (z.rnd() - 0.5) * 10, view.horizon - z.rnd() * 2, 0);
    }
    for (let n = count(z, 7 * b.heat, dt); n > 0; n--)
      smoke(z, b.u + (z.rnd() - 0.5) * 8, view.horizon - 3, 6);
  }

  // Smoke leans with the wind, the way the rain does.
  const drift = -(2 + wind * 10);
  let live = 0;
  for (const m of z.motes) {
    m.t += dt;
    if (m.t >= m.life) continue;
    if (m.kind === 0) {
      m.vy -= 18 * dt;
      m.vu *= Math.exp(-dt * 2);
    } else if (m.kind === 1) {
      m.vu += (drift - m.vu) * Math.min(1, dt * 0.8);
      m.vy *= Math.exp(-dt * 0.3);
      m.r += dt * 1.4;
    } else {
      m.vy = Math.min(14, m.vy + 10 * dt);
    }
    m.u += m.vu * dt;
    m.y += m.vy * dt;
    z.motes[live++] = m;
  }
  z.motes.length = live;

  if (z.fire < 0) return z.u - view.off + z.w > -4;
  return z.motes.length > 0 || z.blazes.some((b) => b.heat > 0) || z.parts.some((p) => !p.landed);
}

/**
 * The light the fire throws on the sky. Drawn before the skylines, like a distant
 * lightning strike, so the towers stand black against it.
 */
export function paintZeppelinGlow(g: CanvasRenderingContext2D, z: Zeppelin, view: ZepView): void {
  if (z.fire < 0) return;
  g.save();
  g.globalCompositeOperation = "lighter";
  if (z.flash > 0.02) {
    // The blast lights the whole sky for a moment — capped hard for reduced motion,
    // the way the lightning is.
    g.fillStyle = `rgba(255,196,150,${Math.min(0.45, z.flash * 0.45) * (view.motion < 1 ? 0.25 : 1)})`;
    g.fillRect(0, 0, view.bw, view.horizon + 6);
  }
  const glow = (x: number, y: number, r: number, a: number) => {
    if (a < 0.01 || x + r < 0 || x - r > view.bw) return;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(255,140,60,${a})`);
    grad.addColorStop(1, "rgba(255,70,20,0)");
    g.fillStyle = grad;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  };
  const flicker = 0.85 + 0.15 * Math.sin(z.t * 23) * Math.sin(z.t * 7.3);
  const front = frontAt(z);
  if (hullAt(z, Math.floor(front)) || hullAt(z, Math.floor(front) + 4)) {
    glow(z.u - view.off + front, z.y + 8 + pitchAt(z, front), 34, 0.3 * flicker);
  }
  for (const p of z.parts) {
    if (p.loose && !p.landed && p.heat > 0.05) {
      glow(p.u - view.off + p.w / 2, p.y + p.h / 2, 10 + 14 * p.heat, 0.16 * p.heat * flicker);
    }
  }
  for (const b of z.blazes)
    glow(b.u - view.off, view.horizon, 16 + 26 * b.heat, 0.3 * b.heat * flicker);
  g.restore();
}

/** One column of a part, flipped (the art faces right, the ship flies left). */
function column(
  g: CanvasRenderingContext2D,
  atlas: Atlas,
  p: Part,
  c: number,
  frame: number,
  look: number,
  x: number,
  y: number,
) {
  const r = atlas.rect(p.key, frame, look);
  if (!r) return;
  g.drawImage(atlas.canvas, r.x + p.w - 1 - c, r.y, 1, r.h, x, y, 1, r.h);
}

/** The ship or what is left of it, and its fire. Behind the far city. */
export function paintZeppelin(
  g: CanvasRenderingContext2D,
  z: Zeppelin,
  atlas: Atlas,
  view: ZepView,
): void {
  const x0 = Math.round(z.u - view.off);
  const y0 = Math.round(z.y);
  const spin = Math.floor(z.t * 14);
  // Washed into the weather with the far city it flies behind; the fire is not.
  g.globalAlpha = 1 - view.haze * 0.4;

  for (const p of z.parts) {
    if (p.landed) continue;
    const night = atlas.look(p.key, ZEP_NIGHT);
    const charred = atlas.look(p.key, ZEP_CHARRED);
    if (p.loose) {
      const px = Math.round(p.u - view.off);
      if (px > view.bw || px + p.w < 0) continue;
      const py = Math.round(p.y);
      const tilt = FINS.has(p.name) ? p.tilt + Math.sin(p.t * 5 + p.sx) * 0.25 : p.tilt;
      for (let c = 0; c < p.w; c++) {
        // A loose part has burnt through; its girders cool unevenly.
        const hot = p.heat > 0.4 + 0.3 * Math.sin(c * 1.7 + p.t * 9);
        const frame = p.burns ? 1 : 0;
        const look = p.burns ? (hot ? 0 : charred) : night;
        column(g, atlas, p, c, frame, look, px + c, py + Math.round(tilt * (c - p.w / 2)));
      }
      continue;
    }
    if (x0 + p.sx > view.bw || x0 + p.sx + p.w < 0) continue;
    for (let c = 0; c < p.w; c++) {
      const x = p.sx + c;
      let frame = p.frames > 1 && !p.burns ? spin % p.frames : 0;
      let look = night;
      if (p.burns && z.fire >= 0) {
        const since = z.fire - frontTime(z, x);
        if (since > 0) {
          frame = 1;
          look = 0;
          if (since > HOT + 0.5 * Math.sin(c * 2.3 + z.t * 11)) look = charred;
        }
      }
      column(g, atlas, p, c, frame, look, x0 + x, y0 + p.sy + pitchAt(z, x));
    }
  }

  g.globalAlpha = 1;
  for (const m of z.motes) {
    if (m.kind !== 1) continue;
    const f = m.t / m.life;
    const a = 0.38 * (1 - f) * (1 - f);
    // Small, and with its corners off: a square of smoke the size of a window
    // reads as a block stamped on the sky, not as something drifting in it.
    const r = Math.min(5, Math.round(m.r));
    const x = Math.round(m.u - view.off - r / 2);
    const y = Math.round(m.y - r / 2);
    // Lit from below while it is near the fire, then just smoke.
    const warm = Math.max(0, 1 - f * 3);
    g.fillStyle = `rgba(${(40 + 110 * warm) | 0},${(30 + 40 * warm) | 0},${(52 - 10 * warm) | 0},${a})`;
    if (r < 3) g.fillRect(x, y, r, r);
    else {
      g.fillRect(x + 1, y, r - 2, r);
      g.fillRect(x, y + 1, 1, r - 2);
      g.fillRect(x + r - 1, y + 1, 1, r - 2);
    }
  }
  g.save();
  g.globalCompositeOperation = "lighter";
  for (const m of z.motes) {
    if (m.kind === 1) continue;
    const f = m.t / m.life;
    const x = Math.round(m.u - view.off);
    const y = Math.round(m.y);
    if (m.kind === 2) {
      if (Math.sin(m.t * 19 + m.u) < -0.3) continue; // an ember winks
      g.fillStyle = `rgba(255,150,60,${0.9 * (1 - f)})`;
      g.fillRect(x, y, 1, 1);
      continue;
    }
    // White at the root of a flame, through yellow and orange, to a dull red.
    g.fillStyle =
      f < 0.2
        ? "rgba(255,244,200,1)"
        : f < 0.45
          ? "rgba(255,190,80,0.95)"
          : f < 0.7
            ? "rgba(255,110,40,0.85)"
            : `rgba(170,40,24,${(2.4 * (1 - f)).toFixed(2)})`;
    g.fillRect(x, y, m.r, m.r);
  }
  g.restore();
}

/** A warm cast over the finished frame while the fire is big, 0..~0.1. */
export function zeppelinCast(z: Zeppelin): number {
  if (z.fire < 0) return 0;
  const burning = z.fire < RUN + 1 ? 1 : 0;
  const ground = z.blazes.reduce((s, b) => s + b.heat, 0);
  return Math.min(0.1, z.flash * 0.08 + burning * 0.04 + ground * 0.015);
}
