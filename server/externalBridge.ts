import net from 'net';

const PRIVATE_HOSTNAMES = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  'metadata.google.internal',
  'metadata',
]);

function isPrivateOrLinkLocalIp(ip: string): boolean {
  if (ip === '::1' || ip === '::') return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

export function validateExternalEndpointUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid endpoint URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// endpoints are allowed.');
  }

  const host = parsed.hostname.toLowerCase();
  if (PRIVATE_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(
      'Private/loopback URLs are handled directly from your browser in Local LLM mode rather than through the cloud proxy.'
    );
  }

  if (net.isIP(host) && isPrivateOrLinkLocalIp(host)) {
    throw new Error(
      'Private network IP addresses cannot be proxied from the server. Use Browser-Direct Local LLM mode or an HTTPS tunnel URL.'
    );
  }

  return parsed;
}

export function resolveApiKeysPool(params: {
  providerType: 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
  apiKey?: string;
  apiKeys?: string[];
}): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val?: string) => {
    const clean = (val || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  for (const k of params.apiKeys || []) push(k);
  push(params.apiKey);
  if (params.providerType === 'openrouter') {
    push(process.env.OPENROUTER_API_KEY);
  }
  return out;
}

function buildProviderHeaders(
  providerType: 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent',
  key?: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (key) {
    headers['Authorization'] = `Bearer ${key}`;
    if (providerType === 'hermes_agent') {
      headers['X-API-Key'] = key;
    }
  }
  if (providerType === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'https://cineforge.studio';
    headers['X-Title'] = 'CineForge Studio';
  }
  return headers;
}

function formatUpstreamError(
  status: number,
  errText: string,
  statusText: string
): string {
  let parsedMsg = '';
  try {
    const parsedErr = JSON.parse(errText) as {
      error?: { message?: string };
      message?: string;
    };
    parsedMsg = parsedErr.error?.message || parsedErr.message || '';
  } catch {
    parsedMsg = '';
  }
  const cleanDetail = (parsedMsg || errText || statusText).slice(0, 260);
  if (status === 429) {
    if (cleanDetail.includes('free-models-per-day')) {
      return 'OpenRouter free daily limit reached (429: 50 free requests/day on accounts without 10 credits). Add another OpenRouter API key, pick a non-:free model, or switch to Groq / Cerebras / Ollama.';
    }
    return `Provider rate limit reached (429): ${cleanDetail}`;
  }
  if (status === 401 || status === 403) {
    return `Authentication failed (${status}): ${cleanDetail}`;
  }
  return `External assistant returned ${status}: ${cleanDetail}`;
}

export async function proxyExternalChat(params: {
  providerType: 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
  endpointUrl: string;
  modelName: string;
  apiKey?: string;
  apiKeys?: string[];
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
}): Promise<{ text: string; raw?: unknown }> {
  const effectiveUrl =
    params.providerType === 'openrouter'
      ? params.endpointUrl?.trim() || 'https://openrouter.ai/api/v1/chat/completions'
      : params.endpointUrl;
  const targetUrl = validateExternalEndpointUrl(effectiveUrl);

  const keyPool = resolveApiKeysPool({
    providerType: params.providerType,
    apiKey: params.apiKey,
    apiKeys: params.apiKeys,
  });

  if (params.providerType === 'openrouter' && keyPool.length === 0) {
    throw new Error(
      'OpenRouter API key is not configured. Add an API key in Providers or set OPENROUTER_API_KEY in Settings > Secrets.'
    );
  }

  // Normalize endpoint path if user gave base URL
  const pathname = targetUrl.pathname.replace(/\/+$/, '');
  if (
    (params.providerType === 'openai_compatible' ||
      params.providerType === 'openrouter') &&
    !pathname.endsWith('/chat/completions')
  ) {
    targetUrl.pathname = `${pathname}/v1/chat/completions`.replace(/\/v1\/v1\//, '/v1/');
  }

  const isOllamaNative =
    params.providerType === 'local_llm' && pathname.endsWith('/api/chat');

  const defaultModel =
    params.providerType === 'openrouter'
      ? 'openrouter/free'
      : isOllamaNative
        ? 'llama3.1'
        : 'gpt-4o-mini';

  const body = {
    model: params.modelName?.trim() || defaultModel,
    messages: params.messages,
    stream: false,
  };

  const candidates: Array<string | undefined> =
    keyPool.length > 0 ? keyPool : [undefined];

  let lastErrorMsg = 'External provider request failed.';
  for (let i = 0; i < candidates.length; i++) {
    const activeKey = candidates[i];
    const headers = buildProviderHeaders(params.providerType, activeKey);

    const sendRequest = () =>
      fetch(targetUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });

    let response = await sendRequest();

    // Retry once on transient per-minute OpenRouter 429 (not daily cap) when using a single key
    if (response.status === 429 && params.providerType === 'openrouter') {
      const firstErrText = await response.text().catch(() => '');
      const isDailyCap = firstErrText.includes('free-models-per-day');
      if (isDailyCap) {
        lastErrorMsg = formatUpstreamError(429, firstErrText, response.statusText);
        if (i < candidates.length - 1) continue;
        throw new Error(
          candidates.length > 1
            ? `All ${candidates.length} API keys failed. Last error: ${lastErrorMsg}`
            : lastErrorMsg
        );
      }
      if (i < candidates.length - 1) {
        lastErrorMsg = formatUpstreamError(429, firstErrText, response.statusText);
        continue;
      }
      await new Promise((r) => setTimeout(r, 1500));
      response = await sendRequest();
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => response.statusText);
      lastErrorMsg = formatUpstreamError(
        response.status,
        errText,
        response.statusText
      );
      const isRotatableError =
        response.status === 429 ||
        response.status === 401 ||
        response.status === 403 ||
        response.status === 402;
      if (isRotatableError && i < candidates.length - 1) {
        continue;
      }
      throw new Error(
        candidates.length > 1
          ? `All ${candidates.length} API keys failed. Last error: ${lastErrorMsg}`
          : lastErrorMsg
      );
    }

    const data = (await response.json()) as Record<string, unknown>;

    // Handle OpenAI-compatible format, Ollama format, and Hermes Agent custom format
    const choices = data.choices as Array<{ message?: { content?: string }; text?: string }> | undefined;
    if (choices?.[0]?.message?.content) {
      return { text: choices[0].message.content, raw: data };
    }
    if (choices?.[0]?.text) {
      return { text: choices[0].text, raw: data };
    }
    const ollamaMsg = data.message as { content?: string } | undefined;
    if (ollamaMsg?.content) {
      return { text: ollamaMsg.content, raw: data };
    }
    if (typeof data.response === 'string') {
      return { text: data.response, raw: data };
    }
    if (typeof data.reply === 'string') {
      return { text: data.reply, raw: data };
    }
    if (typeof data.output === 'string') {
      return { text: data.output, raw: data };
    }
    if (typeof data.text === 'string') {
      return { text: data.text, raw: data };
    }

    return { text: JSON.stringify(data, null, 2), raw: data };
  }

  throw new Error(lastErrorMsg);
}

