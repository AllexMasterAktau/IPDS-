import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  FinancialInputs,
  Language,
  LocalDocumentDigest,
  ProjectAnalysis,
  ProjectRecord,
} from '../src/types/ipds';
import {
  buildUidfAnalystChatPrompt,
  buildUidfProjectAnalysisPrompt,
  normalizeUidfProjectAnalysisResponse,
  UIDF_ANALYSIS_RESPONSE_SCHEMA,
  UIDF_CHAT_RESPONSE_SCHEMA,
} from '../src/utils/uidfAnalysis';

/**
 * Инициализация клиента Gemini API строго на стороне сервера.
 * API-ключ автоматически подхватывается из переменной окружения process.env.GEMINI_API_KEY
 * (настраивается в панели Settings > Secrets в Google AI Studio или в файле .env).
 */
function getGeminiClient(clientApiKey?: string): GoogleGenAI {
  const apiKey = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    clientApiKey ||
    ''
  ).trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY или GOOGLE_API_KEY не настроен на сервере. Добавьте ключ в Settings > Secrets в Google AI Studio или введите ключ в браузере.'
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

const PRIMARY_MODEL = 'gemini-3.8-flash';
export const GEMINI_MODEL_CASCADE = [
  PRIMARY_MODEL,
  'gemini-4-hydrogen',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
] as const;
const RETRY_DELAYS_MS = [1000, 2000];

const MODEL_DISPLAY_NAMES: Record<string, string> = {
  'gemini-3.8-flash': 'Gemini 3.8 Flash',
  'gemini-4-hydrogen': 'Gemini 4 Flash',
  'gemini-3.6-flash': 'Gemini 3.6 Flash',
  'gemini-3.5-flash-lite': 'Gemini 3.5 Flash Lite',
  'gemini-3.1-flash-lite': 'Gemini 3.1 Flash Lite',
  'gemini-3-flash-preview': 'Gemini 3 Flash Preview',
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorText(err: unknown): string {
  if (err instanceof Error) return err.message || '';
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function getErrorStatus(err: unknown): number | null {
  if (err && typeof err === 'object') {
    const anyErr = err as { status?: unknown; code?: unknown };
    if (typeof anyErr.status === 'number') return anyErr.status;
    if (typeof anyErr.code === 'number') return anyErr.code;
  }
  const msg = getErrorText(err);
  const match = msg.match(/"code"\s*:\s*(\d{3})/) || msg.match(/\b(429|503|404|403|401|400)\b/);
  return match ? Number(match[1]) : null;
}

function isInvalidApiKeyError(err: unknown): boolean {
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

function isHardQuotaOrModelBlockedError(err: unknown): boolean {
  const status = getErrorStatus(err);
  const msg = getErrorText(err).toLowerCase();
  if (status === 403 || msg.includes('permission_denied')) {
    return !isInvalidApiKeyError(err);
  }
  if (status === 429 || msg.includes('resource_exhausted')) {
    return (
      msg.includes('limit: 0') ||
      msg.includes('free_tier') ||
      msg.includes('billing') ||
      msg.includes('not enabled')
    );
  }
  return false;
}

export function isTransientOverloadError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status === 429 || status === 503) return true;
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('unavailable') ||
    msg.includes('resource_exhausted') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('too many requests') ||
    msg.includes('service unavailable') ||
    msg.includes('rate limit')
  );
}

