<script lang="ts">
  // A night drive through a neon city, built on korpi: a world in metres seen in perspective
  // from beside the road, the camera travelling with the car. Parallax and what covers what come
  // from where things stand (the city in rows 40–170 m out, the road 5–20 m). The weather is a
  // forecast of moods held a minute or so; the rain it brings falls in the world, stands in the
  // road's hollows and mirrors the city. The night, the lamps, the signs and the car's headlights
  // light the frame once, through the air's haze. The music drives the car and lights the city.
  //
  // Drawn at 144 lines, its width following the pane's shape, on the GPU where there is one.
  // Intentionally dark and magenta/cyan, a self-lit scene: it does not follow the app's theme.
  import { CAR, parked, rollBody, type WheeledState } from "@anarkisti/korpi/actor";
  import { hash, memo } from "@anarkisti/korpi/core";
  import { frameOf } from "@anarkisti/korpi/frame";
  import { glFrameOf } from "@anarkisti/korpi/gpu";
  import { materialOf } from "@anarkisti/korpi/materials";
  import { airOf, WIND_M_S } from "@anarkisti/korpi/motion";
  import {
    cloudsAt,
    flashAt,
    flashed,
    type Forcing,
    greyOf,
    meteorsAt,
    rainAt,
    skyHaze,
    snowAt,
    snowCoverOf,
    strikesAt,
  } from "@anarkisti/korpi/sky";
  import { paintRainfall, paintSnowfall, paintSnowGround } from "@anarkisti/korpi/sky/paint";
  import type { PointLight } from "@anarkisti/korpi/light";
  import { smokeFrom, smokeOf } from "@anarkisti/korpi/smoke";
  import { paintSmoke } from "@anarkisti/korpi/smoke/paint";
  import { paintFlames } from "@anarkisti/korpi/fire/paint";
  import { spritesOf } from "@anarkisti/korpi/sprites";
  import { litAt } from "@anarkisti/korpi/town";
  import { perspectiveCamera } from "@anarkisti/korpi/view";
  import { hollowsOf, rainfallOf, standingAt } from "@anarkisti/korpi/wet";
  import { mirrorWet } from "@anarkisti/korpi/wet/paint";

  import {
    carLights,
    lampLights,
    LOOK,
    lightOf,
    nightUnder,
    paintCar,
    paintLamps,
    paintLandmarks,
    paintNightSky,
    paintRoad,
    signHanger,
    SHIP_SMOKE,
    TYRE_SMOKE,
    townOf,
  } from "./drive/paint";
  import {
    DEPTH,
    forcing,
    HOUR,
    type Mood,
    MOODS,
    PX_PER_M,
    pinned,
    weatherOf,
  } from "./drive/world";
  import {
    addShip,
    hitShip,
    ignite,
    SHIP_Z,
    type Ship,
    stepShip,
    ZEPPELIN,
  } from "./drive/zeppelin";
  import { alightOf, burning, shipLights } from "./drive/zeppelin-fire";
  import { paintShips } from "./drive/zeppelin-paint";
  import { CAR_CONTACTS, DOOR_CLOSE, DOOR_OPEN, DRIVER_DOOR, SPRITES } from "./drive/sprites";
  import { playback } from "./player.svelte";
  import { driveFrames } from "./raf";

  let { active = true }: { active?: boolean } = $props();

  let canvas: HTMLCanvasElement | null = $state(null);

  /** The picture's height, px; its width follows the pane's shape within `WIDE`. */
  const ROWS = 144;
  const WIDE = [192, 512] as const;
  /** Rows of the picture below the horizon: the road and the car keep these whatever the
   *  pane's shape, and the sky takes what is left. */
  const BELOW = 52;
  /** Where the car's middle sits across the picture. */
  const CAR_AT = 0.32;
  /** The car's speed, m/s, with the music quiet and at its loudest. */
  const CRUISE = [6, 20] as const;
  /** The car: korpi's small car on sports tyres, holding this share of its weight on a dry
   *  road, a wet one and snow. Put down no more than they hold, it never spins its wheels; the
   *  music stopping stands on the brakes harder than any road holds, and it slides to a stop. */
  const SPORTS = { ...CAR, grip: 1.2 };
  const GRIP = { dry: 1.2, wet: 0.7, snow: 0.35 };
  const STOP_BRAKE = 1.5;
  /** Tyre smoke: rubber burnt, kg a second for each m/s a tyre slips, from where the wheels meet
   *  the road (rear first, m from the car's middle), on both sides of it; the frames run on this
   *  long after the last of it, s, while it clears. */
  const RUBBER = { kg: 4e-4, from: 0.5, side: 0.7, settle: 5 };
  /** Smoke is in the air this long after the last of it came off, s (cool smoke lasts 5). */
  const SMOKE_S = 6;
  /** A burning airship's smoke stays in the air this long after the last of it came off, s:
   *  a great fire's lasts as much longer than a bonfire's as it rises higher. */
  const FIRE_SMOKE_S = 80;
  /** The car's tyre track: its middle, z, m, where the drawn wheels meet the road (the car is a
   *  picture standing at its own depth, so a track under each side would run off its wheels),
   *  and half its width; worked out in cells this long along the road from samples of where the
   *  car was every so far, kept so far back, m. */
  const TRACK = {
    z: -DEPTH.car,
    half: 0.2,
    cell: 0.5,
    every: 0.25,
    kept: 120,
  };
  /** How deep the road's snow lies, m, for `mm` (of water) fallen. Fresh snow is a tenth as dense
   *  as water, and the wind drifts it onto the road `DRIFTED` times as deep: a spell of a minute
   *  or two has to whiten the road. */
  const DRIFTED = 20;
  const snowDeep = (mm: number) => (mm / 100) * DRIFTED;
  const WHEELS = CAR_CONTACTS.map((x) => (x - SPRITES.car.w / 2) / PX_PER_M);
  /** A moon cycle, s of playback. */
  const MOON_S = 1200;
  /** Lightning: one seed for the drive, strikes a second at a storm's height; its cells pass
   *  this near, km, so its bolts come down from high enough to be seen over the city. */
  const STORM = { seed: 11, rate: 0.5, off: 1 };
  /** Meteors an hour under a clear sky: a shower's, so a song sees one or two. */
  const METEORS = 90;
  /** The rain's volume about the eye, m, from `near` out to the rail: as wide as the widest view
   *  at the rail and as high as its top there, so no drop wraps or starts in sight. Its drops at
   *  the heaviest, faint (out there a drop at its true speed takes four seconds to cross the
   *  picture: the background); flakes are this many. Each drop drawn as far as it falls in a
   *  12th of a second, as the eye keeps a drop (in a 60th, at 16 px a metre, it is a dot),
   *  slanting from the car as it goes (its speed is the eye's) and upright at rest. */
  const FALL = {
    ...{ across: 48, high: 19, near: 5, count: 1000, alpha: 0.3 },
    ...{ flakes: 1050, shutter: 1 / 12 },
  };
  /** Rain between the eye and the car, from `near` to `far` m out, `across` either side of the
   *  eye (the widest view there and a margin past the wind's drift) and `high`: rain seen is
   *  mostly the nearest, crossing the picture in under a second. */
  const NEAR_RAIN = { near: 1.5, far: 4.5, across: 12, high: 7, count: 800, shutter: 1 / 20 };
  /** Rain laid over no further than one across for two down, in even pixel steps: at the car's
   *  speed its true slant reads as a gale. */
  const STREAKS = { slant: 0.5, stepped: true };
  /** The road's puddle grid about the eye, its nodes so far apart, m; the deepest hollow holds
   *  so much, mm; a puddle mirrors this share from so deep, mm, and a wet road this much. */
  const GRID = { across: 44, node: 0.5 };
  const DEEPEST = 6;
  const MIRRORS = { share: 0.55, from: 1, film: 0.18 };
  const ROAD = materialOf("asphalt");
  /** Airships: one comes over every `every` s or so of music at the most, so many of them burn,
   *  catching once their middle is this far across. */
  const FLYBY = { every: 240, rate: 0.02, doomed: 0.25, catches: [0.55, 0.75] as const };

  /** A track's key as a seed. */
  const hashKey = (key: string): number => {
    let h = 2166136261;
    for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
    return h >>> 0;
  };

  $effect(() => {
    const el = canvas;
    if (!el) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cssW = 0;
    let cssH = 0;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      cssW = r.width;
      cssH = r.height;
    });
    ro.observe(el);

    // One canvas: the CRT over the pane composites every canvas in it. On the GPU where there
    // is WebGL2, keeping its picture for the CRT to read; while its programs compile the frame
    // is drawn on the CPU into a canvas nobody sees. Without WebGL2, a 2D canvas.
    const gl = glFrameOf(el, { keep: true });
    const ctx = gl ? new OffscreenCanvas(1, 1).getContext("2d") : el.getContext("2d");
    const frame = frameOf();
    const sprites = spritesOf({ resolve: (name) => SPRITES[name] ?? null });
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.35 : 1;
    /** How hard a flash lights the frame: a quarter as hard with reduced motion asked for. */
    const flashes = motion < 1 ? 0.25 : 1;
    const wheelFrames = SPRITES.wheel.frames.length;

    // The weather is the session's, not the track's: a track change is a cut in the music, not
    // in the sky. `?weather=snow` pins a mood; `n` puts in the next one by hand.
    const wseed = 1 + Math.floor(Math.random() * 1e6);
    const pin = new URLSearchParams(window.location.search).get("weather");
    const forcings: Forcing[] = [];
    let mood = 0;
    if ((MOODS as readonly string[]).includes(pin ?? "")) {
      mood = MOODS.indexOf(pin as Mood);
      forcings.push(pinned(MOODS[mood]));
    }

    let seed = 1;
    let worldKey = " ";
    let t = 0; // s the drive has run: the weather, the windows, the moon, the smoke
    let car: WheeledState = parked({ x: 0, y: 0, z: -DEPTH.carMiddle });
    const smoke = smokeOf({ cell: 0.3, layer: 0.5, every: 1 / 15, keep: 20 });
    let smoked = Number.NEGATIVE_INFINITY; // when the tyres last smoked, s
    /** A burning airship's smoke, and when it last smoked, s. */
    const fireSmoke = smokeOf();
    let fireSmoked = Number.NEGATIVE_INFINITY;
    /** Where the car's middle was (`x`, m) when (`t`, s), x rising. */
    const track = { t: [] as number[], x: [] as number[] };

    /** When the car's front wheels passed `x`, s: −∞ before what is kept of its track. */
    const passedAt = (x: number) => {
      const want = x - WHEELS[1];
      if (!track.x.length || want < track.x[0]) return Number.NEGATIVE_INFINITY;
      let [lo, hi] = [0, track.x.length - 1];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (track.x[mid] < want) lo = mid + 1;
        else hi = mid;
      }
      return track.t[lo];
    };

    /** The snow in the car's tyre track from `x0` up to its front wheels at `front`, m, as
     *  `since` has it for the moment they passed, in cells along the road: at (x, z) in the
     *  track, how deep it lies; elsewhere undefined. */
    const tracked = (x0: number, front: number, since: (passed: number) => number) => {
      const from = Math.floor(x0 / TRACK.cell);
      const deep: number[] = [];
      for (let k = from; k * TRACK.cell < front; k++)
        deep.push(since(passedAt((k + 0.5) * TRACK.cell)));
      return (x: number, z: number) =>
        x < front && Math.abs(z - TRACK.z) < TRACK.half
          ? deep[Math.floor(x / TRACK.cell) - from]
          : undefined;
    };
    // Airships: `z` sends one over, a touch on one sets it alight. `?zeppelin=fly` keeps one in
    // the sky, `?zeppelin=burn` sets each alight as it crosses the middle.
    const shipPin = new URLSearchParams(window.location.search).get("zeppelin");
    let fleet: Ship[] = [];
    let flewAt = Number.NEGATIVE_INFINITY;
    /** Where the picture's edges are out where they fly, as last drawn. */
    let edges = { left: -600, right: 600 };
    /** How the last frame was laid: its zoom and its view, for what a touch lands on. */
    let shown: { zoom: number; view: ReturnType<typeof perspectiveCamera>["view"] } | null = null;
    const catches = () => FLYBY.catches[0] + Math.random() * (FLYBY.catches[1] - FLYBY.catches[0]);
    const sendShip = (doomed: boolean) =>
      addShip(fleet, SPRITES[ZEPPELIN], edges, Math.random, doomed ? catches() : null);

    let level = 0; // eased loudness, 0..1
    let lampUp = 0; // the pop-up headlights, 0 flush to 1 up
    /** The driver's door, 0 shut to 1 open, and which way it is going: it opens once the car is
     *  at rest with its lamps down, and on play shuts before the car pulls away. */
    let doorOpen = 0;
    let doorTo = 0;

    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "n" || e.key === "N") {
        mood = (mood + 1) % MOODS.length;
        forcings.push(forcing(MOODS[mood], t));
      } else if (e.key === "z" || e.key === "Z") {
        sendShip(shipPin === "burn");
      }
    }
    window.addEventListener("keydown", onKey);

    // A touch on an airship sets it alight: `pointerdown`, as the CRT over the pane forwards
    // pointer events to the canvas but not clicks. The last drawn is on top.
    function onPoint(e: PointerEvent) {
      if (!shown || !el) return;
      const r = el.getBoundingClientRect();
      const px = ((e.clientX - r.left) * dpr) / shown.zoom;
      const py = ((e.clientY - r.top) * dpr) / shown.zoom;
      for (let i = fleet.length - 1; i >= 0; i--) {
        const s = fleet[i];
        const at = shown.view.project({ x: s.x, y: s.y, z: SHIP_Z });
        if (hitShip(s, px - Math.round(at.sx - s.w / 2), py - Math.round(at.sy - s.h))) {
          ignite(s);
          return;
        }
      }
    }
    el.addEventListener("pointerdown", onPoint);

    const air = memo(
      (s: number) =>
        airOf({ seed: s, mean: () => 0.3, span: { x0: 0, x1: 2 * FALL.across }, began: -Infinity }),
      2,
    );
    const hollows = memo(
      (s: number) => hollowsOf({ seed: s, cell: 1.6, deep: [ROAD.wets.holds, DEEPEST] }),
      2,
    );
    /** The weather with the first `n` moods put in; kept, as it keeps what it has reckoned. */
    const forecastOf = memo((s: number, n: number) => weatherOf(s, forcings.slice(0, n)), 2);
    /** What has fallen on the road over the last five minutes to the end of this one. */
    const fellBy = memo(
      (s: number, n: number, minute: number) =>
        rainfallOf(forecastOf(s, n), minute * 60 - 300, minute * 60 + 60, 2),
      4,
    );

    const stop = driveFrames(
      (dt) => {
        const key = playback.current?.hash ?? playback.current?.filename ?? "";
        if (key !== worldKey) {
          worldKey = key;
          seed = hashKey(key || "drive") % 1_000_003;
        }
        const vu = playback.vu;
        const loud = vu.length ? Math.max(...vu) : 0;
        level += ((active ? loud : 0) - level) * Math.min(1, dt * 5);
        t += dt;
        lampUp = Math.min(1, Math.max(0, lampUp + (active ? dt : -dt) * 3));
        // Half a second to open, a third to shut: pushed open, pulled to.
        doorTo = !active && car.v <= 0.05 && lampUp === 0 ? 1 : 0;
        doorOpen = Math.min(1, Math.max(0, doorOpen + (doorTo ? dt * 2 : -dt * 3)));

        const weather = forecastOf(wseed, forcings.length);
        const now = weather.at(t);
        const cover = weather.cover(t);

        // The car: pushed toward the speed the music asks, as hard as its tyres hold; braked
        // past what they hold when it stops.
        const grip = now.snow > 0.2 ? GRIP.snow : now.rain > 0.5 ? GRIP.wet : GRIP.dry;
        const weight = SPORTS.mass * 9.81;
        const want = active ? (CRUISE[0] + (CRUISE[1] - CRUISE[0]) * level) * motion : 0;
        const drag = 0.6 * SPORTS.dragArea * car.v * car.v + SPORTS.rolling * weight;
        const held = 0.9 * grip * weight * SPORTS.powered;
        const asked = SPORTS.mass * 1.5 * (want - car.v) + drag;
        const push = active && doorOpen === 0 ? Math.min(held, Math.max(0, asked)) : 0;
        const brake = active ? 0 : STOP_BRAKE;
        car = rollBody(SPORTS, car, { push, brake }, { g: 9.81, grip: () => grip }, t, dt);
        // Where a tyre slips it burns: locked, every wheel; spun, the driven rear ones.
        const slip = Math.abs(car.slip);
        if (slip > RUBBER.from) {
          const kg = RUBBER.kg * slip * dt;
          for (const off of car.slip < 0 ? WHEELS : WHEELS.slice(0, 1))
            for (const side of [RUBBER.side, -RUBBER.side]) {
              const at = { x: car.p.x + off, y: 0.2, z: -DEPTH.carMiddle + side };
              smoke.add({ ...at, steam: false, kg, soot: 0.1, cool: true }, t);
            }
          smoked = t;
        }
        // Where the car has been, a sample every so far, as long as the view may want it.
        if (!(track.x.length && car.p.x < track.x[track.x.length - 1] + TRACK.every)) {
          track.t.push(t);
          track.x.push(car.p.x);
        }
        while (track.x.length > 2 && track.x[1] < car.p.x - TRACK.kept) {
          track.t.shift();
          track.x.shift();
        }

        if (cssW <= 0 || cssH <= 0 || !ctx) return;
        const sw = Math.round(cssW * dpr);
        const sh = Math.round(cssH * dpr);
        let zoom = Math.max(sh / ROWS, sw / WIDE[1]);
        if (sw / zoom < WIDE[0]) zoom = sw / WIDE[0];
        if (!gl && (el.width !== sw || el.height !== sh)) {
          el.width = sw;
          el.height = sh;
        }
        // The camera moves a whole pixel of the car's lane at a time, so the car and the road
        // under it never shimmer; the car sits `CAR_AT` of the way across.
        const across = (sw / zoom) * (0.5 - CAR_AT);
        const eyeX = Math.round((car.p.x + across / PX_PER_M) * PX_PER_M) / PX_PER_M;
        const cam = perspectiveCamera(
          { pxPerM: PX_PER_M, plane: -DEPTH.car },
          { eye: { x: eyeX, y: DEPTH.eye, z: 0 }, zoom, horizon: BELOW },
          sw,
          sh,
        );
        const view = cam.view;
        shown = { zoom: cam.zoom, view };
        edges = {
          left: view.unproject(0, 0, -SHIP_Z).x,
          right: view.unproject(view.w, 0, -SHIP_Z).x,
        };
        if (
          active &&
          !fleet.length &&
          (shipPin === "fly" ||
            shipPin === "burn" ||
            (t - flewAt > FLYBY.every && Math.random() < dt * FLYBY.rate))
        ) {
          flewAt = t;
          sendShip(shipPin === "burn" || Math.random() < FLYBY.doomed);
        }
        fleet = fleet.filter((s) => stepShip(s, dt, edges));
        if (burning(fleet)) {
          smokeFrom(alightOf(fleet), fireSmoke, t, dt);
          fireSmoked = t;
        }
        const fires = shipLights(fleet, t);
        const blast = fleet.reduce((most, s) => Math.max(most, s.flash), 0) * flashes;
        const half = SPRITES.car.w / 2 / PX_PER_M;
        const carX = eyeX - across / PX_PER_M;
        const turns = (car.turn / (2 * Math.PI)) * wheelFrames * 2;
        const wheel = ((Math.floor(turns) % wheelFrames) + wheelFrames) % wheelFrames;
        const horizon = view.h - BELOW;
        const { skyline, painter } = townOf(seed);
        const storm = weather.storm(t);
        // The road about the eye, and how deep snow lies on it, m, where any does: in the car's
        // track, only what has fallen since its tyres went through.
        const road = { x0: eyeX - 60, x1: eyeX + 60, z0: -DEPTH.kerb, z1: -1 };
        const lying = weather.lying(t);
        const lyingAt = (() => {
          if (!(lying > 0.05)) return null;
          const full = snowDeep(lying);
          const since = tracked(road.x0, car.p.x + WHEELS[1], (tp) =>
            Number.isFinite(tp) ? snowDeep(Math.max(0, lying - weather.lying(tp))) : full,
          );
          return (x: number, z: number) => since(x, z) ?? full;
        })();

        frame.draw(
          view.w,
          view.h,
          ({ pen, scene, gpu, light, after }) => {
            const skyBox = { x: 0, y: 0, w: view.w, h: horizon + 1 };
            paintNightSky(pen, view.w, horizon, (t / MOON_S + 0.3) % 1, t, {
              grey: greyOf(cover),
              clouds: cloudsAt({ seed: wseed, speed: 2 }, skyBox, t, cover, weather.deck(t)),
              storm: storm?.strength ?? 0,
              strikes: storm ? strikesAt(STORM, weather.storm, t) : undefined,
              top: Math.atan(horizon / view.focal),
              meteors: cover < 0.3 ? meteorsAt({ seed: wseed, rate: METEORS }, t) : undefined,
            });
            paintShips(pen, view, sprites, SPRITES[ZEPPELIN], fleet);
            const film = Math.min(1, now.rain / 3);
            paintRoad(pen, view, film);
            // Snow lying on the road, in patches of a quarter metre (whole pixels out to the
            // kerb), and the car's track through it.
            if (lyingAt) paintSnowGround(pen, view, road, lyingAt, seed, 0.25);
            const signs: PointLight[] = [];
            painter.paint(pen, view, t, {
              ahead: 1,
              // The music's channels light windows over what the hour has lit.
              lit: (b, bay, floor, tt) =>
                litAt(skyline, b, bay, floor, tt) ||
                hash(seed, b.id, bay, floor, 9) < (vu[b.id % (vu.length || 1)] ?? 0) * 0.4,
              sign: signHanger(sprites, SPRITES, seed, signs),
            });
            paintLandmarks(scene, view, sprites, SPRITES, seed, t);
            paintLamps(scene, view, sprites, SPRITES.lamp);
            paintCar(
              scene,
              view,
              sprites,
              SPRITES.car,
              { x: carX, y: 0, z: -DEPTH.car },
              {
                wheel_r: wheel,
                wheel_f: wheel,
                lights: Math.round(lampUp * 2),
                // Read off the clip of the way it is going.
                [DRIVER_DOOR]: doorTo
                  ? DOOR_OPEN[Math.round(doorOpen * (DOOR_OPEN.length - 1))]
                  : DOOR_CLOSE[Math.round((1 - doorOpen) * (DOOR_CLOSE.length - 1))],
              },
            );

            const drift = (from: number, to: number) => WIND_M_S * air(seed).drift(from, to, eyeX);
            // An airship's smoke, then its flames: the farthest of what is seen through, so first.
            if (t - fireSmoked < FIRE_SMOKE_S)
              paintSmoke(pen, view, fireSmoke, t, drift, { look: SHIP_SMOKE });
            if (fires.length)
              paintFlames(pen, view, alightOf(fleet), t, { wind: air(seed).wind(t, eyeX) });
            if (t - smoked < SMOKE_S) paintSmoke(pen, view, smoke, t, drift, { look: TYRE_SMOKE });

            const volume = {
              ...{ x0: eyeX - FALL.across, x1: eyeX + FALL.across, y0: 0, y1: FALL.high },
              ...{ z0: -DEPTH.rail, z1: -FALL.near },
            };
            if (now.rain > 0) {
              const drops = rainAt({ seed, count: FALL.count, volume }, air(seed), t, now.rain);
              const moving = { x: car.v, y: 0, z: 0 };
              const far = { ...STREAKS, shutter: FALL.shutter, eye: moving };
              paintRainfall(pen, view, drops, FALL.alpha, LOOK.rain, far);
              const near = {
                ...{ x0: eyeX - NEAR_RAIN.across, x1: eyeX + NEAR_RAIN.across },
                ...{ y0: 0, y1: NEAR_RAIN.high, z0: -NEAR_RAIN.far, z1: -NEAR_RAIN.near },
              };
              const close = { seed: seed + 1, count: NEAR_RAIN.count, volume: near };
              const nearest = rainAt(close, air(seed), t, now.rain);
              const nigh = { ...STREAKS, shutter: NEAR_RAIN.shutter, eye: moving };
              paintRainfall(pen, view, nearest, 0.5, LOOK.rain, nigh);
            }
            if (now.snow > 0) {
              const fall = { seed, count: FALL.flakes, volume };
              paintSnowfall(pen, view, snowAt(fall, air(seed), t, now.snow), 0.6, LOOK.snow);
            }

            const points = [
              ...lampLights(view),
              ...signs,
              ...fires,
              ...carLights(
                { x: carX + half, y: 0.75, z: -DEPTH.car },
                { x: carX - half, y: 0.7, z: -DEPTH.car },
                lampUp,
              ),
            ];
            light(
              view,
              lightOf(
                (tt) =>
                  flashed(
                    nightUnder(weather.cover(tt)),
                    Math.max(flashAt(STORM, weather.storm, tt) * flashes, 0.6 * blast),
                  ),
                skyHaze(weather, { clear: 900, colour: LOOK.haze }),
                points,
              ),
              t,
            );

            // What the rain has left standing in the road's hollows, on a grid about the eye.
            const fell = fellBy(wseed, forcings.length, Math.floor(t / 60));
            const grid = {
              x0: Math.floor((eyeX - GRID.across) / GRID.node) * GRID.node,
              z0: -DEPTH.kerb,
              cell: GRID.node,
              cols: Math.ceil((2 * GRID.across) / GRID.node) + 1,
              rows: Math.ceil((DEPTH.kerb - 1) / GRID.node) + 1,
            };
            const mm = standingAt(fell, t, hollows(seed), ROAD.wets.dries, grid, { hour: HOUR });
            // Snow over it mirrors nothing: as much less as it covers.
            const v = mm.map((m, k) => {
              const shine = film * MIRRORS.film + MIRRORS.share * Math.min(1, m / MIRRORS.from);
              if (!lyingAt) return shine;
              const x = grid.x0 + (k % grid.cols) * grid.cell;
              const z = grid.z0 + Math.floor(k / grid.cols) * grid.cell;
              return shine * (1 - snowCoverOf(lyingAt(x, z)));
            });
            const wet = { y: 0, box: road, mirror: { ...grid, v } };
            after("mirror", () => mirrorWet(scene, view, wet, t, { gpu: gpu ?? undefined }));
          },
          { gl },
        );
        frame.present(cam.zoom, { ctx });
      },
      {
        active: () =>
          active ||
          car.v > 0.05 ||
          (lampUp > 0 && lampUp < 1) ||
          doorOpen !== doorTo ||
          t - smoked < RUBBER.settle ||
          fleet.length > 0 ||
          t - fireSmoked < FIRE_SMOKE_S,
      },
    );

    return () => {
      stop();
      ro.disconnect();
      window.removeEventListener("keydown", onKey);
      el.removeEventListener("pointerdown", onPoint);
      frame.dispose();
      gl?.dispose();
    };
  });
</script>

<canvas bind:this={canvas}></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>
