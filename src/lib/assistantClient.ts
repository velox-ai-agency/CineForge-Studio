import {
  AspectRatio,
  AssistantConfig,
  ChatMessage,
  KeyTestResult,
  ProviderModelOption,
  ScenarioSceneDraft,
  TrendingTopic,
} from '../types/studio';

export function isLocalhostEndpoint(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    const h = parsed.hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1';
  } catch {
    return false;
  }
}

export async function safeParseApiResponse<T>(
  res: Response,
  fallbackError: string
): Promise<T> {
  const raw = await res.text();
  let parsed: (T & { error?: string }) | null = null;
  try {
    parsed = JSON.parse(raw) as T & { error?: string };
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    if (res.status === 429) {
      throw new Error(
        parsed?.error ||
          'Gemini free-tier quota or rate limit reached (429). Wait 30–60 seconds and retry, or switch Providers to OpenAI-Compatible / Local LLM / Hermes Agent.'
      );
    }
    throw new Error(
      parsed?.error || `${fallbackError} (HTTP ${res.status}).`
    );
  }

  if (!parsed) {
    throw new Error(
      `${fallbackError}: server returned a non-JSON response (HTTP ${res.status}).`
    );
  }

  return parsed;
}

async function callLocalhostLlm(
  config: AssistantConfig,
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>
): Promise<string> {
  const url = new URL(config.endpointUrl.trim());
  const isOllama = url.pathname.endsWith('/api/chat');
  const keyPool = Array.from(
    new Set([
      ...(config.apiKeys || []).map((k) => k.trim()).filter(Boolean),
      ...(config.apiKey.trim() ? [config.apiKey.trim()] : []),
    ])
  );
  const candidates = keyPool.length > 0 ? keyPool : [''];

  let lastErr = 'Local LLM request failed.';
  for (let i = 0; i < candidates.length; i++) {
    const activeKey = candidates[i];
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (activeKey) {
      headers['Authorization'] = `Bearer ${activeKey}`;
    }

    const res = await fetch(url.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: config.modelName || (isOllama ? 'llama3.1' : 'local-model'),
        messages,
        stream: false,
      }),
    });

    if (!res.ok) {
      lastErr = `Local LLM returned ${res.status}: ${await res.text()}`;
      if (
        (res.status === 429 || res.status === 401 || res.status === 403) &&
        i < candidates.length - 1
      ) {
        continue;
      }
      throw new Error(lastErr);
    }

    const data = (await res.json()) as Record<string, unknown>;
    const choices = data.choices as
      | Array<{ message?: { content?: string }; text?: string }>
      | undefined;
    if (choices?.[0]?.message?.content) return choices[0].message.content;
    const msg = data.message as { content?: string } | undefined;
    if (msg?.content) return msg.content;
    if (typeof data.response === 'string') return data.response;
    return JSON.stringify(data);
  }

  throw new Error(lastErr);
}

function shouldUseDirectLocalhost(config: AssistantConfig): boolean {
  return (
    config.providerType !== 'gemini' &&
    config.providerType !== 'openrouter' &&
    Boolean(config.endpointUrl.trim()) &&
    isLocalhostEndpoint(config.endpointUrl)
  );
}

function parseLocalModelsPayload(raw: unknown): ProviderModelOption[] {
  const seen = new Set<string>();
  const results: ProviderModelOption[] = [];

  const pushItems = (arr: unknown[]) => {
    for (const item of arr) {
      if (typeof item === 'string') {
        if (item.trim() && !seen.has(item.trim())) {
          seen.add(item.trim());
          results.push({ id: item.trim(), label: item.trim() });
        }
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id =
        (typeof obj.id === 'string' && obj.id) ||
        (typeof obj.model === 'string' && obj.model) ||
        (typeof obj.name === 'string' && obj.name) ||
        '';
      if (!id.trim() || seen.has(id.trim())) continue;
      seen.add(id.trim());
      results.push({
        id: id.trim(),
        label: (typeof obj.name === 'string' && obj.name.trim()) || id.trim(),
      });
    }
  };

  if (Array.isArray(raw)) {
    pushItems(raw);
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.data)) pushItems(obj.data);
    if (Array.isArray(obj.models)) pushItems(obj.models);
  }

  return results.sort((a, b) => a.id.localeCompare(b.id));
}

