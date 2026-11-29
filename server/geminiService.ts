import { GoogleGenAI, Type } from '@google/genai';
import { readMediaBufferIfExists, saveMediaBuffer } from './mediaStore.ts';

function createGeminiClient(apiKeyOverride?: string): GoogleGenAI {
  const apiKey = apiKeyOverride?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add a Gemini API key under Providers or in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolveGeminiKeys(apiKey?: string, apiKeys?: string[]): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  const push = (k?: string) => {
    const clean = (k || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      list.push(clean);
    }
  };
  for (const k of apiKeys || []) push(k);
  push(apiKey);
  push(process.env.GEMINI_API_KEY);
  return list;
}

function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('quota') ||
    msg.toLowerCase().includes('rate limit')
  );
}

function isAuthKeyError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('401') ||
    msg.includes('403')
  );
}

function formatGeminiError(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (isQuotaError(err)) {
    const isZeroLimit =
      raw.includes('limit: 0') || raw.includes('"quotaValue":"0"');
    const detailHint = isZeroLimit
      ? 'This API key currently has zero free-tier quota for that Gemini model.'
      : 'Free-tier per-minute or daily quota reached (429).';
    return new Error(
      `${detailHint} Wait 30–60s to retry, add another key or switch Providers (OpenRouter / Groq / Cerebras / Local LLM), or update GEMINI_API_KEY in Settings > Secrets.`
    );
  }
  if (isAuthKeyError(err)) {
    return new Error(
      'Gemini API key is invalid or unauthorized. Check your key under Providers or GEMINI_API_KEY in Settings > Secrets.'
    );
  }
  return err instanceof Error ? err : new Error(raw);
}

async function runWithGeminiKeyPool<T>(
  keyParams: { apiKey?: string; apiKeys?: string[] },
  fn: (ai: GoogleGenAI) => Promise<T>,
  fallbackFn?: (ai: GoogleGenAI) => Promise<T>
): Promise<T> {
  const keys = resolveGeminiKeys(keyParams.apiKey, keyParams.apiKeys);
  if (keys.length === 0) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add a Gemini API key under Providers or in Settings > Secrets.'
    );
  }

  let lastErr: unknown;
  for (let i = 0; i < keys.length; i++) {
    const ai = createGeminiClient(keys[i]);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await fn(ai);
        } catch (err) {
          lastErr = err;
          if (!isQuotaError(err)) {
            throw err;
          }
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 1400));
          }
        }
      }
      if (fallbackFn) {
        return await fallbackFn(ai);
      }
    } catch (err) {
      lastErr = err;
      if ((isQuotaError(err) || isAuthKeyError(err)) && i < keys.length - 1) {
        continue;
      }
      throw formatGeminiError(err);
    }
  }

  throw formatGeminiError(lastErr);
}

export async function testGeminiApiKey(apiKeyOverride?: string): Promise<{
  ok: boolean;
  status?: number;
  latencyMs: number;
  message: string;
}> {
  const started = Date.now();
  const key = apiKeyOverride?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    return {
      ok: false,
      status: 400,
      latencyMs: Date.now() - started,
      message:
        'No Gemini API key provided. Enter a key or configure GEMINI_API_KEY in Settings > Secrets.',
    };
  }
  try {
    const ai = createGeminiClient(key);
    await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: 'Reply with OK',
      config: { maxOutputTokens: 8 },
    });
    const latencyMs = Date.now() - started;
    return {
      ok: true,
      status: 200,
      latencyMs,
      message: `Verified gemini-4-hydrogen (${latencyMs}ms)`,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    if (isQuotaError(err)) {
      try {
        const ai = createGeminiClient(key);
        await ai.models.generateContent({
          model: 'gemini-3.1-flash-lite',
          contents: 'Reply with OK',
          config: { maxOutputTokens: 8 },
        });
        const fbLatency = Date.now() - started;
        return {
          ok: true,
          status: 200,
          latencyMs: fbLatency,
          message: `Verified gemini-3.1-flash-lite fallback (${fbLatency}ms)`,
        };
      } catch (fbErr) {
        return {
          ok: false,
          status: 429,
          latencyMs: Date.now() - started,
          message: formatGeminiError(fbErr).message,
        };
      }
    }
    return {
      ok: false,
      status: isAuthKeyError(err) ? 401 : 500,
      latencyMs,
      message: formatGeminiError(err).message,
    };
  }
}

