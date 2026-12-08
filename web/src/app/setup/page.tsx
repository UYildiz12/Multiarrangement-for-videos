"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useState, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "../lib/api";
import { useKey } from "../lib/KeyContext";
import { cacheMedia } from "../lib/mediaCache";
import { refreshOwnerData, useOwnerChains } from "../lib/ownerData";
import { getSupabaseClient, SUPABASE_BUCKET } from "../lib/supabaseClient";
import {
    IMAGE_DURATION_FALLBACK,
    buildInstructions,
    coalesceDuration,
    dataUrlToBlob,
    detectUploadedMediaType,
    getFileExtension,
    hasUnhostableCustomMedia,
    serializeVideosForSession,
    parseMediaLinks,
} from "../lib/setupHelpers";

type Paradigm = "setcover" | "adaptive" | "pairwise";
type EvidenceWeightMode = "max" | "rms" | "k2012";
type WeightMode = "auto" | EvidenceWeightMode;
type RobustMethod = "none" | "winsor" | "huber";

interface AvailableVideo {
    filename: string;
    label: string;
    url: string;
    mediaType: "video" | "audio" | "image";
    thumbnail?: string;
    durationSeconds?: number;
}

interface VideoFile {
    name: string;
    url: string;
    thumbnail?: string;
    selected: boolean;
    mediaType: "video" | "audio" | "image";
    durationSeconds?: number;
    sourceFile?: File;
    thumbnailDataUrl?: string;
    mediaStoragePath?: string;
    thumbnailStoragePath?: string;
    registerUrl?: string;
    thumbnailRegisterUrl?: string;
}

interface HostedStudyIdentity {
    id: string;
    owner_id: string;
}

interface ExperimentConfig {
    paradigm: Paradigm;
    language: "en" | "tr";
    instructionsMode: "off" | "en" | "tr" | "custom";
    customInstructions: string;
    videos: VideoFile[];
    batchSize: number;
    scheduleMode: "compact" | "balanced";
    pairRepeats: number;
    flex: boolean;
    optimizeTrialOrder: boolean;
    counterbalanceSchedules: boolean;
    counterbalanceFamilySize: number;
    setcoverWeightMode: WeightMode;
    setcoverWeightAlpha: number;
    useInverseMds: boolean;
    inverseMdsMaxIter: number;
    inverseMdsStepC: number;
    inverseMdsTol: number;
    robustMethod: RobustMethod;
    robustWinsorHigh: number;
    robustHuberC: number;
    evidenceThreshold: number;
    stopOnUtility: boolean;
    skipInitial: boolean;
    minSubsetSize: number;
    maxSubsetSize: number;
    evidenceWeightMode: EvidenceWeightMode;
    evidenceAlpha: number;
    utilityExponent: number;
    timeCostExponent: number;
    arenaMax: number;
    maxJaccard: number | null;
    overlapPenalty: number;
    recencyPenalty: number;
    unseenBoost: number;
    stressWeight: number;
    recencyDecay: number;
    durationCostWeight: number;
    targetTimeSeconds: number | null;
    targetTimeTolerance: number;
    durationCostCapPerItem: number | null;
    longClipThresholdSeconds: number | null;
    minLongClipInclusionRate: number;
    longClipBoost: number;
    coldStartRequireUnseenTrials: number;
    avoidAnchorReuse: boolean;
    timeLimitMinutes: number | null;
    randomizePairs: boolean;
}

const defaultConfig: ExperimentConfig = {
    paradigm: "setcover",
    language: "en",
    instructionsMode: "en",
    customInstructions: "",
    videos: [],
    batchSize: 6,
    scheduleMode: "compact",
    pairRepeats: 1,
    flex: false,
    optimizeTrialOrder: true,
    counterbalanceSchedules: true,
    counterbalanceFamilySize: 16,
    setcoverWeightMode: "auto",
    setcoverWeightAlpha: 2.0,
    useInverseMds: false,
    inverseMdsMaxIter: 15,
    inverseMdsStepC: 0.3,
    inverseMdsTol: 1e-4,
    robustMethod: "none",
    robustWinsorHigh: 0.98,
    robustHuberC: 0.9,
    evidenceThreshold: 0.35,
    stopOnUtility: false,
    skipInitial: false,
    minSubsetSize: 4,
    maxSubsetSize: 6,
    evidenceWeightMode: "k2012",
    evidenceAlpha: 2.0,
    utilityExponent: 10.0,
    timeCostExponent: 1.5,
    arenaMax: 1.0,
    maxJaccard: null,
    overlapPenalty: 0.0,
    recencyPenalty: 0.0,
    unseenBoost: 0.0,
    stressWeight: 0.0,
    recencyDecay: 0.85,
    durationCostWeight: 0.0,
    targetTimeSeconds: null,
    targetTimeTolerance: 0.05,
    durationCostCapPerItem: null,
    longClipThresholdSeconds: null,
    minLongClipInclusionRate: 0.0,
    longClipBoost: 0.0,
    coldStartRequireUnseenTrials: 0,
    avoidAnchorReuse: false,
    timeLimitMinutes: null,
    randomizePairs: true,
};

const SETCOVER_MAX_STIMULI = 100;
const SETCOVER_LIMIT_MESSAGE = `Set-cover studies can have at most ${SETCOVER_MAX_STIMULI} stimuli. Use Adaptive (Lift-the-Weakest) for larger sets.`;

