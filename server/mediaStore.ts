import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const MEDIA_DIR = path.resolve(process.cwd(), '.cineforge-media');

export function ensureMediaDir(): void {
  if (!fs.existsSync(MEDIA_DIR)) {
    fs.mkdirSync(MEDIA_DIR, { recursive: true });
  }
}

const SAFE_FILENAME_RE = /^[a-zA-Z0-9_-]{4,80}\.(png|jpg|jpeg|svg|wav|webm|mp4)$/;

export function saveMediaBuffer(
  buffer: Buffer,
  ext: 'png' | 'jpg' | 'svg' | 'wav' | 'webm' | 'mp4',
  prefix = 'asset'
): { filename: string; url: string; filePath: string } {
  ensureMediaDir();
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'asset';
  const id = crypto.randomBytes(8).toString('hex');
  const filename = `${safePrefix}_${Date.now()}_${id}.${ext}`;
  const filePath = resolveSafeMediaPath(filename);
  fs.writeFileSync(filePath, buffer);
  return {
    filename,
    url: `/api/media/${filename}`,
    filePath,
  };
}

export function resolveSafeMediaPath(filename: string): string {
  ensureMediaDir();
  if (!SAFE_FILENAME_RE.test(filename)) {
    throw new Error('Invalid media filename');
  }
  const resolved = path.resolve(MEDIA_DIR, filename);
  if (!resolved.startsWith(MEDIA_DIR + path.sep)) {
    throw new Error('Path traversal blocked');
  }
  return resolved;
}

export function readMediaBufferIfExists(localUrl: string): {
  buffer: Buffer;
  mimeType: string;
} | null {
  try {
    if (localUrl.startsWith('/api/media/')) {
      const filename = localUrl.slice('/api/media/'.length);
      const filePath = resolveSafeMediaPath(filename);
      if (!fs.existsSync(filePath)) return null;
      const ext = path.extname(filename).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.wav': 'audio/wav',
        '.webm': 'video/webm',
        '.mp4': 'video/mp4',
      };
      return {
        buffer: fs.readFileSync(filePath),
        mimeType: mimeMap[ext] || 'application/octet-stream',
      };
    }

    if (localUrl.startsWith('/src/assets/images/')) {
      const assetsDir = path.resolve(process.cwd(), 'src', 'assets', 'images');
      const filename = path.basename(localUrl);
      const resolved = path.resolve(assetsDir, filename);
      if (!resolved.startsWith(assetsDir + path.sep) || !fs.existsSync(resolved)) {
        return null;
      }
      return {
        buffer: fs.readFileSync(resolved),
        mimeType: filename.endsWith('.png') ? 'image/png' : 'image/jpeg',
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function deleteMediaByUrl(localUrl: string): boolean {
  try {
    if (!localUrl.startsWith('/api/media/')) return false;
    const filename = localUrl.slice('/api/media/'.length);
    const filePath = resolveSafeMediaPath(filename);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