export interface ExternalModelOption {
  id: string;
  label: string;
  isFree?: boolean;
  contextLength?: number;
}

function buildModelsEndpointCandidates(
  targetUrl: URL,
  providerType: 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent'
): string[] {
  if (providerType === 'openrouter') {
    return ['https://openrouter.ai/api/v1/models'];
  }

  const cleanPath = targetUrl.pathname.replace(/\/+$/, '');
  const candidates: string[] = [];

  const pushCandidate = (pathname: string) => {
    const u = new URL(targetUrl.toString());
    u.pathname = pathname;
    u.search = '';
    const str = u.toString();
    if (!candidates.includes(str)) candidates.push(str);
  };

  if (cleanPath.endsWith('/api/chat') || cleanPath.endsWith('/api/generate')) {
    const base = cleanPath.replace(/\/api\/(chat|generate)$/, '');
    pushCandidate(`${base}/api/tags`);
    pushCandidate(`${base}/v1/models`);
  } else if (cleanPath.endsWith('/chat/completions')) {
    pushCandidate(cleanPath.replace(/\/chat\/completions$/, '/models'));
  } else if (cleanPath.endsWith('/completions')) {
    pushCandidate(cleanPath.replace(/\/completions$/, '/models'));
  } else if (cleanPath.endsWith('/responses')) {
    pushCandidate(cleanPath.replace(/\/responses$/, '/models'));
  } else if (cleanPath.endsWith('/models') || cleanPath.endsWith('/api/tags')) {
    pushCandidate(cleanPath);
  } else if (cleanPath.endsWith('/v1')) {
    pushCandidate(`${cleanPath}/models`);
  } else {
    if (providerType === 'local_llm') {
      pushCandidate(`${cleanPath}/api/tags`);
    }
    pushCandidate(`${cleanPath}/v1/models`);
    pushCandidate(`${cleanPath}/models`);
  }

  return candidates;
}