export default function SetupPage() {
    const router = useRouter();
    const { adminKey, setAdminKey, isLocalBypass, authReady } = useKey();
    const [config, setConfig] = useState<ExperimentConfig>(defaultConfig);
    const [videoSource, setVideoSource] = useState<"preset" | "upload">("preset");
    const [classicVideos, setClassicVideos] = useState<VideoFile[]>([]);
    const [loadingPresets, setLoadingPresets] = useState(false);
    const [loadingError, setLoadingError] = useState<string | null>(null);
    const [processingUploads, setProcessingUploads] = useState(false);
    const [starting, setStarting] = useState(false);
    const [startError, setStartError] = useState<string | null>(null);
    const [publishing, setPublishing] = useState(false);
    const [publishError, setPublishError] = useState<string | null>(null);
    const [publishedStudyId, setPublishedStudyId] = useState<string | null>(null);
    const [inviteParticipantId, setInviteParticipantId] = useState("");
    const [creatingInvite, setCreatingInvite] = useState(false);
    const [inviteLink, setInviteLink] = useState<string | null>(null);
    const [inviteError, setInviteError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [uploadMode, setUploadMode] = useState<"local" | "supabase" | "links">("local");
    const [linksText, setLinksText] = useState("");
    const [linksFallbackType, setLinksFallbackType] = useState<"video" | "audio" | "image">("video");
    const [linksError, setLinksError] = useState<string | null>(null);
    const supabaseAvailable = Boolean(getSupabaseClient());

    // Chain integration state
    const [selectedChainId, setSelectedChainId] = useState<string>("");
    const [addingToChain, setAddingToChain] = useState(false);
    const [addedToChain, setAddedToChain] = useState<string | null>(null);
    const [chainError, setChainError] = useState<string | null>(null);
    const canFetchOwnerData = adminKey.trim().length > 0 || isLocalBypass;
    const { data: chainOptions = [] } = useOwnerChains(adminKey, Boolean(publishedStudyId) && canFetchOwnerData);
    const chains = chainOptions.map((chain) => ({ id: chain.id, name: chain.name }));

    useEffect(() => {
        let cancelled = false;
        const loadPresets = async () => {
            setLoadingPresets(true);
            setLoadingError(null);
            try {
                const res = await fetch("/api/videos");
                if (!res.ok) {
                    throw new Error(`Failed to load media (${res.status})`);
                }
                const data = await res.json();
                const items = (data.videos || []) as AvailableVideo[];
                const mapped = items.map((v) => ({
                    name: v.label || v.filename,
                    url: v.url,
                    thumbnail: v.thumbnail,
                    selected: false,
                    mediaType: v.mediaType,
                    durationSeconds: typeof v.durationSeconds === "number" ? v.durationSeconds : undefined,
                }));
                if (!cancelled) {
                    setClassicVideos(mapped);
                }
            } catch (err) {
                if (!cancelled) {
                    const msg = err instanceof Error ? err.message : "Failed to load media";
                    setLoadingError(msg);
                }
            } finally {
                if (!cancelled) {
                    setLoadingPresets(false);
                }
            }
        };
        loadPresets();
        return () => {
            cancelled = true;
        };
    }, []);

    // Preset selection handlers
    const selectPreset = (count: 16 | 36 | 58) => {
        const targetCount = Math.min(count, classicVideos.length);
        const newVideos = classicVideos.map((v, i) => ({
            ...v,
            selected: i < targetCount,
        }));
        setClassicVideos(newVideos);
    };

    const toggleVideo = (index: number) => {
        const newVideos = [...classicVideos];
        newVideos[index] = { ...newVideos[index], selected: !newVideos[index].selected };
        setClassicVideos(newVideos);
    };

    const clearSelection = () => {
        setClassicVideos(classicVideos.map((v) => ({ ...v, selected: false })));
    };

    // File upload handler
    const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = e.target.files;
        if (!files || files.length === 0) return;

        setProcessingUploads(true);
        const newVideos: VideoFile[] = [];

        for (const file of Array.from(files)) {
            const label = file.name.replace(/\.[^/.]+$/, "");
            const mediaType = detectUploadedMediaType(file);
            if (!mediaType) {
                continue;
            }
            if (mediaType === "video") {
                const durationSeconds = await getDurationFromFile(file, "video");
                const previewUrl = URL.createObjectURL(file);
                try {
                    const thumbnail = await extractThumbnail(file);
                    newVideos.push({
                        name: label,
                        url: previewUrl,
                        thumbnail,
                        selected: true,
                        mediaType: "video",
                        durationSeconds: coalesceDuration(durationSeconds, "video"),
                        sourceFile: uploadMode === "supabase" ? file : undefined,
                        thumbnailDataUrl: uploadMode === "supabase" ? thumbnail : undefined,
                    });
                    if (uploadMode === "local") {
                        await cacheMedia(label, {
                            blob: file,
                            mediaType: "video",
                            thumbnail,
                            durationSeconds: coalesceDuration(durationSeconds, "video"),
                        });
                    }
                } catch {
                    newVideos.push({
                        name: label,
                        url: previewUrl,
                        selected: true,
                        mediaType: "video",
                        durationSeconds: coalesceDuration(durationSeconds, "video"),
                        sourceFile: uploadMode === "supabase" ? file : undefined,
                    });
                    if (uploadMode === "local") {
                        await cacheMedia(label, {
                            blob: file,
                            mediaType: "video",
                            durationSeconds: coalesceDuration(durationSeconds, "video"),
                        });
                    }
                }
            } else if (mediaType === "audio") {
                const durationSeconds = await getDurationFromFile(file, "audio");
                const previewUrl = URL.createObjectURL(file);
                newVideos.push({
                    name: label,
                    url: previewUrl,
                    thumbnail: "/audio.png",
                    selected: true,
                    mediaType: "audio",
                    durationSeconds: coalesceDuration(durationSeconds, "audio"),
                    sourceFile: uploadMode === "supabase" ? file : undefined,
                });
                if (uploadMode === "local") {
                    await cacheMedia(label, {
                        blob: file,
                        mediaType: "audio",
                        thumbnail: "/audio.png",
                        durationSeconds: coalesceDuration(durationSeconds, "audio"),
                    });
                }
            } else if (mediaType === "image") {
                const previewUrl = URL.createObjectURL(file);
                newVideos.push({
                    name: label,
                    url: previewUrl,
                    thumbnail: previewUrl,
                    selected: true,
                    mediaType: "image",
                    durationSeconds: coalesceDuration(null, "image"),
                    sourceFile: uploadMode === "supabase" ? file : undefined,
                });
                if (uploadMode === "local") {
                    await cacheMedia(label, {
                        blob: file,
                        mediaType: "image",
                        thumbnail: previewUrl,
                        durationSeconds: coalesceDuration(null, "image"),
                    });
                }
            }
        }

        setConfig((prev) => ({
            ...prev,
            videos: [...prev.videos, ...newVideos],
        }));
        setProcessingUploads(false);
    };

    // Links to files the experimenter hosts elsewhere (OSF, a university server, ...): nothing is uploaded.
    const handleAddLinks = async () => {
        const { links, errors } = parseMediaLinks(linksText, linksFallbackType);
        setLinksError(errors.length ? errors.join("; ") : null);
        if (links.length === 0) return;
        setProcessingUploads(true);
        const added: VideoFile[] = [];
        for (const link of links) {
            const durationSeconds = link.mediaType === "image"
                ? null
                : await getDurationFromUrl(link.url, link.mediaType === "audio" ? "audio" : "video", false);
            const thumbnail = link.mediaType === "image"
                ? link.url
                : link.mediaType === "audio"
                    ? "/audio.png"
                    : (await captureLinkedThumbnail(link.url)) ?? undefined;
            added.push({
                name: link.name,
                url: link.url,
                thumbnail,
                selected: true,
                mediaType: link.mediaType,
                durationSeconds: coalesceDuration(durationSeconds, link.mediaType),
            });
        }
        setConfig((prev) => ({ ...prev, videos: [...prev.videos, ...added] }));
        setLinksText("");
        setProcessingUploads(false);
    };

    const selectedCount = videoSource === "preset"
        ? classicVideos.filter((v) => v.selected).length
        : config.videos.length;
    const minItemsRequired = config.paradigm === "pairwise" ? 2 : 3;
    // Stored set-cover schedules cover up to 100 stimuli; the server refuses larger set-cover studies.
    const setcoverTooLarge = config.paradigm === "setcover" && selectedCount > SETCOVER_MAX_STIMULI;
    const keyHeaders: Record<string, string> = adminKey.trim()
        ? { "x-experimenter-key": adminKey.trim() }
        : {};

    const describeAuthError = (err: unknown, fallback: string) => {
        const msg = err instanceof Error ? err.message : fallback;
        if (!msg.includes("API error 401")) {
            return msg;
        }
        if (adminKey.trim()) {
            return msg;
        }
        return "Experimenter key required. Enter one on Dashboard, or set LOCAL_DEV_BYPASS_AUTH=1 on the backend.";
    };

    const addIfNumber = (target: Record<string, unknown>, key: string, value: number | null | undefined) => {
        if (value === null || value === undefined || Number.isNaN(value)) return;
        target[key] = value;
    };

    const handleStart = async () => {
        if (selectedCount < minItemsRequired) {
            alert(`Please select at least ${minItemsRequired} items for the experiment.`);
            return;
        }
        if (setcoverTooLarge) {
            alert(SETCOVER_LIMIT_MESSAGE);
            return;
        }

        const videosToUse = videoSource === "preset"
            ? classicVideos.filter((v) => v.selected)
            : config.videos;
        if (videoSource === "upload" && uploadMode === "supabase" && hasUnhostableCustomMedia(videosToUse)) {
            alert("Some uploaded items are still local-only. Re-add them while Hosted (Supabase) is selected.");
            return;
        }
        if (starting) return;
        setStarting(true);
        setStartError(null);

        try {
            const videosWithDuration = await ensureDurations(videosToUse);
            const instructions = buildInstructions(config);
            const participantId = (() => {
                const existing = sessionStorage.getItem("participantId");
                if (existing) return existing;
                if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
                    return crypto.randomUUID();
                }
                return `p_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`;
            })();
            sessionStorage.setItem("participantId", participantId);

            const studyConfig: Record<string, unknown> = {};
            addIfNumber(studyConfig, "time_limit_minutes", config.timeLimitMinutes);
            if (config.paradigm !== "pairwise" && config.robustMethod !== "none") {
                studyConfig.robust_method = config.robustMethod;
                addIfNumber(studyConfig, "robust_winsor_high", config.robustWinsorHigh);
                addIfNumber(studyConfig, "robust_huber_c", config.robustHuberC);
            }
            if (config.paradigm === "setcover") {
                studyConfig.batch_size = config.batchSize;
                studyConfig.schedule_mode = config.scheduleMode;
                studyConfig.pair_repeats = config.pairRepeats;
                studyConfig.flex = config.flex;
                studyConfig.optimize_trial_order = config.optimizeTrialOrder;
                studyConfig.counterbalance_schedules = config.counterbalanceSchedules;
                studyConfig.counterbalance_family_size = config.counterbalanceFamilySize;
                studyConfig.setcover_weight_mode = config.setcoverWeightMode;
                studyConfig.setcover_weight_alpha = config.setcoverWeightAlpha;
                studyConfig.use_inverse_mds = config.useInverseMds;
                studyConfig.inverse_mds_max_iter = config.inverseMdsMaxIter;
                studyConfig.inverse_mds_step_c = config.inverseMdsStepC;
                studyConfig.inverse_mds_tol = config.inverseMdsTol;
            } else if (config.paradigm === "pairwise") {
                studyConfig.randomize_pairs = config.randomizePairs;
            } else {
                studyConfig.evidence_threshold = config.evidenceThreshold;
                studyConfig.stop_on_utility = config.stopOnUtility;
                studyConfig.skip_initial = config.skipInitial;
                studyConfig.min_subset_size = config.minSubsetSize;
                studyConfig.max_subset_size = config.maxSubsetSize;
                studyConfig.evidence_weight_mode = config.evidenceWeightMode;
                studyConfig.evidence_alpha = config.evidenceAlpha;
                studyConfig.utility_exponent = config.utilityExponent;
                studyConfig.use_inverse_mds = config.useInverseMds;
                studyConfig.inverse_mds_max_iter = config.inverseMdsMaxIter;
                studyConfig.inverse_mds_step_c = config.inverseMdsStepC;
                studyConfig.inverse_mds_tol = config.inverseMdsTol;
                studyConfig.time_cost_exponent = config.timeCostExponent;
                studyConfig.arena_max = config.arenaMax;
                addIfNumber(studyConfig, "max_jaccard", config.maxJaccard);
                studyConfig.overlap_penalty = config.overlapPenalty;
                studyConfig.recency_penalty = config.recencyPenalty;
                studyConfig.unseen_boost = config.unseenBoost;
                studyConfig.stress_weight = config.stressWeight;
                studyConfig.recency_decay = config.recencyDecay;
                studyConfig.duration_cost_weight = config.durationCostWeight;
                addIfNumber(studyConfig, "target_time_seconds", config.targetTimeSeconds);
                studyConfig.target_time_tolerance = config.targetTimeTolerance;
                addIfNumber(studyConfig, "duration_cost_cap_per_item", config.durationCostCapPerItem);
                addIfNumber(studyConfig, "long_clip_threshold_seconds", config.longClipThresholdSeconds);
                studyConfig.min_long_clip_inclusion_rate = config.minLongClipInclusionRate;
                studyConfig.long_clip_boost = config.longClipBoost;
                studyConfig.cold_start_require_unseen_trials = config.coldStartRequireUnseenTrials;
                studyConfig.avoid_anchor_reuse = config.avoidAnchorReuse;
            }

            const study = await apiFetch<HostedStudyIdentity>("/api/v1/studies", {
                method: "POST",
                headers: keyHeaders,
                body: JSON.stringify({
                    name: "Multiarrangement Web Study",
                    description: "Web session",
                    paradigm: config.paradigm,
                    language: config.language,
                    config: studyConfig,
                    instructions: instructions ?? null,
                }),
            });

            const studyVideos = await materializeStudyVideos(videosWithDuration, study, keyHeaders);
            const stimuliPayload = {
                stimuli: studyVideos.map((v, i) => ({
                    ordinal: i,
                    filename: v.name,
                    media_type: v.mediaType,
                    media_url: v.registerUrl ?? v.url,
                    thumbnail_url: v.thumbnailRegisterUrl ?? v.thumbnail ?? null,
                    media_storage_path: v.mediaStoragePath ?? null,
                    thumbnail_storage_path: v.thumbnailStoragePath ?? null,
                    duration_seconds: v.durationSeconds ?? null,
                })),
            };
            await apiFetch(`/api/v1/studies/${study.id}/stimuli`, {
                method: "POST",
                headers: keyHeaders,
                body: JSON.stringify(stimuliPayload),
            });

            const session = await apiFetch<{ session_id: string }>(
                `/api/v1/studies/${study.id}/sessions`,
                {
                    method: "POST",
                    body: JSON.stringify({ participant_id: participantId }),
                }
            );

            const stimuliForClient = studyVideos.map((v, i) => ({
                id: `stim-${i}`,
                ordinal: i,
                label: v.name,
                mediaUrl: v.url,
                thumbnail: v.thumbnail,
                mediaType: v.mediaType,
            }));

            sessionStorage.setItem("experimentConfig", JSON.stringify({
                ...config,
                videos: serializeVideosForSession(studyVideos),
            }));
            if (instructions && instructions.length > 0) {
                sessionStorage.setItem("experimentInstructions", JSON.stringify(instructions));
            } else {
                sessionStorage.removeItem("experimentInstructions");
            }
            sessionStorage.setItem("experimentStimuli", JSON.stringify(stimuliForClient));
            sessionStorage.setItem("experimentSessionId", session.session_id);
            sessionStorage.setItem("experimentStudyId", study.id);

            router.push(`/experiment?session=${session.session_id}`);
        } catch (err) {
            setStartError(describeAuthError(err, "Failed to start experiment"));
        } finally {
            setStarting(false);
        }
    };

    const handlePublish = async () => {
        if (selectedCount < minItemsRequired) {
            setPublishError(`Please select at least ${minItemsRequired} items.`);
            return;
        }
        if (setcoverTooLarge) {
            setPublishError(SETCOVER_LIMIT_MESSAGE);
            return;
        }
        if (videoSource === "upload" && uploadMode === "local") {
            setPublishError("Custom uploads are local to your browser. Use preset media, upload to hosted storage, or paste links to your files.");
            return;
        }

        const videosToUse = videoSource === "preset"
            ? classicVideos.filter((v) => v.selected)
            : config.videos;
        if (videoSource === "upload" && uploadMode === "supabase" && hasUnhostableCustomMedia(videosToUse)) {
            setPublishError("Some uploaded items are still local-only. Re-add them while Hosted (Supabase) is selected.");
            return;
        }
        setPublishing(true);
        setPublishError(null);
        setInviteLink(null);
        setInviteError(null);
        try {
            const videosWithDuration = await ensureDurations(videosToUse);
            const instructions = buildInstructions(config);
            const studyConfig: Record<string, unknown> = {};
            addIfNumber(studyConfig, "time_limit_minutes", config.timeLimitMinutes);
            if (config.paradigm !== "pairwise" && config.robustMethod !== "none") {
                studyConfig.robust_method = config.robustMethod;
                addIfNumber(studyConfig, "robust_winsor_high", config.robustWinsorHigh);
                addIfNumber(studyConfig, "robust_huber_c", config.robustHuberC);
            }
            if (config.paradigm === "setcover") {
                studyConfig.batch_size = config.batchSize;
                studyConfig.schedule_mode = config.scheduleMode;
                studyConfig.pair_repeats = config.pairRepeats;
                studyConfig.flex = config.flex;
                studyConfig.optimize_trial_order = config.optimizeTrialOrder;
                studyConfig.counterbalance_schedules = config.counterbalanceSchedules;
                studyConfig.counterbalance_family_size = config.counterbalanceFamilySize;
                studyConfig.setcover_weight_mode = config.setcoverWeightMode;
                studyConfig.setcover_weight_alpha = config.setcoverWeightAlpha;
                studyConfig.use_inverse_mds = config.useInverseMds;
                studyConfig.inverse_mds_max_iter = config.inverseMdsMaxIter;
                studyConfig.inverse_mds_step_c = config.inverseMdsStepC;
                studyConfig.inverse_mds_tol = config.inverseMdsTol;
            } else if (config.paradigm === "pairwise") {
                studyConfig.randomize_pairs = config.randomizePairs;
            } else {

                studyConfig.evidence_threshold = config.evidenceThreshold;
                studyConfig.stop_on_utility = config.stopOnUtility;
                studyConfig.skip_initial = config.skipInitial;
                studyConfig.min_subset_size = config.minSubsetSize;
                studyConfig.max_subset_size = config.maxSubsetSize;
                studyConfig.evidence_weight_mode = config.evidenceWeightMode;
                studyConfig.evidence_alpha = config.evidenceAlpha;
                studyConfig.utility_exponent = config.utilityExponent;
                studyConfig.use_inverse_mds = config.useInverseMds;
                studyConfig.inverse_mds_max_iter = config.inverseMdsMaxIter;
                studyConfig.inverse_mds_step_c = config.inverseMdsStepC;
                studyConfig.inverse_mds_tol = config.inverseMdsTol;
                studyConfig.time_cost_exponent = config.timeCostExponent;
                studyConfig.arena_max = config.arenaMax;
                addIfNumber(studyConfig, "max_jaccard", config.maxJaccard);
                studyConfig.overlap_penalty = config.overlapPenalty;
                studyConfig.recency_penalty = config.recencyPenalty;
                studyConfig.unseen_boost = config.unseenBoost;
                studyConfig.stress_weight = config.stressWeight;
                studyConfig.recency_decay = config.recencyDecay;
                studyConfig.duration_cost_weight = config.durationCostWeight;
                addIfNumber(studyConfig, "target_time_seconds", config.targetTimeSeconds);
                studyConfig.target_time_tolerance = config.targetTimeTolerance;
                addIfNumber(studyConfig, "duration_cost_cap_per_item", config.durationCostCapPerItem);
                addIfNumber(studyConfig, "long_clip_threshold_seconds", config.longClipThresholdSeconds);
                studyConfig.min_long_clip_inclusion_rate = config.minLongClipInclusionRate;
                studyConfig.long_clip_boost = config.longClipBoost;
                studyConfig.cold_start_require_unseen_trials = config.coldStartRequireUnseenTrials;
                studyConfig.avoid_anchor_reuse = config.avoidAnchorReuse;
            }

            const study = await apiFetch<HostedStudyIdentity>("/api/v1/studies", {
                method: "POST",
                headers: keyHeaders,
                body: JSON.stringify({
                    name: "Multiarrangement Web Study",
                    description: "Published study",
                    paradigm: config.paradigm,
                    language: config.language,
                    config: studyConfig,
                    instructions: instructions ?? null,
                }),
            });

            const studyVideos = await materializeStudyVideos(videosWithDuration, study, keyHeaders);
            const stimuliPayload = {
                stimuli: studyVideos.map((v, i) => ({
                    ordinal: i,
                    filename: v.name,
                    media_type: v.mediaType,
                    media_url: v.registerUrl ?? v.url,
                    thumbnail_url: v.thumbnailRegisterUrl ?? v.thumbnail ?? null,
                    media_storage_path: v.mediaStoragePath ?? null,
                    thumbnail_storage_path: v.thumbnailStoragePath ?? null,
                    duration_seconds: v.durationSeconds ?? null,
                })),
            };
            await apiFetch(`/api/v1/studies/${study.id}/stimuli`, {
                method: "POST",
                headers: keyHeaders,
                body: JSON.stringify(stimuliPayload),
            });

            setPublishedStudyId(study.id);
            refreshOwnerData(adminKey, canFetchOwnerData);
        } catch (err) {
            setPublishError(describeAuthError(err, "Failed to publish study"));
        } finally {
            setPublishing(false);
        }
    };

    const handleGenerateInvite = async () => {
        if (!publishedStudyId) {
            setInviteError("Publish the study first.");
            return;
        }
        if (!inviteParticipantId.trim()) {
            setInviteError("Participant ID is required for a unique link.");
            return;
        }
        setInviteError(null);
        setCreatingInvite(true);
        try {
            const invites = await apiFetch<{ token: string }[]>(
                `/api/v1/admin/studies/${publishedStudyId}/invites`,
                {
                    method: "POST",
                    headers: keyHeaders,
                    body: JSON.stringify({ participant_id: inviteParticipantId, count: 1 }),
                }
            );
            const token = invites[0]?.token;
            if (!token) throw new Error("No invite token returned");
            const origin = typeof window !== "undefined" ? window.location.origin : "";
            const link = `${origin}/participate?invite=${token}`;
            setInviteLink(link);
        } catch (err) {
            setInviteError(describeAuthError(err, "Failed to create invite"));
        } finally {
            setCreatingInvite(false);
        }
    };

    const handleAddToChain = async () => {
        if (!publishedStudyId || !selectedChainId) return;
        setAddingToChain(true);
        setChainError(null);
        try {
            await apiFetch(
                `/api/v1/chains/${selectedChainId}/studies`,
                {
                    method: "POST",
                    headers: keyHeaders,
                    body: JSON.stringify({ study_id: publishedStudyId }),
                }
            );
            const chainName = chains.find(c => c.id === selectedChainId)?.name || "chain";
            setAddedToChain(chainName);
            refreshOwnerData(adminKey, canFetchOwnerData);
        } catch (err) {
            setChainError(describeAuthError(err, "Failed to add study to chain"));
        } finally {
            setAddingToChain(false);
        }
    };

    const inputStyle = {
        padding: "8px 12px",
        borderRadius: 4,
        border: "1px solid #444",
        background: "#1a1a1a",
        color: "#fff",
        fontSize: 14,
        width: "100%",
    };

    const optionalNumber = (value: string) => {
        if (value.trim() === "") return null;
        const parsed = parseFloat(value);
        if (Number.isNaN(parsed)) return null;
        if (parsed <= 0) return null;
        return parsed;
    };


    const labelStyle = {
        color: "#aaa",
        fontSize: 12,
        marginBottom: 4,
        display: "block" as const,
    };

    const sectionStyle = {
        background: "#111",
        padding: 20,
        borderRadius: 8,
        marginBottom: 16,
    };

    return (
        <div
            style={{
                minHeight: "calc(100vh - 56px)",
                background: "#000",
                color: "#fff",
                padding: 40,
                fontFamily: "'Inter', -apple-system, sans-serif",
                overflowY: "auto",
            }}
        >
            <div style={{ maxWidth: 800, margin: "0 auto" }}>
                {/* Breadcrumb */}
                <div style={{ marginBottom: 8, fontSize: 13, color: "#555" }}>
                    <Link href="/" style={{ color: "#666", textDecoration: "none" }}>Dashboard</Link>
                    <span style={{ margin: "0 8px" }}>/</span>
                    <span style={{ color: "#fff" }}>Setup</span>
                </div>

                <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 8 }}>
                    Experiment Setup
                </h1>
                <p style={{ color: "#666", fontSize: 14, marginBottom: 32 }}>
                    Configure your experiment settings
                </p>

                {/* Video Source Selection */}
                <div style={sectionStyle}>
                    <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>
                        Select Media
                    </h2>

                    {/* Source toggle */}
                    <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                        <button
                            onClick={() => setVideoSource("preset")}
                            style={{
                                padding: "8px 16px",
                                borderRadius: 4,
                                border: videoSource === "preset" ? "2px solid #00ff00" : "1px solid #444",
                                background: videoSource === "preset" ? "#0a2a0a" : "#1a1a1a",
                                color: "#fff",
                                cursor: "pointer",
                                fontSize: 13,
                            }}
                        >
                            Preset Library
                        </button>
                        <button
                            onClick={() => setVideoSource("upload")}
                            style={{
                                padding: "8px 16px",
                                borderRadius: 4,
                                border: videoSource === "upload" ? "2px solid #00ff00" : "1px solid #444",
                                background: videoSource === "upload" ? "#0a2a0a" : "#1a1a1a",
                                color: "#fff",
                                cursor: "pointer",
                                fontSize: 13,
                            }}
                        >
                            Upload Custom
                        </button>
                    </div>

                    {videoSource === "preset" ? (
                        <>
                            {/* Preset buttons */}
                            <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                                <button onClick={() => selectPreset(16)} style={presetBtnStyle(classicVideos.filter(v => v.selected).length === 16)}>16 Items</button>
                                <button onClick={() => selectPreset(36)} style={presetBtnStyle(classicVideos.filter(v => v.selected).length === 36)}>36 Items</button>
                                <button onClick={() => selectPreset(58)} style={presetBtnStyle(classicVideos.filter(v => v.selected).length === 58)}>58 Items</button>
                                <button onClick={clearSelection} style={{ ...presetBtnStyle(false), borderColor: "#666" }}>Clear</button>
                            </div>

                            {/* Video grid */}
                            {loadingPresets ? (
                                <div style={{ color: "#666", fontSize: 13 }}>Loading media...</div>
                            ) : loadingError ? (
                                <div style={{ color: "#ff6666", fontSize: 13 }}>{loadingError}</div>
                            ) : classicVideos.length === 0 ? (
                                <div style={{ color: "#666", fontSize: 13 }}>No media found in /public/videos.</div>
                            ) : (
                                <div style={{
                                    display: "grid",
                                    gridTemplateColumns: "repeat(auto-fill, minmax(70px, 1fr))",
                                    gap: 8,
                                    maxHeight: 300,
                                    overflowY: "auto",
                                    padding: 8,
                                    background: "#0a0a0a",
                                    borderRadius: 4,
                                }}>
                                    {classicVideos.map((video, i) => (
                                        <div
                                            key={`${video.name}-${i}`}
                                            onClick={() => toggleVideo(i)}
                                            style={{
                                                width: 70,
                                                height: 70,
                                                borderRadius: 6,
                                                overflow: "hidden",
                                                border: video.selected ? "3px solid #00ff00" : "2px solid #333",
                                                cursor: "pointer",
                                                opacity: video.selected ? 1 : 0.5,
                                                transition: "all 0.15s ease",
                                            }}
                                        >
                                            {video.thumbnail ? (
                                                <img src={video.thumbnail} alt={video.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                            ) : (
                                                <div style={{ width: "100%", height: "100%", background: "#222", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, color: "#666", textTransform: "uppercase" }}>
                                                    {video.mediaType}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    ) : (
                        <>
                            <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <input
                                        id="upload-local"
                                        type="radio"
                                        name="upload-mode"
                                        checked={uploadMode === "local"}
                                        onChange={() => setUploadMode("local")}
                                    />
                                    <label htmlFor="upload-local" style={{ color: "#aaa", fontSize: 12 }}>
                                        Local (not shareable)
                                    </label>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <input
                                        id="upload-supabase"
                                        type="radio"
                                        name="upload-mode"
                                        checked={uploadMode === "supabase"}
                                        onChange={() => setUploadMode("supabase")}
                                        disabled={!supabaseAvailable}
                                    />
                                    <label htmlFor="upload-supabase" style={{ color: supabaseAvailable ? "#aaa" : "#555", fontSize: 12 }}>
                                        Hosted upload
                                    </label>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <input
                                        id="upload-links"
                                        type="radio"
                                        name="upload-mode"
                                        checked={uploadMode === "links"}
                                        onChange={() => setUploadMode("links")}
                                    />
                                    <label htmlFor="upload-links" style={{ color: "#aaa", fontSize: 12 }}>
                                        Links to my files
                                    </label>
                                </div>
                                {!supabaseAvailable && (
                                    <span style={{ color: "#555", fontSize: 12 }}>
                                        Set NEXT_PUBLIC_SUPABASE_URL/ANON_KEY to enable.
                                    </span>
                                )}
                            </div>
                            {uploadMode === "links" && (
                                <div style={{ marginBottom: 12 }}>
                                    <p style={{ color: "#888", fontSize: 12, margin: "0 0 8px" }}>
                                        Paste one link per line, optionally followed by a label. The files stay where you host
                                        them (OSF, a university web server, GitHub Pages, ...); participants&apos; browsers load
                                        them from there. Thumbnails appear if the host allows cross-site requests.
                                    </p>
                                    <textarea
                                        value={linksText}
                                        onChange={(e) => setLinksText(e.target.value)}
                                        placeholder={"https://example.org/stimuli/clip01.mp4\nhttps://osf.io/abc12/download  Clip 2"}
                                        rows={5}
                                        style={{ width: "100%", background: "#111", color: "#ddd", border: "1px solid #444", borderRadius: 6, padding: 8, fontFamily: "monospace", fontSize: 12 }}
                                    />
                                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
                                        <label htmlFor="links-type" style={{ color: "#888", fontSize: 12 }}>Links without a file extension are</label>
                                        <select
                                            id="links-type"
                                            value={linksFallbackType}
                                            onChange={(e) => setLinksFallbackType(e.target.value as "video" | "audio" | "image")}
                                            style={{ background: "#111", color: "#ddd", border: "1px solid #444", borderRadius: 4, fontSize: 12 }}
                                        >
                                            <option value="video">video</option>
                                            <option value="audio">audio</option>
                                            <option value="image">image</option>
                                        </select>
                                        <button
                                            onClick={handleAddLinks}
                                            disabled={processingUploads || !linksText.trim()}
                                            style={{ marginLeft: "auto", padding: "6px 14px", borderRadius: 6, border: "1px solid #00ff88", background: "transparent", color: "#00ff88", fontSize: 12, cursor: "pointer" }}
                                        >
                                            {processingUploads ? "Checking..." : "Add links"}
                                        </button>
                                    </div>
                                    {linksError && <p style={{ color: "#ff6b6b", fontSize: 12, marginTop: 6 }}>{linksError}</p>}
                                </div>
                            )}
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="video/*,audio/*,image/*"
                                multiple
                                onChange={handleFileSelect}
                                style={{ display: "none" }}
                            />
                            {uploadMode !== "links" && <button
                                onClick={() => fileInputRef.current?.click()}
                                disabled={processingUploads}
                                style={{
                                    padding: "12px 24px",
                                    borderRadius: 6,
                                    border: "2px dashed #444",
                                    background: "transparent",
                                    color: "#888",
                                    fontSize: 14,
                                    cursor: "pointer",
                                    width: "100%",
                                }}
                            >
                                {processingUploads ? "Processing..." : "+ Click to add media"}
                            </button>}

                            {config.videos.length > 0 && (
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
                                    {config.videos.map((video, i) => (
                                        <div key={i} style={{ width: 70, height: 70, borderRadius: 6, overflow: "hidden", border: "2px solid #00ff00" }}>
                                            {video.thumbnail ? (
                                                <img src={video.thumbnail} alt={video.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                                            ) : (
                                                <div style={{ width: "100%", height: "100%", background: "#222", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10, color: "#666", textTransform: "uppercase" }}>
                                                    {video.mediaType}
                                                </div>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </>
                    )}

                    <p style={{ color: "#888", fontSize: 13, marginTop: 12 }}>
                        <strong style={{ color: "#00ff00" }}>{selectedCount}</strong> items selected
                    </p>
                </div>

                {/* Paradigm Selection */}
                <div style={sectionStyle}>
                    <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Paradigm</h2>
                    <div style={{ display: "flex", gap: 12 }}>
                        <button onClick={() => setConfig({ ...config, paradigm: "setcover" })} style={paradigmBtnStyle(config.paradigm === "setcover")}>
                            <div style={{ fontWeight: 600 }}>Set-Cover</div>
                            <div style={{ fontSize: 12, color: "#888" }}>Fixed batches</div>
                        </button>
                        <button onClick={() => setConfig({ ...config, paradigm: "adaptive" })} style={paradigmBtnStyle(config.paradigm === "adaptive")}>
                            <div style={{ fontWeight: 600 }}>Adaptive</div>
                            <div style={{ fontSize: 12, color: "#888" }}>lift-the-weakest</div>
                        </button>
                        <button onClick={() => setConfig({ ...config, paradigm: "pairwise" })} style={paradigmBtnStyle(config.paradigm === "pairwise")}>
                            <div style={{ fontWeight: 600 }}>Pairwise</div>
                            <div style={{ fontSize: 12, color: "#888" }}>1-7 Similarity</div>
                        </button>
                    </div>
                </div>


                {/* General Settings */}
                <div style={sectionStyle}>
                    <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>General Settings</h2>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                        <div>
                            <label style={labelStyle}>Language</label>
                            <select value={config.language} onChange={(e) => setConfig({ ...config, language: e.target.value as "en" | "tr" })} style={inputStyle}>
                                <option value="en">English</option>
                                <option value="tr">Turkish</option>
                            </select>
                        </div>
                        <div>
                            <label style={labelStyle}>Instructions</label>
                            <select
                                value={config.instructionsMode}
                                onChange={(e) => setConfig({ ...config, instructionsMode: e.target.value as ExperimentConfig["instructionsMode"] })}
                                style={inputStyle}
                            >
                                <option value="off">Off</option>
                                <option value="en">English</option>
                                <option value="tr">Turkish</option>
                                <option value="custom">Custom</option>
                            </select>
                        </div>
                        {config.instructionsMode === "custom" && (
                            <div style={{ gridColumn: "1 / -1" }}>
                                <label style={labelStyle}>Custom Instructions</label>
                                <textarea
                                    value={config.customInstructions}
                                    onChange={(e) => setConfig({ ...config, customInstructions: e.target.value })}
                                    rows={4}
                                    style={{ ...inputStyle, height: "auto", resize: "vertical" }}
                                    placeholder="One instruction per line"
                                />
                            </div>
                        )}
                            <div>
                                <label style={labelStyle}>Time Limit (minutes)</label>
                                <input
                                    type="number"
                                    min={0}
                                    value={config.timeLimitMinutes ?? ""}
                                    onChange={(e) => setConfig({ ...config, timeLimitMinutes: optionalNumber(e.target.value) })}
                                    style={inputStyle}
                                    placeholder="No limit"
                                />
                            </div>
                        {config.paradigm !== "pairwise" && (
                            <>
                                <div>
                                    <label style={labelStyle}>Robust Method</label>
                                    <select value={config.robustMethod} onChange={(e) => setConfig({ ...config, robustMethod: e.target.value as RobustMethod })} style={inputStyle}>
                                        <option value="none">None</option>
                                        <option value="winsor">Winsorization</option>
                                        <option value="huber">Huber</option>
                                    </select>
                                </div>
                                {config.robustMethod !== "none" && (
                                    <div>
                                        <label style={labelStyle}>Robust Params</label>
                                        <div style={{ display: "flex", gap: 8 }}>
                                            <input
                                                type="number"
                                                step={0.01}
                                                value={config.robustWinsorHigh}
                                                onChange={(e) => setConfig({ ...config, robustWinsorHigh: parseFloat(e.target.value) || 0.98 })}
                                                style={{ ...inputStyle, width: "50%" }}
                                                placeholder="Winsor high"
                                            />
                                            <input
                                                type="number"
                                                step={0.01}
                                                value={config.robustHuberC}
                                                onChange={(e) => setConfig({ ...config, robustHuberC: parseFloat(e.target.value) || 0.9 })}
                                                style={{ ...inputStyle, width: "50%" }}
                                                placeholder="Huber C"
                                            />
                                        </div>
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>

                {/* Paradigm-specific options */}
                {config.paradigm === "setcover" ? (
                    <div style={sectionStyle}>
                        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Set-Cover Options</h2>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                            <div>
                                <label style={labelStyle}>Batch Size (k)</label>
                                <input type="number" min={3} max={12} value={config.batchSize} onChange={(e) => setConfig({ ...config, batchSize: parseInt(e.target.value) || 6 })} style={inputStyle} />
                            </div>
                            <div>
                                <label style={labelStyle}>Trial Schedule</label>
                                <select value={config.scheduleMode} onChange={(e) => setConfig({ ...config, scheduleMode: e.target.value as "compact" | "balanced" })} style={inputStyle}>
                                    <option value="compact">Compact (fewest trials)</option>
                                    <option value="balanced">Balanced (even pair coverage, up to 25% more trials)</option>
                                </select>
                                <div style={{ fontSize: 12, color: "#888", marginTop: 4 }}>
                                    {config.scheduleMode === "balanced"
                                        ? (config.pairRepeats > 1
                                            ? `Every stimulus pair appears at least ${config.pairRepeats} times, spread as evenly as possible with up to 25% more trials than the shortest such schedule.`
                                            : "Pair counts kept as even as possible, with up to 25% more trials.")
                                        : (config.pairRepeats > 1
                                            ? `Every stimulus pair appears at least ${config.pairRepeats} times, in the fewest trials found.`
                                            : "Minimum session length; some pairs may repeat more often than others.")}
                                </div>
                            </div>
                            <div>
                                <label style={labelStyle}>Repeats per pair</label>
                                <select value={config.pairRepeats} onChange={(e) => setConfig({ ...config, pairRepeats: parseInt(e.target.value) || 1 })} style={inputStyle}>
                                    <option value={1}>1 (every pair at least once)</option>
                                    <option value={2}>2</option>
                                    <option value={3}>3</option>
                                    <option value={4}>4</option>
                                </select>
                            </div>
                            <div>
                                <label style={labelStyle}>Weight Mode</label>
                                <select value={config.setcoverWeightMode} onChange={(e) => setConfig({ ...config, setcoverWeightMode: e.target.value as WeightMode })} style={inputStyle}>
                                    <option value="auto">auto (rms if pairs repeat, else max)</option>
                                    <option value="max">max (d/max)</option>
                                    <option value="rms">rms (RMS-matched)</option>
                                    <option value="k2012">k2012 (hybrid)</option>
                                </select>
                            </div>
                            <div>
                                <label style={labelStyle}>Weight Alpha</label>
                                <input type="number" step={0.1} value={config.setcoverWeightAlpha} onChange={(e) => setConfig({ ...config, setcoverWeightAlpha: parseFloat(e.target.value) || 2.0 })} style={inputStyle} />
                            </div>
                        </div>
                        <details style={{ marginTop: 16 }}>
                            <summary style={{ cursor: "pointer", color: "#aaa", fontSize: 13 }}>
                                Advanced Set-Cover
                            </summary>
                            <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <input
                                        id="inverse-mds-setcover"
                                        type="checkbox"
                                        checked={config.useInverseMds}
                                        onChange={(e) => setConfig({ ...config, useInverseMds: e.target.checked })}
                                    />
                                    <label htmlFor="inverse-mds-setcover" style={{ color: "#aaa", fontSize: 12 }}>
                                        Use inverse MDS refinement
                                    </label>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <input
                                        id="flex-setcover"
                                        type="checkbox"
                                        checked={config.flex}
                                        onChange={(e) => setConfig({ ...config, flex: e.target.checked })}
                                    />
                                    <label htmlFor="flex-setcover" style={{ color: "#aaa", fontSize: 12 }}>
                                        Use flexible batch sizes
                                    </label>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <input
                                        id="optimize-order-setcover"
                                        type="checkbox"
                                        checked={config.optimizeTrialOrder}
                                        onChange={(e) => setConfig({ ...config, optimizeTrialOrder: e.target.checked })}
                                    />
                                    <label htmlFor="optimize-order-setcover" style={{ color: "#aaa", fontSize: 12 }}>
                                        Balance early trial prefixes
                                    </label>
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <input
                                        id="counterbalance-setcover"
                                        type="checkbox"
                                        checked={config.counterbalanceSchedules}
                                        onChange={(e) => setConfig({ ...config, counterbalanceSchedules: e.target.checked })}
                                    />
                                    <label htmlFor="counterbalance-setcover" style={{ color: "#aaa", fontSize: 12 }}>
                                        Counterbalance schedules across participants
                                    </label>
                                </div>
                                <div>
                                    <label style={labelStyle}>Counterbalance Family Size</label>
                                    <input
                                        type="number"
                                        min={1}
                                        max={128}
                                        value={config.counterbalanceFamilySize}
                                        onChange={(e) => setConfig({ ...config, counterbalanceFamilySize: Math.max(1, Math.min(128, parseInt(e.target.value) || 16)) })}
                                        style={inputStyle}
                                    />
                                </div>
                                <div>
                                    <label style={labelStyle}>Inverse MDS Max Iter</label>
                                    <input type="number" min={1} value={config.inverseMdsMaxIter} onChange={(e) => setConfig({ ...config, inverseMdsMaxIter: parseInt(e.target.value) || 15 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Inverse MDS Step C</label>
                                    <input type="number" step={0.01} value={config.inverseMdsStepC} onChange={(e) => setConfig({ ...config, inverseMdsStepC: parseFloat(e.target.value) || 0.3 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Inverse MDS Tolerance</label>
                                    <input type="number" step={1e-5} value={config.inverseMdsTol} onChange={(e) => setConfig({ ...config, inverseMdsTol: parseFloat(e.target.value) || 1e-4 })} style={inputStyle} />
                                </div>
                            </div>
                        </details>
                    </div>
                ) : config.paradigm === "pairwise" ? (
                    <div style={sectionStyle}>
                        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Pairwise Options</h2>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <input
                                    id="randomize-pairs"
                                    type="checkbox"
                                    checked={config.randomizePairs}
                                    onChange={(e) => setConfig({ ...config, randomizePairs: e.target.checked })}
                                />
                                <label htmlFor="randomize-pairs" style={{ color: "#aaa", fontSize: 12 }}>
                                    Randomize Order
                                </label>
                            </div>
                            <div style={{ color: "#666", fontSize: 12, display: "flex", alignItems: "center" }}>
                                {config.randomizePairs ? "Pairs shown in random order." : "Pairs shown in fixed order."}
                            </div>
                        </div>
                    </div>
                ) : (
                    <div style={sectionStyle}>
                        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Adaptive LTW Options</h2>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                            <div>
                                <label style={labelStyle}>Evidence Threshold</label>
                                <input type="number" step={0.05} min={0.1} max={1.0} value={config.evidenceThreshold} onChange={(e) => setConfig({ ...config, evidenceThreshold: parseFloat(e.target.value) || 0.35 })} style={inputStyle} />
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <input
                                    id="stop-on-utility"
                                    type="checkbox"
                                    checked={config.stopOnUtility}
                                    onChange={(e) => setConfig({ ...config, stopOnUtility: e.target.checked })}
                                />
                                <label htmlFor="stop-on-utility" style={{ color: "#aaa", fontSize: 12 }}>
                                    Stop on utility threshold
                                </label>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <input
                                    id="skip-initial-adaptive"
                                    type="checkbox"
                                    checked={config.skipInitial}
                                    onChange={(e) => setConfig({ ...config, skipInitial: e.target.checked })}
                                />
                                <label htmlFor="skip-initial-adaptive" style={{ color: "#aaa", fontSize: 12 }}>
                                    Skip all-item orientation trial
                                </label>
                            </div>
                            <div>
                                <label style={labelStyle}>Min/Max Subset Size</label>
                                <div style={{ display: "flex", gap: 8 }}>
                                    <input type="number" min={2} max={10} value={config.minSubsetSize} onChange={(e) => setConfig({ ...config, minSubsetSize: parseInt(e.target.value) || 4 })} style={{ ...inputStyle, width: "50%" }} />
                                    <input type="number" min={3} max={15} value={config.maxSubsetSize} onChange={(e) => setConfig({ ...config, maxSubsetSize: parseInt(e.target.value) || 6 })} style={{ ...inputStyle, width: "50%" }} />
                                </div>
                            </div>
                            <div>
                                <label style={labelStyle}>Evidence Weight Mode</label>
                                <select value={config.evidenceWeightMode} onChange={(e) => setConfig({ ...config, evidenceWeightMode: e.target.value as EvidenceWeightMode })} style={inputStyle}>
                                    <option value="max">max (d/max)</option>
                                    <option value="rms">rms (RMS-matched)</option>
                                    <option value="k2012">k2012 (hybrid)</option>
                                </select>
                            </div>
                            <div>
                                <label style={labelStyle}>Evidence Alpha</label>
                                <input type="number" step={0.1} value={config.evidenceAlpha} onChange={(e) => setConfig({ ...config, evidenceAlpha: parseFloat(e.target.value) || 2.0 })} style={inputStyle} />
                            </div>
                            <div>
                                <label style={labelStyle}>Utility Exponent</label>
                                <input type="number" step={0.1} value={config.utilityExponent} onChange={(e) => setConfig({ ...config, utilityExponent: parseFloat(e.target.value) || 10.0 })} style={inputStyle} />
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <input
                                    id="inverse-mds-adaptive"
                                    type="checkbox"
                                    checked={config.useInverseMds}
                                    onChange={(e) => setConfig({ ...config, useInverseMds: e.target.checked })}
                                />
                                <label htmlFor="inverse-mds-adaptive" style={{ color: "#aaa", fontSize: 12 }}>
                                    Use inverse MDS refinement
                                </label>
                            </div>
                            <div>
                                <label style={labelStyle}>Inverse MDS Max Iter</label>
                                <input type="number" min={1} value={config.inverseMdsMaxIter} onChange={(e) => setConfig({ ...config, inverseMdsMaxIter: parseInt(e.target.value) || 15 })} style={inputStyle} />
                            </div>
                            <div>
                                <label style={labelStyle}>Inverse MDS Step C</label>
                                <input type="number" step={0.01} value={config.inverseMdsStepC} onChange={(e) => setConfig({ ...config, inverseMdsStepC: parseFloat(e.target.value) || 0.3 })} style={inputStyle} />
                            </div>
                            <div>
                                <label style={labelStyle}>Inverse MDS Tolerance</label>
                                <input type="number" step={1e-5} value={config.inverseMdsTol} onChange={(e) => setConfig({ ...config, inverseMdsTol: parseFloat(e.target.value) || 1e-4 })} style={inputStyle} />
                            </div>
                        </div>
                        <details style={{ marginTop: 16 }}>
                            <summary style={{ cursor: "pointer", color: "#aaa", fontSize: 13 }}>
                                Adaptive Policy Details
                            </summary>
                            <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                                <div>
                                    <label style={labelStyle}>Recency Decay</label>
                                    <input type="number" step={0.01} value={config.recencyDecay} onChange={(e) => setConfig({ ...config, recencyDecay: parseFloat(e.target.value) || 0.85 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Cold Start Require Unseen Trials</label>
                                    <input type="number" min={0} value={config.coldStartRequireUnseenTrials} onChange={(e) => setConfig({ ...config, coldStartRequireUnseenTrials: parseInt(e.target.value) || 0 })} style={inputStyle} />
                                </div>
                                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    <input
                                        id="avoid-anchor-reuse"
                                        type="checkbox"
                                        checked={config.avoidAnchorReuse}
                                        onChange={(e) => setConfig({ ...config, avoidAnchorReuse: e.target.checked })}
                                    />
                                    <label htmlFor="avoid-anchor-reuse" style={{ color: "#aaa", fontSize: 12 }}>
                                        Avoid anchor pair reuse
                                    </label>
                                </div>
                                <div />
                                <div>
                                    <label style={labelStyle}>Max Jaccard (optional)</label>
                                    <input type="number" step={0.05} value={config.maxJaccard ?? ""} onChange={(e) => setConfig({ ...config, maxJaccard: optionalNumber(e.target.value) })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Overlap Penalty</label>
                                    <input type="number" step={0.1} value={config.overlapPenalty} onChange={(e) => setConfig({ ...config, overlapPenalty: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Recency Penalty</label>
                                    <input type="number" step={0.1} value={config.recencyPenalty} onChange={(e) => setConfig({ ...config, recencyPenalty: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Unseen Boost</label>
                                    <input type="number" step={0.1} value={config.unseenBoost} onChange={(e) => setConfig({ ...config, unseenBoost: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Stress Weight</label>
                                    <input type="number" step={0.1} value={config.stressWeight} onChange={(e) => setConfig({ ...config, stressWeight: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Time Cost Exponent</label>
                                    <input type="number" step={0.1} value={config.timeCostExponent} onChange={(e) => setConfig({ ...config, timeCostExponent: parseFloat(e.target.value) || 1.5 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Arena Max</label>
                                    <input type="number" step={0.1} value={config.arenaMax} onChange={(e) => setConfig({ ...config, arenaMax: parseFloat(e.target.value) || 1.0 })} style={inputStyle} />
                                </div>
                            </div>
                        </details>
                        <details style={{ marginTop: 16 }}>
                            <summary style={{ cursor: "pointer", color: "#aaa", fontSize: 13 }}>
                                Timing & Duration Controls
                            </summary>
                            <div style={{ marginTop: 12, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                                <div>
                                    <label style={labelStyle}>Duration Cost Weight</label>
                                    <input type="number" step={0.1} value={config.durationCostWeight} onChange={(e) => setConfig({ ...config, durationCostWeight: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Target Time Seconds (optional)</label>
                                    <input type="number" min={0} value={config.targetTimeSeconds ?? ""} onChange={(e) => setConfig({ ...config, targetTimeSeconds: optionalNumber(e.target.value) })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Target Time Tolerance</label>
                                    <input type="number" step={0.01} value={config.targetTimeTolerance} onChange={(e) => setConfig({ ...config, targetTimeTolerance: parseFloat(e.target.value) || 0.05 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Duration Cost Cap / Item (optional)</label>
                                    <input type="number" step={0.1} value={config.durationCostCapPerItem ?? ""} onChange={(e) => setConfig({ ...config, durationCostCapPerItem: optionalNumber(e.target.value) })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Long Clip Threshold Seconds (optional)</label>
                                    <input type="number" min={0} value={config.longClipThresholdSeconds ?? ""} onChange={(e) => setConfig({ ...config, longClipThresholdSeconds: optionalNumber(e.target.value) })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Min Long Clip Inclusion Rate</label>
                                    <input type="number" step={0.01} value={config.minLongClipInclusionRate} onChange={(e) => setConfig({ ...config, minLongClipInclusionRate: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                                <div>
                                    <label style={labelStyle}>Long Clip Boost</label>
                                    <input type="number" step={0.1} value={config.longClipBoost} onChange={(e) => setConfig({ ...config, longClipBoost: parseFloat(e.target.value) || 0.0 })} style={inputStyle} />
                                </div>
                            </div>
                        </details>
                    </div>
                )}

                {/* Start Button */}
                <button
                    onClick={handleStart}
                    disabled={selectedCount < minItemsRequired || starting}
                    style={{
                        width: "100%",
                        padding: "16px 32px",
                        borderRadius: 8,
                        border: "none",
                        background: selectedCount >= minItemsRequired ? "#00ff00" : "#333",
                        color: selectedCount >= minItemsRequired ? "#000" : "#666",
                        fontSize: 18,
                        fontWeight: 700,
                        cursor: selectedCount >= minItemsRequired && !starting ? "pointer" : "not-allowed",
                        marginTop: 16,
                    }}
                >
                    {starting ? "Starting..." : `Start Experiment (${selectedCount} items)`}
                </button>
                {startError && (
                    <div style={{ marginTop: 8, color: "#ff6666", fontSize: 13 }}>
                        {startError}
                    </div>
                )}

                {/* Admin publish + invite */}
                <div style={{ ...sectionStyle, marginTop: 24 }}>
                    <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 16 }}>Share With Participants</h2>
                    {!adminKey && (
                        <div style={{ marginBottom: 12, padding: 10, background: "rgba(255,200,0,0.1)", border: "1px solid #554400", borderRadius: 6, fontSize: 12, color: "#ffcc00" }}>
                            {!authReady
                                ? "Checking auth mode..."
                                : isLocalBypass
                                    ? "Local keyless mode is active. Entering an experimenter key is optional."
                                    : <>No experimenter key is set. Add one on the <Link href="/" style={{ color: "#00ff88", textDecoration: "underline" }}>Dashboard</Link> or enable LOCAL_DEV_BYPASS_AUTH=1 on the backend.</>}
                        </div>
                    )}
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 12 }}>
                        <div>
                            <label style={labelStyle}>Experimenter Key</label>
                            <input
                                type="password"
                                value={adminKey}
                                onChange={(e) => setAdminKey(e.target.value)}
                                style={inputStyle}
                                placeholder={isLocalBypass ? "Optional in local mode" : "Enter on Dashboard or here"}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Participant ID</label>
                            <input
                                type="text"
                                value={inviteParticipantId}
                                onChange={(e) => setInviteParticipantId(e.target.value)}
                                style={inputStyle}
                                placeholder="e.g. P001"
                            />
                        </div>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button
                            onClick={handlePublish}
                            disabled={publishing}
                            style={{
                                padding: "10px 20px",
                                borderRadius: 6,
                                border: "1px solid #444",
                                background: "#1a1a1a",
                                color: "#fff",
                                cursor: publishing ? "not-allowed" : "pointer",
                                fontSize: 13,
                            }}
                        >
                            {publishing ? "Publishing..." : "Publish Study"}
                        </button>
                        <button
                            onClick={handleGenerateInvite}
                            disabled={creatingInvite || !publishedStudyId}
                            style={{
                                padding: "10px 20px",
                                borderRadius: 6,
                                border: "1px solid #444",
                                background: publishedStudyId ? "#0a2a0a" : "#1a1a1a",
                                color: "#fff",
                                cursor: creatingInvite || !publishedStudyId ? "not-allowed" : "pointer",
                                fontSize: 13,
                            }}
                        >
                            {creatingInvite ? "Generating..." : "Generate Invite Link"}
                        </button>
                    </div>
                    {publishedStudyId && (
                        <div style={{ marginTop: 8, color: "#666", fontSize: 12 }}>
                            Study ID: {publishedStudyId}
                        </div>
                    )}
                    {publishError && (
                        <div style={{ marginTop: 8, color: "#ff6666", fontSize: 13 }}>
                            {publishError}
                        </div>
                    )}
                    {inviteError && (
                        <div style={{ marginTop: 8, color: "#ff6666", fontSize: 13 }}>
                            {inviteError}
                        </div>
                    )}
                    {inviteLink && (
                        <div style={{ marginTop: 12 }}>
                            <label style={labelStyle}>Invite Link</label>
                            <input
                                type="text"
                                readOnly
                                value={inviteLink}
                                style={inputStyle}
                                onFocus={(e) => e.currentTarget.select()}
                            />
                            <button
                                onClick={() => navigator.clipboard?.writeText(inviteLink)}
                                style={{
                                    marginTop: 8,
                                    padding: "8px 12px",
                                    borderRadius: 6,
                                    border: "1px solid #444",
                                    background: "#1a1a1a",
                                    color: "#fff",
                                    cursor: "pointer",
                                    fontSize: 12,
                                }}
                            >
                                Copy link
                            </button>
                        </div>
                    )}

                    {/* Add to Chain */}
                    {publishedStudyId && (
                        <div style={{
                            marginTop: 16,
                            padding: 16,
                            background: "#0a0a0a",
                            border: "1px solid #333",
                            borderRadius: 8,
                        }}>
                            <h4 style={{ margin: "0 0 8px", fontSize: 13, color: "#aaa" }}>
                                ⛓️ Add to Chain
                            </h4>
                            {addedToChain ? (
                                <div style={{ color: "#00ff88", fontSize: 13 }}>
                                    Added to <strong>{addedToChain}</strong>!{" "}
                                    <button
                                        onClick={() => { setAddedToChain(null); setSelectedChainId(""); }}
                                        style={{ background: "none", border: "none", color: "#00ff88", textDecoration: "underline", cursor: "pointer", fontSize: 13 }}
                                    >
                                        Add to another
                                    </button>{" "}
                                    or{" "}
                                    <Link href="/chains" style={{ color: "#00ff88", textDecoration: "underline" }}>
                                        go to Chains
                                    </Link>
                                </div>
                            ) : chains.length === 0 ? (
                                <p style={{ margin: 0, fontSize: 12, color: "#666" }}>
                                    No chains yet.{" "}
                                    <Link href="/chains" style={{ color: "#00ff88", textDecoration: "underline" }}>Create a chain</Link>{" "}
                                    first, or add this study later from the Chains page.
                                </p>
                            ) : (
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                    <select
                                        value={selectedChainId}
                                        onChange={(e) => setSelectedChainId(e.target.value)}
                                        style={{
                                            ...inputStyle,
                                            flex: 1,
                                            width: "auto",
                                            cursor: "pointer",
                                            appearance: "auto",
                                        }}
                                    >
                                        <option value="">Select a chain…</option>
                                        {chains.map((c) => (
                                            <option key={c.id} value={c.id}>{c.name}</option>
                                        ))}
                                    </select>
                                    <button
                                        onClick={handleAddToChain}
                                        disabled={!selectedChainId || addingToChain}
                                        style={{
                                            padding: "8px 16px",
                                            borderRadius: 6,
                                            border: "1px solid #00ff88",
                                            background: "transparent",
                                            color: "#00ff88",
                                            cursor: !selectedChainId || addingToChain ? "not-allowed" : "pointer",
                                            opacity: !selectedChainId ? 0.5 : 1,
                                            fontSize: 13,
                                            fontWeight: 600,
                                            whiteSpace: "nowrap",
                                            flexShrink: 0,
                                        }}
                                    >
                                        {addingToChain ? "Adding..." : "Add"}
                                    </button>
                                </div>
                            )}
                            {chainError && (
                                <div style={{ marginTop: 6, color: "#ff6666", fontSize: 12 }}>{chainError}</div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}

// Helper styles
const presetBtnStyle = (active: boolean) => ({
    padding: "8px 16px",
    borderRadius: 4,
    border: active ? "2px solid #00ff00" : "1px solid #444",
    background: active ? "#0a2a0a" : "#1a1a1a",
    color: "#fff",
    cursor: "pointer" as const,
    fontSize: 13,
});

const paradigmBtnStyle = (active: boolean) => ({
    flex: 1,
    padding: "16px",
    borderRadius: 8,
    border: active ? "2px solid #00ff00" : "2px solid #333",
    background: active ? "#0a2a0a" : "#1a1a1a",
    color: "#fff",
    cursor: "pointer" as const,
});

function getDurationFromUrl(url: string, mediaType: "video" | "audio", corsMode = true): Promise<number | null> {
    return new Promise((resolve) => {
        const el = document.createElement(mediaType === "audio" ? "audio" : "video");
        let settled = false;
        const cleanup = () => {
            if (settled) return;
            settled = true;
            el.src = "";
            el.load();
            el.remove();
        };
        el.preload = "metadata";
        if (corsMode) el.crossOrigin = "anonymous";
        el.onloadedmetadata = () => {
            const dur = Number.isFinite(el.duration) ? el.duration : null;
            cleanup();
            resolve(dur);
        };
        el.onerror = () => {
            cleanup();
            resolve(null);
        };
        el.src = url;
    });
}

async function getDurationFromFile(file: File, mediaType: "video" | "audio" | "image"): Promise<number | null> {
    if (mediaType === "image") return IMAGE_DURATION_FALLBACK;
    const objUrl = URL.createObjectURL(file);
    try {
        const duration = await getDurationFromUrl(objUrl, mediaType === "audio" ? "audio" : "video");
        return duration;
    } finally {
        URL.revokeObjectURL(objUrl);
    }
}

async function ensureDurations(videos: VideoFile[]): Promise<VideoFile[]> {
    return Promise.all(
        videos.map(async (v) => {
            if (typeof v.durationSeconds === "number" && Number.isFinite(v.durationSeconds) && v.durationSeconds > 0) {
                return v;
            }
            if (v.mediaType === "image") {
                return { ...v, durationSeconds: IMAGE_DURATION_FALLBACK };
            }
            if (!v.url) {
                return { ...v, durationSeconds: coalesceDuration(null, v.mediaType) };
            }
            const duration = await getDurationFromUrl(v.url, v.mediaType === "audio" ? "audio" : "video");
            return { ...v, durationSeconds: coalesceDuration(duration, v.mediaType) };
        })
    );
}

// Thumbnail extractor
function extractThumbnail(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.muted = true;
        video.onloadeddata = () => { video.currentTime = 0.1; };
        video.onseeked = () => {
            const canvas = document.createElement("canvas");
            canvas.width = 100; canvas.height = 75;
            const ctx = canvas.getContext("2d");
            if (ctx) {
                ctx.drawImage(video, 0, 0, 100, 75);
                resolve(canvas.toDataURL("image/jpeg", 0.7));
            } else reject(new Error("No context"));
            URL.revokeObjectURL(video.src);
        };
        video.onerror = () => { reject(new Error("Load error")); URL.revokeObjectURL(video.src); };
        video.src = URL.createObjectURL(file);
    });
}

function publicUrlForPath(path: string, supabase: ReturnType<typeof getSupabaseClient>) {
    if (!supabase) throw new Error("Supabase client not configured");
    const { data } = supabase.storage.from(SUPABASE_BUCKET).getPublicUrl(path);
    return data.publicUrl;
}

interface SignedUpload {
    provider?: "supabase" | "r2";
    path: string;
    token: string;
    signed_url: string;
    media_url?: string | null;
    read_url?: string | null;
}

// A thumbnail for a linked video, if its host allows cross-site reads (otherwise the canvas is tainted).
function captureLinkedThumbnail(url: string): Promise<string | null> {
    return new Promise((resolve) => {
        const video = document.createElement("video");
        let settled = false;
        const finish = (value: string | null) => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            video.removeAttribute("src");
            video.load();
            resolve(value);
        };
        const timer = window.setTimeout(() => finish(null), 4000);
        video.preload = "metadata";
        video.muted = true;
        video.crossOrigin = "anonymous";
        video.onloadeddata = () => { video.currentTime = 0.1; };
        video.onseeked = () => {
            try {
                const canvas = document.createElement("canvas");
                canvas.width = 100; canvas.height = 75;
                const ctx = canvas.getContext("2d");
                if (!ctx) return finish(null);
                ctx.drawImage(video, 0, 0, 100, 75);
                finish(canvas.toDataURL("image/jpeg", 0.7));
            } catch {
                finish(null);
            }
        };
        video.onerror = () => finish(null);
        video.src = url;
    });
}

// The API checks file size, type, stimulus count and the storage quota, then
// returns a one-time signed upload URL; the anon key has no write access.
async function uploadViaSignedUrl(
    body: Blob,
    filename: string,
    kind: "media" | "thumbnail",
    index: number,
    study: HostedStudyIdentity,
    keyHeaders: Record<string, string>
): Promise<{ path: string; publicUrl: string; registerUrl?: string }> {
    const signed = await apiFetch<SignedUpload>(`/api/v1/studies/${study.id}/uploads`, {
        method: "POST",
        headers: keyHeaders,
        body: JSON.stringify({ filename, content_type: body.type, size_bytes: body.size, kind, index }),
    });
    if (signed.provider === "r2") {
        // Presigned PUT bound to the declared type and size; the stimulus is registered as an r2: reference.
        const res = await fetch(signed.signed_url, { method: "PUT", headers: { "Content-Type": body.type }, body });
        if (!res.ok) throw new Error(`Upload of ${filename} failed (HTTP ${res.status})`);
        return { path: signed.path, publicUrl: signed.read_url || "", registerUrl: signed.media_url || undefined };
    }
    const supabase = getSupabaseClient();
    if (!supabase) throw new Error("Supabase client not configured");
    const { error } = await supabase.storage
        .from(SUPABASE_BUCKET)
        .uploadToSignedUrl(signed.path, signed.token, body, { cacheControl: "3600", contentType: body.type });
    if (error) throw new Error(`Upload of ${filename} failed: ${error.message}`);
    return { path: signed.path, publicUrl: publicUrlForPath(signed.path, supabase) };
}

// Some browsers leave File.type empty (e.g. for .mkv); the API and bucket need a media type.
function withMediaType(file: File, mediaType: VideoFile["mediaType"]): File {
    if (file.type) return file;
    const ext = getFileExtension(file.name) || "octet-stream";
    return new File([file], file.name, { type: `${mediaType}/${ext}` });
}

async function materializeStudyVideos(
    videos: VideoFile[],
    study: HostedStudyIdentity,
    keyHeaders: Record<string, string>
): Promise<VideoFile[]> {
    const pendingUploads = videos.some((video) => Boolean(video.sourceFile));
    if (!pendingUploads) {
        return videos;
    }

    const uploaded: VideoFile[] = [];
    for (const [index, video] of videos.entries()) {
        if (!video.sourceFile) {
            uploaded.push(video);
            continue;
        }

        const media = await uploadViaSignedUrl(
            withMediaType(video.sourceFile, video.mediaType),
            video.sourceFile.name,
            "media",
            index,
            study,
            keyHeaders
        );

        let thumbnailUrl = video.thumbnail;
        let thumbnailStoragePath = video.thumbnailStoragePath;
        let thumbnailRegisterUrl: string | undefined;
        if (video.mediaType === "video" && video.thumbnailDataUrl) {
            const thumb = await uploadViaSignedUrl(
                dataUrlToBlob(video.thumbnailDataUrl),
                `${video.name}_thumb.jpg`,
                "thumbnail",
                index,
                study,
                keyHeaders
            );
            thumbnailUrl = thumb.publicUrl;
            thumbnailStoragePath = thumb.path;
            thumbnailRegisterUrl = thumb.registerUrl;
        } else if (video.mediaType === "image") {
            thumbnailUrl = media.publicUrl;
            thumbnailStoragePath = media.path;
            thumbnailRegisterUrl = media.registerUrl;
        }

        uploaded.push({
            ...video,
            url: media.publicUrl,
            thumbnail: thumbnailUrl,
            mediaStoragePath: media.path,
            thumbnailStoragePath,
            registerUrl: media.registerUrl,
            thumbnailRegisterUrl,
        });
    }

    return uploaded;
}
