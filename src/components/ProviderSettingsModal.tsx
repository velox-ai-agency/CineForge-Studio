import React, { useEffect, useState } from 'react';
import {
  Check,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  AssistantConfig,
  AssistantProviderType,
  KeyTestResult,
  ProviderModelOption,
} from '../types/studio';
import { fetchProviderModels, testProviderKey } from '../lib/assistantClient';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  config: AssistantConfig;
  onUpdateConfig: (next: AssistantConfig, persist?: boolean) => void;
}

const PROVIDER_OPTIONS: Array<{
  value: AssistantProviderType;
  label: string;
  description: string;
}> = [
  {
    value: 'gemini',
    label: 'Gemini Built-In',
    description: 'Search-grounded trends, storyboards, and TTS voice synthesis.',
  },
  {
    value: 'openrouter',
    label: 'OpenRouter',
    description: 'Access hundreds of cloud & free models with key rotation.',
  },
  {
    value: 'openai_compatible',
    label: 'OpenAI-Compatible',
    description: 'Groq, Cerebras, Mistral, OpenAI, or any /v1/chat/completions API.',
  },
  {
    value: 'local_llm',
    label: 'Local LLM',
    description: 'Ollama or LM Studio running locally from your browser.',
  },
  {
    value: 'hermes_agent',
    label: 'Hermes Agent',
    description: 'Connect to your self-hosted Hermes Agent endpoint.',
  },
];

const OPENAI_PRESETS = [
  { label: 'Groq', url: 'https://api.groq.com/openai/v1/chat/completions' },
  { label: 'Cerebras', url: 'https://api.cerebras.ai/v1/chat/completions' },
  { label: 'Mistral', url: 'https://api.mistral.ai/v1/chat/completions' },
  { label: 'OpenAI', url: 'https://api.openai.com/v1/chat/completions' },
];

