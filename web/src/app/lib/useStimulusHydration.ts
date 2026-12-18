import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";

export interface HydratableStimulus {
    id: string;
    label: string;
    mediaUrl: string;
    mediaType: "video" | "audio" | "image";
    thumbnail?: string;
}

export interface HydrationSources {
    /** Media stored in this browser for a local study, looked up by file name. */
    getCachedMedia: (label: string) => Promise<{ blob: Blob; thumbnail?: string } | null>;
    /** First-frame thumbnail for a playable video URL, or null when the frame cannot be read. */
    captureThumbnail: (url: string) => Promise<string | null>;
    createObjectUrl: (blob: Blob) => string;
}

function stateKey(s: HydratableStimulus): string {
    return `${s.id}\u0000${s.mediaUrl}\u0000${s.thumbnail ? 1 : 0}`;
}

/**
 * Restores media for local-file studies and captures missing video thumbnails.
 *
 * Blob URLs kept in sessionStorage stop working when the page reloads, so each one is replaced by
 * a new URL for the file cached in IndexedDB. Every stimulus is handled once per state. Each
 * update re-renders and restarts the effect, and the restarted run skips what is already done,
 * so an update to one stimulus no longer stops the others from being restored.
 */
export function useStimulusHydration<S extends HydratableStimulus>(
    stimuli: S[],
    setStimuli: Dispatch<SetStateAction<S[]>>,
    sources: HydrationSources,
): void {
    const liveUrlsRef = useRef<Set<string>>(new Set());
    const settledRef = useRef<Set<string>>(new Set());
    const inFlightRef = useRef<Set<string>>(new Set());

    useEffect(() => {
        let cancelled = false;
        const liveUrls = liveUrlsRef.current;
        const settled = settledRef.current;
        const inFlight = inFlightRef.current;
        const isDeadBlob = (url: string) => url.startsWith("blob:") && !liveUrls.has(url);

        const run = async () => {
            for (const s of stimuli) {
                if (cancelled) return;
                const key = stateKey(s);
                if (settled.has(key) || inFlight.has(s.id)) continue;

                const restore = !s.mediaUrl || isDeadBlob(s.mediaUrl);
                const capture = !s.thumbnail && s.mediaType === "video";
                if (!restore && !capture) {
                    settled.add(key);
                    continue;
                }

                inFlight.add(s.id);
                try {
                    let mediaUrl = s.mediaUrl;
                    let thumbnail = s.thumbnail;
                    if (restore) {
                        const cached = await sources.getCachedMedia(s.label);
                        if (cached) {
                            mediaUrl = sources.createObjectUrl(cached.blob);
                            liveUrls.add(mediaUrl);
                            if (!thumbnail && cached.thumbnail) thumbnail = cached.thumbnail;
                        }
                    }
                    if (!thumbnail && s.mediaType === "video" && mediaUrl && !isDeadBlob(mediaUrl)) {
                        thumbnail = (await sources.captureThumbnail(mediaUrl)) ?? undefined;
                    }
                    settled.add(key);
                    settled.add(stateKey({ ...s, mediaUrl, thumbnail }));
                    if (mediaUrl !== s.mediaUrl || thumbnail !== s.thumbnail) {
                        setStimuli((current) => current.map((item) => (
                            item.id === s.id && item.mediaUrl === s.mediaUrl
                                ? { ...item, mediaUrl, thumbnail }
                                : item
                        )));
                    }
                } finally {
                    inFlight.delete(s.id);
                }
            }
        };
        void run();
        return () => {
            cancelled = true;
        };
    }, [stimuli, setStimuli, sources]);
}