export async function fetchProviderModels(
  config: AssistantConfig
): Promise<ProviderModelOption[]> {
  if (shouldUseDirectLocalhost(config)) {
    const targetUrl = new URL(config.endpointUrl.trim());
    const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
    const candidates: string[] = [];
    const addCandidate = (pathname: string) => {
      const u = new URL(targetUrl.toString());
      u.pathname = pathname;
      u.search = '';
      const s = u.toString();
      if (!candidates.includes(s)) candidates.push(s);
    };

    if (cleanPath.endsWith('/api/chat') || cleanPath.endsWith('/api/generate')) {
      const base = cleanPath.replace(/\/api\/(chat|generate)$/, '');
      addCandidate(`${base}/api/tags`);
      addCandidate(`${base}/v1/models`);
    } else if (cleanPath.endsWith('/chat/completions')) {
      addCandidate(cleanPath.replace(/\/chat\/completions$/, '/models'));
    } else if (cleanPath.endsWith('/completions')) {
      addCandidate(cleanPath.replace(/\/completions$/, '/models'));
    } else if (cleanPath.endsWith('/v1')) {
      addCandidate(`${cleanPath}/models`);
    } else {
      addCandidate(`${cleanPath}/api/tags`);
      addCandidate(`${cleanPath}/v1/models`);
    }

    const keyPool = Array.from(
      new Set([
        ...(config.apiKeys || []).map((k) => k.trim()).filter(Boolean),
        ...(config.apiKey.trim() ? [config.apiKey.trim()] : []),
      ])
    );

    let lastErr = 'Could not reach local model server.';
    for (const activeKey of keyPool.length > 0 ? keyPool : ['']) {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (activeKey) {
        headers['Authorization'] = `Bearer ${activeKey}`;
      }
      for (const url of candidates) {
        try {
          const res = await fetch(url, { method: 'GET', headers });
          if (!res.ok) {
            lastErr = `Local server returned ${res.status} at ${new URL(url).pathname}`;
            continue;
          }
          const data = await res.json();
          const models = parseLocalModelsPayload(data);
          if (models.length > 0) return models;
        } catch (err) {
          lastErr =
            err instanceof Error ? err.message : 'Failed to connect to localhost.';
        }
      }
    }
    throw new Error(lastErr);
  }

  const res = await fetch('/api/assistant/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      providerType: config.providerType,
      endpointUrl: config.endpointUrl,
      apiKey: config.apiKey,
      apiKeys: config.apiKeys,
    }),
  });
  const data = await safeParseApiResponse<{ models?: ProviderModelOption[] }>(
    res,
    'Could not fetch models'
  );
  return data.models || [];
}

export async function testProviderKey(
  config: AssistantConfig,
  keyToTest?: string
): Promise<KeyTestResult> {
  const effectiveKey =
    keyToTest !== undefined ? keyToTest.trim() : config.apiKey.trim();

  if (shouldUseDirectLocalhost(config)) {
    const started = Date.now();
    try {
      await callLocalhostLlm(
        { ...config, apiKey: effectiveKey, apiKeys: [] },
        [{ role: 'user', content: 'Reply with OK' }]
      );
      const latencyMs = Date.now() - started;
      return {
        ok: true,
        status: 200,
        latencyMs,
        message: `Connected to local LLM (${latencyMs}ms)`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 500,
        latencyMs: Date.now() - started,
        message:
          err instanceof Error ? err.message : 'Localhost connection failed.',
      };
    }
  }

  const res = await fetch('/api/assistant/test-key', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      providerType: config.providerType,
      endpointUrl: config.endpointUrl,
      modelName: config.modelName,
      apiKey: effectiveKey,
    }),
  });
  return safeParseApiResponse<KeyTestResult>(res, 'Key test failed');
}

export async function sendAssistantChat(params: {
  config: AssistantConfig;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  projectContext?: string;
}): Promise<string> {
  const { config, messages, projectContext } = params;

  if (shouldUseDirectLocalhost(config)) {
    const sys = {
      role: 'system' as const,
      content: `You are CineForge Director, an expert YouTube showrunner. Help brainstorm topics, refine characters, and write or edit scene-by-scene video scenarios. CRITICAL: Whenever the user asks to plan, script, build, add, modify, or delete characters, scenes, or voiceover lines, include a concise summary AND output the COMPLETE updated scenario JSON inside \`\`\`json ... \`\`\` with {title, topic, aspectRatio, characters: [{name, role, visualPrompt, voiceName, voiceStyle}], scenes: [{title, narrationText, characterNames, imagePrompt, motionStyle, motionPrompt, durationSec}]}.${
        projectContext ? `\nCurrent Scenario Context:\n${projectContext}` : ''
      }`,
    };
    return callLocalhostLlm(config, [sys, ...messages]);
  }

  const res = await fetch('/api/assistant/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      projectContext,
      providerType: config.providerType,
      endpointUrl: config.endpointUrl,
      modelName: config.modelName,
      apiKey: config.apiKey,
      apiKeys: config.apiKeys,
    }),
  });
  const data = await safeParseApiResponse<{ text?: string }>(
    res,
    'Assistant request failed'
  );
  if (!data.text) {
    throw new Error('Assistant returned an empty response.');
  }
  return data.text;
}

