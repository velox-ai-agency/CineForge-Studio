import { PrivacyStatus, YouTubeAnalyticsReport } from '../types/studio';

export interface DiscoveredYouTubeChannel {
  channelId: string;
  title: string;
  handle: string;
  thumbnailUrl: string;
  subscriberCount: number;
  videoCount: number;
}

async function parseGoogleJson<T>(
  res: Response,
  fallbackMsg: string
): Promise<T> {
  const raw = await res.text();
  let data: (T & { error?: { message?: string; code?: number } }) | null = null;
  try {
    data = JSON.parse(raw) as T & {
      error?: { message?: string; code?: number };
    };
  } catch {
    data = null;
  }

  if (!res.ok || !data) {
    throw new Error(
      data?.error?.message ||
        `${fallbackMsg} (HTTP ${res.status}). Ensure the YouTube Data API v3 is enabled and scopes were granted.`
    );
  }
  return data;
}

export async function fetchYouTubeChannelsClient(
  accessToken: string
): Promise<DiscoveredYouTubeChannel[]> {
  const res = await fetch(
    'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true&maxResults=50',
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  const data = await parseGoogleJson<{
    items?: Array<{
      id: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        thumbnails?: { default?: { url?: string }; medium?: { url?: string } };
      };
      statistics?: {
        subscriberCount?: string;
        videoCount?: string;
      };
    }>;
  }>(res, 'Could not fetch YouTube channels');

  return (data.items || []).map((item) => ({
    channelId: item.id,
    title: item.snippet?.title || 'YouTube Channel',
    handle: item.snippet?.customUrl || '',
    thumbnailUrl:
      item.snippet?.thumbnails?.medium?.url ||
      item.snippet?.thumbnails?.default?.url ||
      '',
    subscriberCount: Number(item.statistics?.subscriberCount || 0),
    videoCount: Number(item.statistics?.videoCount || 0),
  }));
}

