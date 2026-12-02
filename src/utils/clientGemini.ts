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
import {
  formatGeminiUserError as formatGeminiCascadeError,
  GEMINI_MODEL_CASCADE,
  generateWithCascadeAndContextReduction,
  getOverloadedCascadeMessage,
} from './geminiCascade';

export { GEMINI_MODEL_CASCADE, getOverloadedCascadeMessage };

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

export function formatGeminiUserError(
  err: unknown,
  language: Language = 'ru'
): string {
  if (err instanceof MissingGeminiKeyError) {
    return err.message;
  }
  return formatGeminiCascadeError(err, language);
}

export async function clientAnalyzeProject(
  project: ProjectRecord,
  language: Language = 'ru',
  compactMode = false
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

  const { parsed, modelUsed, modelId, usedFallbackModel } =
    await generateWithCascadeAndContextReduction<unknown>({
      ai,
      buildPrompt: (contextLevel) =>
        buildUidfProjectAnalysisPrompt(project, language, contextLevel),
      baseConfig: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: UIDF_ANALYSIS_RESPONSE_SCHEMA,
      },
      language,
      mode: 'analysis',
      initialContextLevel: compactMode ? 'compact' : 'full',
    });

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
  language: Language = 'ru',
  compactMode = false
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

  const { parsed, modelUsed, modelId, usedFallbackModel } =
    await generateWithCascadeAndContextReduction<{
      reply: string;
      applyOverrides: boolean;
      investmentAmount?: number;
      monthlyRevenue?: number;
      headcount?: number;
      launchMonths?: number;
      monthlyOpex?: number;
    }>({
      ai,
      buildPrompt: (contextLevel) =>
        buildUidfAnalystChatPrompt({
          project,
          userMessage,
          newDocuments,
          currentEffectiveInputs,
          language,
          contextLevel,
        }),
      baseConfig: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: UIDF_CHAT_RESPONSE_SCHEMA,
      },
      language,
      mode: 'chat',
      initialContextLevel: compactMode ? 'compact' : 'full',
    });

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

function isGatewayOrTimeoutStatus(status: number): boolean {
  return status === 408 || status === 502 || status === 504;
}

function compactProjectDocumentsForRetry(project: ProjectRecord): ProjectRecord {
  if (!project.documents?.length) return project;
  return {
    ...project,
    documents: project.documents.slice(0, 6).map((doc) => ({
      ...doc,
      extractedText:
        doc.extractedText.length > 4000
          ? `${doc.extractedText.slice(0, 2800)}\n...\n${doc.extractedText.slice(-1000)}`
          : doc.extractedText,
    })),
  };
}

async function fetchBackendWithCompactRetry(
  url: string,
  headers: Record<string, string>,
  buildBody: (compactMode: boolean) => Record<string, unknown>
): Promise<Response> {
  let lastNetworkErr: unknown = null;

  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const isRetry = attempt === 1;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(isRetry)),
      });
      if (!isRetry && isGatewayOrTimeoutStatus(res.status)) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return res;
    } catch (err) {
      lastNetworkErr = err;
      if (!isRetry) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      throw err;
    }
  }

  throw lastNetworkErr instanceof Error
    ? lastNetworkErr
    : new Error('Network error');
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
      const res = await fetchBackendWithCompactRetry(
        `/api/projects/${encodeURIComponent(project.id)}/analyze`,
        headers,
        (compact) => ({
          project: compact ? compactProjectDocumentsForRetry(project) : project,
          language,
          compactMode: compact,
        })
      );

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
          throw new Error(errPayload?.error || getOverloadedCascadeMessage(language));
        }
      }
    } catch (err) {
      if (!getClientGeminiApiKey()) {
        if (err instanceof TypeError || (err instanceof Error && err.name === 'AbortError')) {
          throw new Error(getOverloadedCascadeMessage(language));
        }
        throw err instanceof Error ? err : new Error(getOverloadedCascadeMessage(language));
      }
    }
  }

  const analysis = await clientAnalyzeProject(project, language, Boolean(useServerKey));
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
      const res = await fetchBackendWithCompactRetry(
        `/api/projects/${encodeURIComponent(project.id)}/chat`,
        headers,
        (compact) => ({
          project: compact ? compactProjectDocumentsForRetry(project) : project,
          message: userMessage,
          newDocuments: compact
            ? newDocuments.map((d) => ({
                ...d,
                extractedText: d.extractedText.slice(0, 6000),
              }))
            : newDocuments,
          currentEffectiveInputs,
          language,
          compactMode: compact,
        })
      );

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
          throw new Error(errPayload?.error || getOverloadedCascadeMessage(language));
        }
      }
    } catch (err) {
      if (!getClientGeminiApiKey()) {
        if (err instanceof TypeError || (err instanceof Error && err.name === 'AbortError')) {
          throw new Error(getOverloadedCascadeMessage(language));
        }
        throw err instanceof Error ? err : new Error(getOverloadedCascadeMessage(language));
      }
    }
  }

  const resClient = await clientChatWithAnalyst(
    project,
    userMessage,
    newDocuments,
    currentEffectiveInputs,
    language,
    Boolean(useServerKey)
  );
  return { ...resClient, usedFallbackNoServerKey: true };
}

