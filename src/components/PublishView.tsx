import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Film,
  SlidersHorizontal,
  Sparkles,
  UploadCloud,
  Youtube,
} from 'lucide-react';
import {
  AssistantConfig,
  ConnectedAccountToken,
  PrivacyStatus,
  StudioProject,
  StudioScene,
  YouTubeChannelProfile,
} from '../types/studio';
import { getTokenForChannel } from '../lib/firebase';
import { updateProjectPublishDetails } from '../lib/firestoreStore';
import { renderAnimatedClipsToVideo } from '../lib/videoAnimator';
import {
  generateYouTubeSeoViaLocalhost,
  isLocalhostEndpoint,
  safeParseApiResponse,
} from '../lib/assistantClient';
import { uploadVideoToYouTubeClient } from '../lib/youtubeClient';

interface Props {
  userId: string;
  project: StudioProject | null;
  scenes: StudioScene[];
  channels: YouTubeChannelProfile[];
  connectedAccounts: ConnectedAccountToken[];
  activeChannelId: string;
  onSelectChannel: (channelId: string) => void;
  onOpenChannelManager: () => void;
  assistantConfig: AssistantConfig;
  masterVideoUrl: string;
  onMasterVideoRendered: (url: string) => void;
  onOpenProviders?: () => void;
  onGoToProduce?: () => void;
  onGoToAnalytics?: () => void;
}

