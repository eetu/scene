// Background-playback audio routing + context-resume.
//
// Routing Web Audio through MediaStreamAudioDestinationNode → <audio> puts a
// MediaStream / WebRTC adaptive resampler between the AudioWorklet and the
// speakers, and detaches the AudioContext from the real-time hardware audio
// callback — which causes audible pitch/tempo warping under load or when the
// window is hidden. Only Safari needs that workaround (it suspends a bare
// AudioContext when backgrounded or when the screen locks); desktop Chromium
// and Firefox keep context.destination alive natively.
//
// So we pick the narrowest route each browser actually needs:
//   - "direct"              (Chromium/Firefox/etc.): stay on context.destination
//                           always — never create a MediaStream or <audio>.
//   - "element-when-hidden" (desktop Safari): stay on context.destination while
//                           visible; gesture-bless a silent <audio> on play and
//                           swap onto it only while the tab is hidden, then
//                           swap back to direct hardware output on return.
//   - "always-element"      (iOS / iPadOS): move onto <audio> inside the play
//                           gesture so lock-screen / app-switch playback survives.
//
// Engine-only (no store/transport deps): the engine is attached by ensurePlayer,
// so this stays a leaf module and `wakeAudio` can be shared (playTrack, the jam
// sampler, the foreground-resume handler all call it).

import type { Engine } from "./engine";

export type BackgroundRoutePolicy = "direct" | "element-when-hidden" | "always-element";

/** Choose the background audio routing policy for the current browser. */
export function detectRoutePolicy(
  nav:
    Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints"> | undefined = typeof navigator !==
  "undefined"
    ? navigator
    : undefined,
): BackgroundRoutePolicy {
  if (!nav) return "direct";
  const ua = nav.userAgent ?? "";
  // iPhone / iPad / iPod, plus iPadOS Safari reporting a desktop Macintosh UA.
  const isIos =
    /iP(hone|ad|od)/.test(ua) ||
    ((nav.platform === "MacIntel" || /Macintosh/.test(ua)) && (nav.maxTouchPoints ?? 0) > 1);
  if (isIos) return "always-element";
  const isDesktopSafari =
    /Safari\//.test(ua) && !/Chrom(e|ium)|CriOS|Edg|OPR|Firefox|FxiOS|Android/.test(ua);
  if (isDesktopSafari) return "element-when-hidden";
  return "direct";
}

let engine: Engine | null = null;
let policy: BackgroundRoutePolicy = "direct";
let mediaEl: HTMLAudioElement | null = null;
let streamDest: MediaStreamAudioDestinationNode | null = null;
let streamConnected = false;
let routedToElement = false;
let elementPrimed = false;
// Monotonic guard so an in-flight async moveToElement() can't overwrite a newer
// moveToDirect() or resetBackgroundRoute().
let routeSeq = 0;

/** Wire to the live engine. Called from ensurePlayer once the graph exists. */
export function attachBackground(e: Engine, policyOverride?: BackgroundRoutePolicy) {
  engine = e;
  policy = policyOverride ?? detectRoutePolicy();
}

function connectStream() {
  if (!engine || !streamDest || streamConnected) return;
  engine.monoNode.connect(streamDest); // after the mono downmix, like the speaker path
  streamConnected = true;
}

function disconnectStream() {
  if (!engine || !streamDest || !streamConnected) return;
  try {
    engine.monoNode.disconnect(streamDest);
  } catch {
    /* edge not present */
  }
  streamConnected = false;
}

async function moveToElement() {
  if (!engine || !mediaEl || !streamDest || routedToElement) return;
  const seq = ++routeSeq;
  const targetEngine = engine;
  const targetEl = mediaEl;
  connectStream();
  try {
    await targetEl.play();
    if (seq !== routeSeq || engine !== targetEngine || mediaEl !== targetEl) {
      targetEl.pause();
      return;
    }
    try {
      targetEngine.monoNode.disconnect(targetEngine.context.destination);
    } catch {
      /* wasn't connected to the speakers */
    }
    routedToElement = true;
  } catch {
    // Element playback blocked — keep the normal direct destination path.
    if (seq === routeSeq) disconnectStream();
  }
}

function moveToDirect() {
  ++routeSeq;
  if (!engine) return;
  if (routedToElement) {
    try {
      engine.monoNode.connect(engine.context.destination);
    } catch {
      /* already connected */
    }
    routedToElement = false;
  }
  try {
    mediaEl?.pause();
  } catch {
    /* already paused */
  }
  disconnectStream();
}

