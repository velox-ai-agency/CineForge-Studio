import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  User,
} from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { ConnectedAccountToken } from '../types/studio';

const app: FirebaseApp = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);

const databaseId =
  (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId ||
  'ai-studio-135b61b5-8b44-464d-a0b0-fd3d47fd966c';

export const db = getFirestore(app, databaseId);
export const auth = getAuth(app);

// Secondary app instance used strictly to authorize additional Google Accounts
// for YouTube channels without replacing the user's primary Firestore session.
const secondaryApp: FirebaseApp =
  getApps().find((a) => a.name === 'youtube-account-linker') ||
  initializeApp(firebaseConfig, 'youtube-account-linker');
const secondaryAuth = getAuth(secondaryApp);

export const YOUTUBE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

function createYouTubeGoogleProvider(forceSelectAccount = false) {
  const provider = new GoogleAuthProvider();
  for (const scope of YOUTUBE_SCOPES) {
    provider.addScope(scope);
  }
  if (forceSelectAccount) {
    provider.setCustomParameters({ prompt: 'select_account' });
  }
  return provider;
}

// Strict in-memory token vaults (never stored in localStorage/sessionStorage/Firestore)
const accountTokenVault = new Map<string, ConnectedAccountToken>();
const channelTokenVault = new Map<string, string>();
let vaultListeners: Array<() => void> = [];

function notifyVaultChange() {
  for (const listener of vaultListeners) {
    listener();
  }
}

export function subscribeTokenVault(cb: () => void): () => void {
  vaultListeners.push(cb);
  return () => {
    vaultListeners = vaultListeners.filter((l) => l !== cb);
  };
}

export function getConnectedAccounts(): ConnectedAccountToken[] {
  return Array.from(accountTokenVault.values());
}

export function registerChannelTokens(
  channelIds: string[],
  accessToken: string
) {
  for (const id of channelIds) {
    if (id) channelTokenVault.set(id, accessToken);
  }
  notifyVaultChange();
}

export function getTokenForChannel(
  channelId: string,
  email: string
): string | null {
  return (
    channelTokenVault.get(channelId) ||
    accountTokenVault.get(email.toLowerCase())?.accessToken ||
    null
  );
}

export function getTokenForAccountEmail(email: string): string | null {
  const entry = accountTokenVault.get(email.toLowerCase());
  return entry?.accessToken || null;
}

export function clearTokenVault() {
  accountTokenVault.clear();
  channelTokenVault.clear();
  notifyVaultChange();
}

export async function testFirestoreConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error(
        'Please check your Firebase configuration: client appears offline.'
      );
    }
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function initPrimaryAuth(
  onUserChanged: (user: User | null) => void
): () => void {
  return onAuthStateChanged(auth, (user) => {
    if (!user) {
      clearTokenVault();
    }
    onUserChanged(user);
  });
}

export async function signInPrimaryGoogleAccount(): Promise<{
  user: User;
  accessToken: string;
}> {
  const provider = createYouTubeGoogleProvider(false);
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;
  if (!accessToken) {
    throw new Error('Could not obtain Google access token during sign-in.');
  }
  const email = (result.user.email || '').toLowerCase();
  if (email) {
    accountTokenVault.set(email, {
      email,
      displayName: result.user.displayName || email,
      photoURL: result.user.photoURL || '',
      accessToken,
      connectedAt: Date.now(),
    });
    notifyVaultChange();
  }
  return { user: result.user, accessToken };
}

export async function connectAdditionalGoogleAccount(): Promise<ConnectedAccountToken> {
  const provider = createYouTubeGoogleProvider(true);
  const result = await signInWithPopup(secondaryAuth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const accessToken = credential?.accessToken;
  const email = (result.user.email || '').toLowerCase();
  const displayName = result.user.displayName || email || 'Google Account';
  const photoURL = result.user.photoURL || '';

  // Immediately clear secondary auth session so primary Firestore auth stays untouched
  await secondaryAuth.signOut().catch(() => undefined);

  if (!accessToken || !email) {
    throw new Error('Failed to retrieve Google OAuth token for selected account.');
  }

  const entry: ConnectedAccountToken = {
    email,
    displayName,
    photoURL,
    accessToken,
    connectedAt: Date.now(),
  };
  accountTokenVault.set(email, entry);
  notifyVaultChange();
  return entry;
}

export async function signOutPrimary(): Promise<void> {
  await auth.signOut();
  clearTokenVault();
}
