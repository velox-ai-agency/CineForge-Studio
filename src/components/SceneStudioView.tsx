import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Film,
  Image as ImageIcon,
  Layers,
  Mic,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  Upload,
  Video,
} from 'lucide-react';
import {
  AssistantConfig,
  MotionStyle,
  StudioCharacter,
  StudioProject,
  StudioScene,
} from '../types/studio';
import {
  createScene,
  removeScene,
  updateProjectInfo,
  updateScene,
} from '../lib/firestoreStore';
import { renderAnimatedClipsToVideo } from '../lib/videoAnimator';
import {
  generateSvgViaLocalhostAndUpload,
  isLocalhostEndpoint,
  safeParseApiResponse,
} from '../lib/assistantClient';

interface Props {
  userId: string;
  activeProject: StudioProject | null;
  scenes: StudioScene[];
  characters: StudioCharacter[];
  assistantConfig: AssistantConfig;
  masterVideoUrl: string;
  onMasterVideoRendered: (url: string) => void;
  onOpenProviders: () => void;
  onGoToBrief: () => void;
  onGoToCast: () => void;
  onGoToPublish: () => void;
}

const MOTION_STYLES: Array<{ value: MotionStyle; label: string }> = [
  { value: 'slow_dolly_in', label: 'Slow Dolly In' },
  { value: 'pan_left', label: 'Cinematic Pan Left' },
  { value: 'pan_right', label: 'Cinematic Pan Right' },
  { value: 'ken_burns_drift', label: 'Ken Burns Drift' },
  { value: 'dramatic_reveal', label: 'Dramatic Reveal Pull-Back' },
];