function isModelNotFoundOrUnsupportedError(err: unknown): boolean {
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

function isThinkingConfigError(err: unknown): boolean {
  const status = getErrorStatus(err);
  if (status !== 400) return false;
  const msg = getErrorText(err).toLowerCase();
  return msg.includes('thinking') || msg.includes('thinking_level') || msg.includes('thinkinglevel');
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

async function generateWithRetryAndFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    config: Record<string, unknown>;
  },
  language: Language
): Promise<{
  text: string;
  modelUsed: string;
  modelId: string;
  usedFallbackModel: boolean;
}> {
  let lastError: unknown = null;

  for (let mIdx = 0; mIdx < GEMINI_MODEL_CASCADE.length; mIdx += 1) {
    const model = GEMINI_MODEL_CASCADE[mIdx];
    let activeConfig: Record<string, unknown> = { ...params.config };

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: params.contents,
          config: activeConfig as never,
        });
        const rawText = (response.text ?? '').trim();
        if (!rawText) {
          throw new Error(
            language === 'en'
              ? 'The model returned an empty response. Please try again.'
              : 'Модель вернула пустой ответ. Повторите попытку.'
          );
        }
        const displayName = MODEL_DISPLAY_NAMES[model] || model;
        return {
          text: rawText,
          modelUsed: `${displayName} (${model})`,
          modelId: model,
          usedFallbackModel: mIdx > 0,
        };
      } catch (err) {
        lastError = err;

        if (isInvalidApiKeyError(err)) {
          throw new Error(formatGeminiUserError(err, language));
        }

        if (isThinkingConfigError(err) && 'thinkingConfig' in activeConfig) {
          const { thinkingConfig: _removed, ...restConfig } = activeConfig;
          activeConfig = restConfig;
          continue;
        }

        if (
          isModelNotFoundOrUnsupportedError(err) ||
          isHardQuotaOrModelBlockedError(err)
        ) {
          break;
        }

        if (isTransientOverloadError(err)) {
          if (attempt < RETRY_DELAYS_MS.length) {
            await sleep(RETRY_DELAYS_MS[attempt]);
            continue;
          }
          break;
        }

        // For any unexpected model-level error (e.g. empty response or 500), try next model in cascade
        break;
      }
    }
  }

  if (lastError && isInvalidApiKeyError(lastError)) {
    throw new Error(formatGeminiUserError(lastError, language));
  }
  throw new Error(getOverloadedCascadeMessage(language));
}

export async function analyzeProjectWithGemini(
  project: ProjectRecord,
  language: Language = 'ru',
  clientApiKey?: string
): Promise<ProjectAnalysis> {
  const ai = getGeminiClient(clientApiKey);
  const prompt = buildUidfProjectAnalysisPrompt(project, language);

  const { text: rawText, modelUsed, modelId, usedFallbackModel } =
    await generateWithRetryAndFallback(
      ai,
      {
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: UIDF_ANALYSIS_RESPONSE_SCHEMA,
        },
      },
      language
    );

  const parsed = JSON.parse(rawText) as unknown;
  return normalizeUidfProjectAnalysisResponse(
    parsed,
    project,
    { modelUsed, modelId, usedFallbackModel },
    language
  );
}

export async function chatWithAnalystGemini(
  project: ProjectRecord,
  userMessage: string,
  newDocuments: LocalDocumentDigest[],
  currentEffectiveInputs?: FinancialInputs,
  language: Language = 'ru',
  clientApiKey?: string
): Promise<{
  reply: string;
  suggestedOverrides: Partial<FinancialInputs> | null;
  modelUsed: string;
  modelId: string;
  usedFallbackModel: boolean;
}> {
  const ai = getGeminiClient(clientApiKey);
  const prompt = buildUidfAnalystChatPrompt({
    project,
    userMessage,
    newDocuments,
    currentEffectiveInputs,
    language,
  });

  const { text: rawText, modelUsed, modelId, usedFallbackModel } =
    await generateWithRetryAndFallback(
      ai,
      {
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: UIDF_CHAT_RESPONSE_SCHEMA,
        },
      },
      language
    );

  const parsed = JSON.parse(rawText) as {
    reply: string;
    applyOverrides: boolean;
    investmentAmount?: number;
    monthlyRevenue?: number;
    headcount?: number;
    launchMonths?: number;
    monthlyOpex?: number;
  };

  let suggestedOverrides: Partial<FinancialInputs> | null = null;
  if (parsed.applyOverrides) {
    suggestedOverrides = {};
    if (typeof parsed.investmentAmount === 'number' && parsed.investmentAmount > 0) {
      suggestedOverrides.investmentAmount = Math.round(parsed.investmentAmount);
    }
    if (typeof parsed.monthlyRevenue === 'number' && parsed.monthlyRevenue > 0) {
      suggestedOverrides.monthlyRevenue = Math.round(parsed.monthlyRevenue);
    }
    if (typeof parsed.headcount === 'number' && parsed.headcount > 0) {
      suggestedOverrides.headcount = Math.round(parsed.headcount);
    }
    if (typeof parsed.launchMonths === 'number' && parsed.launchMonths >= 0) {
      suggestedOverrides.launchMonths = Math.round(parsed.launchMonths);
    }
    if (typeof parsed.monthlyOpex === 'number' && parsed.monthlyOpex > 0) {
      suggestedOverrides.monthlyOpex = Math.round(parsed.monthlyOpex);
    }
    if (Object.keys(suggestedOverrides).length === 0) {
      suggestedOverrides = null;
    }
  }

  return {
    reply: parsed.reply,
    suggestedOverrides,
    modelUsed,
    modelId,
    usedFallbackModel,
  };
}
