import React, { useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Plus,
  RefreshCw,
  Trash2,
  UserCheck,
  X,
  Youtube,
} from 'lucide-react';
import {
  ConnectedAccountToken,
  PrivacyStatus,
  YouTubeChannelProfile,
} from '../types/studio';
import {
  connectAdditionalGoogleAccount,
  getTokenForChannel,
  registerChannelTokens,
} from '../lib/firebase';
import { fetchYouTubeChannelsClient } from '../lib/youtubeClient';
import {
  removeChannelProfile,
  upsertChannelProfile,
} from '../lib/firestoreStore';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  channels: YouTubeChannelProfile[];
  connectedAccounts: ConnectedAccountToken[];
  activeChannelId: string;
  onSelectChannel: (channelId: string) => void;
}

export const ChannelManagerModal: React.FC<Props> = ({
  isOpen,
  onClose,
  userId,
  channels,
  connectedAccounts,
  activeChannelId,
  onSelectChannel,
}) => {
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (!isOpen) return null;

  const accountMap = new Map(
    connectedAccounts.map((acc) => [acc.email.toLowerCase(), acc])
  );

  const importChannelsForAccount = async (
    email: string,
    accessToken: string
  ) => {
    const list = await fetchYouTubeChannelsClient(accessToken);
    registerChannelTokens(
      list.map((c) => c.channelId),
      accessToken
    );

    if (list.length === 0) {
      setError(
        `Signed into ${email}, but no YouTube channel was found on that Google Account.`
      );
      return;
    }

    for (const ch of list) {
      await upsertChannelProfile(userId, {
        channelId: ch.channelId,
        accountEmail: email,
        title: ch.title,
        handle: ch.handle,
        thumbnailUrl: ch.thumbnailUrl,
        subscriberCount: ch.subscriberCount,
        videoCount: ch.videoCount,
        defaultPrivacy: 'private',
      });
    }
    if (!activeChannelId && list[0]) {
      onSelectChannel(list[0].channelId);
    }
  };

  const handleSyncExistingSessions = async () => {
    if (connectedAccounts.length === 0) return;
    setError(null);
    setIsSyncing(true);
    try {
      for (const acc of connectedAccounts) {
        await importChannelsForAccount(acc.email, acc.accessToken);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to sync YouTube channels.'
      );
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAddOrReconnectAccount = async () => {
    setError(null);
    setIsConnecting(true);
    try {
      const account = await connectAdditionalGoogleAccount();
      await importChannelsForAccount(account.email, account.accessToken);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to connect Google Account.'
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const handleUpdatePrivacy = async (
    ch: YouTubeChannelProfile,
    privacy: PrivacyStatus
  ) => {
    await upsertChannelProfile(userId, {
      channelId: ch.channelId,
      accountEmail: ch.accountEmail,
      title: ch.title,
      handle: ch.handle,
      thumbnailUrl: ch.thumbnailUrl,
      subscriberCount: ch.subscriberCount,
      videoCount: ch.videoCount,
      defaultPrivacy: privacy,
    });
  };

  const handleConfirmDelete = async (docId: string) => {
    await removeChannelProfile(userId, docId);
    setConfirmDeleteId(null);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-[#121824] border border-white/10 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08]">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              Google Accounts & YouTube Channels
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Connect multiple Google Accounts and switch between any YouTube
              channel in each account.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close channel manager"
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-white/5 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto">
          {error && (
            <div className="p-3.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200 space-y-2.5">
              <div>{error}</div>
              {(error.includes('youtube.googleapis.com') ||
                error.includes('YouTube Data API v3')) && (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <a
                    href="https://console.developers.google.com/apis/api/youtube.googleapis.com/overview?project=22942068358"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white font-medium transition-colors"
                  >
                    Enable YouTube Data API v3
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <a
                    href="https://console.developers.google.com/apis/api/youtubeanalytics.googleapis.com/overview?project=22942068358"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/10 hover:bg-white/20 text-white font-medium transition-colors"
                  >
                    Enable YouTube Analytics API
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.08]">
            <div className="text-xs text-slate-400">
              Active sessions in memory:{' '}
              <span className="text-slate-200 font-mono tabular-nums">
                {connectedAccounts.length}
              </span>{' '}
              Google account{connectedAccounts.length === 1 ? '' : 's'}
            </div>
            <div className="flex items-center gap-2">
              {connectedAccounts.length > 0 && (
                <button
                  onClick={handleSyncExistingSessions}
                  disabled={isSyncing || isConnecting}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 disabled:opacity-50 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`}
                  />
                  {isSyncing ? 'Syncing...' : 'Sync Channels'}
                </button>
              )}
              <button
                onClick={handleAddOrReconnectAccount}
                disabled={isConnecting || isSyncing}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-50 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              >
                {isConnecting ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                {isConnecting ? 'Connecting...' : 'Add Google Account'}
              </button>
            </div>
          </div>

          {channels.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <Youtube className="w-8 h-8 text-slate-500 mx-auto" />
              <div className="text-sm font-medium text-slate-200">
                No YouTube channels connected yet
              </div>
              <p className="text-xs text-slate-400 max-w-sm mx-auto">
                Click Add Google Account to authorize any Google Account and
                import its personal or managed YouTube channels.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {channels.map((ch) => {
                const isActive = ch.channelId === activeChannelId;
                const hasLiveToken = Boolean(
                  getTokenForChannel(ch.channelId, ch.accountEmail) ||
                    accountMap.has(ch.accountEmail.toLowerCase())
                );

                return (
                  <div
                    key={ch.id}
                    className={`p-4 rounded-xl border transition-colors ${
                      isActive
                        ? 'bg-[#182030] border-[#E11D48]/60'
                        : 'bg-[#0B0F17]/60 border-white/[0.08]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        {ch.thumbnailUrl ? (
                          <img
                            src={ch.thumbnailUrl}
                            alt={ch.title}
                            referrerPolicy="no-referrer"
                            className="w-10 h-10 rounded-full object-cover bg-slate-800 shrink-0"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-slate-800 flex items-center justify-center shrink-0">
                            <Youtube className="w-4 h-4 text-slate-400" />
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => onSelectChannel(ch.channelId)}
                              className="text-sm font-semibold text-white hover:underline truncate text-left"
                            >
                              {ch.title}
                            </button>
                            {isActive && (
                              <span className="inline-flex items-center gap-1 text-xs text-emerald-400 font-medium shrink-0">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Active
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-400 truncate mt-0.5">
                            {ch.accountEmail}
                            {ch.handle ? ` · ${ch.handle}` : ''}
                            {' · '}
                            <span className="font-mono tabular-nums">
                              {ch.subscriberCount.toLocaleString()} subs
                            </span>
                            {' · '}
                            <span
                              className={
                                hasLiveToken
                                  ? 'text-emerald-400'
                                  : 'text-amber-400'
                              }
                            >
                              {hasLiveToken
                                ? 'Session ready'
                                : 'Reconnect needed'}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!hasLiveToken && (
                          <button
                            onClick={handleAddOrReconnectAccount}
                            className="px-2.5 py-1.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-xs font-medium whitespace-nowrap"
                          >
                            Reconnect
                          </button>
                        )}
                        {!isActive && (
                          <button
                            onClick={() => onSelectChannel(ch.channelId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-white/5 hover:bg-white/10 text-slate-200 text-xs font-medium whitespace-nowrap"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            Use Channel
                          </button>
                        )}
                        <button
                          onClick={() => setConfirmDeleteId(ch.id)}
                          aria-label={`Remove ${ch.title}`}
                          className="p-1.5 text-slate-400 hover:text-red-400 rounded-md hover:bg-red-500/10 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="mt-3 pt-3 border-t border-white/[0.06] flex items-center justify-between gap-4">
                      <span className="text-xs text-slate-400">
                        Default Upload Visibility
                      </span>
                      <div className="flex items-center gap-1 bg-[#0B0F17] p-0.5 rounded-lg border border-white/[0.06]">
                        {(['private', 'unlisted', 'public'] as const).map(
                          (vis) => (
                            <button
                              key={vis}
                              onClick={() => handleUpdatePrivacy(ch, vis)}
                              className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap ${
                                ch.defaultPrivacy === vis
                                  ? 'bg-[#182030] text-white'
                                  : 'text-slate-400 hover:text-slate-200'
                              }`}
                            >
                              {vis}
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {confirmDeleteId === ch.id && (
                      <div className="mt-3 p-3 rounded-lg bg-red-500/10 border border-red-500/25 flex items-center justify-between gap-3">
                        <span className="text-xs text-red-200">
                          Disconnect {ch.title} from CineForge Studio?
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2.5 py-1 text-xs text-slate-300 hover:text-white"
                          >
                            Cancel
                          </button>
                          <button
                            onClick={() => handleConfirmDelete(ch.id)}
                            className="px-2.5 py-1 text-xs font-medium bg-red-600 hover:bg-red-500 text-white rounded-md"
                          >
                            Remove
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
      </div>
    </div>
  );
};
