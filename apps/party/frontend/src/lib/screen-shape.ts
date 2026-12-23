// Full-screen sizes of the DOS and Amiga era whose pixels weren't square, and the
// shape they had on a monitor. The transcoder does the same for the formats it
// converts (`services/transcoder/src/aspect.rs`); this is for those the browser
// shows as they are, mostly GIFs, which have no usable aspect of their own.
const FULL = 4 / 3;
const SCREENS: Record<string, number> = {
  "320x200": FULL,
  "320x400": FULL,
  "320x480": FULL,
  "360x240": FULL,
  "360x480": FULL,
  "640x200": FULL,
  "640x350": FULL,
  "640x400": FULL,
  "640x256": 5 / 4, // PAL Amiga
};

/** Width over height to show a picture of this size at, or null for its own. */
export function screenShape(width: number, height: number): number | null {
  return SCREENS[`${width}x${height}`] ?? null;
}
