import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Flame,
  Link2,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  User,
  Wand2,
} from 'lucide-react';
import {
  AspectRatio,
  AssistantConfig,
  AssistantProviderType,
  ChatMessage,
  MotionStyle,
  ScenarioPlan,
  StudioCharacter,
  StudioProject,
  StudioScene,
} from '../types/studio';
import {
  buildStoryboardFromProvider,
  fetchTrendingTopicsFromProvider,
  regenerateSceneFromProvider,
  sendAssistantChat,
} from '../lib/assistantClient';

interface Props {
  config: AssistantConfig;
  activeProject: StudioProject | null;
  scenes: StudioScene[];
  characters: StudioCharacter[];
  onConfirmScenario: (
    plan: ScenarioPlan,
    createNewProject: boolean
  ) => Promise<void>;
  onSaveFlowLink: (url: string) => Promise<void>;
  onOpenProviders: () => void;
  onGoToCast: () => void;
  onGoToProduce: () => void;
  draftSignal: number;
}

const PROVIDER_LABELS: Record<AssistantProviderType, string> = {
  gemini: 'Gemini Built-In',
  openrouter: 'OpenRouter',
  openai_compatible: 'OpenAI-Compatible',
  local_llm: 'Local LLM',
  hermes_agent: 'Hermes Agent',
};

const MOTION_STYLES: Array<{ value: MotionStyle; label: string }> = [
  { value: 'slow_dolly_in', label: 'Slow Dolly In' },
  { value: 'pan_left', label: 'Cinematic Pan Left' },
  { value: 'pan_right', label: 'Cinematic Pan Right' },
  { value: 'ken_burns_drift', label: 'Ken Burns Drift' },
  { value: 'dramatic_reveal', label: 'Dramatic Reveal Pull-Back' },
];

