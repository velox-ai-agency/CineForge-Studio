import { AspectRatio, MotionStyle } from '../types/studio';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
    img.src = src;
  });
}

function drawSceneFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  width: number,
  height: number,
  progress: number,
  motionStyle: MotionStyle,
  subtitle?: string
) {
  ctx.fillStyle = '#070A10';
  ctx.fillRect(0, 0, width, height);

  // Smooth ease-in-out
  const ease = 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, progress)));

  let scale = 1.06;
  let offsetX = 0;
  let offsetY = 0;

  switch (motionStyle) {
    case 'slow_dolly_in':
      scale = 1.0 + 0.12 * ease;
      break;
    case 'pan_left':
      scale = 1.14;
      offsetX = (0.5 - ease) * (width * 0.09);
      break;
    case 'pan_right':
      scale = 1.14;
      offsetX = (ease - 0.5) * (width * 0.09);
      break;
    case 'ken_burns_drift':
      scale = 1.04 + 0.1 * ease;
      offsetX = (ease - 0.5) * (width * 0.06);
      offsetY = (0.5 - ease) * (height * 0.04);
      break;
    case 'dramatic_reveal':
      scale = 1.18 - 0.14 * ease;
      break;
  }

  const imgAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const canvasAspect = width / height;

  let drawW = width * scale;
  let drawH = height * scale;
  if (imgAspect > canvasAspect) {
    drawH = height * scale;
    drawW = drawH * imgAspect;
  } else {
    drawW = width * scale;
    drawH = drawW / imgAspect;
  }

  const dx = (width - drawW) / 2 + offsetX;
  const dy = (height - drawH) / 2 + offsetY;
  ctx.drawImage(img, dx, dy, drawW, drawH);

  // Subtle cinema vignette
  const grad = ctx.createRadialGradient(
    width / 2,
    height / 2,
    Math.min(width, height) * 0.35,
    width / 2,
    height / 2,
    Math.max(width, height) * 0.75
  );
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.42)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Fade in/out edges
  if (progress < 0.06) {
    ctx.fillStyle = `rgba(0,0,0,${1 - progress / 0.06})`;
    ctx.fillRect(0, 0, width, height);
  } else if (progress > 0.94) {
    ctx.fillStyle = `rgba(0,0,0,${(progress - 0.94) / 0.06})`;
    ctx.fillRect(0, 0, width, height);
  }

  // Crisp bottom subtitle band when narration is provided
  if (subtitle?.trim()) {
    const padX = Math.round(width * 0.08);
    const fontSize = width > height ? 26 : 24;
    ctx.font = `600 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    const words = subtitle.trim().split(/\s+/);
    const lines: string[] = [];
    let currentLine = '';
    const maxW = width - padX * 2;

    for (const word of words) {
      const test = currentLine ? `${currentLine} ${word}` : word;
      if (ctx.measureText(test).width > maxW && currentLine) {
        lines.push(currentLine);
        currentLine = word;
      } else {
        currentLine = test;
      }
    }
    if (currentLine) lines.push(currentLine);
    const visibleLines = lines.slice(0, 3);

    const lineHeight = fontSize * 1.35;
    const boxH = visibleLines.length * lineHeight + 24;
    const boxY = height - boxH - 28;

    ctx.fillStyle = 'rgba(11, 15, 23, 0.72)';
    ctx.fillRect(padX - 16, boxY, width - (padX - 16) * 2, boxH);

    ctx.fillStyle = '#F8FAFC';
    visibleLines.forEach((line, idx) => {
      ctx.fillText(
        line,
        width / 2,
        boxY + 14 + (idx + 1) * lineHeight - 6
      );
    });
  }
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to encode video blob.'));
    reader.readAsDataURL(blob);
  });
}

async function uploadMediaBlob(blob: Blob, prefix: string): Promise<string> {
  const dataUrl = await blobToDataUrl(blob);
  const res = await fetch('/api/media/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl, prefix }),
  });
  const data = (await res.json()) as { url?: string; error?: string };
  if (!res.ok || !data.url) {
    throw new Error(data.error || 'Failed to upload rendered video.');
  }
  return data.url;
}

export interface ClipInput {
  imageUrl: string;
  voiceUrl?: string;
  motionStyle: MotionStyle;
  durationSec: number;
  narrationText?: string;
}

export async function renderAnimatedClipsToVideo(
  clips: ClipInput[],
  aspectRatio: AspectRatio,
  prefix: string,
  onProgress?: (pct: number, label: string) => void
): Promise<{ serverUrl: string; blob: Blob }> {
  if (clips.length === 0) {
    throw new Error('At least one confirmed image scene is required to render.');
  }

  const width = aspectRatio === '9:16' ? 720 : 1280;
  const height = aspectRatio === '9:16' ? 1280 : 720;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable.');

  // Preload images & optional audio buffers
  onProgress?.(5, 'Loading scene frames & audio tracks...');
  const loadedImages = await Promise.all(clips.map((c) => loadImage(c.imageUrl)));

  const audioCtx = new AudioContext();
  const dest = audioCtx.createMediaStreamDestination();
  const audioBuffers: Array<AudioBuffer | null> = [];

  for (const clip of clips) {
    if (clip.voiceUrl) {
      try {
        const res = await fetch(clip.voiceUrl);
        const arr = await res.arrayBuffer();
        const decoded = await audioCtx.decodeAudioData(arr);
        audioBuffers.push(decoded);
      } catch {
        audioBuffers.push(null);
      }
    } else {
      audioBuffers.push(null);
    }
  }

  // Compute exact clip durations (match voiceover length if longer)
  const clipDurations = clips.map((clip, i) => {
    const audioDur = audioBuffers[i]?.duration || 0;
    return Math.max(clip.durationSec || 5, Math.ceil(audioDur + 0.4));
  });
  const totalSec = clipDurations.reduce((a, b) => a + b, 0);

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
    ? 'video/webm;codecs=vp9,opus'
    : MediaRecorder.isTypeSupported('video/webm')
      ? 'video/webm'
      : '';

  const recorder = new MediaRecorder(
    combinedStream,
    mimeType ? { mimeType, videoBitsPerSecond: 3_500_000 } : undefined
  );

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  const recordingFinished = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
    };
    recorder.onerror = () => reject(new Error('Video recording failed.'));
  });

  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  recorder.start(250);

  // Render scene by scene sequentially
  let elapsedOffset = 0;
  for (let idx = 0; idx < clips.length; idx++) {
    const clip = clips[idx];
    const img = loadedImages[idx];
    const audioBuf = audioBuffers[idx];
    const durSec = clipDurations[idx];
    const durMs = durSec * 1000;

    if (audioBuf) {
      const src = audioCtx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(dest);
      src.start();
    }

    const startTime = performance.now();
    await new Promise<void>((resolve) => {
      function tick(now: number) {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / durMs);
        drawSceneFrame(
          ctx!,
          img,
          width,
          height,
          progress,
          clip.motionStyle,
          clip.narrationText
        );

        const globalPct = Math.min(
          92,
          Math.round(((elapsedOffset + (elapsed / 1000)) / totalSec) * 85) + 8
        );
        onProgress?.(
          globalPct,
          `Animating scene ${idx + 1} of ${clips.length}...`
        );

        if (elapsed < durMs) {
          requestAnimationFrame(tick);
        } else {
          resolve();
        }
      }
      requestAnimationFrame(tick);
    });

    elapsedOffset += durSec;
  }

  recorder.stop();
  const blob = await recordingFinished;
  await audioCtx.close().catch(() => undefined);

  onProgress?.(95, 'Saving rendered video to studio storage...');
  const serverUrl = await uploadMediaBlob(blob, prefix);
  onProgress?.(100, 'Video ready');
  return { serverUrl, blob };
}