export async function discoverTrendingTopics(
  niche: string,
  keyParams: { apiKey?: string; apiKeys?: string[] } = {}
) {
  const prompt = `Find 4 timely, high-retention YouTube video topics trending right now in the "${niche || 'AI & Technology'}" niche.
For each topic, summarize why viewers are searching for it now, a crisp video title angle, an opening 5-second hook, and whether it fits 16:9 widescreen or 9:16 Shorts.`;

  const response = await runWithGeminiKeyPool(
    keyParams,
    (ai) =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          tools: [{ googleSearch: {} }],
          systemInstruction:
            'You are a YouTube growth strategist. Always base trends on live search results and return ONLY a valid JSON array matching: [{"title":"...","angle":"...","hook":"...","suggestedFormat":"16:9"|"9:16","audienceReason":"..."}]. Do not wrap in markdown.',
        },
      }),
    (ai) =>
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: prompt,
        config: {
          systemInstruction:
            'You are a YouTube growth strategist. Return ONLY a valid JSON array of 4 high-retention YouTube topics matching: [{"title":"...","angle":"...","hook":"...","suggestedFormat":"16:9"|"9:16","audienceReason":"..."}]. Do not wrap in markdown.',
        },
      })
  );

  const groundingChunks =
    response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const sources = groundingChunks
    .map((chunk) => chunk.web)
    .filter((w): w is { uri: string; title: string } => Boolean(w?.uri))
    .slice(0, 6);

  const rawText = (response.text ?? '[]').trim();
  const jsonMatch =
    rawText.match(/```json\s*([\s\S]*?)\s*```/) ||
    rawText.match(/(\[[\s\S]*\])/);
  const jsonStr = jsonMatch ? jsonMatch[1] : rawText;

  let parsed: Array<{
    title: string;
    angle: string;
    hook: string;
    suggestedFormat: '16:9' | '9:16';
    audienceReason: string;
  }> = [];

  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    throw new Error('Could not parse trending topics from Gemini response.');
  }

  return parsed.slice(0, 4).map((item) => ({
    ...item,
    suggestedFormat: item.suggestedFormat === '9:16' ? '9:16' : '16:9',
    sources,
  }));
}

export async function chatWithDirector(params: {
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  projectContext?: string;
  apiKey?: string;
  apiKeys?: string[];
}) {
  const systemInstruction = `You are CineForge Director, an expert YouTube showrunner and visual storytelling assistant.
Help the creator brainstorm topics, refine characters, and write or edit scene-by-scene video scenarios.
CRITICAL: Whenever the user asks to plan, script, build, add, modify, or delete characters, scenes, or voiceover lines in the scenario, include a concise creative summary AND output the COMPLETE updated scenario as a JSON block wrapped in \`\`\`json ... \`\`\` with the exact structure:
{
  "title": "Project Title",
  "topic": "1-sentence premise",
  "aspectRatio": "16:9",
  "characters": [
    { "name": "Name", "role": "Host / Narrator / Subject", "visualPrompt": "Detailed appearance and wardrobe prompt", "voiceName": "Kore", "voiceStyle": "Calm, authoritative documentary voice" }
  ],
  "scenes": [
    { "title": "Scene 1 Hook", "narrationText": "Spoken voiceover script for this scene", "characterNames": ["Name"], "imagePrompt": "Detailed visual scene description", "motionStyle": "slow_dolly_in", "motionPrompt": "Subtle camera push-in with ambient particles", "durationSec": 6 }
  ]
}
Valid voiceName values: "Puck", "Charon", "Kore", "Fenrir", "Zephyr".
Valid motionStyle values: "slow_dolly_in", "pan_left", "pan_right", "ken_burns_drift", "dramatic_reveal".
${params.projectContext ? `\nCurrent Scenario Context:\n${params.projectContext}` : ''}`;

  const contents = params.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const response = await runWithGeminiKeyPool(
    params,
    (ai) =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          tools: [{ googleSearch: {} }],
        },
      }),
    (ai) =>
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents,
        config: { systemInstruction },
      })
  );

  return {
    text: response.text ?? 'No response generated.',
  };
}