export async function fetchTrendingTopicsFromProvider(
  config: AssistantConfig,
  niche: string
): Promise<TrendingTopic[]> {
  if (shouldUseDirectLocalhost(config)) {
    const text = await callLocalhostLlm(config, [
      {
        role: 'system',
        content:
          'Return ONLY a valid JSON array of 4 trending YouTube video topics: [{"title":"...","angle":"...","hook":"...","suggestedFormat":"16:9"|"9:16","audienceReason":"..."}].',
      },
      {
        role: 'user',
        content: `Suggest 4 timely, high-retention YouTube topics in the "${niche || 'AI & Tech'}" niche.`,
      },
    ]);
    const match =
      text.match(/```json\s*([\s\S]*?)\s*```/) ||
      text.match(/(\[[\s\S]*\])/);
    const parsed = JSON.parse(match ? match[1] : text);
    return Array.isArray(parsed)
      ? parsed.slice(0, 4).map((t) => ({ ...t, sources: [] }))
      : [];
  }

  const res = await fetch('/api/assistant/trends', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      niche,
      providerType: config.providerType,
      endpointUrl: config.endpointUrl,
      modelName: config.modelName,
      apiKey: config.apiKey,
      apiKeys: config.apiKeys,
    }),
  });
  const data = await safeParseApiResponse<{ trends?: TrendingTopic[] }>(
    res,
    'Could not load trends'
  );
  return data.trends || [];
}

export async function buildStoryboardFromProvider(
  config: AssistantConfig,
  params: { topic: string; aspectRatio: AspectRatio; sceneCount: number }
): Promise<NonNullable<ChatMessage['proposedPlan']>> {
  if (shouldUseDirectLocalhost(config)) {
    const text = await callLocalhostLlm(config, [
      {
        role: 'system',
        content:
          'Return ONLY valid JSON: {"title":"...","topic":"...","characters":[{"name":"...","role":"...","visualPrompt":"...","voiceName":"Kore","voiceStyle":"..."}],"scenes":[{"title":"...","narrationText":"...","characterNames":["..."],"imagePrompt":"...","motionStyle":"slow_dolly_in","motionPrompt":"...","durationSec":6}]}.',
      },
      {
        role: 'user',
        content: `Create a ${params.sceneCount}-scene ${params.aspectRatio} YouTube storyboard for: "${params.topic}".`,
      },
    ]);
    const match =
      text.match(/```json\s*([\s\S]*?)\s*```/) ||
      text.match(/(\{[\s\S]*\})/);
    const plan = JSON.parse(match ? match[1] : text);
    return { ...plan, aspectRatio: params.aspectRatio };
  }

  const res = await fetch('/api/assistant/storyboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      topic: params.topic,
      aspectRatio: params.aspectRatio,
      sceneCount: params.sceneCount,
      providerType: config.providerType,
      endpointUrl: config.endpointUrl,
      modelName: config.modelName,
      apiKey: config.apiKey,
      apiKeys: config.apiKeys,
    }),
  });
  const data = await safeParseApiResponse<{
    plan?: NonNullable<ChatMessage['proposedPlan']>;
  }>(res, 'Could not build storyboard');
  if (!data.plan) {
    throw new Error('Storyboard generator returned an empty plan.');
  }
  return data.plan;
}