export const ProviderSettingsModal: React.FC<Props> = ({
  isOpen,
  onClose,
  config,
  onUpdateConfig,
}) => {
  const [openrouterEnvConfigured, setOpenrouterEnvConfigured] = useState<
    boolean | null
  >(null);
  const [fetchedModels, setFetchedModels] = useState<ProviderModelOption[]>([]);
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [modelFetchError, setModelFetchError] = useState<string | null>(null);
  const [modelSearch, setModelSearch] = useState('');
  const [freeModelsOnly, setFreeModelsOnly] = useState(false);
  const [keyTests, setKeyTests] = useState<
    Record<string, (KeyTestResult & { testing?: boolean }) | undefined>
  >({});
  const [isTestingAllKeys, setIsTestingAllKeys] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    fetch('/api/assistant/provider-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { openrouterEnvConfigured?: boolean } | null) => {
        if (active && data) {
          setOpenrouterEnvConfigured(Boolean(data.openrouterEnvConfigured));
        }
      })
      .catch(() => {
        if (active) setOpenrouterEnvConfigured(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const maskApiKey = (raw: string) => {
    const clean = raw.trim();
    if (!clean) return '(Server Secret)';
    if (clean.length <= 10) return '••••••';
    return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
  };

  const makeTestSlotId = (slotKey: string) =>
    `${config.providerType}::${slotKey}`;

  const handleAddKeys = () => {
    const tokens = config.apiKey
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tokens.length === 0) return;

    const merged = Array.from(new Set([...(config.apiKeys || []), ...tokens]));
    onUpdateConfig({ ...config, apiKeys: merged, apiKey: '' }, false);
  };

  const handleRemoveKey = (keyToRemove: string) => {
    const nextKeys = (config.apiKeys || []).filter((k) => k !== keyToRemove);
    onUpdateConfig({ ...config, apiKeys: nextKeys }, false);
  };

  const handleTestKey = async (slotKey: string, keyValue?: string) => {
    const id = makeTestSlotId(slotKey);
    setKeyTests((prev) => ({
      ...prev,
      [id]: { ok: false, message: 'Testing...', testing: true },
    }));
    try {
      const result = await testProviderKey(config, keyValue);
      setKeyTests((prev) => ({
        ...prev,
        [id]: { ...result, testing: false },
      }));
    } catch (err) {
      setKeyTests((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          message: err instanceof Error ? err.message : 'Test failed.',
          testing: false,
        },
      }));
    }
  };

  const handleTestAllKeys = async () => {
    const saved = config.apiKeys || [];
    const draft = config.apiKey.trim();
    if (saved.length === 0 && !draft) {
      await handleTestKey('__draft__', '');
      return;
    }
    setIsTestingAllKeys(true);
    try {
      const jobs: Array<Promise<void>> = saved.map((k) =>
        handleTestKey(`key:${k}`, k)
      );
      if (draft) {
        jobs.push(handleTestKey('__draft__', draft));
      }
      await Promise.all(jobs);
    } finally {
      setIsTestingAllKeys(false);
    }
  };

  const handleFetchModels = async () => {
    setModelFetchError(null);
    setIsFetchingModels(true);
    try {
      const models = await fetchProviderModels(config);
      setFetchedModels(models);
      setModelSearch('');
      setFreeModelsOnly(false);
    } catch (err) {
      setModelFetchError(
        err instanceof Error ? err.message : 'Failed to fetch models.'
      );
    } finally {
      setIsFetchingModels(false);
    }
  };

  const filteredModels = fetchedModels.filter((m) => {
    if (freeModelsOnly && !m.isFree) return false;
    const q = modelSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q)
    );
  });

  const hasAnyFreeModel = fetchedModels.some((m) => m.isFree);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-[#121824] border border-white/10 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/[0.08] shrink-0">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              AI Provider & API Keys
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Choose the model powering Storyboards, Director Chat, and YouTube
              SEO across every stage.
            </p>
          </div>
          <button
            onClick={onClose}
            aria-label="Close AI provider settings"
            className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-white/5 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto">
          {/* Provider Selector Tabs */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-300">
              Active AI Provider
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {PROVIDER_OPTIONS.map((opt) => {
                const active = config.providerType === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setFetchedModels([]);
                      setModelFetchError(null);
                      setModelSearch('');
                      onUpdateConfig(
                        { ...config, providerType: opt.value },
                        true
                      );
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors ${
                      active
                        ? 'bg-[#182030] border-[#E11D48] text-white'
                        : 'bg-[#0B0F17] border-white/[0.08] text-slate-400 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-slate-400">
              {
                PROVIDER_OPTIONS.find((p) => p.value === config.providerType)
                  ?.description
              }
            </p>
          </div>

          {/* Provider Endpoint & Model Config */}
          <div className="pt-4 border-t border-white/[0.08] space-y-4">
            {config.providerType === 'gemini' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-slate-300">
                  Uses Gemini 4 Hydrogen with automatic 3.1 Flash-Lite fallback.
                </span>
                <button
                  type="button"
                  onClick={handleFetchModels}
                  disabled={isFetchingModels}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-xs font-medium text-slate-200 whitespace-nowrap"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${isFetchingModels ? 'animate-spin' : ''}`}
                  />
                  {isFetchingModels ? 'Checking...' : 'Check Models'}
                </button>
              </div>
            )}

            {config.providerType === 'openrouter' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-medium text-slate-300">
                    OpenRouter Model
                  </label>
                  <button
                    type="button"
                    onClick={handleFetchModels}
                    disabled={isFetchingModels}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-xs font-medium text-[#F59E0B] whitespace-nowrap"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${isFetchingModels ? 'animate-spin' : ''}`}
                    />
                    {isFetchingModels ? 'Fetching...' : 'Fetch Models'}
                  </button>
                </div>
                <input
                  type="text"
                  value={config.modelName}
                  onChange={(e) =>
                    onUpdateConfig(
                      { ...config, modelName: e.target.value },
                      true
                    )
                  }
                  placeholder="openrouter/free (or google/gemini-2.5-flash)"
                  className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                />
                {openrouterEnvConfigured && (
                  <p className="text-xs text-emerald-400">
                    Server fallback OPENROUTER_API_KEY is available if session
                    keys are empty.
                  </p>
                )}
              </div>
            )}

            {config.providerType !== 'gemini' &&
              config.providerType !== 'openrouter' && (
                <div className="space-y-4">
                  {config.providerType === 'openai_compatible' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-slate-400">Presets:</span>
                      {OPENAI_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setFetchedModels([]);
                            setModelFetchError(null);
                            onUpdateConfig(
                              {
                                ...config,
                                endpointUrl: preset.url,
                                modelName: '',
                              },
                              true
                            );
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${
                            config.endpointUrl === preset.url
                              ? 'bg-[#182030] border-white/25 text-white'
                              : 'bg-[#0B0F17] border-white/10 text-slate-300 hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Endpoint URL
                      </label>
                      <input
                        type="url"
                        value={config.endpointUrl}
                        onChange={(e) =>
                          onUpdateConfig(
                            { ...config, endpointUrl: e.target.value },
                            true
                          )
                        }
                        placeholder={
                          config.providerType === 'local_llm'
                            ? 'http://localhost:11434/api/chat'
                            : config.providerType === 'hermes_agent'
                              ? 'https://your-hermes.example.com/v1/chat/completions'
                              : 'https://api.openai.com/v1/chat/completions'
                        }
                        className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <label className="text-xs font-medium text-slate-300">
                          Model Name
                        </label>
                        <button
                          type="button"
                          onClick={handleFetchModels}
                          disabled={
                            isFetchingModels || !config.endpointUrl.trim()
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-[#F59E0B] hover:underline disabled:opacity-40 whitespace-nowrap"
                        >
                          <RefreshCw
                            className={`w-3 h-3 ${isFetchingModels ? 'animate-spin' : ''}`}
                          />
                          {isFetchingModels ? 'Fetching...' : 'Fetch Models'}
                        </button>
                      </div>
                      <input
                        type="text"
                        value={config.modelName}
                        onChange={(e) =>
                          onUpdateConfig(
                            { ...config, modelName: e.target.value },
                            true
                          )
                        }
                        placeholder="llama3.1 / gpt-4o-mini / hermes-3"
                        className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                      />
                    </div>
                  </div>
                </div>
              )}

            {modelFetchError && (
              <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-200">
                {modelFetchError}
              </div>
            )}

            {fetchedModels.length > 0 && (
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-slate-300 font-mono tabular-nums">
                    {filteredModels.length} of {fetchedModels.length} models
                  </span>
                  <div className="flex items-center gap-2">
                    {hasAnyFreeModel && (
                      <button
                        type="button"
                        onClick={() => setFreeModelsOnly((v) => !v)}
                        className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${
                          freeModelsOnly
                            ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                            : 'bg-[#0B0F17] border-white/10 text-slate-400 hover:text-white'
                        }`}
                      >
                        Free only
                      </button>
                    )}
                    {fetchedModels.length > 8 && (
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={modelSearch}
                          onChange={(e) => setModelSearch(e.target.value)}
                          placeholder="Filter models..."
                          className="pl-8 pr-2.5 py-1 rounded-md bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="max-h-44 overflow-y-auto divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0F17]">
                  {filteredModels.slice(0, 120).map((m) => {
                    const selected = config.modelName === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          if (config.providerType !== 'gemini') {
                            onUpdateConfig(
                              { ...config, modelName: m.id },
                              true
                            );
                          }
                        }}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                          selected
                            ? 'bg-[#E11D48]/15 text-white'
                            : 'text-slate-300 hover:bg-white/5'
                        }`}
                      >
                        <span className="truncate font-mono">{m.id}</span>
                        <span className="flex items-center gap-2 shrink-0">
                          {m.isFree && (
                            <span className="text-[11px] text-emerald-400 font-medium">
                              Free
                            </span>
                          )}
                          {selected && (
                            <Check className="w-3.5 h-3.5 text-[#FDA4AF]" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                  {filteredModels.length === 0 && (
                    <div className="px-3 py-3 text-xs text-slate-500">
                      No matching models found.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Multi-Key Pool & Live Key Tester */}
          <div className="pt-4 border-t border-white/[0.08] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <KeyRound className="w-4 h-4 text-[#F59E0B]" />
                <span>API Keys (Session Memory · Auto-Rotation)</span>
              </div>
              {config.apiKeys.length > 1 && (
                <button
                  type="button"
                  onClick={handleTestAllKeys}
                  disabled={isTestingAllKeys}
                  className="px-2.5 py-1 rounded-md bg-[#0B0F17] hover:bg-[#182030] border border-white/10 text-xs text-[#F59E0B] whitespace-nowrap"
                >
                  {isTestingAllKeys ? 'Testing All...' : 'Test All Keys'}
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="password"
                value={config.apiKey}
                onChange={(e) =>
                  onUpdateConfig({ ...config, apiKey: e.target.value }, false)
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && config.apiKey.trim()) {
                    e.preventDefault();
                    handleAddKeys();
                  }
                }}
                placeholder={
                  config.providerType === 'openrouter'
                    ? 'Paste sk-or-v1-... (comma or line-separated for multiple)'
                    : 'Paste API key (comma or line-separated for multiple)'
                }
                className="flex-1 min-w-0 px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
              />
              <button
                type="button"
                onClick={handleAddKeys}
                disabled={!config.apiKey.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#182030] hover:bg-[#1E293B] disabled:opacity-40 border border-white/10 text-xs font-medium text-white whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Add
              </button>
              <button
                type="button"
                onClick={() => handleTestKey('__draft__', config.apiKey)}
                disabled={
                  Boolean(keyTests[makeTestSlotId('__draft__')]?.testing) ||
                  (config.providerType !== 'gemini' &&
                    config.providerType !== 'openrouter' &&
                    !config.endpointUrl.trim())
                }
                className="px-3 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] disabled:opacity-40 text-xs font-medium text-white whitespace-nowrap shrink-0"
              >
                {keyTests[makeTestSlotId('__draft__')]?.testing
                  ? 'Testing...'
                  : 'Test'}
              </button>
            </div>

            {keyTests[makeTestSlotId('__draft__')] && (
              <div
                className={`px-3 py-2 rounded-lg text-xs border ${
                  keyTests[makeTestSlotId('__draft__')]?.testing
                    ? 'bg-white/5 border-white/10 text-slate-300'
                    : keyTests[makeTestSlotId('__draft__')]?.ok
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                      : 'bg-red-500/10 border-red-500/30 text-red-200'
                }`}
              >
                {keyTests[makeTestSlotId('__draft__')]?.message}
              </div>
            )}

            {config.apiKeys.length > 0 && (
              <div className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08] bg-[#0B0F17]">
                {config.apiKeys.map((k, idx) => {
                  const testState = keyTests[makeTestSlotId(`key:${k}`)];
                  return (
                    <div key={k} className="px-3 py-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-mono text-slate-200 truncate">
                          Key #{idx + 1} · {maskApiKey(k)}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleTestKey(`key:${k}`, k)}
                            disabled={Boolean(testState?.testing)}
                            className="px-2.5 py-1 rounded bg-[#121824] hover:bg-[#182030] border border-white/10 text-xs text-[#F59E0B]"
                          >
                            {testState?.testing ? 'Testing...' : 'Test'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveKey(k)}
                            aria-label={`Remove key ${idx + 1}`}
                            className="p-1.5 rounded text-slate-400 hover:text-red-300 hover:bg-red-500/10"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {testState && !testState.testing && (
                        <div
                          className={`text-xs ${
                            testState.ok ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {testState.message}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <p className="text-xs text-slate-500">
              Keys stay in browser session memory only (never stored in
              Firestore) and automatically rotate on 429 or auth errors.
            </p>
          </div>

          {/* Optional Media Bridge */}
          <div className="pt-4 border-t border-white/[0.08]">
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Optional External Image API Bridge
            </label>
            <input
              type="url"
              value={config.mediaEndpointUrl}
              onChange={(e) =>
                onUpdateConfig(
                  { ...config, mediaEndpointUrl: e.target.value },
                  true
                )
              }
              placeholder="Leave blank for Built-In Studio Art"
              className="w-full px-3 py-2 rounded-lg bg-[#0B0F17] border border-white/10 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#E11D48]"
            />
          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-white/[0.08] bg-[#0E131D] flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-xs font-medium transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