export async function generateStructuredStoryboard(params: {
  topic: string;
  aspectRatio: '16:9' | '9:16';
  sceneCount: number;
  styleNotes?: string;
  apiKey?: string;
  apiKeys?: string[];
}) {
  const makeRequest = (ai: GoogleGenAI, model: string) =>
    ai.models.generateContent({
      model,
      contents: `Create a ${params.sceneCount}-scene YouTube video production plan for this topic: "${params.topic}".
Aspect ratio: ${params.aspectRatio}. ${params.styleNotes ? `Style notes: ${params.styleNotes}` : ''}
Include 1 to 3 memorable characters with voice personas and ${params.sceneCount} sequential scenes.`,
      config: {
        systemInstruction:
          'You are a film director and YouTube producer. Write punchy narration, consistent character visual descriptions, and vivid cinematic image prompts.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            topic: { type: Type.STRING },
            characters: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  role: { type: Type.STRING },
                  visualPrompt: { type: Type.STRING },
                  voiceName: { type: Type.STRING },
                  voiceStyle: { type: Type.STRING },
                },
                required: [
                  'name',
                  'role',
                  'visualPrompt',
                  'voiceName',
                  'voiceStyle',
                ],
              },
            },
            scenes: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  narrationText: { type: Type.STRING },
                  characterNames: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  imagePrompt: { type: Type.STRING },
                  motionStyle: { type: Type.STRING },
                  motionPrompt: { type: Type.STRING },
                  durationSec: { type: Type.NUMBER },
                },
                required: [
                  'title',
                  'narrationText',
                  'characterNames',
                  'imagePrompt',
                  'motionStyle',
                  'motionPrompt',
                  'durationSec',
                ],
              },
            },
          },
          required: ['title', 'topic', 'characters', 'scenes'],
        },
      },
    });

  const response = await runWithGeminiKeyPool(
    params,
    (ai) => makeRequest(ai, 'gemini-4-hydrogen'),
    (ai) => makeRequest(ai, 'gemini-3.1-flash-lite')
  );

  return JSON.parse((response.text ?? '{}').trim());
}

export async function regenerateSingleScene(params: {
  projectTitle: string;
  topic: string;
  aspectRatio: '16:9' | '9:16';
  characters: Array<{ name: string; role: string; visualPrompt: string }>;
  sceneIndex: number;
  currentScene: {
    title: string;
    narrationText: string;
    characterNames: string[];
    imagePrompt: string;
    motionStyle: string;
    motionPrompt: string;
    durationSec: number;
  };
  instruction?: string;
  apiKey?: string;
  apiKeys?: string[];
}) {
  const charList =
    params.characters.length > 0
      ? params.characters
          .map((c) => `- ${c.name} (${c.role}): ${c.visualPrompt}`)
          .join('\n')
      : 'No named characters';

  const makeRequest = (ai: GoogleGenAI, model: string) =>
    ai.models.generateContent({
      model,
      contents: `Regenerate ONLY Scene ${params.sceneIndex + 1} for video "${params.projectTitle}" (${params.aspectRatio}).
Topic: ${params.topic}
Available Characters:\n${charList}
Previous Scene ${params.sceneIndex + 1}: ${JSON.stringify(params.currentScene)}
${params.instruction?.trim() ? `Creator Instruction: ${params.instruction.trim()}` : 'Produce a fresh, more compelling alternative for this scene while keeping continuity with the story and characters.'}`,
      config: {
        systemInstruction:
          'Return a single JSON scene object with title, narrationText (spoken voiceover script), characterNames (array of matching character names), imagePrompt (vivid visual scene description), motionStyle (slow_dolly_in|pan_left|pan_right|ken_burns_drift|dramatic_reveal), motionPrompt, durationSec (4-15).',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            narrationText: { type: Type.STRING },
            characterNames: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            imagePrompt: { type: Type.STRING },
            motionStyle: { type: Type.STRING },
            motionPrompt: { type: Type.STRING },
            durationSec: { type: Type.NUMBER },
          },
          required: [
            'title',
            'narrationText',
            'characterNames',
            'imagePrompt',
            'motionStyle',
            'motionPrompt',
            'durationSec',
          ],
        },
      },
    });

  const response = await runWithGeminiKeyPool(
    params,
    (ai) => makeRequest(ai, 'gemini-4-hydrogen'),
    (ai) => makeRequest(ai, 'gemini-3.1-flash-lite')
  );

  return JSON.parse((response.text ?? '{}').trim());
}

/**
 * Free-tier SVG cinematic illustration generator via Gemini 4 Hydrogen / 3.1 Flash Lite.
 * Inspects confirmed character reference images (when available) as multimodal parts
 * so character colors, wardrobe, and silhouette stay consistent across scenes.
 */
