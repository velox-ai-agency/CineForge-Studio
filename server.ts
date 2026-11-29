import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  proxyExternalChat,
  proxyExternalImageGeneration,
  proxyFetchExternalModels,
  proxyTestExternalKey,
} from './server/externalBridge.ts';
import {
  chatWithDirector,
  discoverTrendingTopics,
  generateStructuredStoryboard,
  generateVisualSvgArtwork,
  generateVoiceoverWav,
  generateYouTubeMetadata,
  regenerateSingleScene,
  testGeminiApiKey,
} from './server/geminiService.ts';
import {
  deleteMediaByUrl,
  ensureMediaDir,
  readMediaBufferIfExists,
  resolveSafeMediaPath,
  saveMediaBuffer,
} from './server/mediaStore.ts';

const PORT = Number(process.env.PORT || 3000);

function extractYouTubeToken(req: express.Request): string | null {
  const customHeader = req.headers['x-youtube-token'];
  if (typeof customHeader === 'string' && customHeader.trim().length > 10) {
    return customHeader.trim();
  }
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 10 ? token : null;
}

async function safeParseJson<T>(res: Response): Promise<T | null> {
  const raw = await res.text();
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function startServer() {
  ensureMediaDir();
  const app = express();

  app.use(express.json({ limit: '40mb' }));

  // Serve generated/uploaded media files safely
  app.get('/api/media/:filename', (req, res) => {
    try {
      const filePath = resolveSafeMediaPath(req.params.filename);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: 'Media file not found' });
        return;
      }
      res.sendFile(filePath);
    } catch {
      res.status(400).json({ error: 'Invalid media filename' });
    }
  });

  // Save rendered video (.webm/.mp4) or uploaded image (.png/.jpg) from client
  app.post('/api/media/upload', (req, res) => {
    try {
      const { dataUrl, prefix } = req.body as {
        dataUrl?: string;
        prefix?: string;
      };
      if (!dataUrl || typeof dataUrl !== 'string') {
        res.status(400).json({ error: 'Missing dataUrl payload' });
        return;
      }

      const match = dataUrl.match(
        /^data:(image\/png|image\/jpeg|image\/svg\+xml|audio\/wav|video\/webm|video\/mp4)(?:;[^,]*)?;base64,(.+)$/
      );
      if (!match) {
        res.status(400).json({ error: 'Unsupported media MIME type' });
        return;
      }

      const mime = match[1];
      const extMap: Record<string, 'png' | 'jpg' | 'svg' | 'wav' | 'webm' | 'mp4'> = {
        'image/png': 'png',
        'image/jpeg': 'jpg',
        'image/svg+xml': 'svg',
        'audio/wav': 'wav',
        'video/webm': 'webm',
        'video/mp4': 'mp4',
      };
      const ext = extMap[mime];
      const buffer = Buffer.from(match[2], 'base64');
      const saved = saveMediaBuffer(buffer, ext, prefix || 'clip');
      res.json({ url: saved.url, filename: saved.filename, mimeType: mime });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to store media',
      });
    }
  });

  app.post('/api/media/delete', (req, res) => {
    const { url } = req.body as { url?: string };
    if (!url || typeof url !== 'string') {
      res.status(400).json({ error: 'Missing url' });
      return;
    }
    const deleted = deleteMediaByUrl(url);
    res.json({ deleted });
  });

  app.get('/api/assistant/provider-status', (_req, res) => {
    res.json({
      openrouterEnvConfigured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    });
  });

  app.post('/api/assistant/models', async (req, res) => {
    try {
      const { providerType, endpointUrl, apiKey, apiKeys } = req.body as {
        providerType?:
          | 'gemini'
          | 'openrouter'
          | 'openai_compatible'
          | 'local_llm'
          | 'hermes_agent';
        endpointUrl?: string;
        apiKey?: string;
        apiKeys?: string[];
      };

      if (!providerType || providerType === 'gemini') {
        res.json({
          models: [
            {
              id: 'gemini-4-hydrogen',
              label: 'gemini-4-hydrogen (Built-in Primary)',
              isFree: true,
            },
            {
              id: 'gemini-3.1-flash-lite',
              label: 'gemini-3.1-flash-lite (Built-in Fallback)',
              isFree: true,
            },
          ],
        });
        return;
      }

      if (providerType !== 'openrouter' && !endpointUrl?.trim()) {
        res.status(400).json({ error: 'Endpoint URL is required to fetch models.' });
        return;
      }

      const models = await proxyFetchExternalModels({
        providerType,
        endpointUrl: endpointUrl || '',
        apiKey,
        apiKeys,
      });
      res.json({ models });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to fetch provider models';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  app.post('/api/assistant/test-key', async (req, res) => {
    try {
      const { providerType, endpointUrl, modelName, apiKey } = req.body as {
        providerType?:
          | 'gemini'
          | 'openrouter'
          | 'openai_compatible'
          | 'local_llm'
          | 'hermes_agent';
        endpointUrl?: string;
        modelName?: string;
        apiKey?: string;
      };

      if (!providerType || providerType === 'gemini') {
        const result = await testGeminiApiKey(apiKey);
        res.json(result);
        return;
      }

      if (providerType !== 'openrouter' && !endpointUrl?.trim()) {
        res.status(400).json({ error: 'Endpoint URL is required to test this provider.' });
        return;
      }

      const result = await proxyTestExternalKey({
        providerType,
        endpointUrl: endpointUrl || '',
        modelName,
        apiKey,
      });
      res.json(result);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Provider key test failed';
      res.status(500).json({ ok: false, status: 500, message: msg });
    }
  });

  // Assistant: Trending topics (Gemini Google Search Grounding or external assistant)
  app.post('/api/assistant/trends', async (req, res) => {
    try {
      const { niche, providerType, endpointUrl, modelName, apiKey, apiKeys } =
        req.body as {
          niche?: string;
          providerType?:
            | 'gemini'
            | 'openrouter'
            | 'openai_compatible'
            | 'local_llm'
            | 'hermes_agent';
          endpointUrl?: string;
          modelName?: string;
          apiKey?: string;
          apiKeys?: string[];
        };

      if (!providerType || providerType === 'gemini') {
        const trends = await discoverTrendingTopics(
          niche || 'AI & Future Tech',
          { apiKey, apiKeys }
        );
        res.json({ trends });
        return;
      }

      if (providerType !== 'openrouter' && !endpointUrl) {
        res.status(400).json({ error: 'External endpoint URL is required.' });
        return;
      }

      const ext = await proxyExternalChat({
        providerType,
        endpointUrl: endpointUrl || '',
        modelName: modelName || '',
        apiKey,
        apiKeys,
        messages: [
          {
            role: 'system',
            content:
              'Return ONLY a valid JSON array of 4 trending YouTube video topics: [{"title":"...","angle":"...","hook":"...","suggestedFormat":"16:9"|"9:16","audienceReason":"..."}].',
          },
          {
            role: 'user',
            content: `Suggest 4 timely, high-retention YouTube topics in the "${niche || 'AI & Tech'}" niche.`,
          },
        ],
      });

      const match =
        ext.text.match(/```json\s*([\s\S]*?)\s*```/) ||
        ext.text.match(/(\[[\s\S]*\])/);
      const parsed = JSON.parse(match ? match[1] : ext.text);
      res.json({
        trends: Array.isArray(parsed)
          ? parsed.slice(0, 4).map((t) => ({ ...t, sources: [] }))
          : [],
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to fetch trends';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // Assistant: Multi-turn Director chat
  app.post('/api/assistant/chat', async (req, res) => {
    try {
      const {
        messages,
        projectContext,
        providerType,
        endpointUrl,
        modelName,
        apiKey,
        apiKeys,
      } = req.body as {
        messages: Array<{ role: 'user' | 'assistant'; content: string }>;
        projectContext?: string;
        providerType?: 'gemini' | 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
        endpointUrl?: string;
        modelName?: string;
        apiKey?: string;
        apiKeys?: string[];
      };

      if (!Array.isArray(messages) || messages.length === 0) {
        res.status(400).json({ error: 'Messages array is required.' });
        return;
      }

      if (!providerType || providerType === 'gemini') {
        const result = await chatWithDirector({
          messages,
          projectContext,
          apiKey,
          apiKeys,
        });
        res.json(result);
        return;
      }

      if (providerType !== 'openrouter' && !endpointUrl) {
        res.status(400).json({ error: 'External endpoint URL is required.' });
        return;
      }

      const systemMsg = {
        role: 'system' as const,
        content: `You are CineForge Director, an expert YouTube showrunner. Help brainstorm topics, refine characters, and write or edit scene-by-scene video scenarios. CRITICAL: Whenever the user asks to plan, script, build, add, modify, or delete characters, scenes, or voiceover lines, include a concise summary AND output the COMPLETE updated scenario JSON inside \`\`\`json ... \`\`\` with {title, topic, aspectRatio, characters: [{name, role, visualPrompt, voiceName, voiceStyle}], scenes: [{title, narrationText, characterNames, imagePrompt, motionStyle, motionPrompt, durationSec}]}.${
          projectContext ? `\nCurrent Scenario Context:\n${projectContext}` : ''
        }`,
      };

      const ext = await proxyExternalChat({
        providerType,
        endpointUrl: endpointUrl || '',
        modelName: modelName || '',
        apiKey,
        apiKeys,
        messages: [systemMsg, ...messages],
      });
      res.json({ text: ext.text });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Assistant request failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // Assistant: Structured storyboard generator
  app.post('/api/assistant/storyboard', async (req, res) => {
    try {
      const {
        topic,
        aspectRatio,
        sceneCount,
        styleNotes,
        providerType,
        endpointUrl,
        modelName,
        apiKey,
        apiKeys,
      } = req.body as {
        topic: string;
        aspectRatio?: '16:9' | '9:16';
        sceneCount?: number;
        styleNotes?: string;
        providerType?: 'gemini' | 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
        endpointUrl?: string;
        modelName?: string;
        apiKey?: string;
        apiKeys?: string[];
      };

      if (!topic?.trim()) {
        res.status(400).json({ error: 'Topic is required.' });
        return;
      }

      const ratio = aspectRatio === '9:16' ? '9:16' : '16:9';
      const count = Math.min(Math.max(Number(sceneCount || 4), 2), 8);

      if (!providerType || providerType === 'gemini') {
        const plan = await generateStructuredStoryboard({
          topic,
          aspectRatio: ratio,
          sceneCount: count,
          styleNotes,
          apiKey,
          apiKeys,
        });
        res.json({ plan: { ...plan, aspectRatio: ratio } });
        return;
      }

      if (providerType !== 'openrouter' && !endpointUrl) {
        res.status(400).json({ error: 'External endpoint URL is required.' });
        return;
      }

      const ext = await proxyExternalChat({
        providerType,
        endpointUrl: endpointUrl || '',
        modelName: modelName || '',
        apiKey,
        apiKeys,
        messages: [
          {
            role: 'system',
            content:
              'Return ONLY valid JSON: {"title":"...","topic":"...","characters":[{"name":"...","role":"...","visualPrompt":"...","voiceName":"Kore","voiceStyle":"..."}],"scenes":[{"title":"...","narrationText":"...","characterNames":["..."],"imagePrompt":"...","motionStyle":"slow_dolly_in","motionPrompt":"...","durationSec":6}]}.',
          },
          {
            role: 'user',
            content: `Create a ${count}-scene ${ratio} YouTube storyboard for: "${topic}". ${styleNotes || ''}`,
          },
        ],
      });

      const match =
        ext.text.match(/```json\s*([\s\S]*?)\s*```/) ||
        ext.text.match(/(\{[\s\S]*\})/);
      const plan = JSON.parse(match ? match[1] : ext.text);
      res.json({ plan: { ...plan, aspectRatio: ratio } });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Storyboard generation failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // Assistant: Regenerate a single scene inside a draft/confirmed scenario
  app.post('/api/assistant/regenerate-scene', async (req, res) => {
    try {
      const {
        projectTitle,
        topic,
        aspectRatio,
        characters,
        sceneIndex,
        currentScene,
        instruction,
        providerType,
        endpointUrl,
        modelName,
        apiKey,
        apiKeys,
      } = req.body as {
        projectTitle: string;
        topic: string;
        aspectRatio?: '16:9' | '9:16';
        characters?: Array<{ name: string; role: string; visualPrompt: string }>;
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
        providerType?:
          | 'gemini'
          | 'openrouter'
          | 'openai_compatible'
          | 'local_llm'
          | 'hermes_agent';
        endpointUrl?: string;
        modelName?: string;
        apiKey?: string;
        apiKeys?: string[];
      };

      if (!currentScene) {
        res.status(400).json({ error: 'currentScene is required.' });
        return;
      }

      const ratio = aspectRatio === '9:16' ? '9:16' : '16:9';

      if (!providerType || providerType === 'gemini') {
        const scene = await regenerateSingleScene({
          projectTitle: projectTitle || 'Video Production',
          topic: topic || '',
          aspectRatio: ratio,
          characters: Array.isArray(characters) ? characters : [],
          sceneIndex: Number(sceneIndex || 0),
          currentScene,
          instruction,
          apiKey,
          apiKeys,
        });
        res.json({ scene });
        return;
      }

      if (providerType !== 'openrouter' && !endpointUrl) {
        res.status(400).json({ error: 'External endpoint URL is required.' });
        return;
      }

      const ext = await proxyExternalChat({
        providerType,
        endpointUrl: endpointUrl || '',
        modelName: modelName || '',
        apiKey,
        apiKeys,
        messages: [
          {
            role: 'system',
            content:
              'Return ONLY valid JSON for ONE regenerated scene: {"title":"...","narrationText":"...","characterNames":["..."],"imagePrompt":"...","motionStyle":"slow_dolly_in","motionPrompt":"...","durationSec":6}.',
          },
          {
            role: 'user',
            content: `Regenerate Scene ${Number(sceneIndex || 0) + 1} for "${projectTitle}" (${ratio}). Topic: ${topic}. Characters: ${JSON.stringify(characters || [])}. Previous scene: ${JSON.stringify(currentScene)}. ${instruction ? `Creator note: ${instruction}` : 'Provide a fresh alternative.'}`,
          },
        ],
      });

      const match =
        ext.text.match(/```json\s*([\s\S]*?)\s*```/) ||
        ext.text.match(/(\{[\s\S]*\})/);
      const scene = JSON.parse(match ? match[1] : ext.text);
      res.json({ scene });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Scene regeneration failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // Media: Generate Character reference image (portrait or full-body sheet)
  app.post('/api/media/character-image', async (req, res) => {
    try {
      const { name, visualPrompt, variant, mediaEndpointUrl, apiKey, apiKeys } =
        req.body as {
          name: string;
          visualPrompt: string;
          variant?: 'portrait' | 'body';
          mediaEndpointUrl?: string;
          apiKey?: string;
          apiKeys?: string[];
        };

      if (!visualPrompt?.trim()) {
        res.status(400).json({ error: 'Visual prompt is required.' });
        return;
      }

      const isBody = variant === 'body';
      const promptWithFraming = isBody
        ? `Full-body character reference sheet, head-to-toe standing pose on clean neutral studio background, clear outfit and proportions for ${name}: ${visualPrompt}`
        : `Clean close-up front-facing character portrait headshot with neutral studio lighting for ${name}: ${visualPrompt}`;
      const ratio = isBody ? '9:16' : '1:1';

      if (mediaEndpointUrl?.trim()) {
        const img = await proxyExternalImageGeneration({
          mediaEndpointUrl,
          apiKey: apiKey || apiKeys?.[0],
          prompt: promptWithFraming,
          aspectRatio: ratio,
        });
        const saved = saveMediaBuffer(
          img.buffer,
          img.mimeType === 'image/jpeg' ? 'jpg' : 'png',
          isBody ? 'charbody' : 'char'
        );
        res.json({ url: saved.url });
        return;
      }

      if (
        req.body.providerType &&
        req.body.providerType !== 'gemini' &&
        (req.body.endpointUrl || req.body.providerType === 'openrouter')
      ) {
        const ext = await proxyExternalChat({
          providerType: req.body.providerType,
          endpointUrl: req.body.endpointUrl || '',
          modelName: req.body.modelName || '',
          apiKey,
          apiKeys,
          messages: [
            {
              role: 'system',
              content: isBody
                ? 'Output ONLY raw <svg width="576" height="768" viewBox="0 0 576 768" xmlns="http://www.w3.org/2000/svg">...</svg> artwork showing a full-body standing character silhouette/figure sheet with outfit details on a clean backdrop. No markdown fences.'
                : 'Output ONLY raw <svg width="768" height="768" viewBox="0 0 768 768" xmlns="http://www.w3.org/2000/svg">...</svg> artwork with gradients and atmospheric character headshot portrait paths. No markdown fences.',
            },
            {
              role: 'user',
              content: promptWithFraming,
            },
          ],
        });
        const svgMatch = ext.text.match(/<svg[\s\S]*<\/svg>/i);
        if (!svgMatch) throw new Error('External LLM did not return valid SVG.');
        const saved = saveMediaBuffer(
          Buffer.from(
            svgMatch[0].replace(/<script[\s\S]*?<\/script>/gi, ''),
            'utf-8'
          ),
          'svg',
          isBody ? 'charbody' : 'char'
        );
        res.json({ url: saved.url });
        return;
      }

      const art = await generateVisualSvgArtwork({
        kind: 'character',
        title: `${name || 'Character'} (${isBody ? 'Full Body' : 'Portrait'})`,
        prompt: promptWithFraming,
        aspectRatio: isBody ? '9:16' : '1:1',
        apiKey,
        apiKeys,
      });
      res.json({ url: art.url });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Character reference failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // Media: Generate Scene keyframe image (uses confirmed character refs if present)
  app.post('/api/media/scene-image', async (req, res) => {
    try {
      const {
        title,
        imagePrompt,
        aspectRatio,
        characterReferenceUrls,
        characterDescriptions,
        mediaEndpointUrl,
        apiKey,
        apiKeys,
      } = req.body as {
        title: string;
        imagePrompt: string;
        aspectRatio?: '16:9' | '9:16';
        characterReferenceUrls?: string[];
        characterDescriptions?: string[];
        mediaEndpointUrl?: string;
        apiKey?: string;
        apiKeys?: string[];
      };

      if (!imagePrompt?.trim()) {
        res.status(400).json({ error: 'Scene image prompt is required.' });
        return;
      }

      const ratio = aspectRatio === '9:16' ? '9:16' : '16:9';

      if (mediaEndpointUrl?.trim()) {
        const charContext =
          characterDescriptions && characterDescriptions.length > 0
            ? ` Characters in scene: ${characterDescriptions.join('; ')}.`
            : '';
        const img = await proxyExternalImageGeneration({
          mediaEndpointUrl,
          apiKey: apiKey || apiKeys?.[0],
          prompt: `${imagePrompt}${charContext}`,
          aspectRatio: ratio,
        });
        const saved = saveMediaBuffer(
          img.buffer,
          img.mimeType === 'image/jpeg' ? 'jpg' : 'png',
          'scene'
        );
        res.json({ url: saved.url });
        return;
      }

      if (
        req.body.providerType &&
        req.body.providerType !== 'gemini' &&
        (req.body.endpointUrl || req.body.providerType === 'openrouter')
      ) {
        const dims =
          ratio === '9:16'
            ? { w: 720, h: 1280 }
            : { w: 1280, h: 720 };
        const charContext =
          characterDescriptions && characterDescriptions.length > 0
            ? ` Characters: ${characterDescriptions.join('; ')}.`
            : '';
        const ext = await proxyExternalChat({
          providerType: req.body.providerType,
          endpointUrl: req.body.endpointUrl || '',
          modelName: req.body.modelName || '',
          apiKey,
          apiKeys,
          messages: [
            {
              role: 'system',
              content: `Output ONLY raw <svg width="${dims.w}" height="${dims.h}" viewBox="0 0 ${dims.w} ${dims.h}" xmlns="http://www.w3.org/2000/svg">...</svg> cinema scene artwork with gradients and depth. No markdown fences.`,
            },
            {
              role: 'user',
              content: `Scene "${title}": ${imagePrompt}${charContext}`,
            },
          ],
        });
        const svgMatch = ext.text.match(/<svg[\s\S]*<\/svg>/i);
        if (!svgMatch) throw new Error('External LLM did not return valid SVG.');
        const saved = saveMediaBuffer(
          Buffer.from(
            svgMatch[0].replace(/<script[\s\S]*?<\/script>/gi, ''),
            'utf-8'
          ),
          'svg',
          'scene'
        );
        res.json({ url: saved.url });
        return;
      }

      const art = await generateVisualSvgArtwork({
        kind: 'scene',
        title: title || 'Scene Keyframe',
        prompt: imagePrompt,
        aspectRatio: ratio,
        characterReferenceUrls,
        characterDescriptions,
        apiKey,
        apiKeys,
      });
      res.json({ url: art.url });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Scene keyframe failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // Media: Generate TTS Voiceover (.wav via Gemini 3.8 TTS)
  app.post('/api/media/voice', async (req, res) => {
    try {
      const { text, voiceName, voiceStyle, prefix, apiKey, apiKeys } =
        req.body as {
          text: string;
          voiceName?: 'Puck' | 'Charon' | 'Kore' | 'Fenrir' | 'Zephyr';
          voiceStyle?: string;
          prefix?: string;
          apiKey?: string;
          apiKeys?: string[];
        };

      if (!text?.trim()) {
        res.status(400).json({ error: 'Narration text is required.' });
        return;
      }

      const audio = await generateVoiceoverWav({
        text: text.trim(),
        voiceName: voiceName || 'Kore',
        voiceStyle,
        prefix,
        apiKey,
        apiKeys,
      });
      res.json({ url: audio.url });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Voice generation failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // YouTube Metadata SEO Generator
  app.post('/api/youtube/metadata', async (req, res) => {
    try {
      const {
        projectTitle,
        topic,
        scenes,
        providerType,
        endpointUrl,
        modelName,
        apiKey,
        apiKeys,
      } = req.body as {
        projectTitle: string;
        topic: string;
        scenes: Array<{ title: string; narrationText: string; durationSec: number }>;
        providerType?: 'gemini' | 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
        endpointUrl?: string;
        modelName?: string;
        apiKey?: string;
        apiKeys?: string[];
      };

      if (
        providerType &&
        providerType !== 'gemini' &&
        (endpointUrl || providerType === 'openrouter')
      ) {
        const ext = await proxyExternalChat({
          providerType,
          endpointUrl: endpointUrl || '',
          modelName: modelName || '',
          apiKey,
          apiKeys,
          messages: [
            {
              role: 'system',
              content:
                'Return ONLY valid JSON: {"youtubeTitle":"...","youtubeDescription":"...","youtubeKeywords":["..."]}.',
            },
            {
              role: 'user',
              content: `Generate YouTube SEO title, description, and 12 keywords for "${projectTitle}". Topic: ${topic}. Scenes: ${JSON.stringify(scenes || [])}`,
            },
          ],
        });
        const match =
          ext.text.match(/```json\s*([\s\S]*?)\s*```/) ||
          ext.text.match(/(\{[\s\S]*\})/);
        res.json(JSON.parse(match ? match[1] : ext.text));
        return;
      }

      const metadata = await generateYouTubeMetadata({
        projectTitle: projectTitle || 'Untitled Video',
        topic: topic || '',
        scenes: Array.isArray(scenes) ? scenes : [],
        apiKey,
        apiKeys,
      });
      res.json(metadata);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Metadata generation failed';
      res.status(msg.includes('429') ? 429 : 500).json({ error: msg });
    }
  });

  // YouTube: Fetch channels owned/managed by the authenticated Google Account
  app.get('/api/youtube/channels', async (req, res) => {
    const token = extractYouTubeToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google access token.' });
      return;
    }

    try {
      const mineRes = await fetch(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true&maxResults=50',
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const mineData = await safeParseJson<{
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
        error?: { message?: string };
      }>(mineRes);

      if (!mineRes.ok || !mineData) {
        res.status(mineRes.status || 502).json({
          error:
            mineData?.error?.message ||
            `YouTube API returned HTTP ${mineRes.status}. Ensure the YouTube Data API v3 is enabled.`,
        });
        return;
      }

      const channelsMap = new Map<
        string,
        {
          channelId: string;
          title: string;
          handle: string;
          thumbnailUrl: string;
          subscriberCount: number;
          videoCount: number;
        }
      >();

      for (const item of mineData.items || []) {
        channelsMap.set(item.id, {
          channelId: item.id,
          title: item.snippet?.title || 'YouTube Channel',
          handle: item.snippet?.customUrl || '',
          thumbnailUrl:
            item.snippet?.thumbnails?.medium?.url ||
            item.snippet?.thumbnails?.default?.url ||
            '',
          subscriberCount: Number(item.statistics?.subscriberCount || 0),
          videoCount: Number(item.statistics?.videoCount || 0),
        });
      }

      res.json({ channels: Array.from(channelsMap.values()) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'YouTube channel lookup failed',
      });
    }
  });

  // YouTube: Resumable video upload from rendered studio video file
  app.post('/api/youtube/upload', async (req, res) => {
    const token = extractYouTubeToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google access token.' });
      return;
    }

    try {
      const { videoUrl, title, description, keywords, privacyStatus } =
        req.body as {
          videoUrl: string;
          title: string;
          description: string;
          keywords: string[];
          privacyStatus: 'private' | 'unlisted' | 'public';
        };

      if (!videoUrl) {
        res.status(400).json({ error: 'No rendered video URL provided.' });
        return;
      }

      const media = readMediaBufferIfExists(videoUrl);
      if (!media) {
        res.status(404).json({
          error:
            'Rendered video file not found on server. Please render the master video first.',
        });
        return;
      }

      const safePrivacy = ['private', 'unlisted', 'public'].includes(
        privacyStatus
      )
        ? privacyStatus
        : 'private';

      const initRes = await fetch(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(media.buffer.byteLength),
            'X-Upload-Content-Type': media.mimeType,
          },
          body: JSON.stringify({
            snippet: {
              title: (title || 'CineForge Studio Export').slice(0, 100),
              description: (description || '').slice(0, 5000),
              tags: Array.isArray(keywords) ? keywords.slice(0, 25) : [],
              categoryId: '22',
            },
            status: {
              privacyStatus: safePrivacy,
              selfDeclaredMadeForKids: false,
            },
          }),
        }
      );

      if (!initRes.ok) {
        const errBody = await initRes.text().catch(() => '');
        res.status(initRes.status).json({
          error: `YouTube upload initialization failed: ${errBody.slice(0, 300)}`,
        });
        return;
      }

      const uploadLocation = initRes.headers.get('location');
      if (!uploadLocation) {
        res.status(500).json({
          error: 'YouTube did not return a resumable upload session URI.',
        });
        return;
      }

      const putRes = await fetch(uploadLocation, {
        method: 'PUT',
        headers: {
          'Content-Length': String(media.buffer.byteLength),
          'Content-Type': media.mimeType,
        },
        body: new Uint8Array(media.buffer),
      });

      const uploaded = (await putRes.json().catch(() => ({}))) as {
        id?: string;
        status?: { privacyStatus?: string };
        error?: { message?: string };
      };

      if (!putRes.ok || !uploaded.id) {
        res.status(putRes.status || 500).json({
          error: uploaded.error?.message || 'YouTube binary upload failed.',
        });
        return;
      }

      res.json({
        videoId: uploaded.id,
        actualPrivacyStatus: uploaded.status?.privacyStatus || safePrivacy,
        watchUrl: `https://www.youtube.com/watch?v=${uploaded.id}`,
        studioUrl: `https://studio.youtube.com/video/${uploaded.id}/edit`,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'YouTube upload failed',
      });
    }
  });

  // YouTube: Live Channel & Video Analytics
  app.get('/api/youtube/analytics', async (req, res) => {
    const token = extractYouTubeToken(req);
    if (!token) {
      res.status(401).json({ error: 'Missing Google access token.' });
      return;
    }

    const channelId = String(req.query.channelId || '').trim();
    const rangeDays = Math.min(Math.max(Number(req.query.days || 28), 7), 90);

    try {
      const channelQuery = channelId
        ? `id=${encodeURIComponent(channelId)}`
        : 'mine=true';
      const chRes = await fetch(
        `https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&${channelQuery}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const chData = (await chRes.json()) as {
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
        error?: { message?: string };
      };

      if (!chRes.ok || !chData.items?.[0]) {
        res.status(chRes.status || 404).json({
          error:
            chData.error?.message ||
            'Selected channel could not be loaded for this Google account.',
        });
        return;
      }

      const channel = chData.items[0];
      const uploadsPlaylistId =
        channel.contentDetails?.relatedPlaylists?.uploads || '';

      // Fetch recent uploaded videos via playlistItems + videos
      let recentVideos: Array<{
        videoId: string;
        title: string;
        publishedAt: string;
        thumbnailUrl: string;
        privacyStatus: string;
        views: number;
        likes: number;
        comments: number;
        duration: string;
      }> = [];

      if (uploadsPlaylistId) {
        const plRes = await fetch(
          `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=15`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        const plData = (await plRes.json()) as {
          items?: Array<{ contentDetails?: { videoId?: string } }>;
        };
        const ids = (plData.items || [])
          .map((i) => i.contentDetails?.videoId)
          .filter((v): v is string => Boolean(v));

        if (ids.length > 0) {
          const vidsRes = await fetch(
            `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,status,contentDetails&id=${encodeURIComponent(ids.join(','))}`,
            { headers: { Authorization: `Bearer ${token}` } }
          );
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

      // Query YouTube Analytics API v2 for time-series
      const endDate = new Date();
      const startDate = new Date(
        endDate.getTime() - rangeDays * 24 * 60 * 60 * 1000
      );
      const fmt = (d: Date) => d.toISOString().slice(0, 10);

      const analyticsUrl = `https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==${encodeURIComponent(
        channel.id
      )}&startDate=${fmt(startDate)}&endDate=${fmt(
        endDate
      )}&metrics=views,estimatedMinutesWatched,averageViewDuration,subscribersGained&dimensions=day&sort=day`;

      const yaRes = await fetch(analyticsUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });

      const dailySeries: Array<{
        date: string;
        views: number;
        minutesWatched: number;
      }> = [];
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

      res.json({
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
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Analytics query failed',
      });
    }
  });

  // Vite dev middleware vs static production serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CineForge Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