export const SceneStudioView: React.FC<Props> = ({
  userId,
  activeProject,
  scenes,
  characters,
  assistantConfig,
  masterVideoUrl,
  onMasterVideoRendered,
  onOpenProviders,
  onGoToBrief,
  onGoToCast,
  onGoToPublish,
}) => {
  const [selectedSceneId, setSelectedSceneId] = useState<string>('');
  const [busyStep, setBusyStep] = useState<Record<string, string>>({});
  const [renderProgress, setRenderProgress] = useState<{
    pct: number;
    label: string;
  } | null>(null);
  const [confirmDeleteSceneId, setConfirmDeleteSceneId] = useState<
    string | null
  >(null);
  const [copiedFlowSceneId, setCopiedFlowSceneId] = useState<string | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (scenes.length === 0) {
      setSelectedSceneId('');
      return;
    }
    setSelectedSceneId((curr) =>
      curr && scenes.some((s) => s.id === curr) ? curr : scenes[0].id
    );
  }, [scenes]);

  const setSceneBusy = (sceneId: string, state: string | null) => {
    setBusyStep((prev) => {
      const next = { ...prev };
      if (state) next[sceneId] = state;
      else delete next[sceneId];
      return next;
    });
  };

  const handleAddScene = async () => {
    if (!activeProject) return;
    const newId = await createScene(userId, activeProject.id, {
      order: scenes.length,
      title: `${String(scenes.length + 1).padStart(2, '0')}. New Scene`,
      narrationText: '',
      characterIds: [],
      imagePrompt: '',
      imageUrl: '',
      imageStatus: 'idle',
      voiceUrl: '',
      voiceStatus: 'idle',
      motionStyle: 'ken_burns_drift',
      motionPrompt: 'Subtle cinematic camera drift',
      videoUrl: '',
      videoStatus: 'idle',
      durationSec: 6,
    });
    setSelectedSceneId(newId);
  };

  const handleGenerateSceneImage = async (scene: StudioScene) => {
    if (!activeProject) return;
    setError(null);
    setSceneBusy(scene.id, 'image');
    try {
      await updateScene(userId, activeProject.id, scene.id, {
        imageStatus: 'generating',
      });

      const linkedChars = characters.filter(
        (c) => scene.characterIds.includes(c.id) && c.status === 'confirmed'
      );
      const characterReferenceUrls = linkedChars
        .flatMap((c) => [c.referenceImageUrl, c.bodyImageUrl || ''])
        .filter(Boolean);
      const characterDescriptions = linkedChars.map(
        (c) => `${c.name} (${c.role}): ${c.visualPrompt}`
      );

      let assetUrl = '';
      if (
        !assistantConfig.mediaEndpointUrl.trim() &&
        assistantConfig.providerType !== 'gemini' &&
        assistantConfig.providerType !== 'openrouter' &&
        assistantConfig.endpointUrl.trim() &&
        isLocalhostEndpoint(assistantConfig.endpointUrl)
      ) {
        assetUrl = await generateSvgViaLocalhostAndUpload(assistantConfig, {
          kind: 'scene',
          title: scene.title,
          prompt: scene.imagePrompt || scene.narrationText || scene.title,
          aspectRatio: activeProject.aspectRatio,
          characterDescriptions,
        });
      } else {
        const res = await fetch('/api/media/scene-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: scene.title,
            imagePrompt: scene.imagePrompt || scene.narrationText || scene.title,
            aspectRatio: activeProject.aspectRatio,
            characterReferenceUrls,
            characterDescriptions,
            providerType: assistantConfig.providerType,
            endpointUrl: assistantConfig.endpointUrl,
            modelName: assistantConfig.modelName,
            mediaEndpointUrl: assistantConfig.mediaEndpointUrl,
            apiKey: assistantConfig.apiKey,
            apiKeys: assistantConfig.apiKeys,
          }),
        });
        const data = await safeParseApiResponse<{ url?: string }>(
          res,
          'Scene keyframe generation failed'
        );
        if (!data.url) throw new Error('Server did not return keyframe URL.');
        assetUrl = data.url;
      }

      await updateScene(userId, activeProject.id, scene.id, {
        imageUrl: assetUrl,
        imageStatus: 'pending_review',
      });
    } catch (err) {
      await updateScene(userId, activeProject.id, scene.id, {
        imageStatus: scene.imageUrl ? 'pending_review' : 'idle',
      });
      setError(err instanceof Error ? err.message : 'Image generation failed.');
    } finally {
      setSceneBusy(scene.id, null);
    }
  };

  const handleUploadSceneImage = async (
    scene: StudioScene,
    file: File | undefined
  ) => {
    if (!file || !activeProject) return;
    setError(null);
    setSceneBusy(scene.id, 'image');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image.'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/media/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl, prefix: 'frame' }),
      });
      const data = await safeParseApiResponse<{ url?: string }>(
        res,
        'Upload failed'
      );
      if (!data.url) throw new Error('Upload failed.');
      await updateScene(userId, activeProject.id, scene.id, {
        imageUrl: data.url,
        imageStatus: 'pending_review',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Frame upload failed.');
    } finally {
      setSceneBusy(scene.id, null);
    }
  };

  const handleGenerateSceneVoice = async (scene: StudioScene) => {
    if (!activeProject) return;
    if (!scene.narrationText.trim()) {
      setError('Add narration text to the scene before generating voiceover.');
      return;
    }
    setError(null);
    setSceneBusy(scene.id, 'voice');
    try {
      await updateScene(userId, activeProject.id, scene.id, {
        voiceStatus: 'generating',
      });
      const primaryChar = characters.find((c) =>
        scene.characterIds.includes(c.id)
      );
      const res = await fetch('/api/media/voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: scene.narrationText,
          voiceName: primaryChar?.voiceName || 'Kore',
          voiceStyle: primaryChar?.voiceStyle || 'Clear cinematic narration',
          prefix: 'scenevoice',
          apiKey:
            assistantConfig.providerType === 'gemini'
              ? assistantConfig.apiKey
              : undefined,
          apiKeys:
            assistantConfig.providerType === 'gemini'
              ? assistantConfig.apiKeys
              : undefined,
        }),
      });
      const data = await safeParseApiResponse<{ url?: string }>(
        res,
        'Voice synthesis failed'
      );
      if (!data.url) throw new Error('Voice synthesis failed.');
      await updateScene(userId, activeProject.id, scene.id, {
        voiceUrl: data.url,
        voiceStatus: 'pending_review',
      });
    } catch (err) {
      await updateScene(userId, activeProject.id, scene.id, {
        voiceStatus: scene.voiceUrl ? 'pending_review' : 'idle',
      });
      setError(err instanceof Error ? err.message : 'Voice generation failed.');
    } finally {
      setSceneBusy(scene.id, null);
    }
  };

  const handleAnimateScene = async (scene: StudioScene) => {
    if (!activeProject) return;
    if (!scene.imageUrl) {
      setError('Generate or upload a scene keyframe before animating.');
      return;
    }
    setError(null);
    setSceneBusy(scene.id, 'video');
    try {
      await updateScene(userId, activeProject.id, scene.id, {
        videoStatus: 'generating',
      });
      const rendered = await renderAnimatedClipsToVideo(
        [
          {
            imageUrl: scene.imageUrl,
            voiceUrl:
              scene.voiceStatus === 'confirmed' || scene.voiceUrl
                ? scene.voiceUrl
                : undefined,
            motionStyle: scene.motionStyle || 'slow_dolly_in',
            durationSec: scene.durationSec || 6,
            narrationText: scene.narrationText,
          },
        ],
        activeProject.aspectRatio,
        'sceneclip'
      );
      await updateScene(userId, activeProject.id, scene.id, {
        videoUrl: rendered.serverUrl,
        videoStatus: 'pending_review',
      });
    } catch (err) {
      await updateScene(userId, activeProject.id, scene.id, {
        videoStatus: scene.videoUrl ? 'pending_review' : 'idle',
      });
      setError(err instanceof Error ? err.message : 'Video animation failed.');
    } finally {
      setSceneBusy(scene.id, null);
    }
  };

  const handleRenderMasterVideo = async () => {
    if (!activeProject) return;
    const readyScenes = scenes.filter((s) => Boolean(s.imageUrl));
    if (readyScenes.length === 0) {
      setError('Generate at least one scene keyframe before rendering.');
      return;
    }
    setError(null);
    setRenderProgress({ pct: 2, label: 'Preparing master timeline...' });
    try {
      const rendered = await renderAnimatedClipsToVideo(
        readyScenes.map((s) => ({
          imageUrl: s.imageUrl,
          voiceUrl: s.voiceUrl || undefined,
          motionStyle: s.motionStyle || 'slow_dolly_in',
          durationSec: s.durationSec || 6,
          narrationText: s.narrationText,
        })),
        activeProject.aspectRatio,
        'master',
        (pct, label) => setRenderProgress({ pct, label })
      );
      onMasterVideoRendered(rendered.serverUrl);
      await updateProjectInfo(userId, activeProject.id, {
        status: 'ready_to_publish',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Master render failed.');
    } finally {
      setRenderProgress(null);
    }
  };

  const toggleCharacterOnScene = async (
    scene: StudioScene,
    charId: string
  ) => {
    if (!activeProject) return;
    const exists = scene.characterIds.includes(charId);
    const nextIds = exists
      ? scene.characterIds.filter((id) => id !== charId)
      : [...scene.characterIds, charId];
    await updateScene(userId, activeProject.id, scene.id, {
      characterIds: nextIds,
    });
  };

  const handleDeleteStepAsset = async (
    scene: StudioScene,
    step: 'image' | 'voice' | 'video'
  ) => {
    if (!activeProject) return;
    const targetUrl =
      step === 'image'
        ? scene.imageUrl
        : step === 'voice'
          ? scene.voiceUrl
          : scene.videoUrl;
    if (targetUrl.startsWith('/api/media/')) {
      await fetch('/api/media/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetUrl }),
      }).catch(() => undefined);
    }
    if (step === 'image') {
      await updateScene(userId, activeProject.id, scene.id, {
        imageUrl: '',
        imageStatus: 'idle',
      });
    } else if (step === 'voice') {
      await updateScene(userId, activeProject.id, scene.id, {
        voiceUrl: '',
        voiceStatus: 'idle',
      });
    } else {
      await updateScene(userId, activeProject.id, scene.id, {
        videoUrl: '',
        videoStatus: 'idle',
      });
    }
  };

  const activeSceneIndex = scenes.findIndex((s) => s.id === selectedSceneId);
  const activeScene =
    activeSceneIndex >= 0 ? scenes[activeSceneIndex] : scenes[0] || null;

  const totalDuration = scenes.reduce((sum, s) => sum + (s.durationSec || 6), 0);
  const scenesWithKeyframes = scenes.filter((s) => Boolean(s.imageUrl)).length;
  const isQuotaError =
    Boolean(error) &&
    (error!.includes('429') ||
      error!.toLowerCase().includes('quota') ||
      error!.toLowerCase().includes('rate limit'));

  const scenarioCharacters = useMemo(() => {
    if (!activeProject) return [];
    const allowed = new Set<string>(activeProject.characterIds || []);
    for (const sc of scenes) {
      for (const cid of sc.characterIds || []) allowed.add(cid);
    }
    return characters.filter((c) => allowed.has(c.id));
  }, [activeProject, scenes, characters]);

  if (!activeProject) {
    return (
      <div className="p-10 max-w-2xl mx-auto text-center space-y-4">
        <Layers className="w-10 h-10 text-slate-600 mx-auto" />
        <h2 className="font-display text-xl font-semibold text-white">
          No Active Video Project
        </h2>
        <p className="text-sm text-slate-400">
          Start in Step 1 (Brief) to generate and confirm a scenario before
          producing scenes.
        </p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={onGoToBrief}
            className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
          >
            Go to Step 1: Brief
          </button>
        </div>
      </div>
    );
  }

  const busy = activeScene ? busyStep[activeScene.id] : undefined;
  const confirmedCharRefs = activeScene
    ? scenarioCharacters.filter(
        (c) =>
          activeScene.characterIds.includes(c.id) && c.status === 'confirmed'
      )
    : [];

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 lg:h-[calc(100vh-118px)]">
      {/* Left Rail: Scene Sequence & Master Cut */}
      <aside className="w-full lg:w-[272px] shrink-0 bg-[#0E131D] border-b lg:border-b-0 lg:border-r border-white/[0.08] flex flex-col">
        <div className="px-4 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
          <div>
            <div className="text-xs font-semibold text-white">
              Scene Sequence
            </div>
            <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
              {scenes.length} scenes · {totalDuration}s total
            </div>
          </div>
          <button
            type="button"
            onClick={handleAddScene}
            title="Add Scene"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-white"
          >
            <Plus className="w-3.5 h-3.5" />
            Add
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.06]">
          {scenes.length === 0 ? (
            <div className="p-5 text-center text-xs text-slate-400 space-y-2">
              <p>No scenes in this project yet.</p>
              <button
                type="button"
                onClick={handleAddScene}
                className="text-[#FDA4AF] hover:underline font-medium"
              >
                + Add Scene 01
              </button>
            </div>
          ) : (
            scenes.map((s, idx) => {
              const isSelected = activeScene?.id === s.id;
              const doneSteps = [
                s.imageStatus === 'confirmed',
                s.voiceStatus === 'confirmed',
                s.videoStatus === 'confirmed',
              ].filter(Boolean).length;

              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedSceneId(s.id)}
                  className={`w-full px-4 py-3 text-left transition-colors flex items-start gap-3 ${
                    isSelected
                      ? 'bg-[#182030] text-white'
                      : 'hover:bg-white/[0.03] text-slate-300'
                  }`}
                >
                  <span
                    className={`text-xs font-mono tabular-nums mt-0.5 ${
                      isSelected ? 'text-[#E11D48] font-semibold' : 'text-slate-500'
                    }`}
                  >
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium truncate">
                      {s.title}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-1 flex items-center gap-2">
                      <span>{s.durationSec}s</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          doneSteps === 3
                            ? 'text-emerald-400'
                            : s.imageUrl
                              ? 'text-[#F59E0B]'
                              : 'text-slate-500'
                        }
                      >
                        {doneSteps}/3 confirmed
                      </span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Master Cut Stitch Box */}
        <div className="p-4 border-t border-white/[0.08] bg-[#0B0F17] space-y-3 shrink-0">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-medium">Master Timeline</span>
            <span className="font-mono tabular-nums text-slate-400">
              {scenesWithKeyframes}/{scenes.length} framed
            </span>
          </div>

          {renderProgress && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-slate-300 truncate">
                  {renderProgress.label}
                </span>
                <span className="font-mono tabular-nums text-[#F59E0B]">
                  {renderProgress.pct}%
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#121824] overflow-hidden">
                <div
                  className="h-full bg-[#E11D48] transition-all duration-150"
                  style={{ width: `${renderProgress.pct}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleRenderMasterVideo}
            disabled={Boolean(renderProgress) || scenesWithKeyframes === 0}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-white text-xs font-medium transition-colors"
          >
            <Film className="w-3.5 h-3.5" />
            {renderProgress
              ? `${renderProgress.pct}% Rendering`
              : masterVideoUrl
                ? 'Re-render Master Cut'
                : 'Render Master Cut'}
          </button>

          {masterVideoUrl && (
            <button
              type="button"
              onClick={onGoToPublish}
              className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors"
            >
              Step 4: SEO & Publish
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </aside>

      {/* Right Main Stage: Focused Single-Scene Editor */}
      <main className="flex-1 overflow-y-auto p-6 space-y-6 min-w-0">
        {/* Stage Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
          <div>
            <div className="text-xs font-mono text-[#F59E0B] uppercase tracking-wider">
              Step 3 of 4 · Produce Scenes
            </div>
            <h1 className="font-display text-xl font-semibold text-white mt-0.5">
              {activeProject.title}
            </h1>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onGoToCast}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Cast
            </button>
            <button
              type="button"
              onClick={onGoToPublish}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-white whitespace-nowrap"
            >
              Next: Publish
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-red-200">{error}</span>
            {isQuotaError && (
              <button
                type="button"
                onClick={onOpenProviders}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-medium whitespace-nowrap"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                Switch Provider / Keys
              </button>
            )}
          </div>
        )}

        {/* Master Video Ready Strip */}
        {masterVideoUrl && (
          <div className="p-4 rounded-xl bg-[#121824] border border-emerald-500/30 flex flex-col md:flex-row items-center gap-5">
            <video
              controls
              src={masterVideoUrl}
              className="w-full md:w-64 aspect-video rounded-lg bg-black border border-white/10 shrink-0"
            />
            <div className="flex-1 space-y-2">
              <div className="text-xs font-semibold text-emerald-400">
                Master Cut Ready
              </div>
              <p className="text-xs text-slate-300">
                All ready scenes and voice tracks are stitched into one video
                ready for YouTube SEO and upload.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={onGoToPublish}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
                >
                  Continue to Step 4: Publish
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <a
                  href={masterVideoUrl}
                  download={`${activeProject.title.replace(/\s+/g, '_')}.webm`}
                  className="px-3.5 py-2 rounded-lg bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-200"
                >
                  Download Video
                </a>
              </div>
            </div>
          </div>
        )}

        {/* Focused Active Scene Editor */}
        {activeScene ? (
          <section className="rounded-xl bg-[#121824] border border-white/[0.08] overflow-hidden">
            {/* Scene Header */}
            <div className="px-5 py-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <span className="text-xs font-mono tabular-nums text-[#F59E0B] font-semibold">
                  Scene {String(activeSceneIndex + 1).padStart(2, '0')} of{' '}
                  {String(scenes.length).padStart(2, '0')}
                </span>
                <input
                  type="text"
                  value={activeScene.title}
                  onChange={(e) =>
                    updateScene(userId, activeProject.id, activeScene.id, {
                      title: e.target.value,
                    })
                  }
                  className="flex-1 min-w-0 bg-transparent text-base font-semibold text-white focus:outline-none border-b border-transparent focus:border-[#E11D48]"
                />
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const castTags = scenarioCharacters
                      .filter((c) => activeScene.characterIds.includes(c.id))
                      .map((c) => `@${c.name.replace(/\s+/g, '_')}`)
                      .join(' ');
                    const shotText = [
                      `${activeScene.title}`,
                      castTags ? `Cast: ${castTags}` : '',
                      `Visual Prompt: ${activeScene.imagePrompt}`,
                      `Camera Motion: ${activeScene.motionStyle}${activeScene.motionPrompt ? ` — ${activeScene.motionPrompt}` : ''}`,
                      activeScene.narrationText
                        ? `Voiceover: "${activeScene.narrationText}"`
                        : '',
                    ]
                      .filter(Boolean)
                      .join('\n');
                    navigator.clipboard
                      ?.writeText(shotText)
                      .catch(() => undefined);
                    setCopiedFlowSceneId(activeScene.id);
                    setTimeout(() => setCopiedFlowSceneId(null), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-xs text-slate-200 whitespace-nowrap"
                >
                  {copiedFlowSceneId === activeScene.id ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied Shot
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-[#F59E0B]" />
                      Copy Flow Shot
                    </>
                  )}
                </button>

                <select
                  value={activeScene.durationSec}
                  onChange={(e) =>
                    updateScene(userId, activeProject.id, activeScene.id, {
                      durationSec: Number(e.target.value),
                    })
                  }
                  aria-label="Scene duration"
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B0F17] border border-white/10 text-xs font-mono text-slate-200"
                >
                  {[4, 6, 8, 10, 12, 15].map((sec) => (
                    <option key={sec} value={sec}>
                      {sec}s
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  disabled={activeSceneIndex <= 0}
                  onClick={() =>
                    setSelectedSceneId(scenes[activeSceneIndex - 1].id)
                  }
                  aria-label="Previous scene"
                  className="p-1.5 rounded-lg bg-[#0B0F17] border border-white/10 text-slate-300 hover:text-white disabled:opacity-30"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={activeSceneIndex >= scenes.length - 1}
                  onClick={() =>
                    setSelectedSceneId(scenes[activeSceneIndex + 1].id)
                  }
                  aria-label="Next scene"
                  className="p-1.5 rounded-lg bg-[#0B0F17] border border-white/10 text-slate-300 hover:text-white disabled:opacity-30"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDeleteSceneId(activeScene.id)}
                  aria-label="Delete scene"
                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {confirmDeleteSceneId === activeScene.id && (
              <div className="px-5 py-3 bg-red-500/10 border-b border-red-500/25 flex items-center justify-between gap-3">
                <span className="text-xs text-red-200">
                  Delete scene “{activeScene.title}”?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteSceneId(null)}
                    className="px-2.5 py-1 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await removeScene(
                        userId,
                        activeProject.id,
                        activeScene.id
                      );
                      setConfirmDeleteSceneId(null);
                    }}
                    className="px-2.5 py-1 text-xs font-medium bg-red-600 text-white rounded-md"
                  >
                    Delete Scene
                  </button>
                </div>
              </div>
            )}

            {/* Cast Binding Bar */}
            {scenarioCharacters.length > 0 && (
              <div className="px-5 py-3 border-b border-white/[0.06] bg-[#0E131D]/60 flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400 mr-1">
                  Cast in this scene:
                </span>
                {scenarioCharacters.map((ch) => {
                  const selected = activeScene.characterIds.includes(ch.id);
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => toggleCharacterOnScene(activeScene, ch.id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                        selected
                          ? 'bg-[#182030] border-[#F59E0B]/60 text-white'
                          : 'bg-[#0B0F17] border-white/[0.08] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {ch.name}
                      {ch.status === 'confirmed' &&
                      (ch.referenceImageUrl || ch.bodyImageUrl)
                        ? ' (Confirmed Ref)'
                        : ''}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Flat 3-Column Production Strip (Hairline Dividers, Zero Nested Cards) */}
            <div className="grid grid-cols-1 xl:grid-cols-3 divide-y xl:divide-y-0 xl:divide-x divide-white/[0.08]">
              {/* Column 1: Keyframe Visual */}
              <div className="p-5 space-y-3.5 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <ImageIcon className="w-3.5 h-3.5 text-[#F59E0B]" />
                      A. Visual Keyframe
                    </div>
                    <span
                      className={`text-[11px] font-medium ${
                        activeScene.imageStatus === 'confirmed'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {activeScene.imageStatus === 'confirmed'
                        ? 'Confirmed'
                        : confirmedCharRefs.length > 0
                          ? `${confirmedCharRefs.length} char ref`
                          : activeScene.imageStatus.replace('_', ' ')}
                    </span>
                  </div>

                  <div
                    className={`w-full ${
                      activeProject.aspectRatio === '9:16'
                        ? 'aspect-[9/16] max-h-64'
                        : 'aspect-video'
                    } rounded-lg overflow-hidden bg-[#0B0F17] border border-white/[0.08] flex items-center justify-center`}
                  >
                    {activeScene.imageUrl ? (
                      <img
                        src={activeScene.imageUrl}
                        alt={activeScene.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-xs text-slate-500">
                        No keyframe yet
                      </span>
                    )}
                  </div>

                  <textarea
                    rows={3}
                    value={activeScene.imagePrompt}
                    onChange={(e) =>
                      updateScene(userId, activeProject.id, activeScene.id, {
                        imagePrompt: e.target.value,
                      })
                    }
                    placeholder="Describe the shot, framing, lighting, and character action..."
                    className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-slate-200 resize-none focus:outline-none focus:border-[#E11D48]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handleGenerateSceneImage(activeScene)}
                    disabled={busy === 'image'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${busy === 'image' ? 'animate-spin' : ''}`}
                    />
                    {activeScene.imageUrl ? 'Regenerate' : 'Generate Frame'}
                  </button>

                  <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0B0F17] hover:bg-white/5 border border-white/10 text-xs text-slate-300 cursor-pointer whitespace-nowrap">
                    <Upload className="w-3 h-3" />
                    Upload
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      className="hidden"
                      onChange={(e) =>
                        handleUploadSceneImage(activeScene, e.target.files?.[0])
                      }
                    />
                  </label>

                  {activeScene.imageUrl &&
                    activeScene.imageStatus !== 'confirmed' && (
                      <button
                        type="button"
                        onClick={() =>
                          updateScene(userId, activeProject.id, activeScene.id, {
                            imageStatus: 'confirmed',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Confirm
                      </button>
                    )}

                  {activeScene.imageUrl && (
                    <button
                      type="button"
                      onClick={() => handleDeleteStepAsset(activeScene, 'image')}
                      aria-label="Delete keyframe"
                      className="p-1.5 text-slate-400 hover:text-red-400 ml-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Column 2: Narration & Voice */}
              <div className="p-5 space-y-3.5 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Mic className="w-3.5 h-3.5 text-[#F59E0B]" />
                      B. Narration & Voice
                    </div>
                    <span
                      className={`text-[11px] font-medium ${
                        activeScene.voiceStatus === 'confirmed'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {activeScene.voiceStatus === 'confirmed'
                        ? 'Confirmed'
                        : 'Gemini TTS'}
                    </span>
                  </div>

                  <textarea
                    rows={6}
                    value={activeScene.narrationText}
                    onChange={(e) =>
                      updateScene(userId, activeProject.id, activeScene.id, {
                        narrationText: e.target.value,
                      })
                    }
                    placeholder="Spoken narration or dialogue line for this scene..."
                    className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-slate-200 leading-relaxed resize-none focus:outline-none focus:border-[#E11D48]"
                  />

                  {activeScene.voiceUrl && (
                    <audio
                      controls
                      src={activeScene.voiceUrl}
                      className="w-full h-9"
                    />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handleGenerateSceneVoice(activeScene)}
                    disabled={busy === 'voice'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${busy === 'voice' ? 'animate-spin' : ''}`}
                    />
                    {activeScene.voiceUrl ? 'Regenerate' : 'Generate Voice'}
                  </button>

                  {activeScene.voiceUrl &&
                    activeScene.voiceStatus !== 'confirmed' && (
                      <button
                        type="button"
                        onClick={() =>
                          updateScene(userId, activeProject.id, activeScene.id, {
                            voiceStatus: 'confirmed',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Confirm
                      </button>
                    )}

                  {activeScene.voiceUrl && (
                    <button
                      type="button"
                      onClick={() => handleDeleteStepAsset(activeScene, 'voice')}
                      aria-label="Delete voiceover"
                      className="p-1.5 text-slate-400 hover:text-red-400 ml-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Column 3: Motion & Animated Clip */}
              <div className="p-5 space-y-3.5 flex flex-col justify-between">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-white">
                      <Video className="w-3.5 h-3.5 text-[#E11D48]" />
                      C. Animate Scene Clip
                    </div>
                    <span
                      className={`text-[11px] font-medium ${
                        activeScene.videoStatus === 'confirmed'
                          ? 'text-emerald-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {activeScene.videoStatus === 'confirmed'
                        ? 'Confirmed'
                        : activeScene.videoStatus.replace('_', ' ')}
                    </span>
                  </div>

                  <div
                    className={`w-full ${
                      activeProject.aspectRatio === '9:16'
                        ? 'aspect-[9/16] max-h-64'
                        : 'aspect-video'
                    } rounded-lg overflow-hidden bg-[#0B0F17] border border-white/[0.08] flex items-center justify-center`}
                  >
                    {activeScene.videoUrl ? (
                      <video
                        controls
                        src={activeScene.videoUrl}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <span className="text-xs text-slate-500 text-center px-4">
                        Generate keyframe & voice, then click Animate Scene
                      </span>
                    )}
                  </div>

                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Camera Motion
                    </label>
                    <select
                      value={activeScene.motionStyle}
                      onChange={(e) =>
                        updateScene(userId, activeProject.id, activeScene.id, {
                          motionStyle: e.target.value as MotionStyle,
                        })
                      }
                      className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-slate-200"
                    >
                      {MOTION_STYLES.map((m) => (
                        <option key={m.value} value={m.value}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => handleAnimateScene(activeScene)}
                    disabled={!activeScene.imageUrl || busy === 'video'}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <Play className="w-3 h-3" />
                    {busy === 'video'
                      ? 'Animating...'
                      : activeScene.videoUrl
                        ? 'Re-animate'
                        : 'Animate Scene'}
                  </button>

                  {activeScene.videoUrl &&
                    activeScene.videoStatus !== 'confirmed' && (
                      <button
                        type="button"
                        onClick={() =>
                          updateScene(userId, activeProject.id, activeScene.id, {
                            videoStatus: 'confirmed',
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Confirm
                      </button>
                    )}

                  {activeScene.videoUrl && (
                    <button
                      type="button"
                      onClick={() => handleDeleteStepAsset(activeScene, 'video')}
                      aria-label="Delete animated clip"
                      className="p-1.5 text-slate-400 hover:text-red-400 ml-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          </section>
        ) : (
          <div className="py-12 text-center rounded-xl border border-dashed border-white/10 space-y-3">
            <p className="text-sm text-slate-300">
              This project has no scenes yet.
            </p>
            <button
              type="button"
              onClick={handleAddScene}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
            >
              <Plus className="w-3.5 h-3.5" />
              Add First Scene
            </button>
          </div>
        )}
      </main>
    </div>
  );
};
