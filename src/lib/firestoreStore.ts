import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  AssistantConfig,
  StudioCharacter,
  StudioProject,
  StudioScene,
  YouTubeChannelProfile,
} from '../types/studio';
import { db, handleFirestoreError, OperationType } from './firebase';

function clampStr(val: string | undefined, max: number): string {
  return (val ?? '').slice(0, max);
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function toMillis(ts: unknown): number {
  if (ts && typeof ts === 'object' && 'toMillis' in ts) {
    const fn = (ts as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn.call(ts);
  }
  return Date.now();
}

export function subscribeProjects(
  userId: string,
  onData: (projects: StudioProject[]) => void
): () => void {
  const path = `users/${userId}/projects`;
  const q = query(collection(db, path), where('ownerId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as StudioProject)
        .sort((a, b) => toMillis(b.updatedAt) - toMillis(a.updatedAt));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeScenes(
  userId: string,
  projectId: string,
  onData: (scenes: StudioScene[]) => void
): () => void {
  const path = `users/${userId}/projects/${projectId}/scenes`;
  const q = query(collection(db, path), where('ownerId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as StudioScene)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeCharacters(
  userId: string,
  onData: (chars: StudioCharacter[]) => void
): () => void {
  const path = `users/${userId}/characters`;
  const q = query(collection(db, path), where('ownerId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as StudioCharacter)
        .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeChannels(
  userId: string,
  onData: (channels: YouTubeChannelProfile[]) => void
): () => void {
  const path = `users/${userId}/channels`;
  const q = query(collection(db, path), where('ownerId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }) as YouTubeChannelProfile)
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export function subscribeAssistantSettings(
  userId: string,
  onData: (config: Partial<AssistantConfig> | null) => void
): () => void {
  const path = `users/${userId}/settings`;
  const q = query(collection(db, path), where('ownerId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const defDoc =
        snap.docs.find((d) => d.id === 'default') || snap.docs[0];
      if (!defDoc) {
        onData(null);
        return;
      }
      const d = defDoc.data() as Partial<AssistantConfig>;
      onData({
        providerType: d.providerType || 'gemini',
        endpointUrl: d.endpointUrl || '',
        modelName: d.modelName || '',
        mediaEndpointUrl: d.mediaEndpointUrl || '',
      });
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function createProject(
  userId: string,
  input: {
    title: string;
    topic?: string;
    aspectRatio?: '16:9' | '9:16';
    targetChannelId?: string;
    characterIds?: string[];
    scenarioConfirmed?: boolean;
    flowProjectUrl?: string;
  },
  explicitId?: string
): Promise<string> {
  const projectId = explicitId || makeId('proj');
  const path = `users/${userId}/projects/${projectId}`;
  try {
    await setDoc(doc(db, path), {
      ownerId: userId,
      title: clampStr(input.title.trim() || 'Untitled Production', 140),
      topic: clampStr(input.topic, 1000),
      aspectRatio: input.aspectRatio === '9:16' ? '9:16' : '16:9',
      targetChannelId: clampStr(input.targetChannelId, 128),
      characterIds: (input.characterIds || [])
        .slice(0, 20)
        .map((id) => clampStr(id, 128))
        .filter(Boolean),
      scenarioConfirmed: Boolean(input.scenarioConfirmed),
      flowProjectUrl: clampStr(input.flowProjectUrl, 500),
      status: 'draft',
      youtubeTitle: clampStr(input.title.trim(), 120),
      youtubeDescription: '',
      youtubeKeywords: [],
      privacyStatus: 'private',
      uploadedVideoId: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return projectId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateProjectInfo(
  userId: string,
  projectId: string,
  patch: Partial<
    Pick<
      StudioProject,
      | 'title'
      | 'topic'
      | 'aspectRatio'
      | 'targetChannelId'
      | 'characterIds'
      | 'scenarioConfirmed'
      | 'flowProjectUrl'
      | 'status'
    >
  >
): Promise<void> {
  const path = `users/${userId}/projects/${projectId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.title !== undefined) clean.title = clampStr(patch.title, 140);
  if (patch.topic !== undefined) clean.topic = clampStr(patch.topic, 1000);
  if (patch.aspectRatio !== undefined) clean.aspectRatio = patch.aspectRatio;
  if (patch.targetChannelId !== undefined)
    clean.targetChannelId = clampStr(patch.targetChannelId, 128);
  if (patch.characterIds !== undefined)
    clean.characterIds = patch.characterIds
      .slice(0, 20)
      .map((id) => clampStr(id, 128))
      .filter(Boolean);
  if (patch.scenarioConfirmed !== undefined)
    clean.scenarioConfirmed = Boolean(patch.scenarioConfirmed);
  if (patch.flowProjectUrl !== undefined)
    clean.flowProjectUrl = clampStr(patch.flowProjectUrl, 500);
  if (patch.status !== undefined) clean.status = patch.status;
  try {
    await updateDoc(doc(db, path), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateProjectPublishDetails(
  userId: string,
  projectId: string,
  patch: Partial<
    Pick<
      StudioProject,
      | 'youtubeTitle'
      | 'youtubeDescription'
      | 'youtubeKeywords'
      | 'privacyStatus'
      | 'status'
      | 'uploadedVideoId'
      | 'targetChannelId'
    >
  >
): Promise<void> {
  const path = `users/${userId}/projects/${projectId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.youtubeTitle !== undefined)
    clean.youtubeTitle = clampStr(patch.youtubeTitle, 120);
  if (patch.youtubeDescription !== undefined)
    clean.youtubeDescription = clampStr(patch.youtubeDescription, 5000);
  if (patch.youtubeKeywords !== undefined)
    clean.youtubeKeywords = patch.youtubeKeywords
      .slice(0, 25)
      .map((k) => clampStr(k.trim(), 60))
      .filter(Boolean);
  if (patch.privacyStatus !== undefined) clean.privacyStatus = patch.privacyStatus;
  if (patch.status !== undefined) clean.status = patch.status;
  if (patch.uploadedVideoId !== undefined)
    clean.uploadedVideoId = clampStr(patch.uploadedVideoId, 64);
  if (patch.targetChannelId !== undefined)
    clean.targetChannelId = clampStr(patch.targetChannelId, 128);
  try {
    await updateDoc(doc(db, path), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteProjectAndScenes(
  userId: string,
  projectId: string
): Promise<void> {
  const scenesPath = `users/${userId}/projects/${projectId}/scenes`;
  const projPath = `users/${userId}/projects/${projectId}`;
  try {
    const snap = await getDocs(
      query(collection(db, scenesPath), where('ownerId', '==', userId))
    );
    for (const s of snap.docs) {
      await deleteDoc(doc(db, `${scenesPath}/${s.id}`));
    }
    await deleteDoc(doc(db, projPath));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, projPath);
  }
}

export async function createScene(
  userId: string,
  projectId: string,
  input: Omit<
    StudioScene,
    'id' | 'ownerId' | 'projectId' | 'createdAt' | 'updatedAt'
  >,
  explicitId?: string
): Promise<string> {
  const sceneId = explicitId || makeId('scn');
  const path = `users/${userId}/projects/${projectId}/scenes/${sceneId}`;
  try {
    await setDoc(doc(db, path), {
      ownerId: userId,
      projectId,
      order: Math.max(0, Math.min(500, Number(input.order || 0))),
      title: clampStr(input.title || 'Scene', 140),
      narrationText: clampStr(input.narrationText, 2000),
      characterIds: (input.characterIds || []).slice(0, 10).map((c) => clampStr(c, 128)),
      imagePrompt: clampStr(input.imagePrompt, 2000),
      imageUrl: clampStr(input.imageUrl, 2000),
      imageStatus: input.imageStatus || 'idle',
      voiceUrl: clampStr(input.voiceUrl, 2000),
      voiceStatus: input.voiceStatus || 'idle',
      motionStyle: clampStr(input.motionStyle || 'slow_dolly_in', 120),
      motionPrompt: clampStr(input.motionPrompt, 1000),
      videoUrl: clampStr(input.videoUrl, 2000),
      videoStatus: input.videoStatus || 'idle',
      durationSec: Math.max(1, Math.min(120, Number(input.durationSec || 6))),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return sceneId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateScene(
  userId: string,
  projectId: string,
  sceneId: string,
  patch: Partial<StudioScene>
): Promise<void> {
  const path = `users/${userId}/projects/${projectId}/scenes/${sceneId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.order !== undefined) clean.order = patch.order;
  if (patch.title !== undefined) clean.title = clampStr(patch.title, 140);
  if (patch.narrationText !== undefined)
    clean.narrationText = clampStr(patch.narrationText, 2000);
  if (patch.characterIds !== undefined)
    clean.characterIds = patch.characterIds.slice(0, 10).map((c) => clampStr(c, 128));
  if (patch.imagePrompt !== undefined)
    clean.imagePrompt = clampStr(patch.imagePrompt, 2000);
  if (patch.imageUrl !== undefined)
    clean.imageUrl = clampStr(patch.imageUrl, 2000);
  if (patch.imageStatus !== undefined) clean.imageStatus = patch.imageStatus;
  if (patch.voiceUrl !== undefined)
    clean.voiceUrl = clampStr(patch.voiceUrl, 2000);
  if (patch.voiceStatus !== undefined) clean.voiceStatus = patch.voiceStatus;
  if (patch.motionStyle !== undefined)
    clean.motionStyle = clampStr(patch.motionStyle, 120);
  if (patch.motionPrompt !== undefined)
    clean.motionPrompt = clampStr(patch.motionPrompt, 1000);
  if (patch.videoUrl !== undefined)
    clean.videoUrl = clampStr(patch.videoUrl, 2000);
  if (patch.videoStatus !== undefined) clean.videoStatus = patch.videoStatus;
  if (patch.durationSec !== undefined)
    clean.durationSec = Math.max(1, Math.min(120, Number(patch.durationSec)));
  try {
    await updateDoc(doc(db, path), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeScene(
  userId: string,
  projectId: string,
  sceneId: string
): Promise<void> {
  const path = `users/${userId}/projects/${projectId}/scenes/${sceneId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createCharacter(
  userId: string,
  input: Omit<
    StudioCharacter,
    'id' | 'ownerId' | 'createdAt' | 'updatedAt'
  >,
  explicitId?: string
): Promise<string> {
  const charId = explicitId || makeId('chr');
  const path = `users/${userId}/characters/${charId}`;
  try {
    await setDoc(doc(db, path), {
      ownerId: userId,
      name: clampStr(input.name || 'Character', 80),
      role: clampStr(input.role, 120),
      visualPrompt: clampStr(input.visualPrompt, 2000),
      voiceName: clampStr(input.voiceName || 'Kore', 40),
      voiceStyle: clampStr(input.voiceStyle, 300),
      referenceImageUrl: clampStr(input.referenceImageUrl, 2000),
      bodyImageUrl: clampStr(input.bodyImageUrl, 2000),
      sampleAudioUrl: clampStr(input.sampleAudioUrl, 2000),
      status: input.status || 'pending_review',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return charId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateCharacter(
  userId: string,
  characterId: string,
  patch: Partial<StudioCharacter>
): Promise<void> {
  const path = `users/${userId}/characters/${characterId}`;
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.name !== undefined) clean.name = clampStr(patch.name, 80);
  if (patch.role !== undefined) clean.role = clampStr(patch.role, 120);
  if (patch.visualPrompt !== undefined)
    clean.visualPrompt = clampStr(patch.visualPrompt, 2000);
  if (patch.voiceName !== undefined) clean.voiceName = clampStr(patch.voiceName, 40);
  if (patch.voiceStyle !== undefined)
    clean.voiceStyle = clampStr(patch.voiceStyle, 300);
  if (patch.referenceImageUrl !== undefined)
    clean.referenceImageUrl = clampStr(patch.referenceImageUrl, 2000);
  if (patch.bodyImageUrl !== undefined)
    clean.bodyImageUrl = clampStr(patch.bodyImageUrl, 2000);
  if (patch.sampleAudioUrl !== undefined)
    clean.sampleAudioUrl = clampStr(patch.sampleAudioUrl, 2000);
  if (patch.status !== undefined) clean.status = patch.status;
  try {
    await updateDoc(doc(db, path), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function removeCharacter(
  userId: string,
  characterId: string
): Promise<void> {
  const path = `users/${userId}/characters/${characterId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function upsertChannelProfile(
  userId: string,
  channel: Omit<YouTubeChannelProfile, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<void> {
  const safeDocId = channel.channelId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${userId}/channels/${safeDocId}`;
  try {
    const existingSnap = await getDocs(
      query(
        collection(db, `users/${userId}/channels`),
        where('ownerId', '==', userId)
      )
    );
    const alreadyExists = existingSnap.docs.some((d) => d.id === safeDocId);
    if (alreadyExists) {
      await updateDoc(doc(db, path), {
        accountEmail: clampStr(channel.accountEmail, 200),
        title: clampStr(channel.title, 160),
        handle: clampStr(channel.handle, 100),
        thumbnailUrl: clampStr(channel.thumbnailUrl, 1000),
        subscriberCount: Math.max(0, Number(channel.subscriberCount || 0)),
        videoCount: Math.max(0, Number(channel.videoCount || 0)),
        defaultPrivacy: channel.defaultPrivacy || 'private',
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, path), {
        ownerId: userId,
        channelId: clampStr(channel.channelId, 128),
        accountEmail: clampStr(channel.accountEmail, 200),
        title: clampStr(channel.title, 160),
        handle: clampStr(channel.handle, 100),
        thumbnailUrl: clampStr(channel.thumbnailUrl, 1000),
        subscriberCount: Math.max(0, Number(channel.subscriberCount || 0)),
        videoCount: Math.max(0, Number(channel.videoCount || 0)),
        defaultPrivacy: channel.defaultPrivacy || 'private',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function removeChannelProfile(
  userId: string,
  docId: string
): Promise<void> {
  const path = `users/${userId}/channels/${docId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveAssistantSettings(
  userId: string,
  config: AssistantConfig
): Promise<void> {
  const path = `users/${userId}/settings/default`;
  try {
    const snap = await getDocs(
      query(
        collection(db, `users/${userId}/settings`),
        where('ownerId', '==', userId)
      )
    );
    const exists = snap.docs.some((d) => d.id === 'default');
    if (exists) {
      await updateDoc(doc(db, path), {
        providerType: config.providerType,
        endpointUrl: clampStr(config.endpointUrl, 500),
        modelName: clampStr(config.modelName, 120),
        mediaEndpointUrl: clampStr(config.mediaEndpointUrl, 500),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(doc(db, path), {
        ownerId: userId,
        providerType: config.providerType,
        endpointUrl: clampStr(config.endpointUrl, 500),
        modelName: clampStr(config.modelName, 120),
        mediaEndpointUrl: clampStr(config.mediaEndpointUrl, 500),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function seedStarterWorkspaceIfEmpty(
  userId: string
): Promise<void> {
  const projPath = `users/${userId}/projects`;
  try {
    const existing = await getDocs(
      query(collection(db, projPath), where('ownerId', '==', userId))
    );
    if (!existing.empty) return;

    const charId = await createCharacter(userId, {
      name: 'Dr. Maya Vance',
      role: 'Orbital Systems Commander',
      visualPrompt:
        'Aerospace engineer in dark charcoal flight jacket with warm amber rim lighting, Leica 50mm documentary portrait',
      voiceName: 'Kore',
      voiceStyle: 'Calm, authoritative documentary narrator',
      referenceImageUrl: '/src/assets/images/starter_character_maya_1795852192804.jpg',
      sampleAudioUrl: '',
      status: 'confirmed',
    });

    const projectId = await createProject(userId, {
      title: 'Orbital Horizons: Inside Tomorrow’s Stations',
      topic: 'How next-generation commercial orbital stations are replacing legacy space labs.',
      aspectRatio: '16:9',
      characterIds: [charId],
      scenarioConfirmed: true,
    });

    await createScene(userId, projectId, {
      order: 0,
      title: '01. Dawn Over Low Earth Orbit',
      narrationText:
        'Four hundred kilometers above Earth, a new generation of orbital stations is quietly taking shape.',
      characterIds: [],
      imagePrompt:
        'Wide-angle cinema still of an orbital research station floating above Earth sunrise horizon, anamorphic lens',
      imageUrl: '/src/assets/images/starter_scene_orbit_1795852192905.jpg',
      imageStatus: 'confirmed',
      voiceUrl: '',
      voiceStatus: 'idle',
      motionStyle: 'slow_dolly_in',
      motionPrompt: 'Slow orbital drift toward the solar arrays as sunrise flares',
      videoUrl: '',
      videoStatus: 'idle',
      durationSec: 6,
    });

    await createScene(userId, projectId, {
      order: 1,
      title: '02. Inside the Observation Deck',
      narrationText:
        'Inside the observation module, Commander Maya Vance reviews telemetry before the morning docking window.',
      characterIds: [charId],
      imagePrompt:
        'Atmospheric documentary frame inside a dark spacecraft observation deck with warm amber instrument glow and Commander Maya Vance looking out at Earth',
      imageUrl: '/src/assets/images/starter_scene_cockpit_1795852194099.jpg',
      imageStatus: 'confirmed',
      voiceUrl: '',
      voiceStatus: 'idle',
      motionStyle: 'pan_right',
      motionPrompt: 'Gentle horizontal pan across the console reflections toward the viewport',
      videoUrl: '',
      videoStatus: 'idle',
      durationSec: 6,
    });
  } catch (err) {
    console.warn('Starter workspace seed skipped:', err);
  }
}
