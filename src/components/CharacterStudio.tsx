import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Mic,
  RefreshCw,
  Trash2,
  Upload,
  User,
  Volume2,
} from 'lucide-react';
import {
  AssistantConfig,
  StudioCharacter,
  StudioProject,
  StudioScene,
} from '../types/studio';
import { removeCharacter, updateCharacter } from '../lib/firestoreStore';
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
  onGoToBrief?: () => void;
  onGoToProduce?: () => void;
}

const VOICES: StudioCharacter['voiceName'][] = [
  'Kore',
  'Puck',
  'Charon',
  'Fenrir',
  'Zephyr',
];

export const CharacterStudio: React.FC<Props> = ({
  userId,
  activeProject,
  scenes,
  characters,
  assistantConfig,
  onGoToBrief,
  onGoToProduce,
}) => {
  const [busyMap, setBusyMap] = useState<Record<string, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [copiedFlowCharId, setCopiedFlowCharId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scenarioCharacters = useMemo(() => {
    if (!activeProject) return [];
    const allowedIds = new Set<string>(activeProject.characterIds || []);
    for (const sc of scenes) {
      for (const cid of sc.characterIds || []) {
        allowedIds.add(cid);
      }
    }
    return characters.filter((c) => allowedIds.has(c.id));
  }, [activeProject, scenes, characters]);

  const setBusy = (id: string, task: string | null) => {
    setBusyMap((prev) => {
      const next = { ...prev };
      if (task) next[id] = task;
      else delete next[id];
      return next;
    });
  };

  const handleGenerateReference = async (
    char: StudioCharacter,
    variant: 'portrait' | 'body'
  ) => {
    setError(null);
    setBusy(char.id, variant);
    try {
      let assetUrl = '';
      if (
        !assistantConfig.mediaEndpointUrl.trim() &&
        assistantConfig.providerType !== 'gemini' &&
        assistantConfig.providerType !== 'openrouter' &&
        assistantConfig.endpointUrl.trim() &&
        isLocalhostEndpoint(assistantConfig.endpointUrl)
      ) {
        assetUrl = await generateSvgViaLocalhostAndUpload(assistantConfig, {
          kind: 'character',
          title: `${char.name} (${variant === 'body' ? 'Full Body' : 'Portrait'})`,
          prompt:
            variant === 'body'
              ? `Full-body standing character sheet, head-to-toe outfit and pose: ${char.visualPrompt}`
              : `Close-up headshot portrait: ${char.visualPrompt}`,
          aspectRatio: variant === 'body' ? '9:16' : '1:1',
        });
      } else {
        const res = await fetch('/api/media/character-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: char.name,
            visualPrompt: char.visualPrompt,
            variant,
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
          `${variant === 'body' ? 'Full-body' : 'Portrait'} generation failed`
        );
        if (!data.url) {
          throw new Error('Server did not return reference image URL.');
        }
        assetUrl = data.url;
      }

      await updateCharacter(userId, char.id, {
        ...(variant === 'body'
          ? { bodyImageUrl: assetUrl }
          : { referenceImageUrl: assetUrl }),
        status: 'pending_review',
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : `Could not generate ${variant === 'body' ? 'full-body reference' : 'portrait'}.`
      );
    } finally {
      setBusy(char.id, null);
    }
  };

  const handleUploadReference = async (
    char: StudioCharacter,
    variant: 'portrait' | 'body',
    file: File | undefined
  ) => {
    if (!file) return;
    setError(null);
    setBusy(char.id, variant);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      const res = await fetch('/api/media/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataUrl,
          prefix: variant === 'body' ? 'charbody' : 'charref',
        }),
      });
      const data = await safeParseApiResponse<{ url?: string }>(
        res,
        'Upload failed'
      );
      if (!data.url) throw new Error('Upload failed.');
      await updateCharacter(userId, char.id, {
        ...(variant === 'body'
          ? { bodyImageUrl: data.url }
          : { referenceImageUrl: data.url }),
        status: 'pending_review',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setBusy(char.id, null);
    }
  };

  const handleGenerateVoiceSample = async (char: StudioCharacter) => {
    setError(null);
    setBusy(char.id, 'voice');
    try {
      const res = await fetch('/api/media/voice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `Hello, I am ${char.name}. This is my voice test for our upcoming production.`,
          voiceName: char.voiceName,
          voiceStyle: char.voiceStyle,
          prefix: 'charvoice',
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
      await updateCharacter(userId, char.id, {
        sampleAudioUrl: data.url,
        status: 'pending_review',
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not synthesize voice.'
      );
    } finally {
      setBusy(char.id, null);
    }
  };

  const handleCopyFlowCharacter = (char: StudioCharacter) => {
    const text = [
      `Name: ${char.name}`,
      `Role: ${char.role || 'Subject'}`,
      `Portrait Prompt: Close-up front-facing studio portrait of ${char.name}, ${char.visualPrompt}`,
      `Body Prompt: Full-body standing reference sheet of ${char.name}, ${char.visualPrompt}`,
      `Voice Profile: ${char.voiceName} (${char.voiceStyle})`,
    ].join('\n');
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedFlowCharId(char.id);
    setTimeout(() => setCopiedFlowCharId(null), 2000);
  };

  const handleConfirm = async (char: StudioCharacter) => {
    await updateCharacter(userId, char.id, { status: 'confirmed' });
  };

  const handleDelete = async (char: StudioCharacter) => {
    for (const url of [
      char.referenceImageUrl,
      char.bodyImageUrl || '',
      char.sampleAudioUrl,
    ]) {
      if (url.startsWith('/api/media/')) {
        await fetch('/api/media/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        }).catch(() => undefined);
      }
    }
    await removeCharacter(userId, char.id);
    setConfirmDeleteId(null);
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <div className="text-xs font-mono text-[#F59E0B] uppercase tracking-wider">
            Step 2 of 4 · Characters (Portrait, Body & Voice)
          </div>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            {activeProject
              ? `Characters for “${activeProject.title}”`
              : 'Scenario Characters & Voices'}
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Generate or upload Portrait and Full-Body reference sheets for each
            character in your confirmed scenario, or copy them into Google
            Flow’s Characters → New Character tab.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs text-slate-400 font-mono tabular-nums mr-1">
            {scenarioCharacters.filter((c) => c.status === 'confirmed').length}{' '}
            of {scenarioCharacters.length} confirmed
          </div>
          {activeProject && (
            <a
              href={activeProject.flowProjectUrl || 'https://flow.google'}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-[#F59E0B] whitespace-nowrap"
            >
              Open Google Flow
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          {onGoToBrief && (
            <button
              type="button"
              onClick={onGoToBrief}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Scenario
            </button>
          )}
          {onGoToProduce && (
            <button
              type="button"
              onClick={onGoToProduce}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium transition-colors whitespace-nowrap"
            >
              Next: Produce Scenes
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
          {error}
        </div>
      )}

      {!activeProject ? (
        <div className="py-16 text-center rounded-xl border border-dashed border-white/10 space-y-3">
          <User className="w-8 h-8 text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-slate-200">
            No confirmed scenario selected yet
          </p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Generate and confirm a video scenario in Step 1 (Brief) first—its
            characters will automatically appear here.
          </p>
          {onGoToBrief && (
            <button
              type="button"
              onClick={onGoToBrief}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
            >
              Go to Step 1: Brief & Scenario
            </button>
          )}
        </div>
      ) : scenarioCharacters.length === 0 ? (
        <div className="py-16 text-center rounded-xl border border-dashed border-white/10 space-y-3">
          <User className="w-8 h-8 text-slate-500 mx-auto" />
          <p className="text-sm font-medium text-slate-200">
            This scenario has no characters defined
          </p>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            You can proceed directly to Scene Production for a narration-only
            video, or go back to Step 1 and ask the AI Assistant to add
            characters to the scenario.
          </p>
          <div className="flex items-center justify-center gap-3 pt-1">
            {onGoToBrief && (
              <button
                type="button"
                onClick={onGoToBrief}
                className="px-4 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-white"
              >
                Edit Scenario in Brief
              </button>
            )}
            {onGoToProduce && (
              <button
                type="button"
                onClick={onGoToProduce}
                className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-xs font-medium text-white"
              >
                Continue to Produce Scenes
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {scenarioCharacters.map((char) => {
            const busy = busyMap[char.id];
            const isConfirmed = char.status === 'confirmed';

            return (
              <div
                key={char.id}
                className="p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-4"
              >
                {/* Header & Prompt Info */}
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold text-white truncate">
                      {char.name}
                    </h3>
                    <div className="text-xs text-slate-400 truncate mt-0.5">
                      {char.role || 'Subject'} · Voice: {char.voiceName} ·{' '}
                      <span
                        className={
                          isConfirmed
                            ? 'text-emerald-400 font-medium'
                            : 'text-amber-400 font-medium'
                        }
                      >
                        {isConfirmed ? 'Confirmed Ref' : 'Pending Review'}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleCopyFlowCharacter(char)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-[11px] text-slate-300 shrink-0"
                  >
                    {copiedFlowCharId === char.id ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        Copied for Flow
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3 text-[#F59E0B]" />
                        Copy for Flow
                      </>
                    )}
                  </button>
                </div>

                {/* Portrait & Body Dual Reference Sheets */}
                <div className="grid grid-cols-2 gap-3">
                  {/* Portrait Card */}
                  <div className="p-3 rounded-lg bg-[#0B0F17] border border-white/[0.08] space-y-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono uppercase tracking-wider text-slate-300 font-semibold">
                        Portrait
                      </span>
                      <span className="text-slate-500">Face / Headshot</span>
                    </div>
                    <div className="w-full aspect-square rounded-md overflow-hidden bg-[#121824] border border-white/[0.06] flex items-center justify-center">
                      {char.referenceImageUrl ? (
                        <img
                          src={char.referenceImageUrl}
                          alt={`${char.name} portrait`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <User className="w-8 h-8 text-slate-600" />
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          handleGenerateReference(char, 'portrait')
                        }
                        disabled={Boolean(busy)}
                        className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-[11px] font-medium text-white whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${busy === 'portrait' ? 'animate-spin' : ''}`}
                        />
                        {char.referenceImageUrl ? 'Regen' : 'Generate'}
                      </button>
                      <label className="inline-flex items-center justify-center px-2.5 py-1.5 rounded-md bg-[#121824] hover:bg-white/5 border border-white/10 text-[11px] text-slate-300 cursor-pointer">
                        <Upload className="w-3 h-3" />
                        <input
                          type="file"
                          accept="image/png,image/jpeg"
                          className="hidden"
                          onChange={(e) =>
                            handleUploadReference(
                              char,
                              'portrait',
                              e.target.files?.[0]
                            )
                          }
                        />
                      </label>
                    </div>
                  </div>

                  {/* Full Body Card */}
                  <div className="p-3 rounded-lg bg-[#0B0F17] border border-white/[0.08] space-y-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono uppercase tracking-wider text-slate-300 font-semibold">
                        Body
                      </span>
                      <span className="text-slate-500">Full Outfit Sheet</span>
                    </div>
                    <div className="w-full aspect-square rounded-md overflow-hidden bg-[#121824] border border-white/[0.06] flex items-center justify-center">
                      {char.bodyImageUrl ? (
                        <img
                          src={char.bodyImageUrl}
                          alt={`${char.name} full body`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <User className="w-8 h-8 text-slate-600" />
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleGenerateReference(char, 'body')}
                        disabled={Boolean(busy)}
                        className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-md bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-[11px] font-medium text-white whitespace-nowrap"
                      >
                        <RefreshCw
                          className={`w-3 h-3 ${busy === 'body' ? 'animate-spin' : ''}`}
                        />
                        {char.bodyImageUrl ? 'Regen' : 'Generate'}
                      </button>
                      <label className="inline-flex items-center justify-center px-2.5 py-1.5 rounded-md bg-[#121824] hover:bg-white/5 border border-white/10 text-[11px] text-slate-300 cursor-pointer">
                        <Upload className="w-3 h-3" />
                        <input
                          type="file"
                          accept="image/png,image/jpeg"
                          className="hidden"
                          onChange={(e) =>
                            handleUploadReference(
                              char,
                              'body',
                              e.target.files?.[0]
                            )
                          }
                        />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Visual Description & Voice Settings */}
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    value={char.visualPrompt}
                    onChange={(e) =>
                      updateCharacter(userId, char.id, {
                        visualPrompt: e.target.value,
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#0B0F17] border border-white/[0.08] text-xs text-slate-200 resize-none focus:outline-none focus:border-[#E11D48]"
                  />

                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={char.voiceName}
                      onChange={(e) =>
                        updateCharacter(userId, char.id, {
                          voiceName: e.target
                            .value as StudioCharacter['voiceName'],
                        })
                      }
                      className="px-2 py-1.5 rounded-md bg-[#0B0F17] border border-white/[0.08] text-xs text-slate-200"
                    >
                      {VOICES.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={char.voiceStyle}
                      onChange={(e) =>
                        updateCharacter(userId, char.id, {
                          voiceStyle: e.target.value,
                        })
                      }
                      placeholder="Voice style"
                      className="px-2 py-1.5 rounded-md bg-[#0B0F17] border border-white/[0.08] text-xs text-slate-200"
                    />
                  </div>
                </div>

                {char.sampleAudioUrl && (
                  <div className="flex items-center gap-3 p-2.5 rounded-lg bg-[#0B0F17] border border-white/[0.06]">
                    <Volume2 className="w-4 h-4 text-[#F59E0B] shrink-0" />
                    <audio
                      controls
                      src={char.sampleAudioUrl}
                      className="h-8 w-full"
                    />
                  </div>
                )}

                <div className="pt-3 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => handleGenerateVoiceSample(char)}
                    disabled={Boolean(busy)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#182030] hover:bg-[#1E293B] text-xs font-medium text-[#F59E0B] border border-white/10 transition-colors whitespace-nowrap"
                  >
                    <Mic className="w-3.5 h-3.5" />
                    {busy === 'voice' ? 'Synthesizing...' : 'Test Voice'}
                  </button>

                  <div className="flex items-center gap-2">
                    {!isConfirmed && (
                      <button
                        type="button"
                        onClick={() => handleConfirm(char)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Confirm Character
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(char.id)}
                      aria-label={`Delete ${char.name}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {confirmDeleteId === char.id && (
                  <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 flex items-center justify-between gap-3">
                    <span className="text-xs text-red-200">
                      Delete {char.name} permanently?
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1 text-xs text-slate-300 hover:text-white"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(char)}
                        className="px-2.5 py-1 text-xs font-medium bg-red-600 hover:bg-red-500 text-white rounded-md"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