export const BriefView: React.FC<Props> = ({
  config,
  activeProject,
  scenes,
  characters,
  onConfirmScenario,
  onSaveFlowLink,
  onOpenProviders,
  onGoToCast,
  onGoToProduce,
  draftSignal,
}) => {
  const [niche, setNiche] = useState('AI & Future Technology');
  const [customTopic, setCustomTopic] = useState('');
  const [customRatio, setCustomRatio] = useState<AspectRatio>('16:9');
  const [sceneCount, setSceneCount] = useState(4);
  const [chatInput, setChatInput] = useState('');
  const [isLoadingTrends, setIsLoadingTrends] = useState(false);
  const [isBuildingPlan, setIsBuildingPlan] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isSendingChat, setIsSendingChat] = useState(false);
  const [regenSceneIdx, setRegenSceneIdx] = useState<number | null>(null);
  const [regenInstructionMap, setRegenInstructionMap] = useState<
    Record<number, string>
  >({});
  const [openRegenNoteIdx, setOpenRegenNoteIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Active scenario draft shown on Step 1 before confirmation
  const [draftScenario, setDraftScenario] = useState<ScenarioPlan | null>(null);
  const [previousDraft, setPreviousDraft] = useState<ScenarioPlan | null>(null);
  const [isDraftDirty, setIsDraftDirty] = useState(false);
  const [isNewScenarioDraft, setIsNewScenarioDraft] = useState(false);
  const [draftOriginNote, setDraftOriginNote] = useState<string | null>(null);

  // Google Flow / Project link state
  const [flowUrlInput, setFlowUrlInput] = useState('');
  const [editingFlowUrl, setEditingFlowUrl] = useState(false);
  const [copiedProjectLink, setCopiedProjectLink] = useState(false);

  // Reset to blank generator state when user clicks "+ New Brief"
  useEffect(() => {
    if (draftSignal > 0) {
      setDraftScenario(null);
      setPreviousDraft(null);
      setIsDraftDirty(false);
      setIsNewScenarioDraft(true);
      setDraftOriginNote(null);
      setCustomTopic('');
    }
  }, [draftSignal]);

  // Hydrate scenario view from active project if user has no unsaved draft
  useEffect(() => {
    if (!activeProject) {
      setFlowUrlInput('');
      return;
    }
    setFlowUrlInput(activeProject.flowProjectUrl || '');
    if (isDraftDirty) return;

    const projectCharSet = new Set<string>(activeProject.characterIds || []);
    for (const s of scenes) {
      for (const cid of s.characterIds || []) projectCharSet.add(cid);
    }
    const projChars = characters.filter((c) => projectCharSet.has(c.id));
    const charById = new Map(characters.map((c) => [c.id, c]));

    if (scenes.length > 0 || projChars.length > 0) {
      setDraftScenario({
        title: activeProject.title,
        topic: activeProject.topic,
        aspectRatio: activeProject.aspectRatio,
        characters: projChars.map((c) => ({
          name: c.name,
          role: c.role,
          visualPrompt: c.visualPrompt,
          voiceName: c.voiceName,
          voiceStyle: c.voiceStyle,
        })),
        scenes: scenes.map((s) => ({
          title: s.title,
          narrationText: s.narrationText,
          characterNames: (s.characterIds || [])
            .map((id) => charById.get(id)?.name)
            .filter((n): n is string => Boolean(n)),
          imagePrompt: s.imagePrompt,
          motionStyle: s.motionStyle || 'slow_dolly_in',
          motionPrompt: s.motionPrompt || '',
          durationSec: s.durationSec || 6,
        })),
      });
      setIsNewScenarioDraft(false);
      setDraftOriginNote(null);
    }
  }, [activeProject, scenes, characters, isDraftDirty]);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      providerLabel: PROVIDER_LABELS[config.providerType],
      content:
        'Pick a topic or ask me to generate a script. Once a scenario appears on the left, you can ask me to add, modify, or delete characters, scenes, or voiceovers—then click Confirm Scenario.',
      timestamp: Date.now(),
    },
  ]);

  const latestTrends =
    [...messages].reverse().find((m) => m.trends && m.trends.length > 0)
      ?.trends || [];

  const handleFindTrends = async () => {
    setError(null);
    setIsLoadingTrends(true);
    try {
      const trends = await fetchTrendingTopicsFromProvider(config, niche);
      setMessages((prev) => [
        ...prev,
        {
          id: `user_${Date.now()}`,
          role: 'user',
          content: `Find trending YouTube video topics in "${niche}"`,
          timestamp: Date.now(),
        },
        {
          id: `ast_${Date.now()}`,
          role: 'assistant',
          providerLabel: PROVIDER_LABELS[config.providerType],
          content: `Found ${trends.length} trending angles in ${niche}. Click "Use Topic" on any card to generate its character & scene script.`,
          trends,
          timestamp: Date.now(),
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Trend lookup failed.');
    } finally {
      setIsLoadingTrends(false);
    }
  };

  const handleGenerateScenario = async (
    topicText: string,
    ratio: AspectRatio = customRatio
  ) => {
    if (!topicText.trim()) return;
    setError(null);
    setIsBuildingPlan(true);
    try {
      const plan = await buildStoryboardFromProvider(config, {
        topic: topicText.trim(),
        aspectRatio: ratio,
        sceneCount,
      });

      setPreviousDraft(draftScenario);
      setDraftScenario(plan);
      setIsDraftDirty(true);
      setIsNewScenarioDraft(true);
      setDraftOriginNote(
        'Generated new video scenario. Review characters, scene descriptions, and voiceover scripts below, then confirm.'
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `plan_${Date.now()}`,
          role: 'assistant',
          providerLabel: PROVIDER_LABELS[config.providerType],
          content: `Drafted scenario "${plan.title}" with ${plan.characters.length} character(s) and ${plan.scenes.length} scene(s). Review or edit it on the left, then click Confirm Scenario.`,
          timestamp: Date.now(),
        },
      ]);
      setCustomTopic('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to generate scenario.'
      );
    } finally {
      setIsBuildingPlan(false);
    }
  };

  const handleRegenerateSingleScene = async (index: number) => {
    if (!draftScenario) return;
    const targetScene = draftScenario.scenes[index];
    if (!targetScene) return;

    setError(null);
    setRegenSceneIdx(index);
    try {
      const updatedScene = await regenerateSceneFromProvider(config, {
        projectTitle: draftScenario.title,
        topic: draftScenario.topic,
        aspectRatio: draftScenario.aspectRatio,
        characters: draftScenario.characters.map((c) => ({
          name: c.name,
          role: c.role,
          visualPrompt: c.visualPrompt,
        })),
        sceneIndex: index,
        currentScene: targetScene,
        instruction: regenInstructionMap[index],
      });

      setPreviousDraft(draftScenario);
      setDraftScenario((prev) => {
        if (!prev) return prev;
        const nextScenes = [...prev.scenes];
        nextScenes[index] = {
          ...targetScene,
          ...updatedScene,
          characterNames: Array.isArray(updatedScene.characterNames)
            ? updatedScene.characterNames
            : targetScene.characterNames,
          durationSec: Number(updatedScene.durationSec || targetScene.durationSec || 6),
        };
        return { ...prev, scenes: nextScenes };
      });
      setIsDraftDirty(true);
      setDraftOriginNote(
        `Regenerated Scene ${index + 1}. Review changes and click Confirm Scenario when ready.`
      );
      setOpenRegenNoteIdx(null);
      setRegenInstructionMap((prev) => ({ ...prev, [index]: '' }));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to regenerate scene.'
      );
    } finally {
      setRegenSceneIdx(null);
    }
  };

  const handleConfirmClick = async () => {
    if (!draftScenario) return;
    setError(null);
    setIsConfirming(true);
    try {
      await onConfirmScenario(
        draftScenario,
        isNewScenarioDraft || !activeProject
      );
      setIsDraftDirty(false);
      setIsNewScenarioDraft(false);
      setPreviousDraft(null);
      setDraftOriginNote(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not confirm scenario.'
      );
    } finally {
      setIsConfirming(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const prompt = chatInput.trim();
    if (!prompt || isSendingChat) return;
    setError(null);

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: prompt,
      timestamp: Date.now(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setChatInput('');
    setIsSendingChat(true);

    const scenarioContext = draftScenario
      ? JSON.stringify(draftScenario)
      : activeProject
        ? `Project: ${activeProject.title} (${activeProject.aspectRatio}) — ${activeProject.topic}`
        : '';

    try {
      const replyText = await sendAssistantChat({
        config,
        messages: nextHistory
          .filter((m) => m.id !== 'welcome')
          .map((m) => ({ role: m.role, content: m.content })),
        projectContext: scenarioContext,
      });

      let proposedPlan: ScenarioPlan | undefined;
      const jsonMatch = replyText.match(/```json\s*([\s\S]*?)\s*```/);
      if (jsonMatch) {
        try {
          const candidate = JSON.parse(jsonMatch[1]);
          if (candidate?.title && Array.isArray(candidate?.scenes)) {
            proposedPlan = {
              title: candidate.title,
              topic: candidate.topic || draftScenario?.topic || '',
              aspectRatio: candidate.aspectRatio === '9:16' ? '9:16' : '16:9',
              characters: Array.isArray(candidate.characters)
                ? candidate.characters
                : [],
              scenes: candidate.scenes,
            };
          }
        } catch {
          // Ignore malformed JSON block
        }
      }

      const cleanDisplay = replyText
        .replace(/```json[\s\S]*?```/g, '')
        .trim();

      if (proposedPlan) {
        setPreviousDraft(draftScenario);
        setDraftScenario(proposedPlan);
        setIsDraftDirty(true);
        setDraftOriginNote(
          'Scenario updated by Assistant. Review changes below and click Confirm Scenario to apply.'
        );
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          providerLabel: PROVIDER_LABELS[config.providerType],
          content:
            cleanDisplay ||
            'Updated the scenario script with your changes.',
          proposedPlan,
          timestamp: Date.now(),
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Chat failed.');
    } finally {
      setIsSendingChat(false);
    }
  };

  const handleCopyProjectLink = () => {
    if (!activeProject) return;
    const url = `${window.location.origin}/?project=${encodeURIComponent(activeProject.id)}`;
    navigator.clipboard?.writeText(url).catch(() => undefined);
    setCopiedProjectLink(true);
    setTimeout(() => setCopiedProjectLink(false), 2000);
  };

  const projectShareUrl = activeProject
    ? `${window.location.origin}/?project=${encodeURIComponent(activeProject.id)}`
    : '';

  const isQuotaError =
    Boolean(error) &&
    (error!.includes('429') ||
      error!.toLowerCase().includes('quota') ||
      error!.toLowerCase().includes('rate limit'));

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Stage Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <div className="text-xs font-mono text-[#F59E0B] uppercase tracking-wider">
            Step 1 of 4 · Scenario & Video Script
          </div>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            {draftScenario
              ? 'Review & Confirm Video Scenario'
              : 'Choose a Topic to Generate Your Scenario'}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Generate a complete script with characters, scene visuals, and
            voiceover lines. Edit or regenerate any scene, refine with the AI
            Assistant, then confirm to create your cast.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {activeProject && activeProject.scenarioConfirmed && !isDraftDirty && (
            <>
              <button
                type="button"
                onClick={onGoToCast}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium transition-colors whitespace-nowrap"
              >
                Step 2: Create Characters
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onGoToProduce}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-200 whitespace-nowrap"
              >
                Step 3: Scenes
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Active Project & Google Flow Links Strip */}
      {activeProject && (
        <div className="px-4 py-3 rounded-xl bg-[#121824] border border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs min-w-0">
            <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              Project Saved:
            </span>
            <a
              href={projectShareUrl}
              onClick={(e) => {
                e.preventDefault();
                handleCopyProjectLink();
              }}
              className="inline-flex items-center gap-1.5 font-mono text-slate-200 hover:text-white underline underline-offset-4 truncate max-w-xs"
            >
              <Link2 className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              {activeProject.title}
            </a>
            <button
              type="button"
              onClick={handleCopyProjectLink}
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-[11px] text-slate-300"
            >
              {copiedProjectLink ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  Copied Link
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  Copy Link
                </>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <a
              href={activeProject.flowProjectUrl || 'https://flow.google'}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-[#F59E0B] font-medium whitespace-nowrap"
            >
              {activeProject.flowProjectUrl
                ? 'Open Linked Google Flow Project'
                : 'Open Google Flow (flow.google)'}
              <ExternalLink className="w-3.5 h-3.5" />
            </a>

            {editingFlowUrl ? (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await onSaveFlowLink(flowUrlInput.trim());
                  setEditingFlowUrl(false);
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="url"
                  value={flowUrlInput}
                  onChange={(e) => setFlowUrlInput(e.target.value)}
                  placeholder="https://flow.google/..."
                  className="w-56 px-2.5 py-1 rounded-md bg-[#0B0F17] border border-white/10 text-xs text-white focus:outline-none focus:border-[#E11D48]"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1 rounded-md bg-[#E11D48] text-white text-xs font-medium"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingFlowUrl(false)}
                  className="px-2 py-1 text-xs text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setEditingFlowUrl(true)}
                className="text-xs text-slate-400 hover:text-white underline underline-offset-4"
              >
                {activeProject.flowProjectUrl
                  ? 'Edit Flow URL'
                  : 'Link Flow URL'}
              </button>
            )}
          </div>
        </div>
      )}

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

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Topic Launcher + Scenario Script Review */}
        <div className="lg:col-span-7 space-y-6">
          {/* Generated Scenario / Video Script Panel */}
          {draftScenario && (
            <section className="rounded-xl bg-[#121824] border border-white/[0.1] overflow-hidden">
              {/* Scenario Top Banner */}
              <div className="px-5 py-4 border-b border-white/[0.08] bg-[#182030]/60 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <span
                      className={`font-mono uppercase tracking-wider font-semibold ${
                        isDraftDirty ? 'text-[#F59E0B]' : 'text-emerald-400'
                      }`}
                    >
                      {isDraftDirty
                        ? 'Draft Scenario — Confirmation Required'
                        : 'Confirmed Scenario'}
                    </span>
                    <span className="text-slate-500">·</span>
                    <span className="font-mono text-slate-400">
                      {draftScenario.aspectRatio} · {draftScenario.scenes.length}{' '}
                      scenes · {draftScenario.characters.length} characters
                    </span>
                  </div>
                  <input
                    type="text"
                    value={draftScenario.title}
                    onChange={(e) => {
                      setDraftScenario({
                        ...draftScenario,
                        title: e.target.value,
                      });
                      setIsDraftDirty(true);
                    }}
                    className="w-full bg-transparent font-display text-lg font-semibold text-white focus:outline-none border-b border-transparent focus:border-[#E11D48]"
                  />
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {previousDraft && isDraftDirty && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftScenario(previousDraft);
                        setPreviousDraft(null);
                        setDraftOriginNote(null);
                      }}
                      className="px-3 py-2 rounded-lg bg-[#0B0F17] hover:bg-white/5 border border-white/10 text-xs text-slate-300"
                    >
                      Revert
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleConfirmClick}
                    disabled={isConfirming || draftScenario.scenes.length === 0}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-white text-xs font-medium transition-colors whitespace-nowrap"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {isConfirming
                      ? 'Confirming...'
                      : isDraftDirty || !activeProject?.scenarioConfirmed
                        ? 'Confirm Scenario & Go to Characters'
                        : 'Re-confirm & Go to Characters'}
                  </button>
                </div>
              </div>

              {draftOriginNote && (
                <div className="px-5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 text-xs text-amber-200">
                  {draftOriginNote}
                </div>
              )}

              {/* Premise Summary */}
              <div className="px-5 py-3.5 border-b border-white/[0.06] space-y-1.5">
                <label className="block text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Premise / Storyline
                </label>
                <textarea
                  rows={2}
                  value={draftScenario.topic}
                  onChange={(e) => {
                    setDraftScenario({
                      ...draftScenario,
                      topic: e.target.value,
                    });
                    setIsDraftDirty(true);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/[0.08] text-xs text-slate-200 resize-none focus:outline-none focus:border-[#E11D48]"
                />
              </div>

              {/* Characters in Scenario */}
              <div className="px-5 py-4 border-b border-white/[0.08] space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider font-mono">
                    Characters in Scenario ({draftScenario.characters.length})
                  </h3>
                  <span className="text-[11px] text-slate-400">
                    Edit inline or ask Assistant to add/modify/remove
                  </span>
                </div>

                {draftScenario.characters.length === 0 ? (
                  <p className="text-xs text-slate-400">
                    No named characters yet. Ask the Assistant on the right to
                    add characters if needed.
                  </p>
                ) : (
                  <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0F17]">
                    {draftScenario.characters.map((ch, cIdx) => (
                      <div key={`${ch.name}_${cIdx}`} className="p-3.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-semibold text-white">
                            <User className="w-3.5 h-3.5 text-[#F59E0B]" />
                            <span>{ch.name}</span>
                            <span className="text-slate-400 font-normal">
                              · {ch.role || 'Subject'}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-slate-400">
                            Voice: {ch.voiceName} ({ch.voiceStyle})
                          </span>
                        </div>
                        <textarea
                          rows={2}
                          value={ch.visualPrompt}
                          onChange={(e) => {
                            const nextChars = [...draftScenario.characters];
                            nextChars[cIdx] = {
                              ...ch,
                              visualPrompt: e.target.value,
                            };
                            setDraftScenario({
                              ...draftScenario,
                              characters: nextChars,
                            });
                            setIsDraftDirty(true);
                          }}
                          className="w-full px-2.5 py-1.5 rounded bg-[#121824] border border-white/[0.06] text-xs text-slate-300 resize-none focus:outline-none focus:border-[#E11D48]"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Scenes & Voiceover Script */}
              <div className="p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-white uppercase tracking-wider font-mono">
                    Scene Descriptions & Voiceover Script (
                    {draftScenario.scenes.length})
                  </h3>
                </div>

                <div className="space-y-4">
                  {draftScenario.scenes.map((sc, sIdx) => {
                    const isRegeneratingThis = regenSceneIdx === sIdx;
                    return (
                      <div
                        key={sIdx}
                        className="p-4 rounded-lg bg-[#0B0F17] border border-white/[0.08] space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            <span className="text-xs font-mono text-[#F59E0B] font-semibold">
                              Scene {String(sIdx + 1).padStart(2, '0')}
                            </span>
                            <input
                              type="text"
                              value={sc.title}
                              onChange={(e) => {
                                const nextScenes = [...draftScenario.scenes];
                                nextScenes[sIdx] = {
                                  ...sc,
                                  title: e.target.value,
                                };
                                setDraftScenario({
                                  ...draftScenario,
                                  scenes: nextScenes,
                                });
                                setIsDraftDirty(true);
                              }}
                              className="flex-1 min-w-0 bg-transparent text-sm font-semibold text-white focus:outline-none border-b border-transparent focus:border-[#E11D48]"
                            />
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[11px] font-mono text-slate-400">
                              {sc.durationSec}s
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setOpenRegenNoteIdx(
                                  openRegenNoteIdx === sIdx ? null : sIdx
                                )
                              }
                              disabled={isRegeneratingThis}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs text-[#F59E0B] whitespace-nowrap"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${isRegeneratingThis ? 'animate-spin' : ''}`}
                              />
                              {isRegeneratingThis
                                ? 'Regenerating...'
                                : 'Regenerate Scene'}
                            </button>
                            {draftScenario.scenes.length > 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextScenes = draftScenario.scenes.filter(
                                    (_, i) => i !== sIdx
                                  );
                                  setDraftScenario({
                                    ...draftScenario,
                                    scenes: nextScenes,
                                  });
                                  setIsDraftDirty(true);
                                }}
                                aria-label={`Delete scene ${sIdx + 1}`}
                                className="p-1 text-slate-500 hover:text-red-400"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        {openRegenNoteIdx === sIdx && (
                          <div className="p-2.5 rounded-md bg-[#121824] border border-[#F59E0B]/30 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={regenInstructionMap[sIdx] || ''}
                              onChange={(e) =>
                                setRegenInstructionMap((prev) => ({
                                  ...prev,
                                  [sIdx]: e.target.value,
                                }))
                              }
                              placeholder="Optional change note (e.g. make voiceover shorter, change setting)..."
                              className="flex-1 min-w-[200px] px-2.5 py-1.5 rounded bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#F59E0B]"
                            />
                            <button
                              type="button"
                              onClick={() => handleRegenerateSingleScene(sIdx)}
                              disabled={isRegeneratingThis}
                              className="px-3 py-1.5 rounded bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium whitespace-nowrap"
                            >
                              {isRegeneratingThis
                                ? 'Regenerating...'
                                : 'Regenerate Now'}
                            </button>
                          </div>
                        )}

                        {sc.characterNames?.length > 0 && (
                          <div className="text-[11px] text-slate-400">
                            Characters:{' '}
                            <span className="text-slate-200 font-medium">
                              {sc.characterNames.join(', ')}
                            </span>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">
                              Scene Description (Visual & Motion)
                            </label>
                            <textarea
                              rows={3}
                              value={sc.imagePrompt}
                              onChange={(e) => {
                                const nextScenes = [...draftScenario.scenes];
                                nextScenes[sIdx] = {
                                  ...sc,
                                  imagePrompt: e.target.value,
                                };
                                setDraftScenario({
                                  ...draftScenario,
                                  scenes: nextScenes,
                                });
                                setIsDraftDirty(true);
                              }}
                              className="w-full px-2.5 py-1.5 rounded bg-[#121824] border border-white/[0.08] text-xs text-slate-200 resize-none focus:outline-none focus:border-[#E11D48]"
                            />
                            <div className="mt-1.5 flex items-center gap-2">
                              <select
                                value={sc.motionStyle}
                                onChange={(e) => {
                                  const nextScenes = [...draftScenario.scenes];
                                  nextScenes[sIdx] = {
                                    ...sc,
                                    motionStyle: e.target.value as MotionStyle,
                                  };
                                  setDraftScenario({
                                    ...draftScenario,
                                    scenes: nextScenes,
                                  });
                                  setIsDraftDirty(true);
                                }}
                                className="px-2 py-1 rounded bg-[#121824] border border-white/[0.08] text-[11px] text-slate-300"
                              >
                                {MOTION_STYLES.map((m) => (
                                  <option key={m.value} value={m.value}>
                                    {m.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          <div>
                            <label className="block text-[11px] text-slate-400 mb-1">
                              Voiceover Script
                            </label>
                            <textarea
                              rows={4}
                              value={sc.narrationText}
                              onChange={(e) => {
                                const nextScenes = [...draftScenario.scenes];
                                nextScenes[sIdx] = {
                                  ...sc,
                                  narrationText: e.target.value,
                                };
                                setDraftScenario({
                                  ...draftScenario,
                                  scenes: nextScenes,
                                });
                                setIsDraftDirty(true);
                              }}
                              className="w-full px-2.5 py-1.5 rounded bg-[#121824] border border-white/[0.08] text-xs text-slate-200 leading-relaxed resize-none focus:outline-none focus:border-[#E11D48]"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Bottom Confirmation CTA */}
                <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.08]">
                  <span className="text-xs text-slate-400">
                    Confirm this scenario to lock the characters & scenes and
                    advance to character creation.
                  </span>
                  <button
                    type="button"
                    onClick={handleConfirmClick}
                    disabled={isConfirming || draftScenario.scenes.length === 0}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-white text-xs font-medium transition-colors whitespace-nowrap"
                  >
                    <Check className="w-4 h-4" />
                    {isConfirming
                      ? 'Saving Scenario...'
                      : 'Confirm Scenario & Create Characters'}
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* Topic / Premise Launcher */}
          <section className="p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  {draftScenario
                    ? 'Start a Different Premise'
                    : 'Write a Video Premise'}
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Generates a draft scenario with characters, scene descriptions,
                  and voiceovers for your review before saving.
                </p>
              </div>
              <span className="text-xs text-slate-400 font-mono shrink-0">
                {PROVIDER_LABELS[config.providerType]}
              </span>
            </div>

            <textarea
              rows={3}
              value={customTopic}
              onChange={(e) => setCustomTopic(e.target.value)}
              placeholder="e.g. How quantum computers break modern encryption — a 60-second visual explainer with a recurring host..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0B0F17] border border-white/10 text-sm text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48] resize-none"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-lg border border-white/[0.08]">
                  {(['16:9', '9:16'] as const).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setCustomRatio(ratio)}
                      className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                        customRatio === ratio
                          ? 'bg-[#182030] text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>

                <select
                  value={sceneCount}
                  onChange={(e) => setSceneCount(Number(e.target.value))}
                  aria-label="Number of scenes"
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B0F17] border border-white/[0.08] text-xs text-slate-200 font-mono"
                >
                  {[3, 4, 5, 6].map((n) => (
                    <option key={n} value={n}>
                      {n} scenes
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={() => handleGenerateScenario(customTopic)}
                disabled={!customTopic.trim() || isBuildingPlan}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-white text-xs font-medium transition-colors whitespace-nowrap"
              >
                <Wand2 className="w-3.5 h-3.5" />
                {isBuildingPlan ? 'Generating Script...' : 'Generate Scenario'}
              </button>
            </div>
          </section>

          {/* Trending Topics Discovery */}
          <section className="p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-white">
                Discover Trending Topics
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Search any niche, then click Use Topic to generate its scenario
                and voiceover script.
              </p>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={niche}
                onChange={(e) => setNiche(e.target.value)}
                placeholder="Niche (e.g. Space, Tech, Finance, History)"
                className="flex-1 min-w-0 px-3.5 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#F59E0B]"
              />
              <button
                type="button"
                onClick={handleFindTrends}
                disabled={isLoadingTrends}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-[#F59E0B] transition-colors whitespace-nowrap shrink-0"
              >
                <Flame className="w-3.5 h-3.5" />
                {isLoadingTrends ? 'Searching...' : 'Find Trends'}
              </button>
            </div>

            {latestTrends.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                {latestTrends.map((trend, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-lg bg-[#0B0F17] border border-white/[0.08] flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-xs font-semibold text-white leading-snug">
                          {trend.title}
                        </h3>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          {trend.suggestedFormat}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {trend.angle}
                      </p>
                      <div className="text-xs text-[#F59E0B]">
                        Hook: “{trend.hook}”
                      </div>
                    </div>

                    <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between gap-2">
                      {trend.sources[0] ? (
                        <a
                          href={trend.sources[0].uri}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white truncate"
                        >
                          <ExternalLink className="w-3 h-3 shrink-0" />
                          {trend.sources[0].title || 'Source'}
                        </a>
                      ) : (
                        <span className="text-[11px] text-slate-500 truncate">
                          {trend.audienceReason}
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          handleGenerateScenario(
                            `${trend.title} — ${trend.angle}. Hook: ${trend.hook}`,
                            trend.suggestedFormat
                          )
                        }
                        disabled={isBuildingPlan}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#FDA4AF] hover:text-white whitespace-nowrap shrink-0"
                      >
                        Use Topic
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right 5 Cols: AI Director Assistant (Modify, Add, Delete Scenario Elements) */}
        <section className="lg:col-span-5 rounded-xl bg-[#121824] border border-white/[0.08] flex flex-col h-[620px] lg:sticky lg:top-6">
          <div className="px-4 py-3.5 border-b border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <Bot className="w-4 h-4 text-[#F59E0B] shrink-0" />
              <h2 className="text-sm font-semibold text-white truncate">
                AI Director Assistant
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenProviders}
              className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3 h-3" />
              {PROVIDER_LABELS[config.providerType]}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`space-y-2 ${msg.role === 'user' ? 'pl-8' : ''}`}
              >
                <div
                  className={`rounded-lg p-3 text-xs leading-relaxed border ${
                    msg.role === 'user'
                      ? 'bg-[#182030] border-white/10 text-slate-100'
                      : 'bg-[#0B0F17] border-white/[0.07] text-slate-300'
                  }`}
                >
                  {msg.providerLabel && msg.role === 'assistant' && (
                    <div className="text-[11px] text-slate-500 mb-1">
                      {msg.providerLabel}
                    </div>
                  )}
                  <div className="whitespace-pre-wrap">{msg.content}</div>
                </div>

                {msg.proposedPlan && (
                  <div className="p-3 rounded-lg bg-[#182030] border border-[#F59E0B]/40 space-y-2">
                    <div className="text-xs font-semibold text-white">
                      Updated Scenario: {msg.proposedPlan.title}
                    </div>
                    <div className="text-xs text-slate-400 font-mono">
                      {msg.proposedPlan.characters.length} chars ·{' '}
                      {msg.proposedPlan.scenes.length} scenes ·{' '}
                      {msg.proposedPlan.aspectRatio}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviousDraft(draftScenario);
                        setDraftScenario(msg.proposedPlan!);
                        setIsDraftDirty(true);
                        setDraftOriginNote(
                          'Loaded Assistant scenario draft. Review below and click Confirm Scenario.'
                        );
                      }}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#0B0F17] hover:bg-[#121824] border border-white/10 text-white text-xs font-medium transition-colors"
                    >
                      <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" />
                      Load into Scenario Review
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>

          <form
            onSubmit={handleSendChat}
            className="p-3 border-t border-white/[0.08] bg-[#0B0F17] flex items-center gap-2 shrink-0"
          >
            <input
              type="text"
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder="Ask Assistant to add, edit, or delete characters or scenes..."
              className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#121824] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
            />
            <button
              type="submit"
              disabled={!chatInput.trim() || isSendingChat}
              aria-label="Send message"
              className="p-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-white transition-colors shrink-0"
            >
              <Send className="w-4 h-4" />
            </button>
          </form>
        </section>
      </div>
    </div>
  );
};