export function parseProviderModelsPayload(raw: unknown): ExternalModelOption[] {
  const seen = new Set<string>();
  const results: ExternalModelOption[] = [];

  const addItem = (
    id: string,
    label?: string,
    isFree?: boolean,
    contextLength?: number
  ) => {
    const cleanId = id.trim();
    if (!cleanId || seen.has(cleanId)) return;
    seen.add(cleanId);
    results.push({
      id: cleanId,
      label: label?.trim() || cleanId,
      isFree,
      contextLength,
    });
  };

  const processArray = (arr: unknown[]) => {
    for (const item of arr) {
      if (typeof item === 'string') {
        addItem(item, item, item.includes(':free') || item === 'openrouter/free');
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const id =
        (typeof obj.id === 'string' && obj.id) ||
        (typeof obj.model === 'string' && obj.model) ||
        (typeof obj.name === 'string' && obj.name) ||
        '';
      if (!id) continue;
      const name = typeof obj.name === 'string' ? obj.name : id;
      const contextLength =
        typeof obj.context_length === 'number'
          ? obj.context_length
          : typeof obj.contextLength === 'number'
            ? obj.contextLength
            : undefined;
      const pricing = obj.pricing as
        | { prompt?: string | number; completion?: string | number }
        | undefined;
      const isFree =
        id === 'openrouter/free' ||
        id.includes(':free') ||
        (pricing !== undefined &&
          Number(pricing.prompt) === 0 &&
          Number(pricing.completion) === 0);
      addItem(id, name, isFree, contextLength);
    }
  };

  if (Array.isArray(raw)) {
    processArray(raw);
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.data)) processArray(obj.data);
    if (Array.isArray(obj.models)) processArray(obj.models);
  }

  return results.sort((a, b) => {
    if (Boolean(a.isFree) !== Boolean(b.isFree)) {
      return a.isFree ? -1 : 1;
    }
    return a.id.localeCompare(b.id);
  });
}

