import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  ExternalLink,
  RefreshCw,
  Search,
  Youtube,
} from 'lucide-react';
import {
  YouTubeAnalyticsReport,
  YouTubeChannelProfile,
} from '../types/studio';
import { getTokenForChannel } from '../lib/firebase';
import { fetchYouTubeAnalyticsClient } from '../lib/youtubeClient';

interface Props {
  channels: YouTubeChannelProfile[];
  activeChannelId: string;
  onSelectChannel: (channelId: string) => void;
  onOpenChannelManager: () => void;
}

export const AnalyticsView: React.FC<Props> = ({
  channels,
  activeChannelId,
  onSelectChannel,
  onOpenChannelManager,
}) => {
  const [days, setDays] = useState<7 | 28 | 90>(28);
  const [searchTerm, setSearchTerm] = useState('');
  const [report, setReport] = useState<YouTubeAnalyticsReport | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedChannel =
    channels.find((c) => c.channelId === activeChannelId) || channels[0] || null;
  const token = selectedChannel
    ? getTokenForChannel(selectedChannel.channelId, selectedChannel.accountEmail)
    : null;

  const fetchAnalytics = async () => {
    if (!selectedChannel || !token) return;
    setError(null);
    setIsLoading(true);
    try {
      const data = await fetchYouTubeAnalyticsClient({
        accessToken: token,
        channelId: selectedChannel.channelId,
        days,
      });
      setReport(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Analytics request failed.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (selectedChannel && token) {
      fetchAnalytics();
    } else {
      setReport(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChannel?.channelId, token, days]);

  const filteredVideos = (report?.recentVideos || []).filter((v) =>
    v.title.toLowerCase().includes(searchTerm.trim().toLowerCase())
  );

  const maxDailyViews = Math.max(
    1,
    ...(report?.dailySeries || []).map((d) => d.views)
  );

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-5">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white">
            Channel & Video Analytics
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Live performance metrics pulled from YouTube Data API and YouTube
            Analytics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {channels.length > 0 && (
            <select
              value={selectedChannel?.channelId || ''}
              onChange={(e) => onSelectChannel(e.target.value)}
              className="px-3 py-2 rounded-lg bg-[#121824] border border-white/10 text-xs text-white"
            >
              {channels.map((ch) => (
                <option key={ch.channelId} value={ch.channelId}>
                  {ch.title} ({ch.accountEmail})
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1 bg-[#121824] p-1 rounded-lg border border-white/[0.08]">
            {([7, 28, 90] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`px-2.5 py-1 rounded-md text-xs font-mono transition-colors ${
                  days === d
                    ? 'bg-[#182030] text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {d}d
              </button>
            ))}
          </div>

          <button
            onClick={fetchAnalytics}
            disabled={!token || isLoading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] border border-white/10 text-xs font-medium text-white disabled:opacity-40"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`}
            />
            Refresh
          </button>
        </div>
      </div>

      {!selectedChannel ? (
        <div className="py-20 text-center space-y-3 rounded-xl border border-dashed border-white/10">
          <Youtube className="w-9 h-9 text-slate-500 mx-auto" />
          <div className="text-sm font-medium text-white">
            No YouTube channel connected
          </div>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            Connect one or more Google Accounts to inspect channel subscribers,
            watch time, and individual video metrics.
          </p>
          <button
            onClick={onOpenChannelManager}
            className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
          >
            Connect Google Account
          </button>
        </div>
      ) : !token ? (
        <div className="p-6 rounded-xl bg-[#121824] border border-amber-500/30 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-sm font-semibold text-white">
              Session Re-authentication Needed
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Reconnect {selectedChannel.accountEmail} to load live analytics
              for {selectedChannel.title}.
            </p>
          </div>
          <button
            onClick={onOpenChannelManager}
            className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium"
          >
            Reconnect Account
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
              {error}
            </div>
          )}

          {report?.analyticsWarning && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
              {report.analyticsWarning}
            </div>
          )}

          {/* 4-Column KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-[#121824] border border-white/[0.08]">
              <div className="text-xs text-slate-400">Subscribers</div>
              <div className="mt-1.5 text-2xl font-mono tabular-nums font-semibold text-white">
                {isLoading
                  ? '—'
                  : (report?.subscriberCount ?? selectedChannel.subscriberCount).toLocaleString()}
              </div>
              <div className="text-[11px] text-emerald-400 font-mono tabular-nums mt-1">
                +{report?.summary.subscribersGained ?? 0} in {days}d
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#121824] border border-white/[0.08]">
              <div className="text-xs text-slate-400">
                Views ({days}d Window)
              </div>
              <div className="mt-1.5 text-2xl font-mono tabular-nums font-semibold text-white">
                {isLoading
                  ? '—'
                  : (report?.summary.views ?? 0).toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-1">
                {(report?.totalViews ?? 0).toLocaleString()} lifetime
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#121824] border border-white/[0.08]">
              <div className="text-xs text-slate-400">Watch Time (min)</div>
              <div className="mt-1.5 text-2xl font-mono tabular-nums font-semibold text-white">
                {isLoading
                  ? '—'
                  : (report?.summary.estimatedMinutesWatched ?? 0).toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-400 mt-1">
                Estimated minutes
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#121824] border border-white/[0.08]">
              <div className="text-xs text-slate-400">Avg View Duration</div>
              <div className="mt-1.5 text-2xl font-mono tabular-nums font-semibold text-white">
                {isLoading
                  ? '—'
                  : `${report?.summary.averageViewDuration ?? 0}s`}
              </div>
              <div className="text-[11px] text-slate-400 font-mono tabular-nums mt-1">
                {report?.videoCount ?? selectedChannel.videoCount} published
                videos
              </div>
            </div>
          </div>

          {/* Daily Views SVG Bar Chart */}
          <div className="p-5 rounded-xl bg-[#121824] border border-white/[0.08] space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <BarChart3 className="w-4 h-4 text-[#F59E0B]" />
                Daily Views Trend
              </div>
              <span className="text-xs text-slate-400 font-mono">
                Last {days} days
              </span>
            </div>

            {report && report.dailySeries.length > 0 ? (
              <div className="w-full h-48 flex items-end gap-1 pt-4">
                {report.dailySeries.map((pt) => {
                  const pct = Math.max(4, Math.round((pt.views / maxDailyViews) * 100));
                  return (
                    <div
                      key={pt.date}
                      title={`${pt.date}: ${pt.views} views · ${pt.minutesWatched} min`}
                      className="flex-1 h-full flex flex-col justify-end group"
                    >
                      <div
                        className="w-full rounded-t bg-[#E11D48]/80 group-hover:bg-[#F59E0B] transition-colors"
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="h-36 flex items-center justify-center text-xs text-slate-500">
                {isLoading
                  ? 'Loading time-series metrics...'
                  : 'No daily view activity recorded in this window.'}
              </div>
            )}
          </div>

          {/* Recent Videos Performance Table */}
          <div className="rounded-xl bg-[#121824] border border-white/[0.08] overflow-hidden">
            <div className="px-5 py-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-white">
                Channel Videos
              </h2>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filter videos..."
                  className="pl-8 pr-3 py-1.5 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                />
              </div>
            </div>

            {filteredVideos.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                {isLoading
                  ? 'Loading channel videos...'
                  : 'No videos found on this channel.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-white/[0.06] text-[11px] text-slate-400 font-medium">
                      <th className="py-3 px-5">Video</th>
                      <th className="py-3 px-4">Visibility</th>
                      <th className="py-3 px-4 text-right">Views</th>
                      <th className="py-3 px-4 text-right">Likes</th>
                      <th className="py-3 px-4 text-right">Comments</th>
                      <th className="py-3 px-5 text-right">Link</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05] text-xs">
                    {filteredVideos.map((v) => (
                      <tr
                        key={v.videoId}
                        className="hover:bg-white/[0.02] transition-colors"
                      >
                        <td className="py-3 px-5">
                          <div className="flex items-center gap-3">
                            {v.thumbnailUrl ? (
                              <img
                                src={v.thumbnailUrl}
                                alt={v.title}
                                referrerPolicy="no-referrer"
                                className="w-16 h-9 rounded object-cover bg-slate-800 shrink-0"
                              />
                            ) : (
                              <div className="w-16 h-9 rounded bg-slate-800 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-white truncate max-w-xs">
                                {v.title}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono">
                                {v.publishedAt.slice(0, 10)}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 capitalize text-slate-300">
                          {v.privacyStatus}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-white">
                          {v.views.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                          {v.likes.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                          {v.comments.toLocaleString()}
                        </td>
                        <td className="py-3 px-5 text-right">
                          <a
                            href={`https://www.youtube.com/watch?v=${v.videoId}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-slate-400 hover:text-white"
                          >
                            Watch <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
