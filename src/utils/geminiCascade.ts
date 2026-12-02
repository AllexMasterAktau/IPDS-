import { ThinkingLevel, type GenerateContentConfig } from '@google/genai';
import type { Language } from '../types/ipds';
import type { PromptContextLevel } from './uidfAnalysis';

const PRIMARY_MODEL = 'gemini-3.8-flash';
export const GEMINI_MODEL_CASCADE = [
  PRIMARY_MODEL,
  'gemini-4-hydrogen',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
] as const;

export const MODEL_DISPLAY_NAMES: Record<string, string> = {
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-4-hydrogen': 'Gemini 4 Flash',
  'gemini-3.6-flash': 'Gemini 3.6 Flash',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite',
  'gemini-3.1-flash-lite': 'Gemini 3.1 Flash Lite',
  'gemini-3-flash-preview': 'Gemini 3 Flash Preview',
};

const DEFAULT_SHORT_RETRY_DELAY_MS = 650;
const DEFAULT_MODEL_SWITCH_DELAY_MS = 250;

const DEFAULT_TIMEOUTS_MS: Record<'analysis' | 'chat', Record<PromptContextLevel, number>> = {
  analysis: {
    full: 42000,
    compact: 30000,
    minimal: 22000,
  },
  chat: {
    full: 28000,
    compact: 20000,
    minimal: 15000,
  },
};

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getErrorText(err: unknown): string {
  if (err instanceof Error) {
    const causeMsg =
      err.cause && typeof err.cause === 'object' && 'message' in err.cause
        ? ` ${String((err.cause as { message?: unknown }).message || '')}`
        : '';
    return `${err.message || ''}${causeMsg}`.trim();
  }
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function getErrorStatus(err: unknown): number | null {
  if (err && typeof err === 'object') {
    const anyErr = err as {
      status?: unknown;
      code?: unknown;
      statusCode?: unknown;
      cause?: { status?: unknown; code?: unknown; statusCode?: unknown };
    };
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.statusCode === 'number') return anyErr.statusCode;
    if (typeof anyErr.code === 'number') return anyErr.code;
    if (typeof anyErr.cause?.status === 'number') return anyErr.cause.status;
    if (typeof anyErr.cause?.statusCode === 'number') return anyErr.cause.statusCode;
    if (typeof anyErr.cause?.code === 'number') return anyErr.cause.code;
  }
  const msg = getErrorText(err);
  const match =
    msg.match(/"code"\s*:\s*(\d{3})/) ||
    msg.match(/"status"\s*:\s*(\d{3})/) ||
    msg.match(/\b(408|429|500|502|503|504|404|403|401|400)\b/);
  return match ? Number(match[1]) : null;
}

export function isInvalidApiKeyError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 401) return true;
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('api_key_invalid') ||
    msg.includes('api key not valid') ||
    msg.includes('invalid api key') ||
    msg.includes('api key expired')
  );
}

export function isHardQuotaOrModelBlockedError(err: unknown): boolean {
  const status = getErrorStatus(err);
  const msg = getErrorText(err).toLowerCase();
  if (status === 403 || msg.includes('permission_denied')) {
    return !isInvalidApiKeyError(err);
  }
  if (status === 429 || msg.includes('resource_exhausted')) {
    // Only treat as permanent model block when quota limit is literally 0 or model billing/enablement is disabled.
    // Transient free-tier RPM/TPM rate limits MUST fall through to retry with reduced context + cascade switch.
    return (
      msg.includes('limit: 0') ||
      msg.includes('limit:0') ||
      msg.includes('billing') ||
      msg.includes('not enabled')
    );
  }
  return false;
}

