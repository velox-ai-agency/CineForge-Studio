import React, { useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  LogOut,
  Plus,
  SlidersHorizontal,
  Trash2,
  Youtube,
} from 'lucide-react';
import {
  AspectRatio,
  AssistantConfig,
  AssistantProviderType,
  ScenarioPlan,
  StudioCharacter,
  StudioProject,
  StudioScene,
  YouTubeChannelProfile,
} from './types/studio';
import {
  getConnectedAccounts,
  initPrimaryAuth,
  registerChannelTokens,
  signInPrimaryGoogleAccount,
  signOutPrimary,
  subscribeTokenVault,
  testFirestoreConnection,
} from './lib/firebase';
import { fetchYouTubeChannelsClient } from './lib/youtubeClient';
import {
  createCharacter,
  createProject,
  createScene,
  deleteProjectAndScenes,
  removeScene,
  saveAssistantSettings,
  seedStarterWorkspaceIfEmpty,
  subscribeAssistantSettings,
  subscribeChannels,
  subscribeCharacters,
  subscribeProjects,
  subscribeScenes,
  updateCharacter,
  updateProjectInfo,
  updateScene,
  upsertChannelProfile,
} from './lib/firestoreStore';
import { BriefView } from './components/BriefView';
import { CharacterStudio } from './components/CharacterStudio';
import { SceneStudioView } from './components/SceneStudioView';
import { PublishView } from './components/PublishView';
import { AnalyticsView } from './components/AnalyticsView';
import { ChannelManagerModal } from './components/ChannelManagerModal';
import { ProviderSettingsModal } from './components/ProviderSettingsModal';

type WorkspaceStage = 'brief' | 'cast' | 'produce' | 'publish' | 'analytics';

const DEFAULT_ASSISTANT_CONFIG: AssistantConfig = {
  providerType: 'gemini',
  endpointUrl: '',
  modelName: '',
  apiKey: '',
  apiKeys: [],
  mediaEndpointUrl: '',
};