export async function proxyFetchExternalModels(params: {
  providerType: 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
  endpointUrl: string;
  apiKey?: string;
  apiKeys?: string[];
}): Promise<ExternalModelOption[]> {
  const effectiveUrl =
    params.providerType === 'openrouter'
      ? 'https://openrouter.ai/api/v1/models'
      : params.endpointUrl;

  const targetUrl = validateExternalEndpointUrl(effectiveUrl);
  const candidates = buildModelsEndpointCandidates(targetUrl, params.providerType);

  const keyPool = resolveApiKeysPool({
    providerType: params.providerType,
    apiKey: params.apiKey,
    apiKeys: params.apiKeys,
  });
  const keyCandidates: Array<string | undefined> =
    keyPool.length > 0 ? keyPool : [undefined];

  let lastError = 'No models endpoint responded.';
  for (const activeKey of keyCandidates) {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (activeKey) {
      headers['Authorization'] = `Bearer ${activeKey}`;
      if (params.providerType === 'hermes_agent') {
        headers['X-API-Key'] = activeKey;
      }
    }
    if (params.providerType === 'openrouter') {
      headers['HTTP-Referer'] = process.env.APP_URL || 'https://cineforge.studio';
      headers['X-Title'] = 'CineForge Studio';
    }

    for (const candidateUrl of candidates) {
      try {
        const response = await fetch(candidateUrl, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
          const errText = await response.text().catch(() => response.statusText);
          lastError = `Provider returned ${response.status} from ${new URL(candidateUrl).pathname}: ${errText.slice(0, 200)}`;
          continue;
        }
        const data = await response.json();
        const models = parseProviderModelsPayload(data);
        if (models.length > 0) {
          return models;
        }
        lastError = `Endpoint ${new URL(candidateUrl).pathname} returned an empty model list.`;
      } catch (err) {
        lastError =
          err instanceof Error ? err.message : 'Failed to reach models endpoint.';
      }
    }
  }

  throw new Error(lastError);
}

