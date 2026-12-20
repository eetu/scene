// The drive's sprites: every file under ../sprites (drawn in dab, read through
// @anarkisti/dab/core), keyed by the name inside it, and what the car's art says about itself.
import { animationFrames, isPartRef, nodeAt, type SpriteFile } from "@anarkisti/dab/core";

/** Globbed rather than listed, so the folder is the registry: adding a sprite is one file, and
 *  renaming one in the editor (which moves the file) leaves no dangling import. */
const FILES = import.meta.glob<SpriteFile>("../sprites/*.json", { eager: true, import: "default" });

export const SPRITES: Record<string, SpriteFile> = Object.fromEntries(
  Object.values(FILES).map((sprite) => [sprite.name, sprite]),
);

/** Where the car's tyres meet the road, in its own pixels: the middle of each placed `wheel`. */
export const CAR_CONTACTS: number[] = (SPRITES.car.parts ?? [])
  .filter((p) => isPartRef(p) && p.use === "wheel")
  .map((p) => p.x + (SPRITES.wheel.w >> 1));

/** A part's animation as the art declares it, each way read rather than one played backwards. */
const partRun = (part: string, name: string): number[] => {
  const node = nodeAt(SPRITES.car, [part]);
  return (node && animationFrames(node, name)) || [0];
};
/** The driver's door: the near one, as the car shows its right side and is right-hand drive. */
export const DRIVER_DOOR = "door_r";
export const DOOR_OPEN = partRun(DRIVER_DOOR, "open");
export const DOOR_CLOSE = partRun(DRIVER_DOOR, "close");
