import { arenaContainerSize } from "../components/DragArena";

/** Padding of the experiment page on each side. */
export const EXPERIMENT_PAGE_PADDING = 20;

/**
 * Diameter of the arena circle for a trial. The circle, the start seats around it and the Done
 * button must fit the viewport without scrolling, so the largest size whose full container fits
 * is used. Below the minimum the arena keeps the minimum and the participant can zoom out. A dense
 * first trial (all stimuli at once) keeps a larger minimum so its tokens still fit in the circle.
 */
export function getExperimentArenaSize(width: number, height: number, stimulusCount: number): number {
  const denseTrial = stimulusCount > 24;
  const maxSize = denseTrial ? 760 : 640;
  const minSize = denseTrial ? 360 : 200;
  const room = Math.min(width, height) - 2 * EXPERIMENT_PAGE_PADDING;
  for (let size = maxSize; size > minSize; size -= 2) {
    if (arenaContainerSize(stimulusCount, size) <= room) return size;
  }
  return minSize;
}
