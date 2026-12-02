import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  FinancialInputs,
  Language,
  LocalDocumentDigest,
  ProjectAnalysis,
  ProjectRecord,
} from '../types/ipds';
import {
  buildUidfAnalystChatPrompt,
  buildUidfProjectAnalysisPrompt,
  normalizeUidfProjectAnalysisResponse,
  UIDF_ANALYSIS_RESPONSE_SCHEMA,
  UIDF_CHAT_RESPONSE_SCHEMA,
} from './uidfAnalysis';

export const LS_GEMINI_KEY = 'ipds_gemini_api_key_v1';

export interface RuntimeServerInfo {
  hasBackend: boolean;
  serverGeminiConfigured: boolean;
}

declare global {
  interface Window {
    __IPDS_RUNTIME__?: {
      hasBackend?: boolean;
      serverGeminiConfigured?: boolean;
    };
  }
}

export function getRuntimeServerInfo(): RuntimeServerInfo {
  if (typeof window === 'undefined') {
    return { hasBackend: false, serverGeminiConfigured: false };
  }
  const rt = window.__IPDS_RUNTIME__;
  return {
    hasBackend: Boolean(rt?.hasBackend),
    serverGeminiConfigured: Boolean(rt?.serverGeminiConfigured),
  };
}

export class MissingGeminiKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MissingGeminiKeyError';
  }
}

export function getBuildEnvGeminiApiKey(): string {
  const viteGemini = (import.meta.env.VITE_GEMINI_API_KEY as string | undefined) || '';
  if (viteGemini.trim()) return viteGemini.trim();
  const viteGoogle = (import.meta.env.VITE_GOOGLE_API_KEY as string | undefined) || '';
  return viteGoogle.trim();
}

export function getClientGeminiApiKey(): string {
  try {
    const localKey = (localStorage.getItem(LS_GEMINI_KEY) || '').trim();
    if (localKey) return localKey;
  } catch {}
  return getBuildEnvGeminiApiKey();
}

export function isGeminiKeyAvailable(serverGeminiConfiguredOverride?: boolean | null): boolean {
  if (getClientGeminiApiKey()) return true;
  if (typeof serverGeminiConfiguredOverride === 'boolean') {
    return serverGeminiConfiguredOverride;
  }
  return getRuntimeServerInfo().serverGeminiConfigured;
}

export function setClientGeminiApiKey(key: string) {
  try {
    localStorage.setItem(LS_GEMINI_KEY, key.trim());
  } catch {}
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
  const match =
    msg.match(/"code"\s*:\s*(\d{3})/) ||
    msg.match(/\b(429|503|404|403|401|400)\b/);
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

function isTransientOverloadError(err: unknown): boolean {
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

export function formatGeminiUserError(
  err: unknown,
  language: Language = 'ru'
): string {
  if (err instanceof MissingGeminiKeyError) {
    return err.message;
  }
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

        break;
      }
    }
  }

  if (lastError && isInvalidApiKeyError(lastError)) {
    throw new Error(formatGeminiUserError(lastError, language));
  }
  throw new Error(getOverloadedCascadeMessage(language));
}

export async function clientAnalyzeProject(
  project: ProjectRecord,
  language: Language = 'ru'
): Promise<ProjectAnalysis> {
  const apiKey = getClientGeminiApiKey();
  if (!apiKey) {
    throw new MissingGeminiKeyError(
      language === 'en'
        ? 'Gemini API key is not configured yet. Please sign in as administrator (?admin=1) to configure it.'
        : 'Ключ Gemini API ещё не задан. Для настройки ключа войдите как администратор или откройте терминал с ?admin=1.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
  });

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

export async function clientChatWithAnalyst(
  project: ProjectRecord,
  userMessage: string,
  newDocuments: LocalDocumentDigest[],
  currentEffectiveInputs?: FinancialInputs,
  language: Language = 'ru'
): Promise<{
  reply: string;
  suggestedOverrides: Partial<FinancialInputs> | null;
  modelUsed: string;
  modelId: string;
  usedFallbackModel: boolean;
}> {
  const apiKey = getClientGeminiApiKey();
  if (!apiKey) {
    throw new MissingGeminiKeyError(
      language === 'en'
        ? 'Gemini API key is not configured yet. Please sign in as administrator (?admin=1) to configure it.'
        : 'Ключ Gemini API ещё не задан. Для настройки ключа войдите как администратор или откройте терминал с ?admin=1.'
    );
  }

  const ai = new GoogleGenAI({
    apiKey,
  });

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

  const parsed = JSON.parse(rawText) as any;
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
    reply: parsed.reply || '',
    suggestedOverrides,
    modelUsed,
    modelId,
    usedFallbackModel,
  };
}