const PROVIDER_SHORT_LABELS: Record<AssistantProviderType, string> = {
  gemini: 'Gemini',
  openrouter: 'OpenRouter',
  openai_compatible: 'OpenAI-Compatible',
  local_llm: 'Local LLM',
  hermes_agent: 'Hermes Agent',
};

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeStage, setActiveStage] = useState<WorkspaceStage>('brief');
  const [projects, setProjects] = useState<StudioProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>('');
  const [scenes, setScenes] = useState<StudioScene[]>([]);
  const [characters, setCharacters] = useState<StudioCharacter[]>([]);
  const [channels, setChannels] = useState<YouTubeChannelProfile[]>([]);
  const [activeChannelId, setActiveChannelId] = useState<string>('');
  const [connectedAccounts, setConnectedAccounts] = useState(
    getConnectedAccounts()
  );
  const [showChannelModal, setShowChannelModal] = useState(false);
  const [showProviderModal, setShowProviderModal] = useState(false);
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);
  const [draftSignal, setDraftSignal] = useState(0);
  const [copiedTopProjectLink, setCopiedTopProjectLink] = useState(false);
  const [isCleaningUntitled, setIsCleaningUntitled] = useState(false);

  const intentionalNewBriefRef = useRef(false);
  const initialUrlProjectRef = useRef<string>(
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('project') || ''
      : ''
  );

  const [assistantConfig, setAssistantConfig] = useState<AssistantConfig>(
    DEFAULT_ASSISTANT_CONFIG
  );
  const hasSavedSettingsRef = useRef(false);
  const apiKeysByProviderRef = useRef<
    Partial<
      Record<AssistantProviderType, { apiKey: string; apiKeys: string[] }>
    >
  >({});
  const [masterVideoUrls, setMasterVideoUrls] = useState<
    Record<string, string>
  >({});

  // Initialize auth, Firestore startup connectivity check, and server provider detection
  useEffect(() => {
    testFirestoreConnection();
    fetch('/api/assistant/provider-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { openrouterEnvConfigured?: boolean } | null) => {
        if (data?.openrouterEnvConfigured && !hasSavedSettingsRef.current) {
          setAssistantConfig((prev) =>
            prev.providerType === 'gemini'
              ? { ...prev, providerType: 'openrouter' }
              : prev
          );
        }
      })
      .catch(() => undefined);

    const unsubAuth = initPrimaryAuth((u) => {
      setUser(u);
      setAuthReady(true);
    });
    const unsubVault = subscribeTokenVault(() => {
      setConnectedAccounts(getConnectedAccounts());
    });
    return () => {
      unsubAuth();
      unsubVault();
    };
  }, []);

  // Subscribe to Firestore collections when authenticated
  useEffect(() => {
    if (!user) {
      setProjects([]);
      setScenes([]);
      setCharacters([]);
      setChannels([]);
      return;
    }

    seedStarterWorkspaceIfEmpty(user.uid);

    const unsubProjects = subscribeProjects(user.uid, (list) => {
      setProjects(list);
      setActiveProjectId((curr) => {
        if (intentionalNewBriefRef.current) return '';
        if (curr && list.some((p) => p.id === curr)) return curr;
        const fromUrl = initialUrlProjectRef.current;
        if (fromUrl && list.some((p) => p.id === fromUrl)) {
          initialUrlProjectRef.current = '';
          return fromUrl;
        }
        return list[0]?.id || '';
      });
    });

    const unsubChars = subscribeCharacters(user.uid, setCharacters);
    const unsubChannels = subscribeChannels(user.uid, (list) => {
      setChannels(list);
      setActiveChannelId((curr) =>
        curr && list.some((c) => c.channelId === curr)
          ? curr
          : list[0]?.channelId || ''
      );
    });
    const unsubSettings = subscribeAssistantSettings(user.uid, (saved) => {
      if (saved) {
        hasSavedSettingsRef.current = true;
        const targetProvider = saved.providerType || 'gemini';
        const storedForProvider = apiKeysByProviderRef.current[targetProvider];
        setAssistantConfig((prev) => ({
          ...prev,
          providerType: targetProvider,
          endpointUrl: saved.endpointUrl || '',
          modelName: saved.modelName || '',
          mediaEndpointUrl: saved.mediaEndpointUrl || '',
          apiKey:
            storedForProvider?.apiKey ??
            (prev.providerType === targetProvider ? prev.apiKey : ''),
          apiKeys:
            storedForProvider?.apiKeys ??
            (prev.providerType === targetProvider ? prev.apiKeys : []),
        }));
      }
    });

    return () => {
      unsubProjects();
      unsubChars();
      unsubChannels();
      unsubSettings();
    };
  }, [user]);

  // Subscribe to scenes for the active project
  useEffect(() => {
    if (!user || !activeProjectId) {
      setScenes([]);
      return;
    }
    return subscribeScenes(user.uid, activeProjectId, setScenes);
  }, [user, activeProjectId]);

  // Sync browser URL ?project=<id> for direct sharing
  useEffect(() => {
    if (!user || typeof window === 'undefined') return;
    if (activeProjectId) {
      const nextUrl = `${window.location.pathname}?project=${encodeURIComponent(activeProjectId)}`;
      window.history.replaceState(null, '', nextUrl);
    } else if (intentionalNewBriefRef.current) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [user, activeProjectId]);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) || null,
    [projects, activeProjectId]
  );

  const scenarioCharacters = useMemo(() => {
    if (!activeProject) return [];
    const allowedIds = new Set<string>(activeProject.characterIds || []);
    for (const sc of scenes) {
      for (const cid of sc.characterIds || []) allowedIds.add(cid);
    }
    return characters.filter((c) => allowedIds.has(c.id));
  }, [activeProject, scenes, characters]);

  const untitledProjects = useMemo(
    () =>
      projects.filter((p) =>
        p.title.trim().toLowerCase().startsWith('untitled')
      ),
    [projects]
  );

  const activeChannel = useMemo(
    () =>
      channels.find((c) => c.channelId === activeChannelId) ||
      channels[0] ||
      null,
    [channels, activeChannelId]
  );

  const handleSignIn = async () => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      const { user: signedInUser, accessToken } =
        await signInPrimaryGoogleAccount();

      try {
        const discovered = await fetchYouTubeChannelsClient(accessToken);
        registerChannelTokens(
          discovered.map((c) => c.channelId),
          accessToken
        );
        for (const ch of discovered) {
          await upsertChannelProfile(signedInUser.uid, {
            channelId: ch.channelId,
            accountEmail: signedInUser.email || '',
            title: ch.title,
            handle: ch.handle,
            thumbnailUrl: ch.thumbnailUrl,
            subscriberCount: ch.subscriberCount,
            videoCount: ch.videoCount,
            defaultPrivacy: 'private',
          });
        }
      } catch {
        // Primary sign-in still succeeds; user can connect/inspect channels in Channel Manager
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Google Sign-In failed.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleUpdateAssistantConfig = (
    next: AssistantConfig,
    persist = false
  ) => {
    setAssistantConfig((prev) => {
      if (next.providerType !== prev.providerType) {
        apiKeysByProviderRef.current[prev.providerType] = {
          apiKey: prev.apiKey,
          apiKeys: prev.apiKeys,
        };
        const restored = apiKeysByProviderRef.current[next.providerType];
        return {
          ...next,
          apiKey: restored?.apiKey ?? '',
          apiKeys: restored?.apiKeys ?? [],
        };
      }
      apiKeysByProviderRef.current[next.providerType] = {
        apiKey: next.apiKey,
        apiKeys: next.apiKeys,
      };
      return next;
    });
    if (persist && user) {
      saveAssistantSettings(user.uid, next).catch(() => undefined);
    }
  };

  const handleStartNewBrief = () => {
    intentionalNewBriefRef.current = true;
    setActiveProjectId('');
    setConfirmDeleteProject(false);
    setDraftSignal((n) => n + 1);
    setActiveStage('brief');
  };

  const handleCleanUntitledProjects = async () => {
    if (!user || untitledProjects.length === 0 || isCleaningUntitled) return;
    setIsCleaningUntitled(true);
    try {
      for (const proj of untitledProjects) {
        await deleteProjectAndScenes(user.uid, proj.id);
      }
    } finally {
      setIsCleaningUntitled(false);
    }
  };

  const handleSaveFlowLink = async (url: string) => {
    if (!user || !activeProject) return;
    await updateProjectInfo(user.uid, activeProject.id, {
      flowProjectUrl: url,
    });
  };

  const handleConfirmScenario = async (
    plan: ScenarioPlan,
    createNewProject: boolean
  ) => {
    if (!user) return;
    const existingProject = !createNewProject ? activeProject : null;

    // Map characters scoped ONLY to this scenario/project so unrelated casts never mix
    const existingProjCharByName = new Map<string, StudioCharacter>();
    if (existingProject) {
      const allowedIds = new Set<string>(existingProject.characterIds || []);
      for (const sc of scenes) {
        for (const cid of sc.characterIds || []) allowedIds.add(cid);
      }
      for (const ch of characters) {
        if (allowedIds.has(ch.id)) {
          existingProjCharByName.set(ch.name.trim().toLowerCase(), ch);
        }
      }
    }

    const charNameToId = new Map<string, string>();
    const projectCharacterIds: string[] = [];

    for (const charSpec of plan.characters || []) {
      const cleanName = charSpec.name.trim();
      if (!cleanName) continue;
      const key = cleanName.toLowerCase();
      const matched = existingProjCharByName.get(key);

      if (matched) {
        charNameToId.set(key, matched.id);
        projectCharacterIds.push(matched.id);
        if (
          matched.role !== (charSpec.role || 'Subject') ||
          matched.visualPrompt !== (charSpec.visualPrompt || '') ||
          matched.voiceName !== (charSpec.voiceName || 'Kore') ||
          matched.voiceStyle !== (charSpec.voiceStyle || 'Clear cinematic narration')
        ) {
          await updateCharacter(user.uid, matched.id, {
            role: charSpec.role || 'Subject',
            visualPrompt: charSpec.visualPrompt || '',
            voiceName: charSpec.voiceName || 'Kore',
            voiceStyle: charSpec.voiceStyle || 'Clear cinematic narration',
          });
        }
      } else {
        const newCharId = await createCharacter(user.uid, {
          name: cleanName,
          role: charSpec.role || 'Subject',
          visualPrompt: charSpec.visualPrompt || '',
          voiceName: charSpec.voiceName || 'Kore',
          voiceStyle: charSpec.voiceStyle || 'Clear cinematic narration',
          referenceImageUrl: '',
          sampleAudioUrl: '',
          status: 'pending_review',
        });
        charNameToId.set(key, newCharId);
        projectCharacterIds.push(newCharId);
      }
    }

    let targetProjectId = '';

    if (existingProject) {
      await updateProjectInfo(user.uid, existingProject.id, {
        title: plan.title.trim() || existingProject.title,
        topic: plan.topic,
        aspectRatio: plan.aspectRatio === '9:16' ? '9:16' : '16:9',
        targetChannelId: activeChannelId || existingProject.targetChannelId,
        characterIds: projectCharacterIds,
        scenarioConfirmed: true,
      });

      const nextScenes = plan.scenes || [];
      for (let i = 0; i < nextScenes.length; i++) {
        const s = nextScenes[i];
        const linkedCharIds = (s.characterNames || [])
          .map((n) => charNameToId.get(n.trim().toLowerCase()))
          .filter((id): id is string => Boolean(id));
        const existingScene = scenes[i];

        if (existingScene) {
          const promptChanged =
            existingScene.imagePrompt !== (s.imagePrompt || '');
          const voiceChanged =
            existingScene.narrationText !== (s.narrationText || '');
          await updateScene(user.uid, existingProject.id, existingScene.id, {
            order: i,
            title: s.title || `${String(i + 1).padStart(2, '0')}. Scene`,
            narrationText: s.narrationText || '',
            characterIds: linkedCharIds,
            imagePrompt: s.imagePrompt || '',
            motionStyle: s.motionStyle || 'slow_dolly_in',
            motionPrompt: s.motionPrompt || '',
            durationSec: s.durationSec || 6,
            ...(promptChanged ? { imageUrl: '', imageStatus: 'idle' } : {}),
            ...(voiceChanged ? { voiceUrl: '', voiceStatus: 'idle' } : {}),
            ...(promptChanged || voiceChanged
              ? { videoUrl: '', videoStatus: 'idle' }
              : {}),
          });
        } else {
          await createScene(user.uid, existingProject.id, {
            order: i,
            title: s.title || `${String(i + 1).padStart(2, '0')}. Scene`,
            narrationText: s.narrationText || '',
            characterIds: linkedCharIds,
            imagePrompt: s.imagePrompt || '',
            imageUrl: '',
            imageStatus: 'idle',
            voiceUrl: '',
            voiceStatus: 'idle',
            motionStyle: s.motionStyle || 'slow_dolly_in',
            motionPrompt: s.motionPrompt || '',
            videoUrl: '',
            videoStatus: 'idle',
            durationSec: s.durationSec || 6,
          });
        }
      }

      if (scenes.length > nextScenes.length) {
        for (const extra of scenes.slice(nextScenes.length)) {
          await removeScene(user.uid, existingProject.id, extra.id);
        }
      }

      targetProjectId = existingProject.id;
    } else {
      targetProjectId = await createProject(user.uid, {
        title: plan.title.trim() || 'Generated Video Scenario',
        topic: plan.topic,
        aspectRatio: plan.aspectRatio === '9:16' ? '9:16' : '16:9',
        targetChannelId: activeChannelId,
        characterIds: projectCharacterIds,
        scenarioConfirmed: true,
      });

      for (let i = 0; i < (plan.scenes || []).length; i++) {
        const s = plan.scenes[i];
        const linkedCharIds = (s.characterNames || [])
          .map((n) => charNameToId.get(n.trim().toLowerCase()))
          .filter((id): id is string => Boolean(id));

        await createScene(user.uid, targetProjectId, {
          order: i,
          title: s.title || `${String(i + 1).padStart(2, '0')}. Scene`,
          narrationText: s.narrationText || '',
          characterIds: linkedCharIds,
          imagePrompt: s.imagePrompt || '',
          imageUrl: '',
          imageStatus: 'idle',
          voiceUrl: '',
          voiceStatus: 'idle',
          motionStyle: s.motionStyle || 'slow_dolly_in',
          motionPrompt: s.motionPrompt || '',
          videoUrl: '',
          videoStatus: 'idle',
          durationSec: s.durationSec || 6,
        });
      }
    }

    intentionalNewBriefRef.current = false;
    setActiveProjectId(targetProjectId);
    setActiveStage(projectCharacterIds.length > 0 ? 'cast' : 'produce');
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0B0F17] flex items-center justify-center text-sm text-slate-400">
        Loading CineForge Studio...
      </div>
    );
  }

  // Unauthenticated Landing Experience
  if (!user) {
    return (
      <div className="min-h-screen bg-[#0B0F17] text-[#F8FAFC] flex flex-col">
        {/* 3-Zone Top Bar Contract */}
        <header className="flex items-center justify-between gap-8 px-6 py-4 border-b border-white/[0.08] bg-[#0B0F17]">
          <span className="font-display text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0">
            CineForge
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-400">
            <span className="whitespace-nowrap shrink-0">1. Brief</span>
            <span className="whitespace-nowrap shrink-0">2. Cast</span>
            <span className="whitespace-nowrap shrink-0">3. Produce</span>
            <span className="whitespace-nowrap shrink-0">4. Publish</span>
            <span className="whitespace-nowrap shrink-0">Analytics</span>
          </nav>
          <button
            onClick={handleSignIn}
            disabled={isSigningIn}
            className="gsi-material-button shrink-0"
          >
            <div className="gsi-material-button-content-wrapper">
              <div className="gsi-material-button-icon">
                <svg
                  version="1.1"
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 48 48"
                  style={{ display: 'block' }}
                >
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                  <path fill="none" d="M0 0h48v48H0z" />
                </svg>
              </div>
              <span className="gsi-material-button-contents">
                {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
              </span>
            </div>
          </button>
        </header>

        <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
            <h1 className="font-display text-4xl sm:text-5xl font-semibold tracking-tight text-white leading-[1.12]">
              Direct, animate, and publish across all your YouTube channels.
            </h1>
            <p className="text-base text-slate-300 leading-relaxed max-w-xl">
              Start with a trending niche angle or custom premise, confirm
              recurring characters and voices, produce each scene step-by-step,
              and upload straight to any connected YouTube channel.
            </p>

            {authError && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                {authError}
              </div>
            )}

            <div className="pt-2 flex flex-wrap items-center gap-4">
              <button
                onClick={handleSignIn}
                disabled={isSigningIn}
                className="gsi-material-button"
              >
                <div className="gsi-material-button-content-wrapper">
                  <div className="gsi-material-button-icon">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      style={{ display: 'block' }}
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {isSigningIn ? 'Signing in...' : 'Sign in with Google'}
                  </span>
                </div>
              </button>
              <span className="text-xs text-slate-400">
                Multi-account YouTube OAuth · Persistent Studio Projects
              </span>
            </div>
          </div>

          <div className="lg:col-span-6 relative rounded-2xl overflow-hidden border border-white/10 bg-[#121824] min-h-[320px]">
            <img
              src="/src/assets/images/starter_scene_orbit_1795852192905.jpg"
              alt="Orbital cinema frame preview"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-transparent flex flex-col justify-end p-6">
              <div className="text-xs text-slate-300">
                Brief · Cast · Produce · Publish
              </div>
              <div className="font-display text-lg font-semibold text-white mt-1">
                Guided 4-Step YouTube Production Flow
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const confirmedScenarioCharsCount = scenarioCharacters.filter(
    (c) => c.status === 'confirmed'
  ).length;
  const animatedScenesCount = scenes.filter((s) => Boolean(s.videoUrl)).length;
  const currentMasterUrl = activeProject
    ? masterVideoUrls[activeProject.id] || ''
    : '';

  const stageNavItems: Array<{
    id: WorkspaceStage;
    label: string;
    meta?: string;
  }> = [
    {
      id: 'brief',
      label: '1. Brief',
      meta: scenes.length > 0 ? `${scenes.length}` : undefined,
    },
    {
      id: 'cast',
      label: '2. Cast',
      meta:
        scenarioCharacters.length > 0
          ? `${confirmedScenarioCharsCount}/${scenarioCharacters.length}`
          : undefined,
    },
    {
      id: 'produce',
      label: '3. Produce',
      meta:
        scenes.length > 0
          ? currentMasterUrl
            ? 'Ready'
            : `${animatedScenesCount}/${scenes.length}`
          : undefined,
    },
    {
      id: 'publish',
      label: '4. Publish',
      meta:
        activeProject?.status === 'published' ? 'Uploaded' : undefined,
    },
    {
      id: 'analytics',
      label: 'Analytics',
    },
  ];

  const aiEngineSummary = assistantConfig.modelName.trim()
    ? `${PROVIDER_SHORT_LABELS[assistantConfig.providerType]} · ${assistantConfig.modelName.trim()}`
    : PROVIDER_SHORT_LABELS[assistantConfig.providerType];

  return (
    <div className="min-h-screen bg-[#0B0F17] text-[#F8FAFC] flex flex-col">
      {/* 3-Zone Top Bar Contract */}
      <header className="h-[65px] px-6 border-b border-white/[0.08] bg-[#0B0F17] flex items-center justify-between gap-8 shrink-0">
        {/* Zone 1: Wordmark */}
        <button
          onClick={() => setActiveStage('brief')}
          className="font-display text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          CineForge
        </button>

        {/* Zone 2: Single-line Sequential Flow Navigation */}
        <nav className="flex items-center gap-6 text-sm font-medium overflow-x-auto">
          {stageNavItems.map((item) => {
            const isActive = activeStage === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveStage(item.id)}
                className={`py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 ${
                  isActive
                    ? 'border-[#E11D48] text-white'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <span>{item.label}</span>
                {item.meta && (
                  <span
                    className={`text-[11px] font-mono tabular-nums ${
                      isActive ? 'text-[#F59E0B]' : 'text-slate-500'
                    }`}
                  >
                    {item.meta}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Channel Connection Primary Trigger + Sign Out */}
        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={() => setShowChannelModal(true)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
          >
            <Youtube className="w-4 h-4 text-[#E11D48] shrink-0" />
            <span className="max-w-[160px] truncate">
              {activeChannel ? activeChannel.title : 'Connect Channels'}
            </span>
          </button>

          <button
            onClick={() => signOutPrimary()}
            title={`Sign out (${user.email})`}
            aria-label="Sign out"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Secondary Workspace Context Bar (Project, Links & AI Provider across all production steps) */}
      {activeStage !== 'analytics' && (
        <div className="px-6 py-2.5 border-b border-white/[0.08] bg-[#0E131D] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <span className="text-xs text-slate-400 shrink-0">Project:</span>
            <select
              value={activeProject?.id || ''}
              onChange={(e) => {
                const nextId = e.target.value;
                intentionalNewBriefRef.current = !nextId;
                setActiveProjectId(nextId);
                setConfirmDeleteProject(false);
              }}
              aria-label="Select video project"
              className="max-w-[240px] px-3 py-1.5 rounded-lg bg-[#121824] border border-white/10 text-xs font-medium text-white truncate focus:outline-none focus:border-[#E11D48]"
            >
              {!activeProjectId && (
                <option value="">New Brief (Unsaved Draft)</option>
              )}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleStartNewBrief}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-200 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New Brief
            </button>

            {activeProject && (
              <div className="flex items-center gap-0.5 bg-[#121824] p-0.5 rounded-lg border border-white/[0.08]">
                {(['16:9', '9:16'] as AspectRatio[]).map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() =>
                      updateProjectInfo(user.uid, activeProject.id, {
                        aspectRatio: ratio,
                      })
                    }
                    className={`px-2 py-1 rounded text-[11px] font-mono transition-colors ${
                      activeProject.aspectRatio === ratio
                        ? 'bg-[#182030] text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            )}

            {activeProject && (
              <button
                type="button"
                onClick={() => setConfirmDeleteProject((v) => !v)}
                aria-label="Delete project"
                className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}

            {untitledProjects.length > 0 && (
              <button
                type="button"
                onClick={handleCleanUntitledProjects}
                disabled={isCleaningUntitled}
                className="px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/25 text-[11px] text-red-300 whitespace-nowrap"
              >
                {isCleaningUntitled
                  ? 'Cleaning...'
                  : `Remove Untitled (${untitledProjects.length})`}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {activeProject && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const shareUrl = `${window.location.origin}/?project=${encodeURIComponent(activeProject.id)}`;
                    navigator.clipboard?.writeText(shareUrl).catch(() => undefined);
                    setCopiedTopProjectLink(true);
                    setTimeout(() => setCopiedTopProjectLink(false), 2000);
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs text-slate-200 whitespace-nowrap"
                >
                  {copiedTopProjectLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied Link
                    </>
                  ) : (
                    <>
                      <Link2 className="w-3.5 h-3.5 text-[#F59E0B]" />
                      Project Link
                      <Copy className="w-3 h-3 text-slate-400" />
                    </>
                  )}
                </button>

                <a
                  href={activeProject.flowProjectUrl || 'https://flow.google'}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs text-[#F59E0B] font-medium whitespace-nowrap"
                >
                  Google Flow
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </>
            )}

            <button
              type="button"
              onClick={() => setShowProviderModal(true)}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs text-slate-200 transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#F59E0B]" />
              <span className="max-w-[220px] truncate">{aiEngineSummary}</span>
            </button>
          </div>
        </div>
      )}

      {confirmDeleteProject && activeProject && activeStage !== 'analytics' && (
        <div className="px-6 py-2.5 bg-red-500/10 border-b border-red-500/30 flex items-center justify-between gap-4">
          <span className="text-xs text-red-200">
            Delete “{activeProject.title}” and all {scenes.length} scene steps?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmDeleteProject(false)}
              className="px-3 py-1 text-xs text-slate-300 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                await deleteProjectAndScenes(user.uid, activeProject.id);
                setConfirmDeleteProject(false);
              }}
              className="px-3 py-1 text-xs font-medium bg-red-600 hover:bg-red-500 text-white rounded-md"
            >
              Confirm Delete
            </button>
          </div>
        </div>
      )}

      {/* Active Stage Workspace */}
      <div className="flex-1 flex flex-col min-h-0">
        {activeStage === 'brief' && (
          <main className="flex-1 overflow-y-auto">
            <BriefView
              config={assistantConfig}
              activeProject={activeProject}
              scenes={scenes}
              characters={characters}
              onConfirmScenario={handleConfirmScenario}
              onSaveFlowLink={handleSaveFlowLink}
              onOpenProviders={() => setShowProviderModal(true)}
              onGoToCast={() => setActiveStage('cast')}
              onGoToProduce={() => setActiveStage('produce')}
              draftSignal={draftSignal}
            />
          </main>
        )}

        {activeStage === 'cast' && (
          <main className="flex-1 overflow-y-auto">
            <CharacterStudio
              userId={user.uid}
              activeProject={activeProject}
              scenes={scenes}
              characters={characters}
              assistantConfig={assistantConfig}
              onGoToBrief={() => setActiveStage('brief')}
              onGoToProduce={() => setActiveStage('produce')}
            />
          </main>
        )}

        {activeStage === 'produce' && (
          <SceneStudioView
            userId={user.uid}
            activeProject={activeProject}
            scenes={scenes}
            characters={characters}
            assistantConfig={assistantConfig}
            masterVideoUrl={currentMasterUrl}
            onMasterVideoRendered={(url) => {
              if (activeProject) {
                setMasterVideoUrls((prev) => ({
                  ...prev,
                  [activeProject.id]: url,
                }));
              }
            }}
            onOpenProviders={() => setShowProviderModal(true)}
            onGoToBrief={() => setActiveStage('brief')}
            onGoToCast={() => setActiveStage('cast')}
            onGoToPublish={() => setActiveStage('publish')}
          />
        )}

        {activeStage === 'publish' && (
          <main className="flex-1 overflow-y-auto">
            <PublishView
              userId={user.uid}
              project={activeProject}
              scenes={scenes}
              channels={channels}
              connectedAccounts={connectedAccounts}
              activeChannelId={activeChannelId}
              onSelectChannel={setActiveChannelId}
              onOpenChannelManager={() => setShowChannelModal(true)}
              assistantConfig={assistantConfig}
              masterVideoUrl={currentMasterUrl}
              onMasterVideoRendered={(url) => {
                if (activeProject) {
                  setMasterVideoUrls((prev) => ({
                    ...prev,
                    [activeProject.id]: url,
                  }));
                }
              }}
              onOpenProviders={() => setShowProviderModal(true)}
              onGoToProduce={() => setActiveStage('produce')}
              onGoToAnalytics={() => setActiveStage('analytics')}
            />
          </main>
        )}

        {activeStage === 'analytics' && (
          <main className="flex-1 overflow-y-auto">
            <AnalyticsView
              channels={channels}
              activeChannelId={activeChannelId}
              onSelectChannel={setActiveChannelId}
              onOpenChannelManager={() => setShowChannelModal(true)}
            />
          </main>
        )}
      </div>

      <ChannelManagerModal
        isOpen={showChannelModal}
        onClose={() => setShowChannelModal(false)}
        userId={user.uid}
        channels={channels}
        connectedAccounts={connectedAccounts}
        activeChannelId={activeChannelId}
        onSelectChannel={setActiveChannelId}
      />

      <ProviderSettingsModal
        isOpen={showProviderModal}
        onClose={() => setShowProviderModal(false)}
        config={assistantConfig}
        onUpdateConfig={handleUpdateAssistantConfig}
      />
    </div>
  );
}
