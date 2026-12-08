import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { useStimulusHydration, type HydratableStimulus, type HydrationSources } from "./useStimulusHydration";

function stimulus(i: number, extra: Partial<HydratableStimulus> = {}): HydratableStimulus {
    return {
        id: `id-${i}`,
        label: `clip_${i}.mp4`,
        mediaUrl: `blob:https://example.test/stale-${i}`,
        mediaType: "video",
        thumbnail: `data:image/jpeg;base64,thumb-${i}`,
        ...extra,
    };
}

// IndexedDB reads and video frame capture finish in a later task, after React has re-rendered.
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function makeSources(overrides: Partial<HydrationSources> = {}) {
    let n = 0;
    const sources: HydrationSources = {
        getCachedMedia: vi.fn(async () => {
            await tick();
            return { blob: new Blob(["x"]) };
        }),
        captureThumbnail: vi.fn(async () => {
            await tick();
            return "data:image/jpeg;base64,captured";
        }),
        createObjectUrl: vi.fn(() => `blob:https://example.test/fresh-${++n}`),
        ...overrides,
    };
    return sources;
}

function useHarness(initial: HydratableStimulus[], sources: HydrationSources) {
    const [stimuli, setStimuli] = useState(initial);
    useStimulusHydration(stimuli, setStimuli, sources);
    return { stimuli, setStimuli };
}

describe("useStimulusHydration", () => {
    it("restores every local clip after a reload, not only the first", async () => {
        const sources = makeSources();
        const initial = [1, 2, 3, 4, 5].map((i) => stimulus(i));
        const { result } = renderHook(() => useHarness(initial, sources));

        await waitFor(() => {
            expect(result.current.stimuli.every((s) => s.mediaUrl.includes("fresh-"))).toBe(true);
        });
        expect(new Set(result.current.stimuli.map((s) => s.mediaUrl)).size).toBe(5);
    });

    it("finishes when the stimulus list is replaced while it runs", async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const sources = makeSources({
            getCachedMedia: vi.fn(async () => {
                await gate;
                return { blob: new Blob(["x"]) };
            }),
        });
        const initial = [1, 2, 3].map((i) => stimulus(i));
        const { result } = renderHook(() => useHarness(initial, sources));

        // The server load replaces the list with new objects for the same stimuli.
        act(() => {
            result.current.setStimuli(initial.map((s) => ({ ...s })));
        });
        release();

        await waitFor(() => {
            expect(result.current.stimuli.every((s) => s.mediaUrl.includes("fresh-"))).toBe(true);
        });
    });

    it("captures a thumbnail for every linked video that has none", async () => {
        const sources = makeSources();
        const initial = [1, 2, 3].map((i) => stimulus(i, {
            mediaUrl: `https://media.example.test/clip_${i}.mp4`,
            thumbnail: undefined,
        }));
        const { result } = renderHook(() => useHarness(initial, sources));

        await waitFor(() => {
            expect(result.current.stimuli.every((s) => s.thumbnail === "data:image/jpeg;base64,captured")).toBe(true);
        });
        expect(sources.getCachedMedia).not.toHaveBeenCalled();
    });

    it("tries each stimulus once when nothing can be restored", async () => {
        const sources = makeSources({
            getCachedMedia: vi.fn(async () => {
                await tick();
                return null;
            }),
            captureThumbnail: vi.fn(async () => null),
        });
        const initial = [1, 2, 3].map((i) => stimulus(i, { mediaUrl: "", thumbnail: undefined }));
        const { result } = renderHook(() => useHarness(initial, sources));

        await waitFor(() => expect(sources.getCachedMedia).toHaveBeenCalledTimes(3));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sources.getCachedMedia).toHaveBeenCalledTimes(3);
        expect(sources.captureThumbnail).not.toHaveBeenCalled();
        expect(result.current.stimuli).toEqual(initial);
    });

    it("leaves hosted stimuli alone", async () => {
        const sources = makeSources();
        const initial = [1, 2].map((i) => stimulus(i, { mediaUrl: `https://cdn.example.test/${i}.mp4` }));
        const { result } = renderHook(() => useHarness(initial, sources));

        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sources.getCachedMedia).not.toHaveBeenCalled();
        expect(sources.captureThumbnail).not.toHaveBeenCalled();
        expect(result.current.stimuli).toBe(initial);
    });
});
