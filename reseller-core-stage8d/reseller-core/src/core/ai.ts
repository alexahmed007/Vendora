/**
 * Talks to a language model. Providers are tried in order until one answers, so one provider
 * having a bad day doesn't take customer care down. Keys belong to the platform (you), not to
 * each reseller; per-reseller daily caps (see aicare.ts) keep the cost predictable.
 *
 * Configure any of these in the environment:
 *   AI_BASE_URL + AI_API_KEY (+ AI_MODEL)   any OpenAI-compatible endpoint
 *   GROQ_API_KEY (+ GROQ_MODEL)             Groq
 *   GEMINI_API_KEY (+ GEMINI_MODEL)         Google Gemini (GOOGLE_API_KEY also works)
 * Leave the *_MODEL variables unset unless you need to: the defaults are short lists of current models.
 */

export interface AiRequest {
  system: string;
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
  temperature?: number;
}

export interface ProbeResult {
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  /** "OK" reply text on success, or the error (HTTP status and the provider's own words) on failure. */
  detail: string;
}

export interface AiClient {
  /** Number of providers that are configured (0 = AI customer care cannot run). */
  readonly providers: number;
  complete(req: AiRequest): Promise<string>;
  /** Test every configured provider and model with a tiny live request (used by `.ai check`). Never throws. */
  probe?(): Promise<ProbeResult[]>;
}

export class AiUnavailableError extends Error {}