export const PublishView: React.FC<Props> = ({
  userId,
  project,
  scenes,
  channels,
  activeChannelId,
  onSelectChannel,
  onOpenChannelManager,
  assistantConfig,
  masterVideoUrl,
  onMasterVideoRendered,
  onOpenProviders,
  onGoToProduce,
  onGoToAnalytics,
}) => {
  const [keywordsInput, setKeywordsInput] = useState(
    project?.youtubeKeywords?.join(', ') || ''
  );
  const [isGeneratingSeo, setIsGeneratingSeo] = useState(false);
  const [isRendering, setIsRendering] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [uploadResult, setUploadResult] = useState<{
    videoId: string;
    actualPrivacyStatus: string;
    watchUrl: string;
    studioUrl: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!project) {
    return (
      <div className="p-10 text-center text-sm text-slate-400">
        Select or create a project in Step 1 (Brief) before publishing.
      </div>
    );
  }

  const selectedChannel =
    channels.find((c) => c.channelId === (project.targetChannelId || activeChannelId)) ||
    channels[0] ||
    null;

  const accountToken = selectedChannel
    ? getTokenForChannel(selectedChannel.channelId, selectedChannel.accountEmail)
    : null;

  const handleGenerateMetadata = async () => {
    setError(null);
    setIsGeneratingSeo(true);
    try {
      const payload = {
        projectTitle: project.title,
        topic: project.topic,
        scenes: scenes.map((s) => ({
          title: s.title,
          narrationText: s.narrationText,
          durationSec: s.durationSec,
        })),
      };

      let data: {
        youtubeTitle?: string;
        youtubeDescription?: string;
        youtubeKeywords?: string[];
      };

      if (
        assistantConfig.providerType !== 'gemini' &&
        assistantConfig.providerType !== 'openrouter' &&
        assistantConfig.endpointUrl.trim() &&
        isLocalhostEndpoint(assistantConfig.endpointUrl)
      ) {
        data = await generateYouTubeSeoViaLocalhost(assistantConfig, payload);
      } else {
        const res = await fetch('/api/youtube/metadata', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            providerType: assistantConfig.providerType,
            endpointUrl: assistantConfig.endpointUrl,
            modelName: assistantConfig.modelName,
            apiKey: assistantConfig.apiKey,
            apiKeys: assistantConfig.apiKeys,
          }),
        });
        data = await safeParseApiResponse<{
          youtubeTitle?: string;
          youtubeDescription?: string;
          youtubeKeywords?: string[];
        }>(res, 'Metadata generation failed');
      }

      const kws = data.youtubeKeywords || [];
      setKeywordsInput(kws.join(', '));
      await updateProjectPublishDetails(userId, project.id, {
        youtubeTitle: data.youtubeTitle || project.title,
        youtubeDescription: data.youtubeDescription || '',
        youtubeKeywords: kws,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SEO generation failed.');
    } finally {
      setIsGeneratingSeo(false);
    }
  };

  const handleRenderBeforePublish = async () => {
    const readyScenes = scenes.filter((s) => Boolean(s.imageUrl));
    if (readyScenes.length === 0) {
      setError('Generate at least one scene keyframe first.');
      return;
    }
    setError(null);
    setIsRendering(true);
    try {
      const rendered = await renderAnimatedClipsToVideo(
        readyScenes.map((s) => ({
          imageUrl: s.imageUrl,
          voiceUrl: s.voiceUrl || undefined,
          motionStyle: s.motionStyle || 'slow_dolly_in',
          durationSec: s.durationSec || 6,
          narrationText: s.narrationText,
        })),
        project.aspectRatio,
        'master'
      );
      onMasterVideoRendered(rendered.serverUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Video render failed.');
    } finally {
      setIsRendering(false);
    }
  };

  const handleUploadToYouTube = async () => {
    if (!selectedChannel || !accountToken) {
      setError('Connect or reconnect the target Google Account first.');
      return;
    }
    if (!masterVideoUrl) {
      setError('Render the Master Video before uploading to YouTube.');
      return;
    }
    setShowConfirmModal(false);
    setError(null);
    setIsUploading(true);
    try {
      const keywords = keywordsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 25);

      const data = await uploadVideoToYouTubeClient({
        accessToken: accountToken,
        videoUrl: masterVideoUrl,
        title: project.youtubeTitle || project.title,
        description: project.youtubeDescription,
        keywords,
        privacyStatus: project.privacyStatus || 'private',
      });

      setUploadResult({
        videoId: data.videoId,
        actualPrivacyStatus: data.actualPrivacyStatus,
        watchUrl: data.watchUrl,
        studioUrl: data.studioUrl,
      });

      await updateProjectPublishDetails(userId, project.id, {
        status: 'published',
        uploadedVideoId: data.videoId,
        targetChannelId: selectedChannel.channelId,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setIsUploading(false);
    }
  };

  const isQuotaError =
    Boolean(error) &&
    (error!.includes('429') ||
      error!.toLowerCase().includes('quota') ||
      error!.toLowerCase().includes('rate limit'));

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <div className="text-xs font-mono text-[#F59E0B] uppercase tracking-wider">
            Step 4 of 4 · SEO & YouTube Upload
          </div>
          <h1 className="font-display text-2xl font-semibold text-white mt-1">
            SEO Metadata & YouTube Publish
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Draft title, description, and keywords with AI, verify your Master
            Cut, and push directly to any connected YouTube channel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {onGoToProduce && (
            <button
              type="button"
              onClick={onGoToProduce}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-300 hover:text-white whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Scenes
            </button>
          )}
          <button
            onClick={handleGenerateMetadata}
            disabled={isGeneratingSeo}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-[#F59E0B] whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isGeneratingSeo
              ? 'Drafting SEO...'
              : 'Generate Title, Description & Keywords'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-red-200">{error}</span>
          {isQuotaError && onOpenProviders && (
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

      {uploadResult && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <CheckCircle2 className="w-4 h-4" />
            Uploaded to YouTube ({uploadResult.actualPrivacyStatus})
          </div>
          <p className="text-xs text-slate-300">
            Video ID:{' '}
            <span className="font-mono text-white">{uploadResult.videoId}</span>
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <a
              href={uploadResult.watchUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-300 hover:underline"
            >
              Watch on YouTube <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={uploadResult.studioUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-200 hover:underline"
            >
              Open in YouTube Studio <ExternalLink className="w-3 h-3" />
            </a>
            {onGoToAnalytics && (
              <button
                type="button"
                onClick={onGoToAnalytics}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#F59E0B] hover:underline"
              >
                View Channel Analytics <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Metadata Editor */}
        <div className="lg:col-span-7 p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              YouTube Video Title
            </label>
            <input
              type="text"
              maxLength={100}
              value={project.youtubeTitle}
              onChange={(e) =>
                updateProjectPublishDetails(userId, project.id, {
                  youtubeTitle: e.target.value,
                })
              }
              placeholder="Compelling video title..."
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-sm text-white focus:outline-none focus:border-[#E11D48]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Description & Chapters
            </label>
            <textarea
              rows={7}
              value={project.youtubeDescription}
              onChange={(e) =>
                updateProjectPublishDetails(userId, project.id, {
                  youtubeDescription: e.target.value,
                })
              }
              placeholder="Video description, timestamps, and viewer call to action..."
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-[#E11D48]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Keywords / Tags (comma-separated)
            </label>
            <input
              type="text"
              value={keywordsInput}
              onChange={(e) => setKeywordsInput(e.target.value)}
              onBlur={() =>
                updateProjectPublishDetails(userId, project.id, {
                  youtubeKeywords: keywordsInput
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .slice(0, 25),
                })
              }
              placeholder="ai video, documentary, space stations, future tech"
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-slate-200 focus:outline-none focus:border-[#E11D48]"
            />
          </div>
        </div>

        {/* Right: Master Video & Target Channel */}
        <div className="lg:col-span-5 space-y-5">
          <div className="p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">
                Master Export File
              </span>
              <button
                onClick={handleRenderBeforePublish}
                disabled={isRendering}
                className="inline-flex items-center gap-1.5 text-xs text-[#F59E0B] hover:underline"
              >
                <Film className="w-3.5 h-3.5" />
                {isRendering
                  ? 'Rendering...'
                  : masterVideoUrl
                    ? 'Re-render Cut'
                    : 'Render Master Cut'}
              </button>
            </div>

            <div className="aspect-video rounded-lg bg-[#0B0F17] border border-white/10 overflow-hidden flex items-center justify-center">
              {masterVideoUrl ? (
                <video
                  controls
                  src={masterVideoUrl}
                  className="w-full h-full object-contain"
                />
              ) : (
                <span className="text-xs text-slate-500">
                  Render Master Cut to preview & upload
                </span>
              )}
            </div>
          </div>

          <div className="p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-white">
                Target YouTube Channel
              </span>
              <button
                onClick={onOpenChannelManager}
                className="text-xs text-slate-400 hover:text-white underline"
              >
                Manage Accounts
              </button>
            </div>

            {channels.length === 0 ? (
              <button
                onClick={onOpenChannelManager}
                className="w-full py-2.5 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-white inline-flex items-center justify-center gap-2"
              >
                <Youtube className="w-4 h-4 text-[#E11D48]" />
                Connect Google Account & Channel
              </button>
            ) : (
              <select
                value={selectedChannel?.channelId || ''}
                onChange={(e) => {
                  onSelectChannel(e.target.value);
                  updateProjectPublishDetails(userId, project.id, {
                    targetChannelId: e.target.value,
                  });
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white"
              >
                {channels.map((ch) => (
                  <option key={ch.channelId} value={ch.channelId}>
                    {ch.title} ({ch.accountEmail})
                  </option>
                ))}
              </select>
            )}

            {selectedChannel && !accountToken && (
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-2">
                <span className="text-[11px] text-amber-200">
                  Reconnect {selectedChannel.accountEmail} to upload.
                </span>
                <button
                  onClick={onOpenChannelManager}
                  className="px-2.5 py-1 rounded bg-amber-500/20 text-amber-200 text-[11px] font-medium shrink-0"
                >
                  Reconnect
                </button>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Visibility
              </label>
              <div className="grid grid-cols-3 gap-1 bg-[#0B0F17] p-1 rounded-lg border border-white/[0.08]">
                {(['private', 'unlisted', 'public'] as PrivacyStatus[]).map(
                  (vis) => (
                    <button
                      key={vis}
                      onClick={() =>
                        updateProjectPublishDetails(userId, project.id, {
                          privacyStatus: vis,
                        })
                      }
                      className={`py-1.5 rounded-md text-xs font-medium capitalize transition-colors ${
                        project.privacyStatus === vis
                          ? 'bg-[#182030] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {vis}
                    </button>
                  )
                )}
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5 leading-relaxed">
                Note: Unverified Google Cloud OAuth projects may have API
                uploads restricted to Private by YouTube until audited.
              </p>
            </div>

            <button
              onClick={() => setShowConfirmModal(true)}
              disabled={
                !selectedChannel ||
                !accountToken ||
                !masterVideoUrl ||
                isUploading
              }
              className="w-full py-2.5 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors"
            >
              <UploadCloud className="w-4 h-4" />
              {isUploading ? 'Uploading to YouTube...' : 'Push to YouTube'}
            </button>
          </div>
        </div>
      </div>

      {/* Explicit Upload Confirmation Dialog */}
      {showConfirmModal && selectedChannel && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-[#121824] border border-white/10 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-white font-display text-lg font-semibold">
              <AlertTriangle className="w-5 h-5 text-[#F59E0B]" />
              Confirm YouTube Upload
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Upload “{project.youtubeTitle || project.title}” as{' '}
              <span className="font-semibold text-white capitalize">
                {project.privacyStatus}
              </span>{' '}
              to channel{' '}
              <span className="font-semibold text-white">
                {selectedChannel.title}
              </span>{' '}
              ({selectedChannel.accountEmail})?
            </p>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                onClick={() => setShowConfirmModal(false)}
                className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                onClick={handleUploadToYouTube}
                className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
              >
                Confirm & Upload
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
