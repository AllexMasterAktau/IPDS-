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
import {
  formatGeminiUserError,
  GEMINI_MODEL_CASCADE,
  generateWithCascadeAndContextReduction,
  getOverloadedCascadeMessage,
  isTransientOverloadError,
} from '../src/utils/geminiCascade';

export {
  formatGeminiUserError,
  GEMINI_MODEL_CASCADE,
  getOverloadedCascadeMessage,
  isTransientOverloadError,
};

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

export async function analyzeProjectWithGemini(
  project: ProjectRecord,
  language: Language = 'ru',
  clientApiKey?: string,
  compactMode = false
): Promise<ProjectAnalysis> {
  const ai = getGeminiClient(clientApiKey);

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

export async function chatWithAnalystGemini(
  project: ProjectRecord,
  userMessage: string,
  newDocuments: LocalDocumentDigest[],
  currentEffectiveInputs?: FinancialInputs,
  language: Language = 'ru',
  clientApiKey?: string,
  compactMode = false
): Promise<{
  reply: string;
  suggestedOverrides: Partial<FinancialInputs> | null;
  modelUsed: string;
  modelId: string;
  usedFallbackModel: boolean;
}> {
  const ai = getGeminiClient(clientApiKey);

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
    reply: parsed.reply,
    suggestedOverrides,
    modelUsed,
    modelId,
    usedFallbackModel,
  };
}