export function setupMediaElementRoute() {
  if (policy === "direct") return;
  if (!engine || streamDest || typeof Audio === "undefined") return;
  try {
    const dest: MediaStreamAudioDestinationNode = engine.context.createMediaStreamDestination();
    const el = new Audio();
    el.srcObject = dest.stream;
    el.setAttribute("playsinline", "");
    el.preload = "auto";
    el.style.display = "none";
    document.body.appendChild(el);
    streamDest = dest;
    mediaEl = el;
  } catch {
    streamDest = null;
    mediaEl = null;
  }
}

/** Pause the routed <audio> element when the transport pauses. Once output is
 *  moved to it, that element is the only sink — the worklet going silent doesn't
 *  pause it, so its own `paused` state stays false and the OS transport keeps
 *  reading it as playing; pausing it keeps that state coherent with ours. It must
 *  NOT be left playing silence: iOS then auto-derives the media-session state as
 *  "playing" and overrides our "paused", flipping the lock-screen icon and
 *  breaking resume. */
export function pauseMediaElement() {
  mediaEl?.pause();
}

/** Drop the media-element route so a freshly-recreated engine rebuilds it from
 *  scratch (used when the AudioContext is torn down + replaced — see the
 *  recreate-on-stall path). Removes the stale <audio> and clears the route flags
 *  so setupMediaElementRoute()/routeAudioToElement() run again on the new graph. */
export function resetBackgroundRoute() {
  ++routeSeq;
  disconnectStream();
  try {
    mediaEl?.pause();
    mediaEl?.remove();
  } catch {
    /* already gone */
  }
  mediaEl = null;
  streamDest = null;
  streamConnected = false;
  routedToElement = false;
  elementPrimed = false;
}

/** Arm or activate the media-element route inside a play gesture.
 *  - "direct": no-op (stays on context.destination).
 *  - "always-element" (iOS): immediately moves output onto <audio>.
 *  - "element-when-hidden" (desktop Safari): gesture-blesses the muted <audio>
 *    once while keeping foreground output on context.destination, so a later
 *    visibilitychange → hidden can swap onto <audio> without hitting autoplay. */
export async function routeAudioToElement() {
  if (policy === "direct" || !mediaEl || !engine) return;
  if (policy === "always-element") {
    await moveToElement();
    return;
  }
  // Desktop Safari: if already hidden, route now; otherwise keep direct output
  // and silently unlock the element inside this user gesture for later.
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    await moveToElement();
    return;
  }
  if (elementPrimed) return;
  const el = mediaEl;
  const seq = routeSeq;
  try {
    el.muted = true;
    await el.play();
    if (seq === routeSeq && !routedToElement) {
      el.pause();
    }
    elementPrimed = true;
  } catch {
    /* autoplay blocked — will retry on next gesture */
  } finally {
    el.muted = false;
  }
}

/** Swap desktop Safari onto the MediaStream <audio> element only while the tab
 *  is hidden, and back onto direct context.destination when visible again. No-op
 *  on desktop Chromium/Firefox ("direct") and on iOS ("always-element"). */
export async function syncBackgroundVisibility(hidden: boolean, active: boolean) {
  if (policy !== "element-when-hidden") return;
  if (hidden) {
    if (active) await moveToElement();
  } else {
    moveToDirect();
  }
}

/** Revive the audio path on a user gesture (play / unpause / return-to-foreground).
 *  iOS suspends an idle or interrupted AudioContext AND pauses an idle media
 *  element after a while — and once output has been routed to the element, that
 *  element is the worklet's ONLY sink (we disconnected context.destination). This
 *  resumes the context and re-plays the element; play() on an already-playing
 *  element resolves immediately, so it's safe to call on every gesture.
 *  NOTE: a context iOS left dead behind a state="running" lie can't be revived
 *  here (resume() is a no-op) — that's handled by a full engine recreate on the
 *  next play tap (see player.svelte's recreateEngine). */
export async function wakeAudio() {
  if (!engine) return;
  try {
    if (engine.context.state !== "running") await engine.context.resume();
  } catch {
    /* resume blocked/unsupported — recovers on the next gesture */
  }
  if (routedToElement && mediaEl) {
    try {
      await mediaEl.play();
    } catch {
      /* element won't replay — audible again after another gesture */
    }
  }
}
