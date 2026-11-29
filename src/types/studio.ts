export type AspectRatio = '16:9' | '9:16';
export type PrivacyStatus = 'private' | 'unlisted' | 'public';
export type StepStatus = 'idle' | 'generating' | 'pending_review' | 'confirmed';
export type AssistantProviderType =
  | 'gemini'
  | 'openrouter'
  | 'openai_compatible'
  | 'local_llm'
  | 'hermes_agent';

export type MotionStyle =
  | 'slow_dolly_in'
  | 'pan_left'
  | 'pan_right'
  | 'ken_burns_drift'
  | 'dramatic_reveal';

export interface StudioProject {
  id: string;
  ownerId: string;
  title: string;
  topic: string;
  aspectRatio: AspectRatio;
  targetChannelId: string;
  characterIds?: string[];
  scenarioConfirmed?: boolean;
  flowProjectUrl?: string;
  status: 'draft' | 'in_production' | 'ready_to_publish' | 'published';
  youtubeTitle: string;
  youtubeDescription: string;
  youtubeKeywords: string[];
  privacyStatus: PrivacyStatus;
  uploadedVideoId: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudioScene {
  id: string;
  ownerId: string;
  projectId: string;
  order: number;
  title: string;
  narrationText: string;
  characterIds: string[];
  imagePrompt: string;
  imageUrl: string;
  imageStatus: StepStatus;
  voiceUrl: string;
  voiceStatus: StepStatus;
  motionStyle: MotionStyle;
  motionPrompt: string;
  videoUrl: string;
  videoStatus: StepStatus;
  durationSec: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudioCharacter {
  id: string;
  ownerId: string;
  name: string;
  role: string;
  visualPrompt: string;
  voiceName: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
  voiceStyle: string;
  referenceImageUrl: string;
  bodyImageUrl?: string;
  sampleAudioUrl: string;
  status: 'pending_review' | 'confirmed';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ConnectedAccountToken {
  email: string;
  displayName: string;
  photoURL: string;
  accessToken: string;
  connectedAt: number;
}

export interface YouTubeChannelProfile {
  id: string;
  ownerId: string;
  channelId: string;
  accountEmail: string;
  title: string;
  handle: string;
  thumbnailUrl: string;
  subscriberCount: number;
  videoCount: number;
  defaultPrivacy: PrivacyStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AssistantConfig {
  providerType: AssistantProviderType;
  endpointUrl: string;
  modelName: string;
  apiKey: string; // Kept in client memory only, never persisted to Firestore
  apiKeys: string[]; // Multiple in-memory keys for automatic failover rotation
  mediaEndpointUrl: string;
}

export interface KeyTestResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  message: string;
}

export interface ProviderModelOption {
  id: string;
  label: string;
  isFree?: boolean;
  contextLength?: number;
}

export interface TrendingTopic {
  title: string;
  angle: string;
  hook: string;
  suggestedFormat: AspectRatio;
  audienceReason: string;
  sources: Array<{ title: string; uri: string }>;
}

export interface ScenarioCharacterDraft {
  name: string;
  role: string;
  visualPrompt: string;
  voiceName: StudioCharacter['voiceName'];
  voiceStyle: string;
}

export interface ScenarioSceneDraft {
  title: string;
  narrationText: string;
  characterNames: string[];
  imagePrompt: string;
  motionStyle: MotionStyle;
  motionPrompt: string;
  durationSec: number;
}

export interface ScenarioPlan {
  title: string;
  topic: string;
  aspectRatio: AspectRatio;
  characters: ScenarioCharacterDraft[];
  scenes: ScenarioSceneDraft[];
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  providerLabel?: string;
  trends?: TrendingTopic[];
  proposedPlan?: ScenarioPlan;
  timestamp: number;
}

export interface YouTubeVideoMetric {
  videoId: string;
  title: string;
  publishedAt: string;
  thumbnailUrl: string;
  privacyStatus: string;
  views: number;
  likes: number;
  comments: number;
  duration: string;
}

export interface YouTubeAnalyticsReport {
  channelTitle: string;
  channelId: string;
  subscriberCount: number;
  totalViews: number;
  videoCount: number;
  rangeDays: number;
  summary: {
    views: number;
    estimatedMinutesWatched: number;
    averageViewDuration: number;
    subscribersGained: number;
  };
  dailySeries: Array<{
    date: string;
    views: number;
    minutesWatched: number;
  }>;
  recentVideos: YouTubeVideoMetric[];
  analyticsWarning?: string;
}