export function isTransientOverloadError(err: unknown): boolean {
  if (isInvalidApiKeyError(err)) return false;
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return true;
  }
  const status = getErrorStatus(err);
  if (status === 408 || status === 429 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('unavailable') ||
    msg.includes('resource_exhausted') ||
    msg.includes('resource exhausted') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('too many requests') ||
    msg.includes('service unavailable') ||
    msg.includes('rate limit') ||
    msg.includes('rate_limit') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('time out') ||
    msg.includes('deadline') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('socket hang up') ||
    msg.includes('aborted') ||
    msg.includes('fetch failed') ||
    msg.includes('quota')
  );
}

export function isModelNotFoundOrUnsupportedError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 404) return true;
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('not_found') ||
    msg.includes('no longer available') ||
    msg.includes('is not found') ||
    msg.includes('is not supported') ||
    msg.includes('unsupported')
  );
}

export function isThinkingConfigError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status !== 400) return false;
  const msg = getErrorText(err).toLowerCase();
  return msg.includes('thinking') || msg.includes('thinking_level') || msg.includes('thinkinglevel');
}

export function isContextTooLargeError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status !== 400) return false;
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('token') ||
    msg.includes('context') ||
    msg.includes('too large') ||
    msg.includes('maximum') ||
    msg.includes('exceeds') ||
    msg.includes('length')
  );
}

export function getOverloadedCascadeMessage(language: Language = 'ru'): string {
  return language === 'en'
    ? 'The analytical model is overloaded. Please check back in a few minutes.'
    : 'Аналитическая модель перегружена. Зайдите через несколько минут';
}

export function formatGeminiUserError(err: unknown, language: Language = 'ru'): string {
  if (isInvalidApiKeyError(err)) {
    return language === 'en'
      ? 'Invalid or rejected Gemini API key. Please check your key settings.'
      : 'Недействительный или отклонённый ключ Gemini API. Проверьте настройки ключа.';
  }
  if (
    isTransientOverloadError(err) ||
    isHardQuotaOrModelBlockedError(err) ||
    isModelNotFoundOrUnsupportedError(err)
  ) {
    return getOverloadedCascadeMessage(language);
  }

  const raw = getErrorText(err).trim();
  if (!raw || raw.startsWith('{') || raw.includes('"error"')) {
    return getOverloadedCascadeMessage(language);
  }
  return raw;
}

export function shrinkContextLevel(level: PromptContextLevel): PromptContextLevel {
  if (level === 'full') return 'compact';
  return 'minimal';
}

export function extractJsonText(rawText: string): string {
  const trimmed = rawText.trim();
  if (trimmed.startsWith('```')) {
    const unfenced = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    return unfenced;
  }
  return trimmed;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`Request timeout after ${timeoutMs}ms (${label})`);
          err.name = 'TimeoutError';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface GeminiClientLike {
  models: {
    generateContent: (args: {
      model: string;
      contents: string;
      config?: GenerateContentConfig;
    }) => Promise<{ text?: string | null }>;
  };
}

export interface CascadeExecutionResult<T = unknown> {
  text: string;
  parsed: T;
  modelUsed: string;
  modelId: string;
  usedFallbackModel: boolean;
  contextLevelUsed: PromptContextLevel;
}