export async function proxyTestExternalKey(params: {
  providerType: 'openrouter' | 'openai_compatible' | 'local_llm' | 'hermes_agent';
  endpointUrl: string;
  modelName?: string;
  apiKey?: string;
}): Promise<{
  ok: boolean;
  status?: number;
  latencyMs: number;
  message: string;
}> {
  const started = Date.now();
  const effectiveUrl =
    params.providerType === 'openrouter'
      ? params.endpointUrl?.trim() || 'https://openrouter.ai/api/v1/chat/completions'
      : params.endpointUrl;
  const targetUrl = validateExternalEndpointUrl(effectiveUrl);

  const resolvedKey =
    params.providerType === 'openrouter'
      ? params.apiKey?.trim() || process.env.OPENROUTER_API_KEY?.trim() || ''
      : params.apiKey?.trim() || '';

  if (params.providerType === 'openrouter' && !resolvedKey) {
    return {
      ok: false,
      status: 400,
      latencyMs: Date.now() - started,
      message:
        'No OpenRouter API key provided. Enter a key or set OPENROUTER_API_KEY in Settings > Secrets.',
    };
  }

  const headers = buildProviderHeaders(params.providerType, resolvedKey || undefined);

  // Check OpenRouter key metadata first so we can verify auth & remaining daily/credit status
  let keyInfoSummary = '';
  if (params.providerType === 'openrouter' && resolvedKey) {
    try {
      const keyRes = await fetch('https://openrouter.ai/api/v1/key', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${resolvedKey}`,
          'HTTP-Referer': process.env.APP_URL || 'https://cineforge.studio',
          'X-Title': 'CineForge Studio',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (keyRes.status === 401 || keyRes.status === 403) {
        return {
          ok: false,
          status: keyRes.status,
          latencyMs: Date.now() - started,
          message: 'Invalid or revoked OpenRouter API key (401).',
        };
      }
      if (keyRes.ok) {
        const keyData = (await keyRes.json()) as {
          data?: {
            label?: string;
            limit_remaining?: number | null;
            is_free_tier?: boolean;
          };
        };
        const rem = keyData.data?.limit_remaining;
        if (typeof rem === 'number') {
          keyInfoSummary = ` (credit/limit remaining: ${rem})`;
        } else if (keyData.data?.is_free_tier) {
          keyInfoSummary = ' (free-tier account)';
        }
      }
    } catch {
      // Proceed to completion probe
    }
  }

  const pathname = targetUrl.pathname.replace(/\/+$/, '');
  if (
    (params.providerType === 'openai_compatible' ||
      params.providerType === 'openrouter') &&
    !pathname.endsWith('/chat/completions')
  ) {
    targetUrl.pathname = `${pathname}/v1/chat/completions`.replace(/\/v1\/v1\//, '/v1/');
  }

  const isOllamaNative =
    params.providerType === 'local_llm' && pathname.endsWith('/api/chat');
  const modelToTest =
    params.modelName?.trim() ||
    (params.providerType === 'openrouter'
      ? 'openrouter/free'
      : isOllamaNative
        ? 'llama3.1'
        : 'gpt-4o-mini');

  try {
    const res = await fetch(targetUrl.toString(), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelToTest,
        messages: [{ role: 'user', content: 'Reply with OK' }],
        max_tokens: 8,
        stream: false,
      }),
      signal: AbortSignal.timeout(20000),
    });

    const latencyMs = Date.now() - started;
    if (res.ok) {
      const rateRem = res.headers.get('x-ratelimit-remaining');
      const rateLim = res.headers.get('x-ratelimit-limit');
      const rateSuffix =
        rateRem && rateLim ? ` (${rateRem}/${rateLim} requests remaining)` : '';
      return {
        ok: true,
        status: res.status,
        latencyMs,
        message: `Verified ${modelToTest} (${latencyMs}ms)${keyInfoSummary}${rateSuffix}`,
      };
    }

    const errText = await res.text().catch(() => res.statusText);
    return {
      ok: false,
      status: res.status,
      latencyMs,
      message: formatUpstreamError(res.status, errText, res.statusText),
    };
  } catch (err) {
    return {
      ok: false,
      status: 500,
      latencyMs: Date.now() - started,
      message: err instanceof Error ? err.message : 'Connection test failed.',
    };
  }
}

export async function proxyExternalImageGeneration(params: {
  mediaEndpointUrl: string;
  apiKey?: string;
  prompt: string;
  aspectRatio: '16:9' | '9:16' | '1:1';
}): Promise<{ buffer: Buffer; mimeType: 'image/png' | 'image/jpeg' }> {
  const targetUrl = validateExternalEndpointUrl(params.mediaEndpointUrl);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.apiKey?.trim()) {
    headers['Authorization'] = `Bearer ${params.apiKey.trim()}`;
  }

  const size =
    params.aspectRatio === '16:9'
      ? '1792x1024'
      : params.aspectRatio === '9:16'
        ? '1024x1792'
        : '1024x1024';

  const response = await fetch(targetUrl.toString(), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      prompt: params.prompt,
      size,
      n: 1,
      response_format: 'b64_json',
    }),
    signal: AbortSignal.timeout(60000),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => response.statusText);
    throw new Error(`External media API error (${response.status}): ${errText.slice(0, 300)}`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.startsWith('image/')) {
    const arrayBuf = await response.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      mimeType: contentType.includes('jpeg') ? 'image/jpeg' : 'image/png',
    };
  }

  const data = (await response.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
    images?: string[];
    image?: string;
  };

  const b64 = data.data?.[0]?.b64_json || data.images?.[0] || data.image;
  if (b64) {
    const clean = b64.replace(/^data:image\/\w+;base64,/, '');
    return {
      buffer: Buffer.from(clean, 'base64'),
      mimeType: 'image/png',
    };
  }

  const imgUrl = data.data?.[0]?.url;
  if (imgUrl) {
    const validImgUrl = validateExternalEndpointUrl(imgUrl);
    const imgRes = await fetch(validImgUrl.toString(), { signal: AbortSignal.timeout(30000) });
    if (!imgRes.ok) throw new Error('Failed to fetch generated image URL from external media API.');
    return {
      buffer: Buffer.from(await imgRes.arrayBuffer()),
      mimeType: 'image/png',
    };
  }

  throw new Error('External media endpoint did not return image bytes or base64 data.');
}
