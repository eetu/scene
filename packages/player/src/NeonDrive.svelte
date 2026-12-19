<script lang="ts">
  // A night drive through a neon city, seen from the side: the car holds its
  // place a third of the way in and the world streams past it in layers, each
  // at its own rate — the flat, cheap depth cue a hardware scroller had, and the
  // reason a 2D scene reads as distance at all.
  //
  // Drawn at 144 lines into an offscreen buffer and magnified with nearest-
  // neighbour, so the picture has real pixels: a hard edge stays hard however
  // large the pane gets, and a frame costs the same on a phone and on a 4K
  // panel. Gradients are allowed *inside* the buffer — at this size one spans a
  // handful of pixels and quantises itself.
  //
  // The car, the street furniture, the roof furniture and the signs are sprites
  // off one baked atlas (drive-sprites.ts); the sky, the road, the weather and
  // the lighting are drawn. That split is the old one: art for the things that
  // have a shape, code for the things that have a state.
  //
  // Intentionally dark, and intentionally magenta/cyan — a self-lit scene, not a
  // themed panel, so it does NOT follow the app's light/dark theme or its accent
  // (Tunnel and Starfield take the same line).
  //
  // The music drives the speed, the skyline's windows and the storm; the weather
  // drives everything else, and it is deliberately slow — moods hold for the
  // best part of two minutes and cross-fade over six seconds, so the sky never
  // changes *because someone is watching*.
  import { fitCanvas2d } from "./canvas2d";
  import {
    BRIDGE_TOWER_GAP,
    buildFore,
    buildProps,
    buildRoute,
    buildSkyline,
    clamp01,
    dwellFor,
    FADE,
    type Fore,
    FORE_SPAN,
    hashSeed,
    type Layer,
    MARIA,
    mix,
    mixSky,
    type Mood,
    MOODS,
    moonLit,
    moonPhaseAt,
    nextMood,
    nextOther,
    noise,
    type Prop,
    rgb,
    rng,
    ROUTE_SPAN,
    routeAt,
    type Segment,
    SKY,
    type Sky,
  } from "./drive-scene";
  import {
    type Atlas,
    bakeAtlas,
    CAR_H,
    CAR_W,
    CAR_CONTACTS,
    CROWN_NAMES,
    DOOR_CLOSE,
    DOOR_OPEN,
    drawSprite,
    DRIVER_DOOR,
    LAMP_CLOSE,
    LAMP_OPEN,
    LANDMARK_NAMES,
    type Placed,
    SIGN_NAMES,
    SIGN_SIZES,
  } from "./drive-sprites";
  import {
    addZeppelin,
    hitZeppelin,
    ignite,
    paintZeppelin,
    paintZeppelinGlow,
    stepZeppelin,
    type ZepView,
    type Zeppelin,
    zeppelinCast,
  } from "./drive-zeppelin";
  import { playback, sampleBands } from "./player.svelte";
  import { driveFrames } from "./raf";

  let { active = true }: { active?: boolean } = $props();

  let canvas: HTMLCanvasElement | null = $state(null);

  // The picture's real size. Height is fixed so a pixel stays the same size
  // relative to the scene however the pane is shaped; width follows the aspect,
  // clamped so an extreme pane neither squeezes the city into a strip nor pays
  // for pixels nobody can see.
  const BUF_H = 144;
  const BUF_W_MIN = 192;
  // Wide enough to cover a 3.5:1 pane without cropping. A letterbox pane that has
  // to be cropped loses sky, which hands the road a bigger share of the picture
  // and its lane furniture starts reading as clutter; paying for the extra
  // columns instead keeps the composition the scene was drawn for.
  const BUF_W_MAX = 512;

  const HORIZON = 92; // where the sky stops and the ground starts
  const FAR_BASE = HORIZON - 1;
  const MID_BASE = HORIZON + 4;
  const RAIL_Y = HORIZON + 9; // the guardrail on the far side of the road
  const GROUND_Y = 128; // the car's contact line

  // Wider strips than the towers used to need: the buildings below are between
  // two and three times their old width, so the same span held a third as many of
  // them and the repeat came round fast enough to notice.
  const FAR_SPAN = 700;
  const MID_SPAN = 900;

  // Mostly the scene's two colours; a minority of windows are the old sodium
  // yellow, which is what keeps the other two reading as neon.
  const WINDOW_HUES = ["#7de8ff", "#ff5fd0", "#ffd070"];

  $effect(() => {
    const el = canvas;
    if (!el) return;

    let w = 0;
    let h = 0;
    const fit = fitCanvas2d(el, (fw, fh) => {
      w = fw;
      h = fh;
    });
    if (!fit) return;
    const g2 = fit.ctx;

    // The buffer everything is drawn into — the only place with pixels in it.
    const buf = document.createElement("canvas");
    const p = buf.getContext("2d");
    if (!p) {
      fit.stop();
      return;
    }
    let bw = 0;
    const bh = BUF_H;

    const atlas: Atlas = bakeAtlas();
    const WHEEL_FRAMES = atlas.frames("wheel");
    /** What is placed on the car, once: the parts list is art, not state. */
    const CAR_PARTS = atlas.parts("car");
    const PALM_FRAMES = atlas.frames("palm");

    /**
     * The car, composited: the whole group flattened into one image.
     *
     * The beat brightens the car by drawing it over itself in `lighter`, and with
     * parts that has to be the FLATTENED car or it is not the same picture. Adding
     * the group layer by layer makes the sum of every layer — so the vents and the
     * seat behind the near door added straight through it, and the door glowed with
     * the detail it is supposed to be hiding.
     *
     * Sized off the parts rather than off the body: a part may hang outside its
     * parent's box (a raised lamp above the bonnet is the case in hand), and
     * clipping it here would show as a part that stops catching the beat.
     */
    const carBox = CAR_PARTS.reduce(
      (box, p) => {
        const r = atlas.rect(p.key);
        if (!r) return box;
        const x0 = Math.min(box.x, p.x);
        const y0 = Math.min(box.y, p.y);
        return {
          x: x0,
          y: y0,
          w: Math.max(box.x + box.w, p.x + r.w) - x0,
          h: Math.max(box.y + box.h, p.y + r.h) - y0,
        };
      },
      { x: 0, y: 0, w: CAR_W, h: CAR_H },
    );
    const carCnv = document.createElement("canvas");
    carCnv.width = carBox.w;
    carCnv.height = carBox.h;
    const carCtx = carCnv.getContext("2d");

    // The moon is the one sprite that cannot be authored: it has to be redrawn
    // whenever its phase moves, so it is baked here and re-baked only when the
    // terminator has actually shifted a pixel's worth.
    const moonCnv = document.createElement("canvas");
    const moonCtx = moonCnv.getContext("2d");
    const MOON_R = 11;
    // An EVEN number of pixels across, sampled at pixel centres. With an odd
    // width there is a middle column sitting exactly on the terminator at a
    // quarter, and whichever way that column falls the half moon comes out 47%
    // or 52% lit instead of 50%. Half-pixel sampling splits the disc down the
    // join, so every phase renders the exact illuminated fraction.
    moonCnv.width = MOON_R * 2;
    moonCnv.height = MOON_R * 2;
    let moonBaked = -1;

    // Reduced motion damps the travel, not the frame rate — a slow drive is
    // still a drive. Lightning is capped separately: a full-frame white flash is
    // the one thing here that is genuinely a problem to see.
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.35 : 1;

    // ---- the world, reseeded per track ----
    let worldKey = " "; // no track hashes to this, so the first frame builds
    let far: Layer = { span: FAR_SPAN, towers: [] };
    let midCity: Layer = { span: MID_SPAN, towers: [] };
    let route: Segment[] = [{ start: 0, len: ROUTE_SPAN, kind: "street" }];
    let props: Prop[] = [];
    let fore: Fore[] = [];
    let stars: { x: number; y: number; b: number }[] = [];

    function buildWorld(key: string) {
      const rnd = rng(hashSeed(key || "drive"));
      far = buildSkyline(rnd, {
        span: FAR_SPAN,
        minW: 10,
        maxW: 30,
        minH: 14,
        maxH: 34,
        windows: false,
        crowns: CROWN_NAMES.length,
      });
      midCity = buildSkyline(rnd, {
        span: MID_SPAN,
        minW: 18,
        maxW: 46,
        minH: 24,
        maxH: 62,
        windows: true,
        channels: 8,
        signs: 0.44,
        signSprites: SIGN_NAMES.length,
        signSizes: SIGN_SIZES,
        crowns: CROWN_NAMES.length,
      });
      route = buildRoute(rnd);
      props = buildProps(rnd, route);
      fore = buildFore(rnd);
      stars = Array.from({ length: 90 }, () => ({
        x: rnd(),
        y: 3 + rnd() * (HORIZON - 26),
        b: rnd(),
      }));
    }

    // Weather and moon belong to the session, not the tune: a track change is a
    // cut in the music, not in the sky, and a moon that jumped phase every three
    // minutes would be the most obvious thing on screen.
    const wrnd = rng(hashSeed("weather") ^ 0x9e3779b9);
    const moonOffset = wrnd() * Math.PI * 2;

    // Weather override, for LOOKING at the scene rather than for the app: the
    // real weather holds a mood for the best part of two minutes and picks the
    // next one at random, which is right for a visualiser and useless for
    // inspecting one. `?weather=snow` pins a mood, `?weather=cycle` walks the
    // whole table on a short dwell. Without the parameter nothing here changes.
    const forced = new URLSearchParams(window.location.search).get("weather");
    const pinned = (MOODS as readonly string[]).includes(forced ?? "") ? (forced as Mood) : null;
    const cycling = forced === "cycle";
    const CYCLE_DWELL = 10;

    let mood: Mood = pinned ?? "clear";
    let prevMood: Mood = mood;
    let fade = 1; // 0 mid-change, 1 settled
    let dwell = pinned ? Infinity : cycling ? CYCLE_DWELL : dwellFor(wrnd);
    // Set once the weather has been driven by hand, which is the signal that
    // somebody is looking AT it: the road then reaches its state in seconds
    // instead of over the half minute the weather itself takes.
    let inspecting = forced !== null;

    /** `n` steps the weather on. Same guard as the pane's fullscreen shortcut:
     *  stay out of the way of anything being typed into. */
    function onWeatherKey(e: KeyboardEvent) {
      if (e.key !== "n" && e.key !== "N") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
        return;
      }
      inspecting = true;
      prevMood = mood;
      mood = nextMood(mood, wrnd);
      dwell = pinned ? Infinity : cycling ? CYCLE_DWELL : dwellFor(wrnd);
      fade = 0;
    }
    window.addEventListener("keydown", onWeatherKey);

    // `?zeppelin=fly` keeps an airship in the sky, `?zeppelin=burn` sets each one
    // alight as it crosses the middle: the same kind of pin as `?weather=`.
    const zepPin = new URLSearchParams(window.location.search).get("zeppelin");
    const zepView = (haze = 0): ZepView => ({
      off: scroll * ZEP_PAR,
      bw,
      ground: HORIZON + 1,
      horizon: HORIZON,
      motion,
      haze,
    });

    /** `z` sends another airship over, up to a sky's worth. */
    function onZeppelinKey(e: KeyboardEvent) {
      if (e.key !== "z" && e.key !== "Z") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) {
        return;
      }
      if (addZeppelin(fleet, atlas, zepView(), Math.random, false)) zepAt = clock;
    }
    window.addEventListener("keydown", onZeppelinKey);

    /**
     * Touching an airship sets it alight. `pointerdown` rather than `click`: the CRT
     * screen over the pane forwards pointer events to the canvas beneath it, and a
     * click is not one of them. The point goes through the same crop the frame is
     * magnified with, so it lands on the buffer pixel that is under it.
     */
    const onZeppelinPoint = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const x = crop.sx + ((e.clientX - r.left) / r.width) * crop.sw;
      const y = crop.sy + ((e.clientY - r.top) / r.height) * crop.sh;
      const view = zepView();
      // Last drawn is on top, so it is the one under the finger.
      for (let i = fleet.length - 1; i >= 0; i--) {
        if (hitZeppelin(fleet[i], x, y, view)) {
          ignite(fleet[i]);
          return;
        }
      }
    };
    el.addEventListener("pointerdown", onZeppelinPoint);

    // ---- frame state ----
    let clock = 0; // seconds of playback: weather, moon and every wobble
    let scroll = 0; // the near layer's travel, in buffer pixels
    let speed = 0; // eased, px/s
    let brakeRate = 0; // px/s², set on the frame the music stops
    let wheel = 0; // wheel frame accumulator
    /**
     * How far up the pop-up headlights are, 0 flush to 1 raised.
     *
     * They come up when the music starts and go back down when it stops, which is
     * the one thing on the car that says it has been switched off rather than merely
     * parked. Linear, not eased: a pop-up lamp is a motor running at one speed.
     *
     * The BEAM goes with them — see `paintCar`. A lamp lying flush while its light
     * still falls down the road is the one detail on this sprite that can argue with
     * the rest of the frame.
     */
    let lampUp = 0;
    /**
     * How far the driver's door is open, 0 shut to 1 open.
     *
     * It opens once the car has come to rest with its lamps down, and on play it
     * shuts before the car pulls away: the car holds at the edge of frame until it
     * has, because a door swinging shut on a moving car reads as one left open.
     */
    let doorOpen = 0;
    /**
     * How far the car has dropped behind its mark, in buffer pixels.
     *
     * The camera is NOT welded to the car. When the music stops the shot coasts on
     * a little further than the car does, so the car slides back toward the left
     * edge of frame; on play it accelerates back up to its mark. That asymmetry is
     * the only thing in the scene that says the car is being driven rather than
     * parked in front of a moving backdrop — held at a third of the way in no
     * matter what happens, it is a sprite with scenery behind it.
     */
    let lag = 0;
    /** The slide back's spring, and the time it takes: a quarter period, undamped. */
    const SLIDE_K = 5;
    const SLIDE_S = Math.PI / 2 / Math.sqrt(SLIDE_K);
    let lagVel = 0; // px/s — a spring, so both ends of the travel start from rest
    let coasting = false; // still sliding back, so the frame loop must stay awake
    /**
     * What the brakes leave behind: rubber on the tarmac, and smoke off the tyres.
     *
     * Both are anchored in WORLD x (`u`), never in screen x, because a car brakes on
     * a patch of road and not on a patch of the screen — the marks have to sit still
     * on the tarmac and scroll away with it. Spawned once, on the frame the music
     * stops, and only if the car was travelling fast enough to have something to
     * lose.
     */
    let skids: { wx: number; u: number; len: number; born: number; heat: number; live: boolean }[] =
      [];
    let puffs: { u: number; y: number; t: number; life: number; r: number; rise: number }[] = [];
    let wasActive = true; // to catch the one frame the music stops on
    let brakeHeat = 0; // 0 unless the brakes are on; how hard the stop is while they are
    let puffAcc = 0; // spare seconds between puffs, so the rate is frame-independent
    const SKID_LIFE = 7; // seconds of rubber, which outlasts the smoke by plenty
    let pulse = 0; // beat kick, decays
    let level = 0; // eased overall energy
    let lastBeat = -1;
    let flash = 0; // lightning, decays
    let snowPack = 0; // 0..1 snow settled on the road, slow to arrive and to go
    let boltAt = -99;
    /**
     * How far away the current strike is: 0 behind the city, 1 among it, 2 in front.
     *
     * One flash painted over the finished frame lights the sky, the buildings, the
     * road and the car by the same amount, which is the one thing distance never
     * does — and it is why the old lightning read as a white rectangle rather than
     * as weather. A strike now belongs to a layer: a far one lights the sky and
     * leaves the towers as silhouettes in front of it, a near one washes everything.
     */
    let boltDepth = 0;
    let bolt: { x: number; y: number }[] = [];
    // One at a time, and only ever in a clear sky. Null when there isn't one.
    let meteor: {
      x: number;
      y: number;
      dir: 1 | -1;
      speed: number;
      life: number;
      bright: number;
      t: number;
    } | null = null;
    let meteorAt = -99;
    /**
     * A single aircraft light, crossing the whole sky over half a minute.
     *
     * The quietest event the scene has: two pixels, one of which blinks. It is here
     * because an empty road wants company that does not arrive — something moving
     * far enough away to be no company at all. Nothing about it reacts to the
     * music, and it takes long enough to cross that noticing it is luck.
     */
    let plane: { x: number; y: number; dir: 1 | -1; t: number; life: number } | null = null;
    let planeAt = -99;
    /**
     * A train on an elevated line, crossing between the two skylines.
     *
     * The city is scenery: it scrolls, its windows come and go on the beat, and
     * nothing in it ever goes anywhere. A train is the one thing that can be seen
     * to have a destination, which is what makes an empty road at night read as
     * empty rather than as unpopulated — somebody is out there, going home, and
     * the shot is not going with them.
     *
     * Drawn between the far city and the near one, so the near towers cut across
     * it: that is what puts it in the city instead of in front of it. No viaduct
     * — a permanent structure across the skyline for the sake of one event every
     * few minutes buys nothing, and a lit strip at that height reads as elevated
     * on its own.
     */
    let train: { x: number; dir: 1 | -1; cars: number; speed: number } | null = null;
    let trainAt = -99;
    /**
     * A real building, crossing the city now and then.
     *
     * Every tower in this skyline is generated, which is what lets it run forever —
     * and it is also why none of it is anywhere. A landmark is the exception: three
     * Finnish structures drawn as themselves, passing at their own parallax between
     * the far city and the near one, so the near towers cut across their feet and
     * they stand IN the place rather than in front of it. One at a time, minutes
     * apart, and never the same one twice running — somewhere you recognise is only
     * worth anything if it is a surprise.
     *
     * Near-silhouettes with a lit deck and an aircraft light, not postcards: the
     * point is that this city has a skyline of its own, not that a photograph of
     * Tampere has been dropped into it.
     */
    let landmark: { name: string; x: number } | null = null;
    let landmarkAt = -99;
    let landmarkPick = -1;
    const LANDMARK_PAR = 0.15; // between the far city's 0.08 and the near one's 0.22
    const LANDMARK_BASE = HORIZON + 2; // its feet, between the two skylines' bases
    /**
     * An airship, crossing every few minutes; about one in four of them catches fire
     * and comes apart over the city (drive-zeppelin.ts). Never alongside a landmark:
     * the sky is not a parade.
     *
     * Behind the far city, not among the landmarks. At their parallax a loud track
     * swept it across the whole frame in eight seconds, which is no speed for an
     * airship, and carried the wreck off the left edge before it came down.
     */
    const ZEP_PAR = 0.05;
    let fleet: Zeppelin[] = [];
    let zepAt = -99;
    /** The part of the buffer on screen, as of the last frame: where a touch lands. */
    const crop = { sx: 0, sy: 0, sw: 1, sh: 1 };

    const RAIN = 300;
    const rainD = Array.from({ length: RAIN }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: Math.random(),
    }));
    const SNOW = 130;
    const snowD = Array.from({ length: SNOW }, () => ({
      x: Math.random(),
      y: Math.random(),
      z: Math.random(),
      ph: Math.random() * Math.PI * 2,
    }));

    // ---- the wet road ----

    /** The tarmac: from the near lip of the verge down to the bottom of the frame.
     *  Everything that happens ON the road is placed in this band. */
    const ROAD_TOP = RAIL_Y + 2;
    const ROAD_DEPTH = bh - 1 - ROAD_TOP;

    /**
     * How fast a row of road travels, as a multiple of the scroll.
     *
     * The road is seen almost edge-on, so its depth is its ROWS: the bottom of the
     * frame is a metre from the camera and the verge is a street away. A splash is
     * a mark on a surface, so it has to move at the rate of the surface it is on —
     * near the kerb that is faster than the car, out by the verge it barely crawls.
     * The curve is fitted to the furniture already on the road: 1.0 at the car's
     * contact line, ~1.35 at the cat's eyes, and a slow far edge.
     */
    const roadPar = (z: number) => 0.42 + z * 0.55 + z * z * 0.4;

    /**
     * Standing water, as a field over the tarmac rather than as objects.
     *
     * Rain does not wet a road evenly: it collects in the ruts and along the low
     * side, and the dry-ish crown between them stays dark. A hash over a patch of
     * ROAD (not of screen) says which is which, so a patch keeps its water while it
     * scrolls past — and the splashes get most of their variety from whether they
     * land in it.
     *
     * TWO grids, at coprime-ish periods, rather than one: a single grid of cells put
     * its wet patches on a lattice, and because each row band scrolls at its own rate
     * that lattice sheared — the splashes it brightened came out in straight diagonal
     * chains across the tarmac, which is the most artificial thing a road can do. Two
     * fields summed have no lattice left to see.
     */
    const PUD_W = 26; // world pixels per patch
    const PUD_ROWS = 5; // rows per patch — a puddle lies at a depth, not across one
    const puddleAt = (u: number, y: number) => {
      const r = y - ROAD_TOP;
      return (
        noise(Math.floor(u / PUD_W), Math.floor(r / PUD_ROWS)) * 0.55 +
        noise(Math.floor(u / 61) + 977, Math.floor(r / 9) + 31) * 0.45
      );
    };

    /**
     * Rain hitting the road: one entry per impact, alive for a fraction of a second.
     *
     * A pool with independent lives, NOT a set stamped out on a timer. The splashes
     * used to be eighteen dots reseeded every 140ms, and a set that begins and ends
     * on the same frame reads as a pattern blinking rather than as rain — the eye
     * finds the rhythm long before it finds the water. Every impact here is born
     * when it is born and dies when it is done.
     *
     * Anchored in WORLD x like the skid marks, with the scroll rate of the row it
     * landed on, so the field of them fans out into depth instead of sliding along
     * as one sheet.
     */
    const SPLASH = 200;
    type Splash = {
      /** Where on the road it landed, and the rate that row travels at. */
      u: number;
      par: number;
      y: number;
      /** 0 at the far verge, 1 at the bottom of the frame. */
      z: number;
      /** Seconds since impact; negative is a free slot. */
      t: number;
      life: number;
      /** 1 if it landed in standing water: a bigger, brighter, longer ring. */
      pud: number;
      /** Pixels the crown is blown over, from the gust that dropped it. */
      lean: number;
    };
    const splashes: Splash[] = Array.from({ length: SPLASH }, () => ({
      u: 0,
      par: 1,
      y: 0,
      z: 0,
      t: -1,
      life: 0,
      pud: 0,
      lean: 0,
    }));
    let splashNext = 0; // ring cursor — the pool is a queue, so nothing is searched
    let splashAcc = 0; // spare seconds, so the rate is frame-rate independent

    // ---------- painters ----------

    /** Sky in bands rather than one gradient: a hard step between colours is
     *  what a low-colour machine could put on screen, and it gives the lightning
     *  something to bite on. */
    function paintSky(g: CanvasRenderingContext2D, sky: Sky) {
      const BANDS = 16;
      for (let i = 0; i < BANDS; i++) {
        const t = i / (BANDS - 1);
        const y = Math.round(HORIZON * (1 - t));
        const nextY = i === BANDS - 1 ? 0 : Math.round(HORIZON * (1 - (i + 1) / (BANDS - 1)));
        // Squared falloff: the city's glow is a horizon effect — thin and
        // bright, not half the sky.
        const k = t * t;
        g.fillStyle = rgb([
          mix(sky.horizon[0], sky.top[0], k),
          mix(sky.horizon[1], sky.top[1], k),
          mix(sky.horizon[2], sky.top[2], k),
        ]);
        g.fillRect(0, nextY, bw, y - nextY + 1);
      }
    }

    function paintStars(g: CanvasRenderingContext2D, sky: Sky, treble: number) {
      const a = sky.stars * (1 - sky.haze * 0.6);
      if (a < 0.04) return;
      for (const s of stars) {
        // Twinkle is per-star and driven by the top of the spectrum, where a
        // hi-hat lives — the sky ticks with the pattern.
        const tw = 0.55 + 0.45 * Math.sin(clock * (1 + s.b * 3) + s.b * 40);
        const bright = a * (0.35 + s.b * 0.65) * (tw + treble * 0.5);
        if (bright < 0.05) continue;
        g.fillStyle = `rgba(220,240,255,${Math.min(1, bright)})`;
        g.fillRect(Math.round(s.x * bw), Math.round(s.y), 1, 1);
      }
    }

    /**
     * A shooting star, when there is a sky to see one in.
     *
     * Gated the way the lightning is: it needs the conditions (a sky with stars
     * in it, so the cloudy moods never get one), a gap since the last, and to win
     * a roll — otherwise the rare thing becomes the regular thing and stops being
     * worth catching. It is NOT on the beat: the storm belongs to the music, a
     * meteor belongs to the sky.
     *
     * Drawn as whole-pixel steps, two across for one down, for the same reason
     * the rain is: a fractional slope at this resolution gives a stair with an
     * uneven tread, which reads as a dotted line rather than as something moving
     * fast in a straight line.
     */
    function paintMeteor(g: CanvasRenderingContext2D) {
      if (!meteor) return;
      const t = meteor.t / meteor.life;
      // In and out rather than on and off — a streak that pops is a dropped frame.
      const a = Math.sin(Math.PI * t) * meteor.bright;
      if (a < 0.03) return;
      const hx = meteor.x + meteor.dir * meteor.speed * meteor.t;
      const hy = meteor.y + meteor.speed * 0.5 * meteor.t;
      if (hy > HORIZON - 22) return;
      const tail = Math.round(4 + a * 7);
      for (let k = tail; k >= 0; k--) {
        const px = Math.round(hx - meteor.dir * k * 2);
        const py = Math.round(hy - k);
        if (px < -2 || px >= bw || py < 0) continue;
        const fall = 1 - k / (tail + 1);
        g.fillStyle =
          k === 0
            ? `rgba(255,255,255,${Math.min(1, a * 1.2)})`
            : `rgba(210,232,255,${a * fall * 0.7})`;
        // Three across per step, not one: the steps are two apart, so a single
        // pixel each leaves them touching at the corners and the streak reads as
        // a dotted line. Overlapping by a column makes it one mark travelling.
        g.fillRect(meteor.dir > 0 ? px : px - 2, py, 3, 1);
      }
    }

    /** The aircraft: a steady lamp and a red beacon that blinks over it. Drawn with
     *  the stars because that is how far away it is. */
    function paintPlane(g: CanvasRenderingContext2D, sky: Sky) {
      if (!plane) return;
      const across = (plane.t / plane.life) * (bw + 8);
      const x = Math.round(plane.dir > 0 ? plane.x + across : plane.x - across);
      const y = Math.round(plane.y);
      if (x < 0 || x >= bw) return;
      // It fades with the cloud the same way the stars do — it is behind the same air.
      const a = clamp01(sky.stars * 0.9);
      if (a < 0.05) return;
      g.fillStyle = `rgba(220,228,255,${0.5 * a})`;
      g.fillRect(x, y, 1, 1);
      if (Math.sin(plane.t * 2.6) > 0.72) {
        g.fillStyle = `rgba(255,80,90,${0.85 * a})`;
        g.fillRect(x - plane.dir, y, 1, 1);
      }
    }

    /**
     * The landmark, and the obstruction light on top of it.
     *
     * The lamp is on for a moment and off for a second and a bit — an aircraft light,
     * not a blinking sign. Both frames are the same building; only the lamp differs,
     * so nothing about the structure flickers.
     */
    function paintLandmark(g: CanvasRenderingContext2D) {
      if (!landmark) return;
      const r = atlas.rect(landmark.name);
      if (!r) return;
      const x = Math.round(landmark.x);
      if (x > bw || x + r.w < 0) return;
      const dark = atlas.frames(landmark.name) > 1 && clock % 1.6 > 0.45;
      drawSprite(g, atlas, landmark.name, x, LANDMARK_BASE - r.h, dark ? 1 : 0);
    }

    /** The train: carriages of lit windows, and nothing else. At this distance a
     *  train IS its windows — a row of warm dashes travelling level through a city
     *  that only moves sideways — so the body is barely darker than the sky it
     *  crosses and the light does all the work. */
    function paintTrain(g: CanvasRenderingContext2D, sky: Sky) {
      if (!train) return;
      const y = HORIZON - 7;
      // Warm against the city's magenta and cyan: sodium light through glass, the
      // same colour the filling station and the lit windows use.
      const lit = 0.5 + sky.haze * 0.3;
      // `train.x` is the nose; the carriages trail back from it, whichever way it
      // is going. Anchoring the array's first car instead put the headlamp on the
      // back of the train half the time.
      for (let c = 0; c < train.cars; c++) {
        const x0 = Math.round(train.dir > 0 ? train.x - 11 - c * 13 : train.x + 2 + c * 13);
        if (x0 + 11 < 0 || x0 > bw) continue;
        // The body: a shade under the horizon, so it is an object and not a hole.
        g.fillStyle = rgb(
          [sky.horizon[0] * 0.32, sky.horizon[1] * 0.28, sky.horizon[2] * 0.42],
          0.95,
        );
        g.fillRect(x0, y, 11, 5);
        // Windows: three to a carriage, one pixel each, and the odd one out — a
        // train with every window lit is a diagram. Two-pixel windows at this
        // pitch ran together into one warm bar the length of the train, which read
        // as a lit girder rather than as carriages. Which window is dark comes off
        // the world hash, so it does not crawl along the train as it goes.
        for (let i = 0; i < 3; i++) {
          if (noise(c * 7 + i, train.cars) < 0.18) continue;
          g.fillStyle = `rgba(255,206,138,${lit})`;
          g.fillRect(x0 + 2 + i * 3, y + 1, 1, 2);
        }
        // The underside catching the light it throws, and the roof line.
        g.fillStyle = `rgba(255,206,138,${lit * 0.18})`;
        g.fillRect(x0, y + 4, 11, 1);
        g.fillStyle = `rgba(${sky.horizon[0] | 0},${sky.horizon[1] | 0},${sky.horizon[2] | 0},0.25)`;
        g.fillRect(x0, y, 11, 1);
      }
      // The headlamp, at the nose.
      const nose = Math.round(train.dir > 0 ? train.x : train.x - 2);
      if (nose > -2 && nose < bw) {
        g.fillStyle = `rgba(255,240,210,${0.7 * lit})`;
        g.fillRect(nose, y + 2, 2, 1);
      }
    }

    /** Bake the disc a pixel at a time: the terminator is a curve on a grid this
     *  coarse, and compositing two arcs at 22 pixels across gives a soft grey
     *  edge where the picture wants a hard one. */
    function bakeMoon(phase: number) {
      if (!moonCtx) return;
      moonCtx.clearRect(0, 0, moonCnv.width, moonCnv.height);
      for (let y = -MOON_R; y < MOON_R; y++) {
        for (let x = -MOON_R; x < MOON_R; x++) {
          // Pixel centres, not corners — see the canvas sizing above.
          const nx = (x + 0.5) / MOON_R;
          const ny = (y + 0.5) / MOON_R;
          if (nx * nx + ny * ny > 1) continue;
          const lit = moonLit(nx, ny, phase);
          let shade = lit ? 1 : 0.12; // earthshine keeps the dark limb present
          if (lit) {
            for (const [mx, my, mr] of MARIA) {
              const d = Math.hypot(nx - mx, ny - my);
              if (d < mr) shade -= 0.22 * (1 - d / mr);
            }
            // Limb darkening — without it the disc reads as a flat sticker.
            shade -= 0.18 * (nx * nx + ny * ny);
          }
          const v = Math.max(0, Math.min(1, shade));
          moonCtx.fillStyle = `rgb(${(228 * v + 14) | 0},${(224 * v + 16) | 0},${(238 * v + 30) | 0})`;
          moonCtx.fillRect(x + MOON_R, y + MOON_R, 1, 1);
        }
      }
    }

    function paintMoon(
      g: CanvasRenderingContext2D,
      sky: Sky,
      cx: number,
      cy: number,
      phase: number,
    ) {
      const bright = sky.moon * (1 - sky.haze * 0.45);
      if (bright < 0.05) return;
      const key = Math.round(phase * 96);
      if (key !== moonBaked) {
        bakeMoon(phase);
        moonBaked = key;
      }
      // Halo: wider and softer through cloud, tighter and brighter as the track
      // gets loud — the only thing the moon reacts to.
      const haloR = MOON_R * (2.2 + sky.haze * 2.4 + level * 0.9);
      const halo = g.createRadialGradient(cx, cy, MOON_R * 0.6, cx, cy, haloR);
      halo.addColorStop(0, `rgba(190,220,255,${0.3 * bright})`);
      halo.addColorStop(0.45, `rgba(150,120,255,${0.12 * bright})`);
      halo.addColorStop(1, "rgba(120,90,255,0)");
      g.fillStyle = halo;
      g.fillRect(cx - haloR, cy - haloR, haloR * 2, haloR * 2);
      g.globalAlpha = bright;
      g.drawImage(moonCnv, cx - MOON_R, cy - MOON_R);
      g.globalAlpha = 1;
    }

    /** Cloud as banks of flat-bottomed columns from a sampled sine sum, so it
     *  costs a few dozen rectangles and tiles forever. */
    function paintClouds(g: CanvasRenderingContext2D, sky: Sky) {
      if (sky.haze < 0.12) return;
      const drift = scroll * 0.012;
      for (let band = 0; band < 3; band++) {
        const baseY = 12 + band * 13;
        const a = sky.haze * (0.3 - band * 0.06);
        g.fillStyle = `rgba(${28 + band * 6},${14 + band * 4},${48 + band * 8},${a})`;
        for (let x = 0; x < bw; x += 2) {
          const u = (x + drift * (1 + band * 0.4)) * 0.035;
          const top =
            baseY +
            Math.sin(u + band) * 5 +
            Math.sin(u * 2.7 + band * 3) * 3 +
            Math.sin(u * 0.6) * 4;
          g.fillRect(x, Math.round(top), 2, Math.round(16 - band * 3));
        }
      }
    }

    /** One tiling strip of towers, drawn twice so it never runs out. */
    function paintSkyline(
      g: CanvasRenderingContext2D,
      layer: Layer,
      factor: number,
      baseY: number,
      near: [number, number, number],
      farC: [number, number, number],
      sky: Sky,
      lit: boolean,
      vu: number[],
      mid: number,
      /**
       * How far away this layer reads, 0..1 — aerial perspective.
       *
       * Distance does not darken, it WASHES OUT: a far tower loses contrast
       * against the sky it stands in, and that lost contrast is what the eye reads
       * as distance. Every layer sat in the same register before, so the city was
       * one busy wall and no amount of detail behind it read as depth. Mixing each
       * tower toward the sky behind it — more with distance, and more again in
       * haze — buys the hierarchy back, and it does it by REMOVING contrast rather
       * than adding anything to look at.
       */
      depth: number,
    ) {
      // Each tower carries its own `shade` (0..1 near→far within its layer), so a
      // back tower in the mid city hazes more than a front one: depth inside a
      // layer, not just between them.
      const wash = (shade: number) => clamp01(depth * (0.42 + sky.haze * 0.5) * (1.25 - shade));
      const off = -(((scroll * factor) % layer.span) + layer.span) % layer.span;
      // As many copies of the strip as the buffer is wide enough to need. A fixed
      // two passes was right while the buffer was narrower than the strip and
      // left the right-hand columns of a letterbox pane empty once it was not.
      for (let ox = off; ox <= bw; ox += layer.span) {
        for (const t of layer.towers) {
          const sx = Math.round(ox + t.x);
          if (sx + t.w < 0 || sx > bw) continue;
          const dimming = 1 - sky.haze * 0.35;
          const w0 = wash(t.shade);
          g.fillStyle = rgb([
            mix(mix(farC[0], near[0], t.shade) * dimming, sky.horizon[0], w0),
            mix(mix(farC[1], near[1], t.shade) * dimming, sky.horizon[1], w0),
            mix(mix(farC[2], near[2], t.shade) * dimming, sky.horizon[2], w0),
          ]);
          const topY = baseY - t.h;
          g.fillRect(sx, topY, t.w, t.h);

          if (t.crown >= 0) {
            const name = CROWN_NAMES[t.crown];
            const r = atlas.rect(name);
            if (r) {
              const cx = sx + Math.round((t.w - r.w) / 2);
              drawSprite(g, atlas, name, cx, topY - r.h);
              // The mast carries an aircraft light: the one red in the scene,
              // and slow enough to notice rather than to flicker.
              if (name === "crownMast" && Math.sin(clock * 1.6 + t.x) > 0.4) {
                g.fillStyle = "rgba(255,60,90,0.9)";
                g.fillRect(cx + ((r.w / 2) | 0), topY - r.h - 1, 1, 1);
              }
            }
          }
          if (!lit) continue;

          for (const win of t.windows) {
            const chLevel = vu.length ? vu[win.ch % vu.length] : 0;
            // Every window has its own threshold, so a loud channel lights a
            // block of a tower rather than switching all of it at once.
            if (win.bias > 0.22 + chLevel * 0.6) continue;
            // Lights wash out with distance too, or a far tower stays a grid of
            // hard dots on a soft silhouette.
            g.globalAlpha = Math.min(1, (0.35 + chLevel * 0.6) * (1 - sky.haze * 0.5) * (1 - w0));
            // One hue per tower; the mixed towers (hue 2) split per window, and
            // a few windows everywhere burn the old sodium yellow.
            const hue = win.bias > 0.94 ? 2 : t.hue === 2 ? (win.bias < 0.5 ? 0 : 1) : t.hue;
            g.fillStyle = WINDOW_HUES[hue];
            g.fillRect(sx + win.dx, topY + win.dy, 1, 2);
          }
          g.globalAlpha = 1;

          for (const sign of t.signs) {
            const name = SIGN_NAMES[sign.sprite];
            const r = atlas.rect(name);
            if (!r) continue;
            const x = sx + sign.dx;
            const y = topY + sign.dy;
            // A dark sign is a panel, not a light: the box it is mounted in, a
            // shade lighter than the tower so it reads as an object on the wall.
            // Most of them are these, and that is what makes the lit ones land.
            const panel = () => {
              g.fillStyle = rgb(
                [
                  mix(near[0], sky.horizon[0], w0) + 6,
                  mix(near[1], sky.horizon[1], w0) + 4,
                  mix(near[2], sky.horizon[2], w0) + 10,
                ],
                1 - w0 * 0.4,
              );
              g.fillRect(x, y, r.w, r.h);
            };
            if (sign.dead) {
              panel();
              continue;
            }
            // Every so often one shorts out: a second of stuttering, a second
            // fully out, then it simply comes back — a tube striking is instant,
            // and fading it in would be the one part of this that never happens.
            //
            // Derived from the clock and the sign's own phase rather than picked
            // and tracked, which is what keeps it free: no state, no bookkeeping,
            // and the phase spread means no two signs in the city ever go at the
            // same moment. Once every 260 seconds each, so with a dozen lit on
            // screen something fails every twenty seconds or so — often enough to
            // catch, rare enough that it is never the thing you are watching.
            const fu = (clock + sign.phase * 41) % 260;
            const shorting = fu < 2.2;
            // The tail of the fault: out cold, and the panel is all that is left.
            if (shorting && fu > 1.3) {
              panel();
              continue;
            }
            // The stutter. Fast, uneven, and off more than it is on.
            if (shorting && Math.sin(fu * 47) < 0.1) {
              panel();
              continue;
            }
            const blink = Math.sin(clock * sign.rate + sign.phase);
            if (blink < -0.8) continue; // a dead beat in the tube
            // Half power through the stutter: a tube that is going does not come
            // back at full brightness between coughs.
            const glow = (0.4 + 0.35 * Math.max(0, blink) + mid * 0.45) * (shorting ? 0.45 : 1);
            g.fillStyle = `rgba(${sign.hue === 0 ? "255,59,212" : "57,246,255"},${Math.min(0.3, glow * 0.2)})`;
            g.fillRect(x - 1, y - 1, r.w + 2, r.h + 2);
            // Frame 1 is the sign with sections failing — it flickers on the
            // downbeat of its own blink, not on every frame, and it is all a
            // shorting sign has left to show.
            const failing = (shorting || blink < -0.55) && atlas.frames(name) > 1;
            drawSprite(g, atlas, name, x, y, failing ? 1 : 0, sign.hue);
          }
        }
      }
    }

    /** Signs are what a wet road has to reflect, so they are collected while the
     *  skyline is drawn and smeared downward once the tarmac is down. */
    const reflections: { x: number; w: number; colour: string; glow: number }[] = [];

    function collectReflections(layer: Layer, factor: number, mid: number) {
      reflections.length = 0;
      const off = -(((scroll * factor) % layer.span) + layer.span) % layer.span;
      for (let ox = off; ox <= bw; ox += layer.span) {
        for (const t of layer.towers) {
          const sx = Math.round(ox + t.x);
          if (sx + t.w < 0 || sx > bw) continue;
          for (const sign of t.signs) {
            if (sign.dead) continue; // an unlit panel has nothing to reflect
            const r = atlas.rect(SIGN_NAMES[sign.sprite]);
            if (!r) continue;
            const blink = Math.sin(clock * sign.rate + sign.phase);
            if (blink < -0.8) continue;
            // Narrower than the sign, and quieter the taller the sign is. A
            // reflection is a suggestion of a light source, not a copy of it: the
            // kana columns are 25 pixels of lit tube, and smearing all of that
            // down the tarmac put wavy teal slabs across the far lane.
            const width = Math.min(r.w, 4);
            reflections.push({
              x: sx + sign.dx + Math.round((r.w - width) / 2),
              w: width,
              colour: sign.hue === 0 ? "255,59,212" : "57,246,255",
              glow: (0.5 + 0.5 * Math.max(0, blink) + mid * 0.3) * (8 / (4 + r.h * 0.5)),
            });
          }
        }
      }
    }

    function paintRoad(g: CanvasRenderingContext2D, sky: Sky) {
      // Asphalt: darkest at the horizon, opening up toward the camera where the
      // car's own light reaches it.
      const road = g.createLinearGradient(0, HORIZON, 0, bh);
      road.addColorStop(0, "#120a1e");
      road.addColorStop(0.35, "#0d0714");
      road.addColorStop(1, "#16091f");
      g.fillStyle = road;
      g.fillRect(0, HORIZON, bw, bh - HORIZON);

      // The city's glow bleeding onto the far edge of the tarmac.
      const bleed = g.createLinearGradient(0, HORIZON, 0, HORIZON + 22);
      bleed.addColorStop(0, `rgba(${sky.horizon.map((c) => c | 0).join(",")},0.5)`);
      bleed.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = bleed;
      g.fillRect(0, HORIZON, bw, 22);

      // Reflections: a wet road doubles the city, a dry one only hints at it.
      if (sky.wet <= 0.05) return;
      const len = Math.round(6 + sky.wet * 22);
      const shimmer = (clock * 3) | 0; // the surface moves in steps, not per frame
      for (const r of reflections) {
        for (let i = 0; i < len; i++) {
          const t = i / len;
          const a = (1 - t) * (1 - t) * 0.44 * sky.wet * r.glow;
          if (a < 0.02) continue;
          // The smear wanders with the surface water instead of falling straight.
          const jitter = Math.round(Math.sin(i * 0.7 + clock * 3 + r.x) * (1 + sky.wet * 1.5));
          g.fillStyle = `rgba(${r.colour},${a})`;
          // Broken up across its width rather than drawn as a bar: water carries a
          // light in pieces, and an unbroken column of it reads as a solid object
          // lying on the road.
          for (let c = 0; c < r.w; c++) {
            if (noise(r.x + c, i * 3 + shimmer) < 0.34) continue;
            g.fillRect(r.x + jitter + c, HORIZON + 2 + i, 1, 1);
          }
        }
      }
    }

    /**
     * The strip between the city's feet and the roadside — and the part of the
     * picture the route owns. Drawn per column against the route map, so a
     * bridge joint scrolls past like everything else: on a street stretch it is
     * shopfronts, on a bridge it is the water the road is crossing, on a
     * highway it is dark ground with distant traffic. The roadside furniture
     * changes with it — guardrail, bridge railing, concrete barrier.
     */
    function paintBand(g: CanvasRenderingContext2D, sky: Sky) {
      const top = HORIZON + 1;
      const depth = RAIL_Y - top;
      const base = scroll * 0.6;

      for (let x = 0; x < bw; x += 2) {
        const u = base + x;
        const kind = routeAt(route, ROUTE_SPAN, u).kind;
        if (kind === "bridge") {
          // Water. The ripples move on their own clock, not the road's — the
          // river is not driving anywhere.
          g.fillStyle = "#0a0e22";
          g.fillRect(x, top, 2, depth);
          const cell = (u * 2654435761) & 0xffff;
          for (let y = 1; y < depth; y += 2) {
            const ph = Math.sin(clock * 1.3 + (cell % 7) + y * 1.7 + x * 0.11);
            if (ph > 0.55) {
              g.fillStyle = `rgba(90,110,200,${0.12 + (y / depth) * 0.1})`;
              g.fillRect(x, top + y, 2, 1);
            }
          }
          // Rail: an open railing rather than the street's solid rail.
          g.fillStyle = "#2a1a3e";
          g.fillRect(x, RAIL_Y, 2, 1);
          if (((u | 0) & 7) < 2) g.fillRect(x, RAIL_Y - 2, 1, 2); // baluster
        } else if (kind === "highway") {
          // Embankment falling away to far lanes; sparse opposing traffic.
          g.fillStyle = "#0c0714";
          g.fillRect(x, top, 2, depth);
          const cell = ((u / 6) | 0) * 2654435761;
          if ((cell & 31) === 3) {
            // On the far lane's line, not at a random height: scattered dots read
            // as stray pixels, a run of them at one height reads as traffic.
            g.fillStyle = "rgba(255,110,80,0.45)";
            g.fillRect(x, top + depth - 3, 2, 1);
          }
          // Concrete barrier where the others have a rail.
          g.fillStyle = "#38304a";
          g.fillRect(x, RAIL_Y - 1, 2, 3);
          g.fillStyle = "#55506e";
          g.fillRect(x, RAIL_Y - 1, 2, 1);
          if ((u | 0) % 24 < 2) {
            g.fillStyle = "rgba(255,196,120,0.8)"; // barrier reflector
            g.fillRect(x, RAIL_Y, 1, 1);
          }
        } else {
          // Street: a dark mass, and nothing else.
          //
          // This strip is the furthest GROUND in the picture, sitting on the
          // horizon under towers that wash out with distance, so it belongs to the
          // haze rather than to the detail budget. It used to carry lights at random
          // heights in three colours and a strand of paper lanterns; at this
          // resolution that is confetti — unidentifiable shapes in unexplained
          // colours, which read as artifacts. A lit window is also a promise: it
          // says there is a building there, and there is not. If this band ever
          // gets light again it should come from something you can see — a gas
          // station, a shuttered shop — passing as an event, not from a strip of
          // free-floating pixels.
          g.fillStyle = "#100820";
          g.fillRect(x, top, 2, depth);
          g.fillStyle = "#241536";
          g.fillRect(x, RAIL_Y, 2, 2);
          g.fillStyle = "rgba(120,90,180,0.35)";
          g.fillRect(x, RAIL_Y, 2, 1);
        }
      }

      // The band belongs to the haze. It is the furthest GROUND in the picture —
      // it sits on the horizon, under towers that now wash out with distance — so
      // without this it stayed the one crisp, contrasty stripe in the frame and
      // pulled the eye straight to it.
      const bandWash = 0.12 + sky.haze * 0.22;
      g.fillStyle = rgb(sky.horizon, bandWash);
      g.fillRect(0, top, bw, depth);

      // Bridge main cables: sagging between towers, drawn from the same grid
      // arithmetic that placed the towers so they always meet at the saddles.
      const towerR = atlas.rect("pylonTower");
      if (!towerR) return;
      const topOfTower = RAIL_Y - towerR.h;
      for (let x = 0; x < bw; x += 2) {
        const u = base + x;
        const seg = routeAt(route, ROUTE_SPAN, u);
        if (seg.kind !== "bridge") continue;
        const local = (((u - seg.start) % BRIDGE_TOWER_GAP) + BRIDGE_TOWER_GAP) % BRIDGE_TOWER_GAP;
        const t = local / BRIDGE_TOWER_GAP;
        const y = Math.round(topOfTower + 4 * (RAIL_Y - 8 - topOfTower) * t * (1 - t));
        g.fillStyle = "#3a2a54";
        g.fillRect(x, y, 2, 1);
        if ((local | 0) % 16 < 2 && y < RAIL_Y - 1) {
          g.fillStyle = "#241536"; // hanger down to the deck
          g.fillRect(x, y, 1, RAIL_Y - y);
        }
      }
    }

    /** The roadside furniture the route laid out — the layer the headlights
     *  sweep. The rail itself lives in paintBand, which knows the route. */
    function paintProps(g: CanvasRenderingContext2D, sky: Sky) {
      const off = -(((scroll * 0.6) % ROUTE_SPAN) + ROUTE_SPAN) % ROUTE_SPAN;

      for (let ox = off; ox <= bw; ox += ROUTE_SPAN) {
        for (const pr of props) {
          const sx = Math.round(ox + pr.x);
          if (sx < -24 || sx > bw + 24) continue;
          if (pr.kind === "pylonTower") {
            const r = atlas.rect("pylonTower");
            if (!r) continue;
            drawSprite(g, atlas, "pylonTower", sx - 2, RAIL_Y - r.h);
            // A beacon at the saddle, slow like the skyline masts.
            if (Math.sin(clock * 1.4 + pr.phase) > 0.3) {
              g.fillStyle = "rgba(255,60,90,0.9)";
              g.fillRect(sx, RAIL_Y - r.h - 1, 1, 1);
            }
            continue;
          }
          if (pr.kind === "gantry") {
            const r = atlas.rect("gantry", 0, pr.hue);
            if (!r) continue;
            // Its sign flickers like the city's, on its own phase.
            const failing = Math.sin(clock * 2.1 + pr.phase) < -0.6 && atlas.frames("gantry") > 1;
            drawSprite(g, atlas, "gantry", sx - 11, RAIL_Y - r.h, failing ? 1 : 0, pr.hue);
            continue;
          }
          if (pr.kind === "station") {
            const r = atlas.rect("station");
            if (!r) continue;
            const y = RAIL_Y - r.h + 2; // its forecourt sits just over the rail line
            // The one warm light in the scene, and the only one that comes from a
            // structure you can see. Everything else here is neon or moonlight, so
            // this reads as somewhere still open on an empty road — which is the
            // whole reason it exists. Drawn as light BEFORE the building, so the
            // canopy sits inside its own glow rather than on top of it.
            const cx = sx + r.w / 2;
            const warm = 0.5 + level * 0.2;
            const halo = g.createRadialGradient(cx, y + r.h, 2, cx, y + r.h, r.w * 0.9);
            halo.addColorStop(0, `rgba(255,206,138,${0.3 * warm})`);
            halo.addColorStop(0.55, `rgba(255,170,96,${0.12 * warm})`);
            halo.addColorStop(1, "rgba(255,150,70,0)");
            g.fillStyle = halo;
            g.fillRect(sx - 20, y - 6, r.w + 40, r.h + 26);
            drawSprite(g, atlas, "station", sx, y);
            // Its light on the road: a pool under the canopy, and a longer smear
            // when the tarmac is wet, the way the signs bleed.
            const reach = Math.round(10 + sky.wet * 22);
            for (let i = 0; i < reach; i++) {
              const t = i / reach;
              const a = (1 - t) * (1 - t) * (0.3 + sky.wet * 0.34) * warm;
              if (a < 0.02) continue;
              const spread = Math.round(r.w * (0.5 + t * 0.35));
              g.fillStyle = `rgba(255,190,120,${a})`;
              g.fillRect(Math.round(cx - spread / 2), RAIL_Y + 2 + i, spread, 1);
            }
            continue;
          }
          g.fillStyle = "#1b0f2a";
          g.fillRect(sx, RAIL_Y, 1, 4); // rail post
          if (pr.kind === "palm") {
            // Sway: two frames, stepped per palm rather than per frame, so a row
            // of them moves like trees and not like a flick-book.
            const frame = Math.sin(clock * 1.1 + pr.phase) > 0 || PALM_FRAMES < 2 ? 0 : 1;
            const r = atlas.rect("palm", frame);
            if (r) drawSprite(g, atlas, "palm", sx - 5, RAIL_Y - r.h, frame);
            continue;
          }
          if (pr.kind === "pylon") {
            const r = atlas.rect("pylon");
            if (r) drawSprite(g, atlas, "pylon", sx - 4, RAIL_Y - r.h);
            continue;
          }
          const r = atlas.rect("lamp", 0, pr.hue);
          if (!r) continue;
          const topY = RAIL_Y - r.h;
          drawSprite(g, atlas, "lamp", sx, topY, 0, pr.hue);
          // The cone the lamp drops onto the rail. Cloud thickens it, which is
          // the cheapest way to say the air has water in it.
          const colour = pr.hue === 0 ? "255,59,212" : "57,246,255";
          const glow = 0.7 + level * 0.3;
          const cone = g.createLinearGradient(0, topY, 0, RAIL_Y + 6);
          cone.addColorStop(0, `rgba(${colour},${0.34 * glow * (0.6 + sky.haze * 0.8)})`);
          cone.addColorStop(1, "rgba(0,0,0,0)");
          g.fillStyle = cone;
          g.fillRect(sx + 1, topY + 2, 11, RAIL_Y - topY + 4);
          // The tube itself, bright enough to be the light source it is drawing.
          g.fillStyle = `rgba(${colour},${Math.min(1, 0.8 + level * 0.2)})`;
          g.fillRect(sx + 3, topY + 1, 3, 2);
        }
      }
    }

    /** Lane dashes and the surface closest to the camera — the fastest thing in
     *  the frame, and where the speed actually reads. */
    function paintTarmac(g: CanvasRenderingContext2D) {
      const dashY = GROUND_Y + 9;
      const period = 26;
      const off = -(scroll % period);
      g.fillStyle = "rgba(210,180,255,0.32)";
      for (let x = off; x < bw; x += period) g.fillRect(Math.round(x), dashY, 10, 1);

      // Cat's eyes along the shoulder, moving faster than anything else in the
      // frame. They are what the speed actually reads off — a dashed line alone
      // is ambiguous about how fast it is going.
      const eyeY = bh - 6;
      const eyePeriod = 34;
      const eyeOff = -((scroll * 1.35) % eyePeriod);
      for (let x = eyeOff; x < bw; x += eyePeriod) {
        const px = Math.round(x);
        g.fillStyle = "rgba(255,196,120,0.75)";
        g.fillRect(px, eyeY, 2, 1);
        g.fillStyle = "rgba(255,150,60,0.18)";
        g.fillRect(px - 1, eyeY + 1, 4, 1);
      }

      // Streaks of surface texture running past. Sparse: they are there to give
      // the near tarmac something to move, and a dozen of them do that where two
      // dozen turned the bottom of the frame into hatching.
      for (let i = 0; i < 8; i++) {
        const lane = (i * 7919) % 13;
        const y = bh - 1 - lane;
        const sp = 1.5 + lane * 0.06;
        const x = ((-scroll * sp + i * 97) % (bw + 40)) - 20;
        g.fillStyle = `rgba(150,110,200,${0.035 + (lane / 13) * 0.05})`;
        g.fillRect(Math.round(x), y, Math.round(4 + lane * 0.7), 1);
      }
    }

    /** The car's left edge this frame: its mark a third in, less whatever ground it
     *  has lost. Everything the car owns — its rut, its glow, its beam — has to
     *  come off this and not off the mark, or the parts come apart as it slides. */
    const carLeft = () => Math.round(bw * 0.3 - lag);

    /**
     * The brakes go on: lay rubber under each wheel and light up the tyre smoke.
     *
     * Called once, on the frame the music stops. `v` is the speed it was carrying —
     * pausing a car that has already rolled to a stop leaves nothing behind, which
     * is why this is scaled by it rather than fired flat.
     */
    function startBrake(v: number) {
      brakeHeat = clamp01((v - 40) / 120);
      if (brakeHeat <= 0.05) {
        brakeHeat = 0;
        return;
      }
      const cx = carLeft();
      // Both wheels lock, and at this scale they lay the same line — so a mark per
      // wheel, and the eye joins them up.
      for (const wx of CAR_CONTACTS) {
        skids.push({ wx, u: scroll + cx + wx, len: 0, born: clock, heat: brakeHeat, live: true });
      }
      puffAcc = 0;
    }

    /**
     * Lay rubber and shed smoke for as long as the stop lasts.
     *
     * The marks GROW from the wheels rather than being stamped down whole: their
     * leading end tracks the tyre, so when the car comes to rest the rubber runs
     * right up to it, and only the older end trails away behind. Stamped at full
     * length the instant the music stopped, they were off the left of frame before
     * they could be read — the car travels a couple of its own lengths after the
     * brakes go on, and everything anchored to the road travels with it.
     *
     * `travel` is the car's own ground this frame, not the camera's.
     */
    function runBrake(dt: number, travel: number) {
      const cx = carLeft();
      for (const s of skids) {
        if (!s.live) continue;
        s.u = scroll + cx + s.wx;
        // Short. The car parks near the left edge, so a long mark is mostly off
        // frame; a stub that stays under and just behind the tyres is what reads.
        s.len = Math.min(20, s.len + travel);
      }
      // Smoke on a clock rather than per frame, so the rate does not follow the
      // frame rate. A puff every twentieth of a second is a stop's worth.
      puffAcc += dt;
      while (puffAcc > 0.05 / Math.max(0.2, motion)) {
        puffAcc -= 0.05 / Math.max(0.2, motion);
        const wx = CAR_CONTACTS[Math.floor(Math.random() * CAR_CONTACTS.length)];
        puffs.push({
          u: scroll + cx + wx + Math.random() * 5 - 2,
          y: GROUND_Y - 1 - Math.random() * 2,
          t: 0,
          life: 1.1 + Math.random() * 0.8,
          // Small. Several little squares read as smoke; two big ones read as a
          // sprite the artist forgot to finish.
          r: 1 + Math.random() * 1.2,
          rise: 0.6 + Math.random() * 0.8,
        });
      }
    }

    /** The car is down to walking pace: stop laying rubber, and let what is on the
     *  road fade in its own time. */
    function endBrake() {
      for (const s of skids) s.live = false;
      brakeHeat = 0;
      puffAcc = 0;
    }

    /** The rubber, under everything the car has: laid on the road, so the car and its
     *  glow sit on top of it. Two rows like the rut — one row of anything at this
     *  magnification reads as a wire rather than as a mark on a surface. */
    function paintSkids(g: CanvasRenderingContext2D) {
      for (const s of skids) {
        const gone = (clock - s.born) / SKID_LIFE;
        const x = Math.round(s.u - scroll);
        const len = Math.round(s.len);
        if (x < -len || x > bw) continue;
        // Behind the wheel, never in front of it: the car was moving forward over
        // this tarmac when it locked up.
        //
        // Darker over snow than over wet asphalt, because there it is not a stain
        // but the road showing through — the same thing the rut is.
        const a = (1 - gone) * s.heat * (0.62 + snowPack * 0.3);
        g.fillStyle = `rgba(12,7,20,${a})`;
        g.fillRect(x - len, GROUND_Y - 1, len, 2);
        // A lit lip along the top of it. Rubber on a road this dark is black on
        // black and vanishes; what actually makes a mark legible here is the edge
        // catching light, the same trick the snow rut uses to read at all.
        g.fillStyle = `rgba(150,140,190,${a * 0.5})`;
        g.fillRect(x - len, GROUND_Y - 2, len, 1);
        // A hot streak up the middle while it is fresh: rubber that has just been
        // put down catches the underglow before the road takes it back.
        if (gone < 0.12) {
          g.fillStyle = `rgba(255,120,90,${(0.12 - gone) * 2 * s.heat})`;
          g.fillRect(x - len, GROUND_Y - 1, len, 1);
        }
      }
    }

    /** The smoke, over the car's wheels but under the foreground: it rises, spreads
     *  and thins, and it drifts back with the road because it is anchored to it. */
    function paintSmoke(g: CanvasRenderingContext2D) {
      for (const q of puffs) {
        if (q.t < 0) continue;
        const f = clamp01(q.t / q.life);
        const x = Math.round(q.u - scroll);
        const y = Math.round(q.y - f * 7 * q.rise);
        const r = Math.max(1, Math.round(q.r + f * 1.8));
        if (x < -r || x > bw + r) continue;
        // Fading as the square of what is left, so it thins out early and lingers
        // faintly rather than switching off at full strength.
        const a = (1 - f) * (1 - f);
        g.fillStyle = `rgba(206,202,224,${a * 0.42})`;
        g.fillRect(x - (r >> 1), y - (r >> 1), r, r);
        // A denser heart to it while it is new, so a puff has some body before it
        // becomes a flat grey square drifting up the frame.
        if (f < 0.45) {
          g.fillStyle = `rgba(226,222,240,${a * 0.45})`;
          g.fillRect(x, y, 1, 1);
        }
      }
    }

    /**
     * Snow on the road: the surface turns matte white, and the car cuts a rut in it.
     *
     * A flat tint, NOT accumulated grains. Dithered cover is the obvious way to
     * draw settled snow and the wrong one here — at this magnification the grain
     * reads as noise crawling over the tarmac rather than as a surface, and every
     * variant of it (holes in a sheet, drifts over a sheet) landed somewhere
     * between hatching and television static. What actually says snow is simply
     * that the road has stopped being a road colour.
     */
    function paintSnowpack(g: CanvasRenderingContext2D, sky: Sky) {
      if (snowPack < 0.02) return;
      const top = RAIL_Y + 1;

      // The rail cap holds it before the road does — nothing drives over that.
      g.fillStyle = `rgba(206,216,248,${Math.min(0.7, snowPack * 0.8)})`;
      g.fillRect(0, RAIL_Y - 1, bw, 1);

      // Matte: one flat wash, no gradient and no sheen. Snow is the one surface
      // in this scene that does not take the city's light.
      g.fillStyle = `rgba(196,204,232,${0.88 * snowPack})`;
      g.fillRect(0, top, bw, bh - top);

      // The rut. Seen from the side both wheels ride one line, so it is a single
      // track, and it only runs BACK from the wheels — the road ahead of the car
      // is road it has not been over yet.
      const rutY = GROUND_Y - 1;
      // It ends under the FRONT TYRE, which is the thing laying it — a couple of
      // pixels into that contact patch and no further. Running it to the nose put
      // track on road the car has not reached yet.
      const frontWheel = Math.max(...CAR_CONTACTS);
      const carEnd = carLeft() + frontWheel + 2;
      for (let x = 0; x < carEnd; x++) {
        const u = (x + scroll) | 0;
        // Sharp at the wheels and filling in again toward the edge of frame while
        // it is still coming down: a rut is only as permanent as the weather.
        const cut = clamp01(snowPack) * (1 - (1 - x / carEnd) * sky.snow * 0.8);
        if (cut < 0.05) continue;
        // Cleared back to wet asphalt, two rows of it — one row reads as a wire.
        g.fillStyle = `rgba(14,8,24,${0.35 + cut * 0.6})`;
        g.fillRect(x, rutY, 1, 2);
        // Tread, scrolling with the road so the track reads as being laid rather
        // than painted onto the screen.
        if ((u & 7) < 3) {
          g.fillStyle = `rgba(150,120,200,${cut * 0.3})`;
          g.fillRect(x, rutY + 1, 1, 1);
        }
        // The snow the tyres shouldered aside, heaped along the rut's upper lip.
        // No crumbs flung clear of it: loose pixels sitting off on their own are
        // the one thing that reads as a defect rather than as weather.
        g.fillStyle = `rgba(226,234,255,${cut * 0.55})`;
        g.fillRect(x, rutY - 1, 1, 1);
      }
    }

    /**
     * The foreground: silhouettes passing between the camera and the car.
     *
     * Near-black, hard-edged, and fast — 1.7× the road. Depth is sold by something
     * close sweeping past, not by detail far away, and until this layer existed the
     * scene was four flat bands however much was drawn behind the car. Deliberately
     * sparse: this near the camera anything regular reads as a strobe, and anything
     * wide sits on the car for too long.
     *
     * Drawn AFTER the car on purpose. A foreground that the subject occludes is not
     * a foreground.
     */
    function paintFore(g: CanvasRenderingContext2D, sky: Sky) {
      const off = -(((scroll * 1.7) % FORE_SPAN) + FORE_SPAN) % FORE_SPAN;
      for (let ox = off; ox <= bw; ox += FORE_SPAN) {
        for (const f of fore) {
          const sx = Math.round(ox + f.x);
          if (sx + f.w < 0 || sx > bw) continue;
          const h = Math.round(f.h);
          const y = bh - h;
          // Not pure black: a hair of the sky's colour keeps it in the same night
          // as everything else, and lightning has to be able to catch it.
          g.fillStyle = `rgba(${(sky.top[0] * 0.35) | 0},${(sky.top[1] * 0.35) | 0},${(sky.top[2] * 0.4) | 0},0.97)`;
          g.fillRect(sx, y, f.w, h);
          // A lit leading edge, one pixel wide. Without it the lower half of every
          // silhouette disappears — black on the near tarmac is black — and a shape
          // that only exists where it crosses the bright band reads as a pole in the
          // city rather than as something passing close.
          g.fillStyle = `rgba(${sky.horizon[0] | 0},${sky.horizon[1] | 0},${sky.horizon[2] | 0},0.3)`;
          g.fillRect(sx, y, 1, h);
          // A board is a mass on a stem; without the stem it floats.
          if (f.kind === "board") {
            g.fillRect(sx + ((f.w / 2) | 0) - 1, y + h - 1, 2, bh - (y + h) + 1);
            g.fillStyle = `rgba(${sky.horizon[0] | 0},${sky.horizon[1] | 0},${sky.horizon[2] | 0},0.12)`;
            g.fillRect(sx, y, f.w, 1); // the city behind catching its top edge
          }
        }
      }
    }

    function paintCar(g: CanvasRenderingContext2D, sky: Sky) {
      const cx = carLeft();
      // Suspension: a slow float plus a kick on the beat, rounded — a sprite
      // sitting between two pixels is the one way to lose the grid.
      //
      // Held inside one pixel either way. The amplitude reads against the
      // 20-pixel-tall car, not against the pane, so a 3px hop is a car being
      // thrown down the road rather than riding it: the float only reaches ±1 at
      // the ends of its travel, and the beat is worth a single pixel of squat.
      const bob = Math.round((Math.sin(clock * 2.1) * 0.55 + pulse * 0.7) * motion);
      const y = GROUND_Y - CAR_H + bob;

      // Underglow, on the road rather than on the car.
      const ug = g.createRadialGradient(
        cx + CAR_W / 2,
        GROUND_Y,
        1,
        cx + CAR_W / 2,
        GROUND_Y,
        CAR_W * 0.6,
      );
      const ua = 0.35 + level * 0.35 + pulse * 0.3;
      ug.addColorStop(0, `rgba(255,59,212,${Math.min(0.9, ua)})`);
      ug.addColorStop(0.5, `rgba(180,40,220,${Math.min(0.5, ua * 0.4)})`);
      ug.addColorStop(1, "rgba(120,0,180,0)");
      g.fillStyle = ug;
      g.fillRect(cx - 12, GROUND_Y - 10, CAR_W + 24, 20);

      // Headlight wash, thrown forward down the road — and only as far as the lamps
      // are up. They come down when the music stops, so the road ahead goes out with
      // them; a beam still falling out of a shut bonnet is the one thing this cannot
      // do. The lamps take a third of a second, which is long enough to read as the
      // lights being switched off rather than as a frame being dropped.
      if (lampUp > 0.02) {
        const beam = g.createLinearGradient(cx + CAR_W, GROUND_Y - 6, bw, GROUND_Y + 6);
        const ba = (0.3 + level * 0.4) * (0.6 + sky.haze * 0.7) * lampUp;
        beam.addColorStop(0, `rgba(255,240,200,${Math.min(0.8, ba)})`);
        beam.addColorStop(1, "rgba(255,220,160,0)");
        g.fillStyle = beam;
        g.beginPath();
        g.moveTo(cx + CAR_W - 2, y + 6);
        g.lineTo(bw, GROUND_Y - 16);
        g.lineTo(bw, GROUND_Y + 8);
        g.lineTo(cx + CAR_W - 2, y + 10);
        g.closePath();
        g.fill();
      }

      // Tail glow: three stacked runs, each shorter and fainter than the one
      // below it, so the light falls off in both directions instead of trailing
      // one solid bar the length of a car.
      const ta = 0.3 + pulse * 0.4 + level * 0.22;
      for (let i = 0; i < 3; i++) {
        const len = 20 - i * 6;
        const tail = g.createLinearGradient(cx - len, 0, cx + 2, 0);
        tail.addColorStop(0, "rgba(255,47,106,0)");
        tail.addColorStop(1, `rgba(255,47,106,${Math.min(0.8, ta * (1 - i * 0.25))})`);
        g.fillStyle = tail;
        // Level with the lamps the glow is supposed to be coming out of — rows 8
        // to 10 of the sprite. It used to start three rows above them, which put
        // the streak along the boot lid rather than behind the lights.
        g.fillRect(cx - len, y + 7 + i * 2, len + 2, 2);
      }

      paintCarGroup(g, cx, y);

      // The city catching the car on the beat.
      //
      // The car drawn over itself in `lighter`, NOT a rectangle: a band was a guess
      // at where the car is, and on this sprite it landed square on the greenhouse
      // and read as a glowing side window. Compositing the art with itself
      // brightens what is already bright — the cyan roof rim, the glass sheen, the
      // tail — and leaves the dark body dark, which is what a passing light
      // actually does to a car.
      //
      // It is the FLATTENED car that goes down, not the group again: `lighter` sums
      // everything it is given, so re-drawing the layers made the door glow with the
      // vents and the seat behind it.
      if (pulse > 0.02 && carCtx) {
        carCtx.clearRect(0, 0, carBox.w, carBox.h);
        paintCarGroup(carCtx, -carBox.x, -carBox.y);
        g.globalCompositeOperation = "lighter";
        g.globalAlpha = Math.min(0.45, pulse * 0.3);
        g.drawImage(carCnv, cx + carBox.x, y + carBox.y);
        g.globalAlpha = 1;
        g.globalCompositeOperation = "source-over";
      }
    }

    /**
     * The car and everything placed on it: the seat behind the body, the door over
     * it, the wheels, and the headlights.
     *
     * The car stopped being one grid when it grew parts. Which frame each part is
     * showing is the SCENE's state, not the art's — the wheels are turning at the
     * road's rate and the lamps are wherever the pop-up has got to — so the sprite
     * carries the pixels and the clips, and this decides where in them we are.
     *
     * Drawn twice per frame, once flat and once in `lighter` for the beat, so it is
     * a function rather than a passage inside `paintCar`.
     */
    function paintCarGroup(g: CanvasRenderingContext2D, cx: number, y: number) {
      const spin = WHEEL_FRAMES ? Math.floor(wheel) % WHEEL_FRAMES : 0;
      // Whichever way the lamps are going, read off that clip: `lampUp` is how far
      // through the move they are, and the clip says which frame that is.
      const clip = active ? LAMP_OPEN : LAMP_CLOSE;
      const t = active ? lampUp : 1 - lampUp;
      const lamp = clip[Math.min(clip.length - 1, Math.round(t * (clip.length - 1)))];
      // The door the other way round: it opens while paused and shuts on play.
      const doorClip = active ? DOOR_CLOSE : DOOR_OPEN;
      const swung = active ? 1 - doorOpen : doorOpen;
      const door =
        doorClip[Math.min(doorClip.length - 1, Math.round(swung * (doorClip.length - 1)))];
      const frameFor = (p: Placed) =>
        p.key === "wheel" ? spin : p.name === "lights" ? lamp : p.name === DRIVER_DOOR ? door : 0;
      for (const p of CAR_PARTS) {
        if (p.behind) drawSprite(g, atlas, p.key, cx + p.x, y + p.y, frameFor(p));
      }
      drawSprite(g, atlas, "car", cx, y);
      for (const p of CAR_PARTS) {
        if (!p.behind) drawSprite(g, atlas, p.key, cx + p.x, y + p.y, frameFor(p));
      }
    }

    /**
     * How much of a falling drop or flake still shows at this row.
     *
     * Precipitation is drawn in front of the whole scene, but a drop painted over
     * the near tarmac stops reading as weather in the air and starts reading as a
     * speck ON the road: at this magnification an isolated pixel is a blemish,
     * and a drizzle's worth of them is a rash of them. So both rain and snow thin
     * out across the road and are gone by the car's contact line, where the wet
     * is carried by the reflections and the splashes instead.
     */
    const FADE_FROM = HORIZON + 18;
    const nearFade = (py: number) =>
      py < FADE_FROM ? 1 : Math.max(0, (GROUND_Y - py) / (GROUND_Y - FADE_FROM));

    /**
     * Rain, from a still drizzle to a wind-driven downpour.
     *
     * The slant is an integer run — one pixel across every `run` pixels down —
     * rather than a float multiplied per pixel. That matters at this
     * resolution: rounding a fractional slope gives a stair with an uneven
     * tread, and a short streak drawn that way stops reading as a falling drop
     * and starts reading as a glyph scattered over the sky. Whole-pixel steps
     * give the clean diagonals a pixel artist would draw by hand.
     */
    function paintRain(g: CanvasRenderingContext2D, sky: Sky, wind: number) {
      if (sky.rain < 0.02) return;
      const amt = sky.rain;
      const count = Math.round(RAIN * amt);
      // Calm rain falls straight; a gale lays it over to 45°. Nothing between
      // those is a fraction of a pixel.
      // Never steeper than 27° — 45° is a wind that would take the signs with
      // it, and one-in-one diagonals of this length read as glyphs anyway.
      const run = wind < 0.14 ? 0 : wind < 0.45 ? 4 : wind < 0.75 ? 3 : 2;
      const fallRate = 150 + amt * 320;
      for (let i = 0; i < count; i++) {
        const d = rainD[i];
        const z = 0.35 + d.z * 0.65;
        // Far drops are short ticks, near ones longer streaks; drizzle keeps
        // even the near ones short.
        const len = Math.max(2, Math.round((1 + z * 4) * (0.5 + amt * 0.8)));
        const head = ((clock * fallRate * z + d.y * bh * 3) % (bh + 24)) - 12;
        // Its own travel drags the rain backwards past the car.
        const drift = (scroll * z * 0.35 + clock * wind * 60 * z) % bw;
        const x0 = Math.round((((d.x * bw - drift) % bw) + bw) % bw);
        const body = (0.07 + z * 0.13) * (0.6 + amt * 0.5);
        for (let k = 0; k < len; k++) {
          const py = Math.round(head) - k;
          if (py < 0 || py >= bh) continue;
          const fade = nearFade(py);
          if (fade <= 0) continue;
          // The head (the drop) bright, the tail (its motion) faint.
          g.fillStyle =
            k === 0
              ? `rgba(215,235,255,${Math.min(0.8, body * 2.4) * fade})`
              : `rgba(180,210,255,${body * (1 - (k / len) * 0.6) * fade})`;
          g.fillRect(run ? x0 + ((k / run) | 0) : x0, py, 1, 1);
        }
      }
    }

    /**
     * The water the splashes land in.
     *
     * Standing water on a dark road is not lighter than the road — it is the same
     * road with the sky in it — so it is drawn as the city's own colour laid over the
     * tarmac at a few percent. In STREAKS along the direction of travel, one row
     * high, never as filled patches: a patch is a rectangle, and a pale rectangle on
     * a road reads as wear in the tarmac. (It did. The first version of this put
     * grey slabs down the near lane.) Striated is also what water on a road actually
     * looks like from a car — the surface is grooved, and the film sits in the
     * grooves.
     *
     * The streaks live in the same patch field the splashes test, so the wet stretches
     * and the busy stretches are the same stretches.
     */
    function paintPuddles(g: CanvasRenderingContext2D, sky: Sky) {
      const wet = sky.wet * (1 - snowPack);
      if (wet < 0.2) return;
      const cx = carLeft();
      const nose = cx + CAR_W;
      const reach = Math.max(24, bw - nose);
      const tint = sky.horizon;
      for (let row = ROAD_TOP; row < bh; row++) {
        const z = clamp01((row - ROAD_TOP) / ROAD_DEPTH);
        const shift = scroll * roadPar(z);
        const band = Math.floor((row - ROAD_TOP) / PUD_ROWS);
        const first = Math.floor((shift - PUD_W) / PUD_W);
        const last = Math.ceil((shift + bw) / PUD_W);
        for (let c = first; c <= last; c++) {
          // Sampled at the cell's centre, off the same field the splashes test, so
          // the wet stretches and the busy stretches are the same stretches.
          const n = puddleAt(c * PUD_W + PUD_W / 2, row);
          if (n <= 0.62) continue;
          const deep = (n - 0.62) / 0.38; // how much water this patch is holding
          // At most one streak per row of a patch, and not on every row: the gaps are
          // what keep it reading as a surface rather than as a block of colour.
          const r = noise(c * 31 + row, band * 7 + 3);
          if (r < 0.45) continue;
          const len = 4 + Math.round(r * 12 * (0.5 + z));
          const x = Math.round(c * PUD_W - shift + ((r * 137) % (PUD_W - 3)));
          if (x + len < 0 || x >= bw) continue;
          const beam =
            x > nose && row > GROUND_Y - 15 && row < GROUND_Y + 9
              ? clamp01(1 - (x - nose) / reach) * lampUp
              : 0;
          // In the headlights water stops being subtle: a wet stretch inside a beam
          // glares, and that is the one thing that says which parts of a night road
          // are water and which are only dark. Drawn before the beam itself, so the
          // beam tints these rather than replacing them.
          const a = Math.min(0.3, wet * deep * (0.05 + z * 0.06) * (1 + beam * 2.5));
          g.fillStyle = `rgba(${mix(tint[0], 255, beam) | 0},${mix(tint[1], 236, beam) | 0},${mix(tint[2], 205, beam) | 0},${a})`;
          g.fillRect(x, row, len, 1);
        }
      }
    }

    /**
     * Lay down new impacts.
     *
     * Rate rises with the rain and with how wet the road already is — the first
     * spits onto dry tarmac make almost nothing, a downpour onto a road that has
     * been wet a minute is all splash — and it rides the gust, so the fizz on the
     * ground rises and falls with the sheet in the air instead of sitting flat.
     *
     * Per hundred columns of buffer, not per frame: a wide pane shows more road, and
     * the rain over that road is not thinner for being seen.
     */
    function runSplash(dt: number, sky: Sky, wind: number) {
      for (const s of splashes) {
        if (s.t < 0) continue;
        s.t += dt;
        if (s.t > s.life) s.t = -1;
      }
      const amt = sky.rain * (1 - snowPack);
      if (amt < 0.03 || sky.wet < 0.1 || bw <= 0) return;
      // Quadratic in the rain: doubling the fall more than doubles what the road
      // shows, which is the difference between a drizzle you have to look for and a
      // downpour you cannot see the tarmac through.
      const rate = (bw / 100) * (10 + amt * amt * 150) * (0.85 + wind * 0.3) * sky.wet;
      const step = 1 / rate;
      splashAcc = Math.min(splashAcc + dt, 0.25); // a long frame does not spawn a wall
      while (splashAcc > step) {
        splashAcc -= step;
        const s = splashes[splashNext];
        splashNext = (splashNext + 1) % SPLASH;
        // Rows crowd toward the far verge because the road does: an even scatter
        // over the GROUND puts more of itself in the rows where the surface is most
        // foreshortened, and that gradient is what stops the band reading as flat.
        const y = ROAD_TOP + Math.round(ROAD_DEPTH * Math.pow(Math.random(), 1.45));
        const z = (y - ROAD_TOP) / ROAD_DEPTH;
        const par = roadPar(z);
        const u = scroll * par + Math.random() * (bw + 8) - 4;
        const pud = puddleAt(u, y) > 0.62 ? 1 : 0;
        s.u = u;
        s.par = par;
        s.y = y;
        s.z = z;
        s.t = 0;
        // Near impacts are bigger events, and water landing in water rings for
        // longer than water landing on stone.
        s.life = (0.15 + z * 0.16) * (1 + pud * 0.5);
        s.pud = pud;
        s.lean = wind * (1 + z * 2.5);
      }
    }

    /**
     * The impacts, drawn as rings on a surface seen almost edge-on.
     *
     * A splash from this angle is not a crown, it is a flat ellipse — so it is a
     * dash spreading sideways from where the drop landed, with a bright point at the
     * centre while the water is still leaving the road and a second row for the near
     * ones, where the ring stands proud of the surface. Nothing is drawn as a
     * circle: at this magnification a two-pixel ring is a square, and a square on
     * the road reads as a chip in it.
     *
     * The headlights are the whole of the contrast here. Out of the beam a splash is
     * a grey tick on grey tarmac; in it, it is the brightest thing in the frame —
     * which is exactly what makes a wet road look wet from a car at night.
     *
     * `near` splits the pass either side of the car's contact line: what lands
     * beyond it is road that the lamp posts and the car stand ON, so it goes down
     * before them and they occlude it, and what lands in front of it rides over the
     * lane markings.
     */
    function paintSplash(g: CanvasRenderingContext2D, sky: Sky, near: boolean) {
      const base = (0.14 + sky.rain * 0.3) * (0.3 + sky.wet * 0.7) * (1 - snowPack);
      if (sky.rain < 0.03 || base < 0.02) return;
      const cx = carLeft();
      const nose = cx + CAR_W;
      const reach = Math.max(24, bw - nose);
      for (const s of splashes) {
        if (s.t < 0) continue;
        if (near !== s.y >= GROUND_Y) continue; // the other pass owns this one
        const x = Math.round(s.u - scroll * s.par);
        if (x < -4 || x > bw + 4) continue;
        const f = s.t / s.life;
        // Fading as the square of what is left: a ring thins out early and lingers
        // faintly rather than switching off at full strength.
        const fall = (1 - f) * (1 - f);
        // Lit by the lamps, so it goes out with them: the splashes in front of a
        // switched-off car are as grey as the ones behind it.
        const beam =
          x > nose && s.y > GROUND_Y - 15 && s.y < GROUND_Y + 9
            ? clamp01(1 - (x - nose) / reach) * lampUp
            : 0;
        const a = base * fall * (0.4 + s.z * 0.7) * (1 + s.pud * 0.6) * (1 + beam * 3.4);
        if (a < 0.015) continue;
        // Cool where the city lights it, warm where the car does.
        const col = `${mix(196, 255, beam) | 0},${mix(216, 236, beam) | 0},${mix(255, 198, beam) | 0}`;
        // The ring, spreading. Rounded rather than truncated: a ring that spends
        // most of its life below one pixel of half-width is a dot that fades, and a
        // road covered in fading dots is a road covered in dust. Capped at seven
        // pixels across, because past that a pale dash on the tarmac stops being
        // water and starts being litter.
        const hw = Math.min(3, Math.round((0.3 + s.z * 1.3 + s.pud * 0.8) * (0.45 + f * 1.2)));
        g.fillStyle = `rgba(${col},${a})`;
        g.fillRect(x - hw, s.y, hw * 2 + 1, 1);
        // Its far lip, a row up. One row, never two: this is water, not a wall.
        if (hw > 0 && s.z > 0.5) {
          g.fillStyle = `rgba(${col},${a * 0.5})`;
          g.fillRect(x - hw + 1, s.y - 1, hw * 2 - 1, 1);
        }
        // The point of impact, and the crown over it blown downwind — only where
        // there are pixels to spend on one. Out at the verge the whole splash is a
        // single tick, and it should be. Kept well under white unless the beam is on
        // it: a road of white points reads as gravel, and it was the one thing that
        // made an earlier pass of this look like grit rather than water.
        if (f < 0.42 && s.z > 0.2) {
          g.fillStyle = `rgba(${mix(226, 255, beam) | 0},${mix(240, 248, beam) | 0},255,${Math.min(0.85, a * 2)})`;
          g.fillRect(x, s.y, 1, 1);
          if (s.z > 0.4) g.fillRect(x + Math.round(s.lean), s.y - 1, 1, 1);
        }
        // The rebound: one drop thrown up and coming back down, for the nearest
        // impacts only. Held within two rows of its own ring — a lone pixel any
        // further off reads as a defect in the road rather than as water.
        if (s.z > 0.62 && f < 0.8) {
          const rise = 1 + Math.round(Math.sin((f / 0.8) * Math.PI) * (0.6 + s.z * 1.6));
          g.fillStyle = `rgba(${col},${Math.min(0.8, a * 1.6)})`;
          g.fillRect(x + Math.round(s.lean * (0.6 + f * 2)), s.y - rise, 1, 1);
        }
      }
    }

    function paintSnow(g: CanvasRenderingContext2D, sky: Sky, wind: number) {
      if (sky.snow < 0.02) return;
      const count = Math.round(SNOW * sky.snow);
      for (let i = 0; i < count; i++) {
        const d = snowD[i];
        const z = 0.3 + d.z * 0.7;
        const fall = ((clock * (14 + z * 30) + d.y * bh * 2) % (bh + 8)) - 4;
        const drift = (scroll * z * 0.22 + clock * wind * 24 * z) % bw;
        // Flakes wander as they fall, and lean with the wind while they do.
        const wob = Math.sin(clock * (0.6 + z) + d.ph) * (2 + z * 3) - wind * 6 * z;
        const x = (((d.x * bw + bw - drift + wob) % bw) + bw) % bw;
        const y = Math.round(fall);
        // Flakes land in the snowpack rather than on top of the picture.
        const fade = nearFade(y);
        if (fade <= 0) continue;
        g.fillStyle = `rgba(235,240,255,${(0.35 + z * 0.5) * fade})`;
        g.fillRect(Math.round(x), y, z > 0.8 ? 2 : 1, z > 0.8 ? 2 : 1);
      }
    }

    /** A bolt is a fixed polyline picked at the strike: regenerating the path
     *  every frame turns one flash into three, which is not what lightning does. */
    function strike(seed: number) {
      const x = 20 + seed * (bw - 40);
      const pts = [{ x, y: 0 }];
      let cx = x;
      for (let y = 6; y < HORIZON - 12; y += 7 + Math.random() * 5) {
        cx += (Math.random() - 0.5) * 12;
        pts.push({ x: cx, y });
      }
      bolt = pts;
    }

    /**
     * The flash, painted in two passes at different depths.
     *
     * `behind` runs before the skylines: it lights the sky, so every tower drawn
     * after it becomes a silhouette — which is what a distant storm actually looks
     * like, and what one flat wash over the finished frame can never be. The second
     * pass runs at the end and is what a close strike adds: a weaker wash over the
     * whole picture, road and car included.
     */
    function paintLightning(g: CanvasRenderingContext2D, sky: Sky, stage: 0 | 1 | 2) {
      if (flash < 0.01) return;
      const a = flash * sky.bolt * (motion < 1 ? 0.25 : 1);
      // A distant strike puts almost everything into the sky pass; a near one keeps
      // most of it for the pass over the finished frame. The middle stage carries no
      // wash at all — it exists so a bolt can stand between two layers.
      const share =
        stage === 0 ? [1, 0.55, 0.2][boltDepth] : stage === 2 ? [0.12, 0.4, 0.75][boltDepth] : 0;
      const mine = boltDepth === stage;
      if (share <= 0 && !mine) return;
      if (stage === 0) {
        g.fillStyle = `rgba(226,214,255,${Math.min(0.62, a * 0.62 * share)})`;
        g.fillRect(0, 0, bw, HORIZON + 6);
      } else if (stage === 2) {
        // Over everything, and dimmer toward the bottom: the flash reaches the far
        // road before it reaches the tarmac under the car.
        const wash = g.createLinearGradient(0, 0, 0, bh);
        wash.addColorStop(0, `rgba(226,214,255,${Math.min(0.5, a * 0.5 * share)})`);
        wash.addColorStop(1, `rgba(226,214,255,${Math.min(0.3, a * 0.22 * share)})`);
        g.fillStyle = wash;
        g.fillRect(0, 0, bw, bh);
      }
      // The bolt itself belongs to ONE stage, which is what puts it in the
      // parallax: struck behind the far city it is drawn before either skyline and
      // both of them occlude it; struck between them it is drawn over the far towers
      // and the near ones cut across it; struck in front it crosses everything. The
      // same three slots the scene already builds its depth out of.
      if (!mine) return;
      if (bolt.length < 2 || flash <= 0.35) return;
      // And it reaches only as far down as its own layer's feet — a bolt behind the
      // far city ending on the road would give the whole trick away.
      const floor = [FAR_BASE - 4, MID_BASE - 2, GROUND_Y - 18][boltDepth];
      for (let i = 1; i < bolt.length; i++) {
        const a0 = bolt[i - 1];
        const b0 = bolt[i];
        if (a0.y > floor) break;
        const steps = Math.max(1, Math.round(b0.y - a0.y));
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const px = Math.round(mix(a0.x, b0.x, t));
          const py = Math.round(mix(a0.y, b0.y, t));
          g.fillStyle = `rgba(255,120,240,${0.35 * a})`;
          g.fillRect(px - 1, py, 3, 1);
          g.fillStyle = `rgba(255,255,255,${Math.min(1, a)})`;
          g.fillRect(px, py, 1, 1);
        }
      }
    }

    // ---------- the frame ----------

    const stopFrames = driveFrames(
      (dt: number) => {
        const key = playback.current?.hash ?? playback.current?.filename ?? "";
        if (key !== worldKey) {
          worldKey = key;
          buildWorld(key);
        }

        const vu = playback.vu;
        const energy = vu.length ? Math.max(...vu) : 0;
        const bands = sampleBands();
        level += ((active ? energy : 0) - level) * 0.09;

        if (lastBeat < 0) lastBeat = playback.beat;
        else if (playback.beat !== lastBeat) {
          lastBeat = playback.beat;
          pulse = 1;
          // Lightning rides the beat but is not *on* it: it needs the storm, a
          // gap since the last one, and to win a coin toss, or the sky becomes a
          // strobe at 125 BPM.
          if (SKY[mood].bolt > 0.5 && clock - boltAt > 1.2 && Math.random() < 0.3) {
            boltAt = clock;
            flash = 1;
            // Mostly distant: a bolt in front of the camera every time would be a
            // strobe, and a storm you are driving *past* is the moodier one.
            boltDepth = Math.random() < 0.62 ? 0 : Math.random() < 0.75 ? 1 : 2;
            strike(Math.random());
          }
        }
        pulse *= Math.exp(-dt / 0.22);
        flash *= Math.exp(-dt / 0.19);

        // Weather only advances while something is playing: a paused viz should
        // be the same sky when you come back to it.
        if (active) {
          clock += dt;
          dwell -= dt;
          if (dwell <= 0) {
            prevMood = mood;
            mood = nextMood(mood, wrnd);
            dwell = cycling ? CYCLE_DWELL : dwellFor(wrnd);
            fade = 0;
          }
        }
        fade = Math.min(1, fade + dt / FADE);
        // Smootherstep, so no layer starts or stops abruptly at either end.
        const f = fade * fade * fade * (fade * (fade * 6 - 15) + 10);
        const sky = mixSky(SKY[prevMood], SKY[mood], f);
        // Gusts: two slow sines with no common period, so the wind rises and drops
        // without ever repeating on a beat you could count. Worked out here rather
        // than at the weather layers, because the road wants it too — what the wind
        // does to the sheet in the air, it does to the splashes it lands as.
        const wind = clamp01(
          sky.wind * (0.8 + 0.3 * Math.sin(clock * 0.19) + 0.15 * Math.sin(clock * 0.73)),
        );

        // Snow settles over about half a minute and leaves faster than it came:
        // rain takes a road back to black long before the cold gives it up. Slow
        // on purpose — a road that whitened inside one bar would be the most
        // obvious thing on screen, and the weather here never is.
        if (active) {
          const settle = sky.snow > 0.04 ? clamp01(sky.snow * 1.3) : 0;
          // While it is being inspected the road has to reach its state in
          // seconds, or stepping to the snow shows a road that has not whitened.
          const rate = inspecting ? 0.9 : settle > snowPack ? 0.045 : 0.09 + sky.rain * 0.4;
          snowPack += (settle - snowPack) * Math.min(1, dt * rate);

          // Shooting stars: only where there are stars to shoot, so the cloudy
          // moods never get one, and roughly one every half minute at best. Rare
          // enough that catching one is luck rather than a feature of the scene.
          // Needs a sky worth crossing — in a downpour there is nothing to see — and
          // a long gap, because two aircraft in a minute is an airport, not a night.
          if (plane) {
            plane.t += dt;
            if (plane.t > plane.life) plane = null;
          } else if (sky.stars > 0.25 && clock - planeAt > 90 && Math.random() < dt * 0.02) {
            planeAt = clock;
            const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
            plane = {
              x: dir > 0 ? -4 : bw + 4,
              y: 6 + Math.random() * 26,
              dir,
              t: 0,
              life: 26 + Math.random() * 16,
            };
          }
          if (meteor) {
            meteor.t += dt;
            if (meteor.t > meteor.life) meteor = null;
          } else if (sky.stars > 0.6 && clock - meteorAt > 16 && Math.random() < dt * 0.05) {
            meteorAt = clock;
            const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
            meteor = {
              // Entering from its own side, so the whole streak is on screen.
              x: dir > 0 ? Math.random() * bw * 0.35 : bw * (0.65 + Math.random() * 0.35),
              y: 3 + Math.random() * 20,
              dir,
              speed: (80 + Math.random() * 70) * motion,
              life: 0.5 + Math.random() * 0.45,
              bright: 0.65 + Math.random() * 0.35,
              t: 0,
            };
          }
        }

        // Playing, but still parked while the driver's door swings shut.
        const moving = active && doorOpen === 0;
        // Pulling away eases up to the music's speed. The stop is a brake at one
        // rate, chosen so the car is at rest as its slide reaches the edge of frame:
        // an eased stop never gets to zero, and its tail reads as the car rolling on
        // after the brakes have finished.
        if (wasActive && !active) brakeRate = speed / SLIDE_S;
        if (moving) speed += (30 + level * 150 + pulse * 45 - speed) * Math.min(1, dt * 2.2);
        else speed = Math.max(0, speed - brakeRate * dt);
        const rolled = speed * dt * motion;
        scroll += rolled;
        wheel += speed * dt * 0.22;
        // The lamps, a third of a second either way. NOT gated on `active`: going
        // down is the half of this that happens once the music has stopped.
        lampUp = clamp01(lampUp + (active ? dt * 3 : -dt * 3));

        // The train. It runs on its own, but the city it runs through is sliding
        // past, so it is dragged at the near skyline's rate as well — a train that
        // ignored the parallax would sit on the glass rather than in the city.
        // Once every few minutes at best, and never two in one drive-past.
        if (train) {
          train.x += train.dir * train.speed * dt * motion - rolled * 0.1;
          const len = train.cars * 13 + 14;
          if (train.x > bw + len || train.x < -len) train = null;
        } else if (active && clock - trainAt > 170 && Math.random() < dt * 0.02) {
          trainAt = clock;
          const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
          const cars = 4 + ((Math.random() * 4) | 0);
          train = {
            // The nose enters at the frame edge and the carriages are already
            // behind it, off-screen: starting the whole train outside would spend
            // its first seconds crossing ground nobody can see.
            x: dir > 0 ? -1 : bw + 1,
            dir,
            cars,
            // Fast enough to actually cross. The drag is why: at speed the mid
            // layer sweeps left at some 30px/s, and the first version — a stately
            // 25px/s train — was carried backwards off the frame it had just
            // entered, having crossed nothing. Six to nine seconds now, either way.
            speed: 40 + Math.random() * 16,
          };
        }

        // The landmark. Pure scenery, so it moves only because the city does — and
        // it enters from the right, because that is the only side this world arrives
        // from. Long gate: two and a half minutes at the very least, and about three
        // between them in practice, which is roughly one a tune.
        if (landmark) {
          landmark.x -= rolled * LANDMARK_PAR;
          if (landmark.x + (atlas.rect(landmark.name)?.w ?? 0) < 0) landmark = null;
        } else if (active && clock - landmarkAt > 150 && Math.random() < dt * 0.05) {
          landmarkAt = clock;
          landmarkPick = nextOther(landmarkPick, LANDMARK_NAMES.length, Math.random);
          landmark = { name: LANDMARK_NAMES[landmarkPick], x: bw + 2 };
        }

        if (active && fleet.length) {
          const view = zepView();
          fleet = fleet.filter((z) => stepZeppelin(z, dt, view, wind));
        } else if (
          active &&
          bw > 0 &&
          (zepPin === "fly" ||
            zepPin === "burn" ||
            (!landmark && clock - zepAt > 240 && Math.random() < dt * 0.02))
        ) {
          zepAt = clock;
          const doomed = zepPin === "burn" || Math.random() < 0.25;
          addZeppelin(fleet, atlas, zepView(), Math.random, doomed);
        }

        if (w <= 0 || h <= 0) return;
        const wantW = Math.max(BUF_W_MIN, Math.min(BUF_W_MAX, Math.round((BUF_H * w) / h)));
        if (wantW !== bw) {
          bw = wantW;
          buf.width = bw;
          buf.height = bh;
        }

        // The crop is worked out BEFORE the frame is painted, not after: the car's
        // coast needs to know where the visible left edge of the buffer actually
        // is, and that is this rectangle. (It is applied at the end — see Magnify.)
        //
        // The buffer is CROPPED to the pane's shape, never stretched to it. Its
        // width is clamped, so a pane wider than 2.67:1 or narrower than 4:3 has
        // no matching buffer to stretch from, and stretching one is what turned
        // the pixels into rectangles the moment the window left that range.
        // Cropping keeps them square at every size; the crop comes off the sky
        // and off the far side of the frame, never off the road or the car.
        const sw = Math.min(bw, Math.round((bh * w) / h));
        const sh = Math.min(bh, Math.round((bw * h) / w));
        const sx = Math.min(Math.max(0, Math.round(bw * 0.3 + CAR_W / 2 - sw / 2)), bw - sw);
        // Vertically the crop comes off the sky, but not all of it: a few rows of
        // the near shoulder go too, so a pane too wide even for the widest buffer
        // does not end up half road. Never past the lane dashes — they are what
        // the speed reads off.
        const spare = bh - sh;
        const sy = spare - Math.min(spare, bh - (GROUND_Y + 12));
        crop.sx = sx;
        crop.sy = sy;
        crop.sw = sw;
        crop.sh = sh;

        // The coast. How far back the car may slide is whatever the crop leaves it
        // — on a tall pane the visible frame starts well right of the buffer's edge
        // and there is barely any room, which is correct: sliding out of shot is
        // not the effect. Damped for anyone who asked for less motion.
        const lagMax = Math.max(0, (Math.round(bw * 0.3) - sx - 22) * motion);
        const lagTo = moving ? 0 : lagMax;
        // A spring rather than an ease, because the acceleration is the whole read:
        // dropping back and pulling away are the same easing curve run backwards,
        // and only a spring starts each of them from rest.
        //
        // The coast has NO damping at all. What kills the effect is its tail — a car
        // creeping the last few pixels toward the edge of frame reads as a scene that
        // has not finished loading rather than as one coming to rest — and every
        // damped version tried here died of exactly that, however stiff. Undamped,
        // the car accelerates the whole way and is still gaining speed when it
        // arrives; the stop below takes the velocity off it in one frame. The edge of
        // frame is the brake, and the skid marks and smoke are what that costs.
        //
        // Undamped means a quarter period to cross, so the stiffness alone sets the
        // time: ~0.7s at k=5. It cannot ring, because the target IS the stop.
        //
        // The return is the opposite case — a car accelerating rather than a shot
        // running out — so it stays nearly critical and lands on its mark by itself.
        const k = moving ? 7.5 : SLIDE_K;
        const damp = moving ? 2 * Math.sqrt(k) * 0.86 : 0;
        lagVel += ((lagTo - lag) * k - lagVel * damp) * dt;
        const lagWas = lag;
        const lagNext = lag + lagVel * dt;
        lag = Math.max(moving ? -7 : 0, Math.min(lagMax, lagNext));
        // Hit a stop — the edge of frame, or the mark itself on the way back. Drop
        // the velocity there instead of letting the spring wind up against it, or a
        // car that has sat parked at the edge sets off further left when play lands.
        if (lag !== lagNext) lagVel = 0;
        // Ground the camera gained on the car goes into the scroll, so the scene
        // really does travel the extra distance rather than the car merely sliding
        // across a still picture. Only ever forward — taking it back out on the
        // return would run the road backwards under the wheels.
        if (lag > lagWas) scroll += lag - lagWas;
        // And the wheels turn with the car's own ground, not the camera's: closing
        // the gap means covering more road than the shot does, and the spokes are
        // the one part that can say so.
        wheel += Math.max(0, lagWas - lag) * 0.22;
        // The brakes: armed on the one frame the music stops, with whatever speed the
        // car still had at that point, then fed for as long as the stop takes.
        if (wasActive && !active) startBrake(speed);
        wasActive = active;
        if (brakeHeat > 0) {
          // Down to 12px/s is walking pace: the last wisps come off at rest, which
          // is where they can actually be seen.
          if (!active && speed > 12) runBrake(dt, speed * dt * motion);
          else endBrake();
        }
        // The rain on the road. Only while something is playing, for the same reason
        // the weather is: a paused viz should be the same night when you come back
        // to it, and rings still spreading over a frozen sheet of rain would be the
        // one part of the picture that had noticed.
        if (active) runSplash(dt, sky, wind);
        if (puffs.length) {
          for (const q of puffs) q.t += dt;
          puffs = puffs.filter((q) => q.t < q.life);
        }
        if (skids.length) skids = skids.filter((s) => clock - s.born < SKID_LIFE);

        // Half a second to open, a third to shut: pushed open, pulled to.
        const parked = !active && lag >= lagMax - 0.5 && lampUp === 0;
        doorOpen = clamp01(doorOpen + (parked ? dt * 2 : -dt * 3));

        // The driver freezes a paused viz after a short settle; a car stopped
        // halfway through its slide would read as a stall, and smoke stopped
        // mid-air worse, so hold the loop open until both have finished.
        // ...and until the lamps are down: a loop that froze mid-close would leave
        // one headlight half swallowed by the bonnet. Likewise the door, either way.
        coasting =
          !active &&
          (lag < lagMax - 0.5 ||
            puffs.length > 0 ||
            lampUp > 0 ||
            (parked ? doorOpen < 1 : doorOpen > 0));

        const phase = moonPhaseAt(clock, moonOffset);

        paintSky(p, sky);
        paintLightning(p, sky, 0);
        paintStars(p, sky, bands.treble);
        paintMeteor(p);
        paintPlane(p, sky);
        paintMoon(p, sky, Math.round(bw * 0.72), 30, phase);
        paintClouds(p, sky);
        if (fleet.length) {
          // The glow first, so the ships stand in it; all of it before the far city,
          // so the towers stand black against the fire.
          const view = zepView(sky.haze);
          for (const z of fleet) paintZeppelinGlow(p, z, view);
          for (const z of fleet) paintZeppelin(p, z, atlas, view);
        }
        paintSkyline(
          p,
          far,
          0.08,
          FAR_BASE,
          [46, 24, 74],
          [26, 14, 46],
          sky,
          false,
          vu,
          bands.mid,
          1,
        );
        paintLandmark(p); // behind the near city, in front of the far one
        paintLightning(p, sky, 1); // over the far city, under the near one
        collectReflections(midCity, 0.22, bands.mid);
        paintSkyline(
          p,
          midCity,
          0.22,
          MID_BASE,
          [34, 16, 56],
          [22, 10, 38],
          sky,
          true,
          vu,
          bands.mid,
          0.42,
        );
        paintTrain(p, sky);
        paintRoad(p, sky);
        paintBand(p, sky);
        paintPuddles(p, sky);
        // Splashes out beyond the car's contact line: road that the furniture and the
        // car stand on, so they go down before it and are occluded by it.
        paintSplash(p, sky, false);
        paintProps(p, sky);
        paintTarmac(p);
        paintSnowpack(p, sky);
        paintSkids(p);
        paintCar(p, sky);
        // ...and the ones in front of it, AFTER the car: what the headlights pick out
        // of the near lane has to sit on top of the wash they throw down it, or the
        // beam paints over the very splashes it is lighting.
        paintSplash(p, sky, true);
        paintSmoke(p); // over the wheels, under the foreground posts
        paintFore(p, sky);
        paintRain(p, sky, wind);
        paintSnow(p, sky, wind);
        paintLightning(p, sky, 2);
        const cast = Math.min(
          0.12,
          fleet.reduce((sum, z) => sum + zeppelinCast(z), 0),
        );
        if (cast > 0.005) {
          p.fillStyle = `rgba(255,120,60,${cast})`;
          p.fillRect(0, 0, bw, bh);
        }
        // The mood's colour cast, over the finished picture. Last, so it ties the
        // sky, the city, the road and the weather into one image — the wet moods
        // used to be the clear one with rain on top, because every layer below the
        // sky carried its own fixed palette regardless of the weather.
        if (sky.gradeA > 0.005) {
          p.fillStyle = rgb(sky.grade, sky.gradeA);
          p.fillRect(0, 0, bw, bh);
        }
        // A vignette, last of all. It pulls the eye to the middle of the frame where
        // the car is, and it quietens the corners — which is where the busiest,
        // least interesting things live: the ends of the rail band and the lane
        // furniture running off both edges. Cheap, and it costs a dark scene nothing
        // to be a little darker at its edges.
        const vig = p.createRadialGradient(
          bw / 2,
          bh * 0.62,
          bh * 0.35,
          bw / 2,
          bh * 0.62,
          bw * 0.62,
        );
        vig.addColorStop(0, "rgba(0,0,0,0)");
        vig.addColorStop(1, "rgba(0,0,0,0.34)");
        p.fillStyle = vig;
        p.fillRect(0, 0, bw, bh);

        // Magnify. Nearest-neighbour is the point: this is the step that turns
        // the buffer's pixels into the picture's pixels. The crop rectangle was
        // worked out at the top of the frame; it stays anchored to the car's MARK
        // and not to the car, which is what makes the coast visible at all.
        g2.imageSmoothingEnabled = false;
        g2.drawImage(buf, sx, sy, sw, sh, 0, 0, w, h);
        g2.imageSmoothingEnabled = true;
      },
      // Coasting counts as active: the car has to reach the edge of frame before
      // the loop is allowed to freeze on a resting frame.
      { active: () => active || coasting },
    );

    return () => {
      stopFrames();
      fit.stop();
      window.removeEventListener("keydown", onWeatherKey);
      window.removeEventListener("keydown", onZeppelinKey);
      el.removeEventListener("pointerdown", onZeppelinPoint);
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
