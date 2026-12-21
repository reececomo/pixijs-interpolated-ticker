/**
 * A frame this close to a whole number of updates, or to a whole fraction of
 * one, counts as exactly that. Covers rAF jitter and Safari's whole-millisecond
 * timestamps.
 */
const SNAP_TOLERANCE_MS = 1;

/** The smallest fraction of an update a frame snaps to: 240Hz at 60Hz. */
const MAX_FRAMES_PER_UPDATE = 4;

/**
 * Snap a frame's length to a whole number of updates, or a whole fraction of
 * one, when it is within {@link SNAP_TOLERANCE_MS} of it.
 *
 * Unsnapped, an update rate that matches the display leaves the leftover time
 * on an update boundary, and jitter flips frames between running no update and
 * running two.
 */
export function snapFrameMS(frameMS: number, fixedDeltaMS: number): number
{
  const updates = Math.round(frameMS / fixedDeltaMS);

  if (updates >= 1)
  {
    const snapped = updates * fixedDeltaMS;

    if (Math.abs(frameMS - snapped) <= SNAP_TOLERANCE_MS) return snapped;
  }

  if (frameMS > 0 && frameMS < fixedDeltaMS)
  {
    const framesPerUpdate = Math.round(fixedDeltaMS / frameMS);

    if (framesPerUpdate <= MAX_FRAMES_PER_UPDATE)
    {
      const snapped = fixedDeltaMS / framesPerUpdate;

      if (Math.abs(frameMS - snapped) <= SNAP_TOLERANCE_MS) return snapped;
    }
  }

  return frameMS;
}