export async function regenerateSceneFromProvider(
  config: AssistantConfig,
  params: {
    projectTitle: string;
    topic: string;
    aspectRatio: AspectRatio;
    characters: Array<{ name: string; role: string; visualPrompt: string }>;
    sceneIndex: number;
    currentScene: ScenarioSceneDraft;
    instruction?: string;
  }
): Promise<ScenarioSceneDraft> {
  if (shouldUseDirectLocalhost(config)) {
    const text = await callLocalhostLlm(config, [
      {
        role: 'system',
        content:
          'Return ONLY valid JSON for ONE regenerated scene: {"title":"...","narrationText":"...","characterNames":["..."],"imagePrompt":"...","motionStyle":"slow_dolly_in","motionPrompt":"...","durationSec":6}.',
      },
      {
        role: 'user',
        content: `Regenerate Scene ${params.sceneIndex + 1} for "${params.projectTitle}" (${params.aspectRatio}). Topic: ${params.topic}. Characters: ${JSON.stringify(params.characters)}. Previous scene: ${JSON.stringify(params.currentScene)}. ${params.instruction ? `Creator note: ${params.instruction}` : ''}`,
      },
    ]);
    const match =
      text.match(/```json\s*([\s\S]*?)\s*```/) ||
      text.match(/(\{[\s\S]*\})/);
    return JSON.parse(match ? match[1] : text) as ScenarioSceneDraft;
  }

  const res = await fetch('/api/assistant/regenerate-scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      projectTitle: params.projectTitle,
      topic: params.topic,
      aspectRatio: params.aspectRatio,
      characters: params.characters,
      sceneIndex: params.sceneIndex,
      currentScene: params.currentScene,
      instruction: params.instruction,
      providerType: config.providerType,
      endpointUrl: config.endpointUrl,
      modelName: config.modelName,
      apiKey: config.apiKey,
      apiKeys: config.apiKeys,
    }),
  });
  const data = await safeParseApiResponse<{ scene?: ScenarioSceneDraft }>(
    res,
    'Could not regenerate scene'
  );
  if (!data.scene) {
    throw new Error('Scene generator returned an empty scene.');
  }
  return data.scene;
}

export async function generateSvgViaLocalhostAndUpload(
  config: AssistantConfig,
  params: {
    kind: 'character' | 'scene';
    title: string;
    prompt: string;
    aspectRatio: '1:1' | '16:9' | '9:16';
    characterDescriptions?: string[];
  }
): Promise<string> {
  const dims =
    params.aspectRatio === '1:1'
      ? { w: 768, h: 768 }
      : params.aspectRatio === '9:16'
        ? { w: 720, h: 1280 }
        : { w: 1280, h: 720 };

  const charCtx =
    params.characterDescriptions && params.characterDescriptions.length > 0
      ? ` Characters: ${params.characterDescriptions.join('; ')}.`
      : '';

  const text = await callLocalhostLlm(config, [
    {
      role: 'system',
      content: `Output ONLY raw <svg width="${dims.w}" height="${dims.h}" viewBox="0 0 ${dims.w} ${dims.h}" xmlns="http://www.w3.org/2000/svg">...</svg> cinema artwork with gradients and depth. No markdown fences.`,
    },
    {
      role: 'user',
      content: `${params.kind === 'character' ? 'Character portrait' : 'Scene'} "${params.title}": ${params.prompt}${charCtx}`,
    },
  ]);

  const svgMatch = text.match(/<svg[\s\S]*<\/svg>/i);
  if (!svgMatch) {
    throw new Error('Local LLM did not return valid SVG artwork.');
  }
  const cleanSvg = svgMatch[0].replace(/<script[\s\S]*?<\/script>/gi, '');
  const base64 = btoa(unescape(encodeURIComponent(cleanSvg)));
  const dataUrl = `data:image/svg+xml;base64,${base64}`;

  const upRes = await fetch('/api/media/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dataUrl,
      prefix: params.kind === 'character' ? 'char' : 'scene',
    }),
  });
  const upData = await safeParseApiResponse<{ url?: string }>(
    upRes,
    'Failed to save generated SVG'
  );
  if (!upData.url) throw new Error('Server did not return stored asset URL.');
  return upData.url;
}

export async function generateYouTubeSeoViaLocalhost(
  config: AssistantConfig,
  params: {
    projectTitle: string;
    topic: string;
    scenes: Array<{ title: string; narrationText: string; durationSec: number }>;
  }
): Promise<{
  youtubeTitle: string;
  youtubeDescription: string;
  youtubeKeywords: string[];
}> {
  const text = await callLocalhostLlm(config, [
    {
      role: 'system',
      content:
        'Return ONLY valid JSON: {"youtubeTitle":"...","youtubeDescription":"...","youtubeKeywords":["..."]}.',
    },
    {
      role: 'user',
      content: `Generate YouTube SEO title, description, and 12 keywords for "${params.projectTitle}". Topic: ${params.topic}. Scenes: ${JSON.stringify(params.scenes || [])}`,
    },
  ]);
  const match =
    text.match(/```json\s*([\s\S]*?)\s*```/) || text.match(/(\{[\s\S]*\})/);
  return JSON.parse(match ? match[1] : text);
}
