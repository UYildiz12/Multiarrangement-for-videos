import { arenaContainerSize } from "../components/DragArena";
import { EXPERIMENT_PAGE_PADDING, getExperimentArenaSize } from "./experimentDisplay";

// Viewports after browser chrome: laptops (1366x768 and 1024x768 screens), a 1440x900 screen,
// a small window and phones.
const VIEWPORTS: [number, number][] = [
  [1366, 657], [1366, 768], [1024, 657], [1440, 790], [800, 604], [390, 664], [375, 640],
];

describe("getExperimentArenaSize", () => {
  it("fits the circle, the start seats and the Done button in the viewport", () => {
    for (const [w, h] of VIEWPORTS) {
      for (const n of [3, 5, 8, 10, 16]) {
        const size = getExperimentArenaSize(w, h, n);
        expect(arenaContainerSize(n, size) + 2 * EXPERIMENT_PAGE_PADDING).toBeLessThanOrEqual(Math.min(w, h));
      }
    }
  });

  it("fits a 58-stimulus first trial on a laptop and keeps its circle usable", () => {
    const size = getExperimentArenaSize(1366, 657, 58);
    expect(arenaContainerSize(58, size) + 2 * EXPERIMENT_PAGE_PADDING).toBeLessThanOrEqual(657);
    for (const [w, h] of VIEWPORTS) {
      expect(getExperimentArenaSize(w, h, 58)).toBeGreaterThanOrEqual(360);
    }
  });

  it("keeps the usual caps on large screens", () => {
    expect(getExperimentArenaSize(2560, 1300, 8)).toBe(640);
    expect(getExperimentArenaSize(2560, 1300, 58)).toBeGreaterThan(700);
  });
});