export async function generateWithCascadeAndContextReduction<T = unknown>(params: {
  ai: GeminiClientLike;
  buildPrompt: (contextLevel: PromptContextLevel) => string;
  baseConfig: Record<string, unknown>;
  language: Language;
  mode: 'analysis' | 'chat';
  initialContextLevel?: PromptContextLevel;
  options?: {
    shortRetryDelayMs?: number;
    modelSwitchDelayMs?: number;
    timeoutsByLevel?: Record<PromptContextLevel, number>;
  };
}): Promise<CascadeExecutionResult<T>> {
  const {
    ai,
    buildPrompt,
    baseConfig,
    language,
    mode,
    initialContextLevel = 'full',
    options,
  } = params;

  const shortRetryDelayMs = options?.shortRetryDelayMs ?? DEFAULT_SHORT_RETRY_DELAY_MS;
  const modelSwitchDelayMs = options?.modelSwitchDelayMs ?? DEFAULT_MODEL_SWITCH_DELAY_MS;
  const timeoutsByLevel = options?.timeoutsByLevel ?? DEFAULT_TIMEOUTS_MS[mode];

  let lastError: unknown = null;
  let contextLevel: PromptContextLevel = initialContextLevel;

  for (let mIdx = 0; mIdx < GEMINI_MODEL_CASCADE.length; mIdx += 1) {
    const model = GEMINI_MODEL_CASCADE[mIdx];
    let thinkingDisabledForModel = false;

    // До 2 попыток на модель: первичная + 1 короткая повторная попытка с сокращённым контекстом
    let attempt = 0;
    while (attempt <= 1) {
      const attemptConfig: Record<string, unknown> = { ...baseConfig };
      if (thinkingDisabledForModel || contextLevel === 'minimal') {
        delete attemptConfig.thinkingConfig;
      } else if (contextLevel === 'compact' && 'thinkingConfig' in attemptConfig) {
        attemptConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }

      const prompt = buildPrompt(contextLevel);
      const timeoutMs = timeoutsByLevel[contextLevel] ?? timeoutsByLevel.full;

      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model,
            contents: prompt,
            config: attemptConfig as GenerateContentConfig,
          }),
          timeoutMs,
          `${model}:${contextLevel}:a${attempt}`
        );

        const rawText = (response?.text ?? '').trim();
        if (!rawText) {
          throw new Error(
            language === 'en'
              ? 'The model returned an empty response. Please try again.'
              : 'Модель вернула пустой ответ. Повторите попытку.'
          );
        }

        const cleanedJson = extractJsonText(rawText);
        const parsed = JSON.parse(cleanedJson) as T;
        const displayName = MODEL_DISPLAY_NAMES[model] || model;

        return {
          text: cleanedJson,
          parsed,
          modelUsed: `${displayName} (${model})`,
          modelId: model,
          usedFallbackModel: mIdx > 0,
          contextLevelUsed: contextLevel,
        };
      } catch (err) {
        lastError = err;

        if (isInvalidApiKeyError(err)) {
          throw new Error(formatGeminiUserError(err, language));
        }

        // Если модель не поддерживает thinkingConfig — отключаем его для этой модели и повторяем сразу
        if (isThinkingConfigError(err) && !thinkingDisabledForModel && 'thinkingConfig' in attemptConfig) {
          thinkingDisabledForModel = true;
          continue;
        }

        // Модель не найдена / жёстко отключена (limit: 0 или 403) — сразу переходим к следующей модели
        if (isModelNotFoundOrUnsupportedError(err) || isHardQuotaOrModelBlockedError(err)) {
          break;
        }

        // При перегрузке/лимитах/таймауте/большом контексте — сокращаем контекст и делаем короткую повторную попытку,
        // а если повторная попытка на этой модели также не удалась — переключаемся на следующую модель каскада.
        if (isTransientOverloadError(err) || isContextTooLargeError(err)) {
          contextLevel = shrinkContextLevel(contextLevel);
          if (attempt === 0) {
            attempt += 1;
            await sleep(shortRetryDelayMs);
            continue;
          }
          if (mIdx < GEMINI_MODEL_CASCADE.length - 1) {
            await sleep(modelSwitchDelayMs);
          }
          break;
        }

        // Любая другая модельная ошибка (пустой ответ, обрыв JSON, 500):
        // сокращаем контекст, делаем короткую попытку, затем переключаемся на следующую модель.
        contextLevel = shrinkContextLevel(contextLevel);
        if (attempt === 0) {
          attempt += 1;
          await sleep(Math.min(350, shortRetryDelayMs));
          continue;
        }
        break;
      }
    }
  }

  if (lastError && isInvalidApiKeyError(lastError)) {
    throw new Error(formatGeminiUserError(lastError, language));
  }
  throw new Error(getOverloadedCascadeMessage(language));
}