export async function uploadVideoToYouTubeClient(params: {
  accessToken: string;
  videoUrl: string;
  title: string;
  description: string;
  keywords: string[];
  privacyStatus: PrivacyStatus;
}): Promise<{
  videoId: string;
  actualPrivacyStatus: string;
  watchUrl: string;
  studioUrl: string;
}> {
  const mediaRes = await fetch(params.videoUrl);
  if (!mediaRes.ok) {
    throw new Error(
      'Rendered video file could not be loaded. Please render the master video first.'
    );
  }
  const videoBlob = await mediaRes.blob();
  const mimeType = videoBlob.type || 'video/webm';

  const safePrivacy: PrivacyStatus = ['private', 'unlisted', 'public'].includes(
    params.privacyStatus
  )
    ? params.privacyStatus
    : 'private';

  const metadata = {
    snippet: {
      title: (params.title || 'CineForge Studio Export').slice(0, 100),
      description: (params.description || '').slice(0, 5000),
      tags: Array.isArray(params.keywords) ? params.keywords.slice(0, 25) : [],
      categoryId: '22',
    },
    status: {
      privacyStatus: safePrivacy,
      selfDeclaredMadeForKids: false,
    },
  };

  // Try resumable upload first
  const initRes = await fetch(
    'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(videoBlob.size),
        'X-Upload-Content-Type': mimeType,
      },
      body: JSON.stringify(metadata),
    }
  );

  if (!initRes.ok) {
    await parseGoogleJson<Record<string, unknown>>(
      initRes,
      'YouTube upload initialization failed'
    );
  }

  const uploadLocation = initRes.headers.get('location');
  let uploaded: { id?: string; status?: { privacyStatus?: string } };

  if (uploadLocation) {
    const putRes = await fetch(uploadLocation, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType,
      },
      body: videoBlob,
    });
    uploaded = await parseGoogleJson<{
      id?: string;
      status?: { privacyStatus?: string };
    }>(putRes, 'YouTube binary upload failed');
  } else {
    // Fallback to single-request multipart upload if CORS hides Location header
    const boundary = `cineforge_${Date.now()}`;
    const bodyBlob = new Blob(
      [
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
        JSON.stringify(metadata),
        `\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
        videoBlob,
        `\r\n--${boundary}--`,
      ],
      { type: `multipart/related; boundary=${boundary}` }
    );

    const multiRes = await fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: bodyBlob,
      }
    );
    uploaded = await parseGoogleJson<{
      id?: string;
      status?: { privacyStatus?: string };
    }>(multiRes, 'YouTube multipart upload failed');
  }

  if (!uploaded.id) {
    throw new Error('YouTube did not return a video ID after upload.');
  }

  return {
    videoId: uploaded.id,
    actualPrivacyStatus: uploaded.status?.privacyStatus || safePrivacy,
    watchUrl: `https://www.youtube.com/watch?v=${uploaded.id}`,
    studioUrl: `https://studio.youtube.com/video/${uploaded.id}/edit`,
  };
}

export async function fetchYouTubeAnalyticsClient(params: {
  accessToken: string;
  channelId: string;
  days: number;
}): Promise<YouTubeAnalyticsReport> {
  const rangeDays = Math.min(Math.max(Number(params.days || 28), 7), 90);
  const channelQuery = params.channelId
    ? `id=${encodeURIComponent(params.channelId)}`
    : 'mine=true';

  const chRes = await fetch(
    `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${channelQuery}`,
    {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    }
  );

  const chData = await parseGoogleJson<{
    items?: Array<{
      id: string;
      snippet?: { title?: string };
      statistics?: {
        subscriberCount?: string;
        viewCount?: string;
        videoCount?: string;
      };
      contentDetails?: { relatedPlaylists?: { uploads?: string } };
    }>;
  }>(chRes, 'Selected channel could not be loaded');

  const channel = chData.items?.[0];
  if (!channel) {
    throw new Error(
      'Selected channel could not be found on this Google Account.'
    );
  }

  const uploadsPlaylistId =
    channel.contentDetails?.relatedPlaylists?.uploads || '';
  let recentVideos: YouTubeAnalyticsReport['recentVideos'] = [];

  if (uploadsPlaylistId) {
    const plRes = await fetch(
      `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=15`,
      { headers: { Authorization: `Bearer ${params.accessToken}` } }
    );
    if (plRes.ok) {
      const plData = (await plRes.json()) as {
        items?: Array<{ contentDetails?: { videoId?: string } }>;
      };
      const ids = (plData.items || [])
        .map((i) => i.contentDetails?.videoId)
        .filter((v): v is string => Boolean(v));

      if (ids.length > 0) {
        const vidsRes = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id=${encodeURIComponent(ids.join(','))}`,
          { headers: { Authorization: `Bearer ${params.accessToken}` } }
        );
        if (vidsRes.ok) {
          const vidsData = (await vidsRes.json()) as {
            items?: Array<{
              id: string;
              snippet?: {
                title?: string;
                publishedAt?: string;
                thumbnails?: { medium?: { url?: string } };
              };
              statistics?: {
                viewCount?: string;
                likeCount?: string;
                commentCount?: string;
              };
              status?: { privacyStatus?: string };
              contentDetails?: { duration?: string };
            }>;
          };
          recentVideos = (vidsData.items || []).map((v) => ({
            videoId: v.id,
            title: v.snippet?.title || 'Untitled',
            publishedAt: v.snippet?.publishedAt || '',
            thumbnailUrl: v.snippet?.thumbnails?.medium?.url || '',
            privacyStatus: v.status?.privacyStatus || 'private',
            views: Number(v.statistics?.viewCount || 0),
            likes: Number(v.statistics?.likeCount || 0),
            comments: Number(v.statistics?.commentCount || 0),
            duration: v.contentDetails?.duration || 'PT0S',
          }));
        }
      }
    }
  }

  const endDate = new Date();
  const startDate = new Date(
    endDate.getTime() - rangeDays * 24 * 60 * 60 * 1000
  );
  const fmt = (d: Date) => d.toISOString().slice(0, 10);

  const yaRes = await fetch(
    `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==${encodeURIComponent(
      channel.id
    )}&startDate=${fmt(startDate)}&endDate=${fmt(
      endDate
    )}&metrics=views,estimatedMinutesWatched,averageViewDuration,subscribersGained&dimensions=day&sort=day`,
    { headers: { Authorization: `Bearer ${params.accessToken}` } }
  );

  const dailySeries: YouTubeAnalyticsReport['dailySeries'] = [];
  let sumViews = 0;
  let sumMinutes = 0;
  let avgDurationTotal = 0;
  let sumSubsGained = 0;
  let analyticsWarning: string | undefined;

  if (yaRes.ok) {
    const yaData = (await yaRes.json()) as {
      rows?: Array<[string, number, number, number, number]>;
    };
    const rows = yaData.rows || [];
    for (const [date, views, mins, avgDur, subs] of rows) {
      dailySeries.push({
        date,
        views: Number(views || 0),
        minutesWatched: Number(mins || 0),
      });
      sumViews += Number(views || 0);
      sumMinutes += Number(mins || 0);
      avgDurationTotal += Number(avgDur || 0);
      sumSubsGained += Number(subs || 0);
    }
    if (rows.length > 0) {
      avgDurationTotal = Math.round(avgDurationTotal / rows.length);
    }
  } else {
    const yaErr = (await yaRes.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    analyticsWarning =
      yaErr.error?.message ||
      'YouTube Analytics time-series unavailable (ensure YouTube Analytics API is enabled for this project). Showing Data API channel & video metrics.';
  }

  return {
    channelTitle: channel.snippet?.title || 'YouTube Channel',
    channelId: channel.id,
    subscriberCount: Number(channel.statistics?.subscriberCount || 0),
    totalViews: Number(channel.statistics?.viewCount || 0),
    videoCount: Number(channel.statistics?.videoCount || 0),
    rangeDays,
    summary: {
      views: sumViews,
      estimatedMinutesWatched: sumMinutes,
      averageViewDuration: avgDurationTotal,
      subscribersGained: sumSubsGained,
    },
    dailySeries,
    recentVideos,
    analyticsWarning,
  };
}