export async function generateVisualSvgArtwork(params: {
  kind: 'character' | 'scene';
  prompt: string;
  title: string;
  aspectRatio: '16:9' | '9:16' | '1:1';
  characterReferenceUrls?: string[];
  characterDescriptions?: string[];
  apiKey?: string;
  apiKeys?: string[];
}): Promise<{ url: string; filename: string }> {
  const dimensions =
    params.aspectRatio === '16:9'
      ? { w: 1280, h: 720 }
      : params.aspectRatio === '9:16'
        ? { w: 720, h: 1280 }
        : { w: 768, h: 768 };

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  for (const refUrl of (params.characterReferenceUrls || []).slice(0, 3)) {
    const media = readMediaBufferIfExists(refUrl);
    if (
      media &&
      (media.mimeType === 'image/png' || media.mimeType === 'image/jpeg')
    ) {
      parts.push({
        inlineData: {
          mimeType: media.mimeType,
          data: media.buffer.toString('base64'),
        },
      });
    }
  }

  const refSummary =
    params.characterDescriptions && params.characterDescriptions.length > 0
      ? `\nConfirmed Character References to keep visually consistent (match hair, skin tone, clothing palette, accessories):\n- ${params.characterDescriptions.join('\n- ')}`
      : '';

  parts.push({
    text: `Design a rich, layered, cinematic vector illustration in pure valid SVG (${dimensions.w}x${dimensions.h}, viewBox="0 0 ${dimensions.w} ${dimensions.h}").
Subject (${params.kind}): ${params.title}
Visual Direction: ${params.prompt}${refSummary}

Technical artwork requirements:
- Output ONLY raw <svg ...>...</svg> markup with NO markdown fences and NO explanatory text.
- Use <defs> with multi-stop <linearGradient>, <radialGradient>, glow <filter>, atmospheric lighting, silhouettes, architectural/environmental depth layers, and expressive character illustration paths.
- Include cinematic film lighting, rim lights, foreground/midground/background parallax separation, and zero text/watermarks inside the artwork.
- Never use external <image> hrefs or <script> tags.`,
  });

  const response = await runWithGeminiKeyPool(
    params,
    (ai) =>
      ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: { parts },
      }),
    (ai) =>
      ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: { parts },
      })
  );

  const raw = (response.text ?? '').trim();
  const svgMatch = raw.match(/<svg[\s\S]*<\/svg>/i);
  if (!svgMatch) {
    throw new Error('Model did not return valid SVG artwork.');
  }

  const sanitizedSvg = svgMatch[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/on\w+="[^"]*"/gi, '');

  const saved = saveMediaBuffer(
    Buffer.from(sanitizedSvg, 'utf-8'),
    'svg',
    params.kind
  );

  return { url: saved.url, filename: saved.filename };
}

export async function generateVoiceoverWav(params: {
  text: string;
  voiceName: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
  voiceStyle?: string;
  prefix?: string;
  apiKey?: string;
  apiKeys?: string[];
}): Promise<{ url: string; filename: string }> {
  const safeVoice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(
    params.voiceName
  )
    ? params.voiceName
    : 'Kore';

  const makeTtsCall = (ai: GoogleGenAI, model: string) =>
    ai.models.generateContent({
      model,
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: params.text,
              ...(params.voiceStyle?.trim()
                ? { speechMetadata: { style: params.voiceStyle.trim() } }
                : {}),
            },
          ],
        },
      ],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: safeVoice },
          },
        },
      },
    });

  // Use high-throughput gemini-3.8-flash-lite-tts with fallback to gemini-3.8-flash-tts
  const response = await runWithGeminiKeyPool(
    params,
    (ai) => makeTtsCall(ai, 'gemini-3.8-flash-lite-tts'),
    (ai) => makeTtsCall(ai, 'gemini-3.8-flash-tts')
  );

  const base64Audio =
    response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

  if (!base64Audio) {
    throw new Error('TTS model did not return audio data.');
  }

  const wavBuffer = Buffer.from(base64Audio, 'base64');
  const saved = saveMediaBuffer(wavBuffer, 'wav', params.prefix || 'voice');
  return { url: saved.url, filename: saved.filename };
}

export async function generateYouTubeMetadata(params: {
  projectTitle: string;
  topic: string;
  scenes: Array<{ title: string; narrationText: string; durationSec: number }>;
  apiKey?: string;
  apiKeys?: string[];
}) {
  const sceneSummary = params.scenes
    .map(
      (s, i) =>
        `Scene ${i + 1} (${s.durationSec}s) - ${s.title}: ${s.narrationText}`
    )
    .join('\n');

  const makeSeoCall = (ai: GoogleGenAI, model: string) =>
    ai.models.generateContent({
      model,
      contents: `Generate high-CTR YouTube SEO metadata for this video:
Project Title: ${params.projectTitle}
Topic: ${params.topic}
Scenes:\n${sceneSummary}`,
      config: {
        systemInstruction:
          'You are a YouTube SEO specialist. Return concise, high-click-through title (under 90 chars), engaging description with chapter timestamps, and 12-18 relevant keywords.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            youtubeTitle: { type: Type.STRING },
            youtubeDescription: { type: Type.STRING },
            youtubeKeywords: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['youtubeTitle', 'youtubeDescription', 'youtubeKeywords'],
        },
      },
    });

  const response = await runWithGeminiKeyPool(
    params,
    (ai) => makeSeoCall(ai, 'gemini-4-hydrogen'),
    (ai) => makeSeoCall(ai, 'gemini-3.1-flash-lite')
  );

  return JSON.parse((response.text ?? '{}').trim()) as {
    youtubeTitle: string;
    youtubeDescription: string;
    youtubeKeywords: string[];
  };
}