interface Provider {
  name: string;
  /** Models to try, best first. A retired model answers with an HTTP error and the next one is tried. */
  models: string[];
  call(model: string, req: AiRequest, signal: AbortSignal): Promise<string>;
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

export interface AiOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

/**
 * Providers retire models (Groq's llama-3.3-70b-versatile went on 2026-08-16, Gemini's 2.5-flash on 2026-12-01),
 * so every default is a short list, and GROQ_MODEL / GEMINI_MODEL / AI_MODEL always win when set.
 */
export const DEFAULT_MODELS = {
  groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'],
  gemini: ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash'],
  custom: ['gpt-4o-mini'],
};

/** Environment values pasted into a dashboard often carry quotes, spaces or a newline. */
const clean = (v: string | undefined): string | undefined => {
  const t = v?.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  return t ? t : undefined;
};

/** Reasoning models spend part of max_tokens thinking, so a small limit leaves an empty answer. */
const isReasoningModel = (model: string): boolean => /gpt-oss|\bo[134]\b|qwen3|deepseek-r1/i.test(model);

function openAiCompatible(name: string, baseUrl: string, apiKey: string, models: string[], fetchImpl: FetchLike): Provider {
  return {
    name,
    models,
    async call(model, req, signal) {
      const reasoning = isReasoningModel(model);
      const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: req.temperature ?? 0.3,
          max_tokens: reasoning ? Math.max(req.maxTokens ?? 300, 1024) : req.maxTokens ?? 300,
          ...(/gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
          messages: [{ role: 'system', content: req.system }, ...req.messages],
        }),
        signal,
      });
      if (!res.ok) throw new Error(`${name} HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const text = (await res.json())?.choices?.[0]?.message?.content;
      if (typeof text !== 'string' || !text.trim()) throw new Error(`${name} returned no text`);
      return text;
    },
  };
}

function gemini(apiKey: string, models: string[], fetchImpl: FetchLike): Provider {
  return {
    name: 'gemini',
    models,
    async call(model, req, signal) {
      const is25 = /gemini-2\.5/.test(model);
      const res = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: req.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          generationConfig: {
            temperature: req.temperature ?? 0.3,
            // 2.5 models: thinkingBudget 0 switches the hidden thinking off. Newer models don't take that setting, so they
            // get a larger limit instead, which leaves room for any thinking they do.
            maxOutputTokens: is25 ? req.maxTokens ?? 300 : Math.max(req.maxTokens ?? 300, 1024),
            ...(is25 ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        }),
        signal,
      });
      if (!res.ok) throw new Error(`gemini HTTP ${res.status}: ${(await res.text()).slice(0, 160)}`);
      const parts: Array<{ text?: string }> = (await res.json())?.candidates?.[0]?.content?.parts ?? [];
      const text = parts.map((p) => p.text ?? '').join('').trim();
      if (!text) throw new Error('gemini returned no text');
      return text;
    },
  };
}

export function makeAiClient(opts: AiOptions = {}): AiClient {
  const raw = opts.env ?? process.env;
  const env = (k: string): string | undefined => clean(raw[k]);
  const fetchImpl = (opts.fetchImpl ?? ((url, init) => fetch(url, init))) as FetchLike;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  // A model the owner names is the only one used, unless it is one of the names this project's old examples suggested and Groq has since shut down.
  const RETIRED = new Set(['llama-3.3-70b-versatile', 'llama-3.1-8b-instant']);
  const only = (m: string | undefined, fallback: string[]): string[] => {
    if (m && RETIRED.has(m)) { console.warn(`[ai] ignoring the model "${m}": the provider has shut it down. Remove it from the environment to use the built-in list.`); return fallback; }
    return m ? [m] : fallback;
  };

  const providers: Provider[] = [];
  if (env('AI_BASE_URL') && env('AI_API_KEY')) providers.push(openAiCompatible('custom', env('AI_BASE_URL')!, env('AI_API_KEY')!, only(env('AI_MODEL'), DEFAULT_MODELS.custom), fetchImpl));
  if (env('GROQ_API_KEY')) providers.push(openAiCompatible('groq', 'https://api.groq.com/openai/v1', env('GROQ_API_KEY')!, only(env('GROQ_MODEL'), DEFAULT_MODELS.groq), fetchImpl));
  const geminiKey = env('GEMINI_API_KEY') ?? env('GOOGLE_API_KEY');
  if (geminiKey) providers.push(gemini(geminiKey, only(env('GEMINI_MODEL'), DEFAULT_MODELS.gemini), fetchImpl));

  const coolUntil = new Map<string, number>();   // a provider whose models ALL just failed is skipped briefly
  const preferred = new Map<string, number>();   // the model that last worked, tried first next time

  async function once(p: Provider, model: string, req: AiRequest): Promise<{ text?: string; error?: string; timedOut: boolean }> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      return { text: await p.call(model, req, ctl.signal), timedOut: false };
    } catch (err) {
      const timedOut = ctl.signal.aborted;
      return { error: timedOut ? `${p.name} (${model}): timed out after ${timeoutMs}ms` : `${(err as Error).message} [${model}]`, timedOut };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    providers: providers.length,
    async complete(req) {
      if (providers.length === 0) throw new AiUnavailableError('no AI provider is configured');
      const errors: string[] = [];
      const now = Date.now();
      // Healthy providers first; ones in their cool-down only as a last resort.
      const ordered = [...providers].sort((a, b) => Number((coolUntil.get(a.name) ?? 0) > now) - Number((coolUntil.get(b.name) ?? 0) > now));
      for (const p of ordered) {
        const start = Math.min(preferred.get(p.name) ?? 0, p.models.length - 1);
        for (let k = 0; k < p.models.length; k++) {
          const i = (start + k) % p.models.length;
          const r = await once(p, p.models[i], req);
          if (r.text !== undefined) { coolUntil.delete(p.name); preferred.set(p.name, i); return r.text; }
          errors.push(r.error!);
          if (r.timedOut) break;       // a slow provider won't be faster with another model: move on
        }
        coolUntil.set(p.name, Date.now() + 60_000);
      }
      throw new AiUnavailableError(`all AI providers failed (${errors.join(' | ')})`);
    },
    async probe() {
      const out: ProbeResult[] = [];
      for (const p of providers) {
        for (const model of p.models) {
          const t0 = Date.now();
          const r = await once(p, model, { system: 'Reply with the single word OK.', messages: [{ role: 'user', content: 'ping' }], maxTokens: 50, temperature: 0 });
          out.push({ provider: p.name, model, ok: r.text !== undefined, ms: Date.now() - t0, detail: r.text !== undefined ? r.text.trim().slice(0, 40) : r.error! });
        }
      }
      return out;
    },
  };
}

// ── shared instance (tests swap it) ─────────────────────────────────────────

let shared: AiClient | null = null;
export const getAi = (): AiClient => (shared ??= makeAiClient());
export const setAiClient = (c: AiClient | null): void => { shared = c; };

// ── concurrency gate: at most N model calls in flight across ALL tenants ─────

let inFlight = 0;
const waiting: Array<() => void> = [];
export async function throughAiGate<T>(limit: number, work: () => Promise<T>): Promise<T> {
  if (inFlight >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight++;
  try {
    return await work();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}