export async function analyzeProjectSmart(
  project: ProjectRecord,
  language: Language = 'ru',
  sessionToken?: string,
  serverGeminiConfigured?: boolean | null
): Promise<{ analysis: ProjectAnalysis; usedFallbackNoServerKey: boolean }> {
  const runtime = getRuntimeServerInfo();
  const useServerKey =
    runtime.hasBackend &&
    (serverGeminiConfigured ?? runtime.serverGeminiConfigured) === true;

  if (useServerKey) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionToken) {
        headers.Authorization = `Bearer ${sessionToken}`;
      }
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/analyze`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project, language }),
      });

      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; analysis?: ProjectAnalysis };
        if (data?.ok && data.analysis) {
          return { analysis: data.analysis, usedFallbackNoServerKey: false };
        }
      }

      if (res.status !== 404) {
        const errPayload = (await res.json().catch(() => null)) as {
          code?: string;
          error?: string;
        } | null;
        if (errPayload?.code !== 'NO_API_KEY') {
          throw new Error(errPayload?.error || formatGeminiUserError(null, language));
        }
      }
    } catch (err) {
      // If it's a real non-key backend/overload error (not network/404/NO_API_KEY), surface it
      if (
        err instanceof Error &&
        !(err instanceof TypeError) &&
        !getClientGeminiApiKey()
      ) {
        throw err;
      }
      if (err instanceof Error && !(err instanceof TypeError)) {
        // Only fall back to client key if user actually has a client key configured
        if (!getClientGeminiApiKey()) {
          throw err;
        }
      }
    }
  }

  const analysis = await clientAnalyzeProject(project, language);
  return { analysis, usedFallbackNoServerKey: true };
}

export async function chatWithAnalystSmart(
  project: ProjectRecord,
  userMessage: string,
  newDocuments: LocalDocumentDigest[],
  currentEffectiveInputs?: FinancialInputs,
  language: Language = 'ru',
  sessionToken?: string,
  serverGeminiConfigured?: boolean | null
): Promise<{
  reply: string;
  suggestedOverrides: Partial<FinancialInputs> | null;
  modelUsed: string;
  modelId: string;
  usedFallbackModel: boolean;
  usedFallbackNoServerKey: boolean;
}> {
  const runtime = getRuntimeServerInfo();
  const useServerKey =
    runtime.hasBackend &&
    (serverGeminiConfigured ?? runtime.serverGeminiConfigured) === true;

  if (useServerKey) {
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (sessionToken) {
        headers.Authorization = `Bearer ${sessionToken}`;
      }
      const res = await fetch(`/api/projects/${encodeURIComponent(project.id)}/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          project,
          message: userMessage,
          newDocuments,
          currentEffectiveInputs,
          language,
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          assistantMessage?: {
            content?: string;
            suggestedOverrides?: Partial<FinancialInputs> | null;
            modelUsed?: string;
            modelId?: string;
            usedFallbackModel?: boolean;
          };
        };
        if (data?.ok && data.assistantMessage?.content) {
          return {
            reply: data.assistantMessage.content,
            suggestedOverrides: data.assistantMessage.suggestedOverrides ?? null,
            modelUsed: data.assistantMessage.modelUsed || 'Gemini',
            modelId: data.assistantMessage.modelId || '',
            usedFallbackModel: Boolean(data.assistantMessage.usedFallbackModel),
            usedFallbackNoServerKey: false,
          };
        }
      }

      if (res.status !== 404) {
        const errPayload = (await res.json().catch(() => null)) as {
          code?: string;
          error?: string;
        } | null;
        if (errPayload?.code !== 'NO_API_KEY') {
          throw new Error(errPayload?.error || formatGeminiUserError(null, language));
        }
      }
    } catch (err) {
      if (err instanceof Error && !(err instanceof TypeError)) {
        if (!getClientGeminiApiKey()) {
          throw err;
        }
      }
    }
  }

  const resClient = await clientChatWithAnalyst(
    project,
    userMessage,
    newDocuments,
    currentEffectiveInputs,
    language
  );
  return { ...resClient, usedFallbackNoServerKey: true };
}

