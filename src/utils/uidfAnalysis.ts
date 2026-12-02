import { Type } from '@google/genai';
import type {
  AdaptiveKpiItem,
  DataReliabilityLevel,
  DialogueMessage,
  FinancialInputs,
  InvestmentCommitteeVerdict,
  Language,
  LocalDocumentDigest,
  ProjectAnalysis,
  ProjectRecommendations,
  ProjectRecord,
  ProjectScenario,
  RiskDimension,
  RiskItem,
  RiskSeverity,
  UidfAssessmentMeta,
} from '../types/ipds';

export type PromptContextLevel = 'full' | 'compact' | 'minimal';

function truncateSmartText(text: string, maxChars: number, omissionNote = 'часть текста опущена при сокращении контекста'): string {
  const clean = (text || '').trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 160) return `${clean.slice(0, Math.max(40, maxChars - 3))}...`;
  const headLen = Math.floor(maxChars * 0.7);
  const tailLen = Math.max(80, maxChars - headLen - omissionNote.length - 16);
  const head = clean.slice(0, headLen).trimEnd();
  const tail = clean.slice(clean.length - tailLen).trimStart();
  return `${head}\n... [${omissionNote}] ...\n${tail}`;
}

export function buildUidfDocumentsContext(
  documents: LocalDocumentDigest[],
  contextLevel: PromptContextLevel = 'full'
): string {
  if (!documents.length) {
    return 'ДОКУМЕНТЫ НЕ ПРИКРЕПЛЕНЫ [GAP]: Пользователь не прикрепил локальные файлы. Проведи оценку строго на базе паспорта проекта и комментария, честно отмечай все отсутствующие первичные данные тегом [GAP] и разделяй гипотезы от фактов.';
  }

  const totalBudget =
    contextLevel === 'minimal' ? 8000 : contextLevel === 'compact' ? 24000 : 120000;
  const maxDocsWithBody = contextLevel === 'minimal' ? 4 : documents.length;
  const perDocBudget = Math.max(
    1200,
    Math.floor(totalBudget / Math.max(1, Math.min(documents.length, maxDocsWithBody)))
  );

  let usedChars = 0;
  return documents
    .map((doc, idx) => {
      if (idx >= maxDocsWithBody || usedChars >= totalBudget) {
        return `--- ДОКУМЕНТ #${idx + 1}: ${doc.name} (${doc.fileType}, ${doc.charCount} симв.) — [текст опущен при сокращении контекста] ---`;
      }
      const remaining = Math.max(600, totalBudget - usedChars);
      const allowance = Math.min(perDocBudget, remaining);
      const body = truncateSmartText(
        doc.extractedText,
        allowance,
        'фрагмент сокращён для экономии токенов при перегрузке модели'
      );
      usedChars += body.length;
      return `--- ДОКУМЕНТ #${idx + 1}: ${doc.name} (${doc.fileType}, ${doc.charCount} симв.) ---\n${body}`;
    })
    .join('\n\n');
}

export function normalizeRiskSeverity(raw: unknown): RiskSeverity {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'critical' || s.includes('критич')) return 'critical';
  if (s === 'high' || s.includes('высок')) return 'high';
  if (s === 'low' || s.includes('низк')) return 'low';
  return 'medium';
}

export function normalizeDataReliabilityLevel(raw: unknown): DataReliabilityLevel {
  const s = String(raw || '').toUpperCase().trim();
  if (s === 'HIGH' || s.includes('ВЫСОК')) return 'HIGH';
  if (s === 'LOW' || s.includes('НИЗК')) return 'LOW';
  return 'MEDIUM';
}

export const UIDF_ANALYSIS_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    executiveSummary: {
      type: Type.STRING,
      description: 'Чёткое итоговое резюме проекта по фактам и расчётам без воды (3-5 предложений).',
    },
    investmentCommitteeVerdict: {
      type: Type.STRING,
      description: 'Одно из: GO, CONDITIONAL_GO, NO_GO',
    },
    investmentCommitteeVerdictReason: {
      type: Type.STRING,
      description: 'Предметное обоснование вердикта с опорой на математику, надёжность данных и стоп-факторы.',
    },
    uidfMeta: {
      type: Type.OBJECT,
      properties: {
        dataReliabilityLevel: {
          type: Type.STRING,
          description: 'Одно из: HIGH, MEDIUM, LOW',
        },
        dataReliabilitySummary: {
          type: Type.STRING,
          description: 'Краткая оценка полноты, свежести и достоверности исходных материалов (что подтверждено [FACT], а что [CLAIM]/[GAP]).',
        },
        projectVsDataSeparation: {
          type: Type.STRING,
          description: 'Разделение оценки самого проекта/бизнес-идеи и качества/полноты предоставленных данных.',
        },
        internalAuditSummary: {
          type: Type.STRING,
          description: 'Итог внутренней перепроверки (вторая позиция эксперта, проверка математики, критических стоп-факторов и скорректированных выводов). Без черновиков и стенограммы спора.',
        },
        activatedExpertRoles: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Активированные роли под специфику проекта (например: Финансовый аналитик, Корпоративный юрист, Отраслевой технолог, Риск-менеджер).',
        },
        criticalStopFactorPresent: {
          type: Type.BOOLEAN,
          description: 'true, если выявлен критический стоп-фактор (юридический, финансовый, технический или критический разрыв данных). При true вердикт не может быть GO.',
        },
      },
      required: [
        'dataReliabilityLevel',
        'dataReliabilitySummary',
        'projectVsDataSeparation',
        'internalAuditSummary',
        'activatedExpertRoles',
        'criticalStopFactorPresent',
      ],
    },
    baselineInputs: {
      type: Type.OBJECT,
      properties: {
        investmentAmount: {
          type: Type.NUMBER,
          description: 'Реалистичная сумма инвестиций (CAPEX) в полных единицах валюты.',
        },
        monthlyRevenue: {
          type: Type.NUMBER,
          description: 'Реалистичная ежемесячная выручка после выхода на режим, в полных единицах валюты.',
        },
        headcount: {
          type: Type.INTEGER,
          description: 'Предполагаемое количество сотрудников (чел.).',
        },
        launchMonths: {
          type: Type.INTEGER,
          description: 'Реалистичный срок запуска в месяцах (целое число, 1-36).',
        },
        monthlyOpex: {
          type: Type.NUMBER,
          description: 'Совокупные ежемесячные операционные расходы (ФОТ, аренда, сырьё, маркетинг, налоги) в полных единицах валюты.',
        },
        workingCapitalReservePct: {
          type: Type.NUMBER,
          description: 'Резерв на запуск и оборотный капитал в % от инвестиций (обычно 10-25).',
        },
      },
      required: [
        'investmentAmount',
        'monthlyRevenue',
        'headcount',
        'launchMonths',
        'monthlyOpex',
        'workingCapitalReservePct',
      ],
    },
    payrollPerEmployeeMonthly: {
      type: Type.NUMBER,
      description: 'Средние ежемесячные затраты на одного сотрудника (ФОТ + налоги) в выбранной валюте.',
    },
    costStructure: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING },
          amount: { type: Type.NUMBER },
          sharePct: { type: Type.NUMBER },
          note: { type: Type.STRING },
        },
        required: ['category', 'amount', 'sharePct', 'note'],
      },
    },
    revenueDrivers: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Ключевые драйверы выручки и монетизации с краткой ссылкой на основание/допущение (3-5 пунктов).',
    },
    unitEconomicsSummary: {
      type: Type.STRING,
      description: 'Пояснение структуры затрат, маржинальности, логики окупаемости и сверки математики.',
    },
    adaptiveKpis: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          name: { type: Type.STRING },
          targetValue: { type: Type.STRING },
          formulaOrLogic: { type: Type.STRING },
          basis: { type: Type.STRING },
        },
        required: ['name', 'targetValue', 'formulaOrLogic', 'basis'],
      },
      description: '3-5 предметных адаптивных KPI, характерных именно для данной отрасли и модели проекта.',
    },
    scenarios: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: {
            type: Type.STRING,
            description: 'Строго одно из: optimistic, baseline, pessimistic',
          },
          title: { type: Type.STRING },
          monthlyRevenueEstimate: { type: Type.STRING },
          paybackEstimate: { type: Type.STRING },
          keyConditions: { type: Type.STRING },
          basis: { type: Type.STRING },
        },
        required: [
          'label',
          'title',
          'monthlyRevenueEstimate',
          'paybackEstimate',
          'keyConditions',
          'basis',
        ],
      },
      description: 'Три сценария: optimistic, baseline, pessimistic.',
    },
    independentValuation: {
      type: Type.OBJECT,
      properties: {
        claimedProjectValue: { type: Type.STRING },
        realisticProjectValueRange: { type: Type.STRING },
        valuationMethodology: { type: Type.STRING },
        claimedInvestment: { type: Type.STRING },
        realisticInvestmentAmount: { type: Type.STRING },
        investmentGapExplanation: { type: Type.STRING },
        claimedPayback: { type: Type.STRING },
        realisticPaybackBase: { type: Type.STRING },
        realisticPaybackStress: { type: Type.STRING },
        paybackComment: { type: Type.STRING },
      },
      required: [
        'claimedProjectValue',
        'realisticProjectValueRange',
        'valuationMethodology',
        'claimedInvestment',
        'realisticInvestmentAmount',
        'investmentGapExplanation',
        'claimedPayback',
        'realisticPaybackBase',
        'realisticPaybackStress',
        'paybackComment',
      ],
    },
    committeeAudit: {
      type: Type.OBJECT,
      properties: {
        unitEconomicsCheck: { type: Type.STRING },
        demandAndPainCheck: { type: Type.STRING },
        competitiveMoatCheck: { type: Type.STRING },
        teamAndSkinInTheGame: { type: Type.STRING },
        stressTestSummary: { type: Type.STRING },
        exitAndTrancheLogic: { type: Type.STRING },
        unverifiedRedFlags: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        founderHardQuestions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: [
        'unitEconomicsCheck',
        'demandAndPainCheck',
        'competitiveMoatCheck',
        'teamAndSkinInTheGame',
        'stressTestSummary',
        'exitAndTrancheLogic',
        'unverifiedRedFlags',
        'founderHardQuestions',
      ],
    },
    legalCompliance: {
      type: Type.OBJECT,
      properties: {
        jurisdictionSummary: { type: Type.STRING },
        activityClassificationStatus: {
          type: Type.STRING,
          description: 'Одно из: provided, missing_suggested',
        },
        suggestedBusinessScope: { type: Type.STRING },
        suggestedActivityType: { type: Type.STRING },
        suggestedOkedCode: { type: Type.STRING },
        missingFieldsWarning: { type: Type.STRING },
        taxCodeChecks: { type: Type.STRING },
        entrepreneurialCodeChecks: { type: Type.STRING },
        civilCodeChecks: { type: Type.STRING },
        criminalCodeRisks: { type: Type.STRING },
        industryLicensingRequirements: { type: Type.STRING },
        legalStopFactors: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
      },
      required: [
        'jurisdictionSummary',
        'activityClassificationStatus',
        'suggestedBusinessScope',
        'suggestedActivityType',
        'suggestedOkedCode',
        'missingFieldsWarning',
        'taxCodeChecks',
        'entrepreneurialCodeChecks',
        'civilCodeChecks',
        'criminalCodeRisks',
        'industryLicensingRequirements',
        'legalStopFactors',
      ],
    },
    contradictionsAndGaps: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Найденные противоречия между документами/цифрами и критические пробелы данных [GAP] с указанием основания.',
    },
    risks: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          dimension: {
            type: Type.STRING,
            description: 'Одно из: market, legal, operational, hr, regional',
          },
          dimensionLabel: {
            type: Type.STRING,
            description: 'Название контура риска',
          },
          title: { type: Type.STRING },
          severity: {
            type: Type.STRING,
            description: 'Одно из: critical, high, medium, low',
          },
          description: { type: Type.STRING },
          mitigation: { type: Type.STRING },
          basis: {
            type: Type.STRING,
            description: 'Краткое основание/источник вывода: документ, раздел/лист, расчёт или норма права.',
          },
        },
        required: [
          'dimension',
          'dimensionLabel',
          'title',
          'severity',
          'description',
          'mitigation',
          'basis',
        ],
      },
    },
    assumptions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Ключевые допущения финансовой модели при нехватке данных [GAP] (3-6 пунктов).',
    },
    preLaunchSteps: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Приоритетные шаги до запуска и привлечения финансирования (3-5 пунктов).',
    },
    recommendations: {
      type: Type.OBJECT,
      properties: {
        analystConclusion: { type: Type.STRING },
        riskMitigationMeasures: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        crisisAndBottleneckPlan: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        growthPlanAndMetrics: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
        },
        hiddenOpportunitiesAndAlternatives: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Неочевидные возможности, альтернативные конфигурации сделки/модели и способы повысить эффективность или снизить риск (2-4 пункта).',
        },
        dataClarificationFocus: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Что именно необходимо уточнить и запросить у инициатора для закрытия пробелов [GAP] (3-5 пунктов).',
        },
      },
      required: [
        'analystConclusion',
        'riskMitigationMeasures',
        'crisisAndBottleneckPlan',
        'growthPlanAndMetrics',
        'hiddenOpportunitiesAndAlternatives',
        'dataClarificationFocus',
      ],
    },
  },
  required: [
    'executiveSummary',
    'investmentCommitteeVerdict',
    'investmentCommitteeVerdictReason',
    'uidfMeta',
    'baselineInputs',
    'payrollPerEmployeeMonthly',
    'costStructure',
    'revenueDrivers',
    'unitEconomicsSummary',
    'adaptiveKpis',
    'scenarios',
    'independentValuation',
    'committeeAudit',
    'legalCompliance',
    'contradictionsAndGaps',
    'risks',
    'assumptions',
    'preLaunchSteps',
    'recommendations',
  ],
};

export function buildUidfProjectAnalysisPrompt(
  project: ProjectRecord,
  language: Language = 'ru',
  contextLevel: PromptContextLevel = 'full'
): string {
  const regionLabel =
    project.region === 'Свой вариант' && project.customRegion
      ? project.customRegion
      : project.region;
  const targetLangInstruction =
    language === 'en' ? 'in English' : 'на русском языке';
  const hasMissingActivityFields =
    !project.businessScope?.trim() ||
    !project.activityType?.trim() ||
    !project.okedCode?.trim();
  const commentLimit = contextLevel === 'minimal' ? 900 : contextLevel === 'compact' ? 2200 : 8000;
  const trimmedComment = project.comment
    ? truncateSmartText(project.comment, commentLimit, 'комментарий сокращён')
    : 'Нет дополнительного комментария';
  const docsContext = buildUidfDocumentsContext(project.documents, contextLevel);

  const passportBlock = `ПАСПОРТ ПРОЕКТА:
- Название проекта: ${project.projectName}
- Инициатор / Контакт: ${project.fullName}
- Регион реализации: ${regionLabel}
- Валюта расчётов: ${project.currencyCode} (${project.currencySymbol})
- Категория / отрасль: ${project.category || 'Не указана'}
- Род деятельности: ${project.businessScope?.trim() || 'НЕ УКАЗАН (требуется определить и предложить)'}
- Вид деятельности: ${project.activityType?.trim() || 'НЕ УКАЗАН (требуется определить и предложить)'}
- Код ОКЭД / ОКВЭД / классификатор: ${project.okedCode?.trim() || 'НЕ УКАЗАН (требуется определить и предложить)'}
- Комментарий инициатора: ${trimmedComment}

ЛОКАЛЬНО ИЗВЛЕЧЁННЫЙ КОНТЕКСТ ДОКУМЕНТОВ (исходные файлы остаются у пользователя):
${docsContext}`;

  if (contextLevel === 'minimal') {
    return `Ты — аналитическое ядро «IPDS Терминал» (методология UIDF). Проведи сжатый, точный независимый аудит проекта. Все текстовые поля сформируй строго ${targetLangInstruction}.

${passportBlock}

ПРАВИЛА UIDF (СТРОГО БЕЗ ВОДЫ И ЧЕРНОВИКОВ):
- Отделяй факты [FACT], заявления [CLAIM], расчёты [ANALYSIS] и нехватку данных [GAP]. Ничего не выдумывай.
- Отдель оценённый потенциал проекта от полноты данных (uidfMeta). Если есть критический стоп-фактор (criticalStopFactorPresent = true или риск severity = "critical"), вердикт НЕ МОЖЕТ быть GO — только NO_GO или CONDITIONAL_GO.
- Суммы в baselineInputs, payrollPerEmployeeMonthly и costStructure — в ${project.currencyCode} (costStructure.amount ≈ investmentAmount, sharePct ≈ 100%).
- Заполни 3 сценария (optimistic, baseline, pessimistic), 3-4 adaptiveKpis, independentValuation, committeeAudit (в т.ч. founderHardQuestions 3-4 вопроса), legalCompliance для «${regionLabel}» (${hasMissingActivityFields ? 'укажи missingFieldsWarning и suggested ОКЭД' : 'activityClassificationStatus = "provided"'}), contradictionsAndGaps, risks с полем basis (market/legal/operational/hr/regional) и recommendations (включая hiddenOpportunitiesAndAlternatives и dataClarificationFocus).`;
  }

  return `Ты — аналитическое ядро системы «IPDS Терминал» (Intelligent Business Systems), работающее по методологии UIDF (Universal Intelligence & Decision Framework).
Проведи глубокий независимый анализ и критический аудит проекта. Все текстовые поля результата сформируй строго ${targetLangInstruction}.

${passportBlock}

================================================================================
СКРЫТАЯ ВНУТРЕННЯЯ ЛОГИКА UIDF (ВЫПОЛНИ ВНУТРИ МЫСЛЕННО — НЕ ВЫВОДИ ЧЕРНОВИКИ, СТЕНОГРАММУ СПОРА ИЛИ ПРОМЕЖУТОЧНЫЕ РАССУЖДЕНИЯ, ВЫДАЙ ТОЛЬКО ИТОГОВЫЙ ПРОВЕРЕННЫЙ РЕЗУЛЬТАТ):
1. ПРИЁМ И ДИАГНОСТИКА МАТЕРИАЛОВ:
   - Изучи все приложенные документы и паспорт проекта; оцени надёжность, свежесть и полноту исходных данных (HIGH / MEDIUM / LOW).
   - Проведи перекрёстную сверку между документами, сметами, текстом и паспортом: найди противоречия, скрытые связи и пробелы данных.
   - Внутри анализа чётко разделяй: проверенный факт [FACT], заявление/обещание инициатора [CLAIM], расчётный аналитический вывод [ANALYSIS], рабочую гипотезу [HYPOTHESIS] и нехватку данных [GAP].
2. АДАПТИВНЫЕ ЭКСПЕРТНЫЕ РОЛИ И РЕЖИМЫ:
   - Динамически активируй профильные роли под конкретный проект, отрасль «${project.category || 'общая'}» и регион «${regionLabel}» (например: финансовый аналитик, экономист, корпоративный/налоговый юрист, технический/инженерный эксперт, риск-менеджер, отраслевой стратег). Перечисли активированные роли в uidfMeta.activatedExpertRoles.
   - Соедини экспертный, стратегический и критический режимы анализа.
3. СЦЕНАРИИ, СКРЫТЫЙ ПОТЕНЦИАЛ И АДАПТИВНЫЕ KPI:
   - Построй 3 сценария (optimistic, baseline, pessimistic) в массиве scenarios с расчётным доходом, окупаемостью, ключевыми условиями и основанием (basis).
   - Выяви неочевидные возможности и альтернативные решения (как снизить риск, изменить модель запуска/сделки или повысить эффективность) для recommendations.hiddenOpportunitiesAndAlternatives.
   - Сформируй 3–5 предметных KPI именно под данную бизнес-модель и отрасль (adaptiveKpis).
4. СКРЫТАЯ «ВТОРАЯ ПОЗИЦИЯ ЭКСПЕРТА» И КРИТИЧЕСКИЙ АУДИТ:
   - Мысленно оспорь свои предварительные выводы с позиции скептичного второго эксперта.
   - Перепроверь математику (связку investmentAmount, workingCapitalReservePct, costStructure, headcount * payrollPerEmployeeMonthly <= monthlyOpex, EBITDA и сроков окупаемости).
   - Проверь реалистичность рекомендаций (бюджет, сроки, ресурсы, правовые и технические ограничения) и стоп-факторы.
   - КРИТИЧЕСКОЕ ПРАВИЛО СТОП-ФАКТОРОВ: если выявлен критический стоп-фактор (uidfMeta.criticalStopFactorPresent = true или риск уровня critical), высокая потенциальная доходность проекта НЕ МОЖЕТ перекрыть стоп-фактор — вердикт ОБЯЗАН быть NO_GO или жёсткий CONDITIONAL_GO с блокирующими условиями, но НИКОГДА не GO.
   - В выходном JSON отрази ТОЛЬКО итоговый результат самопроверки и скорректированных выводов в uidfMeta.internalAuditSummary (без стенограмм и черновиков).

ПРАВИЛА ДОСТОВЕРНОСТИ И ОФОРМЛЕНИЯ:
- НЕ выдумывай факты, цифры, статьи законов, ссылки или источники. Если данных не хватает — прямо фиксируй [GAP] и указывай допущение.
- Каждый значимый вывод, риск, KPI и сценарий подтверждай кратким основанием (название документа и раздел/лист если есть, расчёт или допущение/норма).
- Отделяй оценку самого проекта (бизнес-потенциал) от качества и полноты исходных данных (uidfMeta.projectVsDataSeparation): при низкой полноте данных высокий потенциал не должен выглядеть как доказанный факт.
- Пиши кратко, чётко, без воды и общих фраз.

ТРЕБОВАНИЯ К ПОЛЯМ ОТЧЁТА:
1. ВЕРДИКТ И ИТОГОВАЯ ОЦЕНКА (investmentCommitteeVerdict, investmentCommitteeVerdictReason, uidfMeta):
   - Вердикт (GO / CONDITIONAL_GO / NO_GO), статус надёжности данных (HIGH / MEDIUM / LOW), разделение оценки проекта и качества данных, итог внутренней проверки и список активированных ролей.
2. КОНТУР 1 «ЦИФРЫ И ЭКОНОМИКА» (executiveSummary, baselineInputs, payrollPerEmployeeMonthly, costStructure, revenueDrivers, unitEconomicsSummary, adaptiveKpis, scenarios, independentValuation, committeeAudit):
   - Все суммы в baselineInputs, payrollPerEmployeeMonthly и costStructure.amount — в полных единицах валюты (${project.currencyCode}). Сумма costStructure.amount ≈ investmentAmount, сумма sharePct ≈ 100%.
   - В independentValuation сопоставь заявленное инициатором vs реалистичную оценку терминала.
   - В committeeAudit проверь unitEconomicsCheck, demandAndPainCheck, competitiveMoatCheck, teamAndSkinInTheGame, stressTestSummary, exitAndTrancheLogic, unverifiedRedFlags и 4–6 вопросов в founderHardQuestions.
3. КОНТУР 2 «РИСКИ И ОГРАНИЧЕНИЯ» (contradictionsAndGaps, legalCompliance, risks, assumptions, preLaunchSteps):
   - В contradictionsAndGaps перечисли выявленные противоречия между данными и ключевые [GAP].
   - В legalCompliance проверь проект по законодательству региона «${regionLabel}» (Казахстан: НК РК, ПК РК, ГК РК, УК РК; РФ: НК РФ, ГК РФ, УК РФ; Международный/иной: применимые нормы) без выдумывания несуществующих номеров статей. Если род/вид деятельности или ОКЭД пусты (${hasMissingActivityFields ? 'СЕЙЧАС НЕ ЗАПОЛНЕНЫ' : 'заполнены'}), заполни missingFieldsWarning, activityClassificationStatus = "missing_suggested" (или "provided") и предложи классификатор.
   - В risks покрой все 5 контуров (market, legal, operational, hr, regional), используй уровни critical / high / medium / low и обязательно заполняй поле basis.
4. КОНТУР 3 «РЕКОМЕНДАЦИИ И ПОТЕНЦИАЛ» (recommendations):
   - Заполни analystConclusion, riskMitigationMeasures, crisisAndBottleneckPlan, growthPlanAndMetrics, hiddenOpportunitiesAndAlternatives (неочевидные возможности/альтернативы) и dataClarificationFocus (что уточнить для закрытия [GAP]).`;
}

export function normalizeUidfProjectAnalysisResponse(
  rawParsed: unknown,
  project: ProjectRecord,
  meta: {
    modelUsed: string;
    modelId: string;
    usedFallbackModel: boolean;
  },
  language: Language = 'ru'
): ProjectAnalysis {
  const parsed = (rawParsed && typeof rawParsed === 'object' ? rawParsed : {}) as Record<string, any>;
  const hasMissingActivityFields =
    !project.businessScope?.trim() ||
    !project.activityType?.trim() ||
    !project.okedCode?.trim();

  const normalizedRisks: RiskItem[] = (Array.isArray(parsed.risks) ? parsed.risks : []).map(
    (risk: any, index: number) => {
      const dim = (['market', 'legal', 'operational', 'hr', 'regional'].includes(risk?.dimension)
        ? risk.dimension
        : 'operational') as RiskDimension;
      const sev = normalizeRiskSeverity(risk?.severity);

      return {
        id: `risk_${index + 1}`,
        dimension: dim,
        dimensionLabel: String(risk?.dimensionLabel || (language === 'en' ? 'Project Risk' : 'Риск проекта')).trim(),
        title: String(risk?.title || (language === 'en' ? 'Risk' : 'Риск')).trim(),
        severity: sev,
        description: String(risk?.description || '').trim(),
        mitigation: String(risk?.mitigation || '').trim(),
        basis: String(risk?.basis || '').trim() || undefined,
      };
    }
  );

  const rawUidf = (parsed.uidfMeta || {}) as Record<string, any>;
  const hasCriticalRisk = normalizedRisks.some((r) => r.severity === 'critical');
  const criticalStopFactorPresent = Boolean(
    rawUidf.criticalStopFactorPresent === true || hasCriticalRisk
  );
  const dataReliabilityLevel = normalizeDataReliabilityLevel(
    rawUidf.dataReliabilityLevel || (project.documents.length === 0 ? 'LOW' : 'MEDIUM')
  );

  const uidfMeta: UidfAssessmentMeta = {
    dataReliabilityLevel,
    dataReliabilitySummary: String(
      rawUidf.dataReliabilitySummary ||
        (project.documents.length === 0
          ? language === 'en'
            ? '[GAP] No primary source documents attached; assessment is built on passport data and explicit model assumptions.'
            : '[GAP] Первичные документы не прикреплены; оценка выполнена по данным паспорта и явным допущениям модели.'
          : language === 'en'
          ? 'Source documents cross-checked; verified figures separated from initiator claims.'
          : 'Материалы сопоставлены; проверенные факты отделены от заявлений инициатора.')
    ).trim(),
    projectVsDataSeparation: String(
      rawUidf.projectVsDataSeparation ||
        (language === 'en'
          ? 'Business concept viability is evaluated separately from evidence completeness; missing primary invoices or contracts restrict confidence.'
          : 'Привлекательность самой бизнес-идеи оценивается отдельно от полноты доказательной базы; нехватка первичных подтверждений ограничивает уверенность вывода.')
    ).trim(),
    internalAuditSummary: String(
      rawUidf.internalAuditSummary ||
        (language === 'en'
          ? 'Internal cross-check completed: financial ratios, feasibility constraints, and blocking stop-factors verified.'
          : 'Проведена внутренняя перепроверка: сверена математика модели, реалистичность ограничений и наличие критических стоп-факторов.')
    ).trim(),
    activatedExpertRoles: Array.isArray(rawUidf.activatedExpertRoles)
      ? rawUidf.activatedExpertRoles.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    criticalStopFactorPresent,
  };

  const rawVerdict = String(parsed.investmentCommitteeVerdict || '').toUpperCase().trim();
  let normalizedVerdict: InvestmentCommitteeVerdict =
    rawVerdict === 'GO' || rawVerdict === 'CONDITIONAL_GO' || rawVerdict === 'NO_GO'
      ? rawVerdict
      : 'CONDITIONAL_GO';

  let verdictReason = String(parsed.investmentCommitteeVerdictReason || '').trim();

  // Жёсткий предохранитель UIDF: критический стоп-фактор не позволяет вынести GO
  if (criticalStopFactorPresent && normalizedVerdict === 'GO') {
    normalizedVerdict = 'CONDITIONAL_GO';
    const guardNote =
      language === 'en'
        ? '[UIDF Stop-Factor Guard: verdict restricted from GO due to an active critical stop-factor.]'
        : '[Предохранитель UIDF: вердикт ограничен с GO до CONDITIONAL_GO из-за выявленного критического стоп-фактора.]';
    verdictReason = verdictReason ? `${verdictReason} ${guardNote}` : guardNote;
  }

  const rawVal = (parsed.independentValuation || {}) as Record<string, any>;
  const normalizedValuation = {
    claimedProjectValue: String(rawVal.claimedProjectValue || '—').trim(),
    realisticProjectValueRange: String(rawVal.realisticProjectValueRange || '—').trim(),
    valuationMethodology: String(rawVal.valuationMethodology || '').trim(),
    claimedInvestment: String(rawVal.claimedInvestment || '—').trim(),
    realisticInvestmentAmount: String(rawVal.realisticInvestmentAmount || '—').trim(),
    investmentGapExplanation: String(rawVal.investmentGapExplanation || '').trim(),
    claimedPayback: String(rawVal.claimedPayback || '—').trim(),
    realisticPaybackBase: String(rawVal.realisticPaybackBase || '—').trim(),
    realisticPaybackStress: String(rawVal.realisticPaybackStress || '—').trim(),
    paybackComment: String(rawVal.paybackComment || '').trim(),
  };

  const rawAudit = (parsed.committeeAudit || {}) as Record<string, any>;
  const normalizedAudit = {
    unitEconomicsCheck: String(rawAudit.unitEconomicsCheck || '').trim(),
    demandAndPainCheck: String(rawAudit.demandAndPainCheck || '').trim(),
    competitiveMoatCheck: String(rawAudit.competitiveMoatCheck || '').trim(),
    teamAndSkinInTheGame: String(rawAudit.teamAndSkinInTheGame || '').trim(),
    stressTestSummary: String(rawAudit.stressTestSummary || '').trim(),
    exitAndTrancheLogic: String(rawAudit.exitAndTrancheLogic || '').trim(),
    unverifiedRedFlags: Array.isArray(rawAudit.unverifiedRedFlags)
      ? rawAudit.unverifiedRedFlags.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    founderHardQuestions: Array.isArray(rawAudit.founderHardQuestions)
      ? rawAudit.founderHardQuestions.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
  };

  const rawLegal = (parsed.legalCompliance || {}) as Record<string, any>;
  const normalizedLegal = {
    jurisdictionSummary: String(rawLegal.jurisdictionSummary || '').trim(),
    activityClassificationStatus: (hasMissingActivityFields
      ? 'missing_suggested'
      : rawLegal.activityClassificationStatus === 'missing_suggested'
      ? 'missing_suggested'
      : 'provided') as 'provided' | 'missing_suggested',
    suggestedBusinessScope: String(
      rawLegal.suggestedBusinessScope || project.businessScope || ''
    ).trim(),
    suggestedActivityType: String(
      rawLegal.suggestedActivityType || project.activityType || ''
    ).trim(),
    suggestedOkedCode: String(rawLegal.suggestedOkedCode || project.okedCode || '').trim(),
    missingFieldsWarning: String(rawLegal.missingFieldsWarning || '').trim(),
    taxCodeChecks: String(rawLegal.taxCodeChecks || '').trim(),
    entrepreneurialCodeChecks: String(rawLegal.entrepreneurialCodeChecks || '').trim(),
    civilCodeChecks: String(rawLegal.civilCodeChecks || '').trim(),
    criminalCodeRisks: String(rawLegal.criminalCodeRisks || '').trim(),
    industryLicensingRequirements: String(rawLegal.industryLicensingRequirements || '').trim(),
    legalStopFactors: Array.isArray(rawLegal.legalStopFactors)
      ? rawLegal.legalStopFactors.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
  };

  const normalizedAdaptiveKpis: AdaptiveKpiItem[] = (
    Array.isArray(parsed.adaptiveKpis) ? parsed.adaptiveKpis : []
  )
    .map((item: any) => ({
      name: String(item?.name || '').trim(),
      targetValue: String(item?.targetValue || '—').trim(),
      formulaOrLogic: String(item?.formulaOrLogic || '').trim(),
      basis: String(item?.basis || '').trim(),
    }))
    .filter((item) => item.name.length > 0);

  const scenarioOrder: Record<ProjectScenario['label'], number> = {
    optimistic: 0,
    baseline: 1,
    pessimistic: 2,
  };
  const normalizedScenarios: ProjectScenario[] = (
    Array.isArray(parsed.scenarios) ? parsed.scenarios : []
  )
    .map((sc: any) => {
      const rawLabel = String(sc?.label || '').toLowerCase().trim();
      const label: ProjectScenario['label'] =
        rawLabel.includes('opt') || rawLabel.includes('оптим')
          ? 'optimistic'
          : rawLabel.includes('pess') || rawLabel.includes('пессим') || rawLabel.includes('stress')
          ? 'pessimistic'
          : 'baseline';
      return {
        label,
        title: String(sc?.title || label).trim(),
        monthlyRevenueEstimate: String(sc?.monthlyRevenueEstimate || '—').trim(),
        paybackEstimate: String(sc?.paybackEstimate || '—').trim(),
        keyConditions: String(sc?.keyConditions || '').trim(),
        basis: String(sc?.basis || '').trim(),
      };
    })
    .sort((a, b) => scenarioOrder[a.label] - scenarioOrder[b.label]);

  const contradictionsAndGaps: string[] = Array.isArray(parsed.contradictionsAndGaps)
    ? parsed.contradictionsAndGaps.map((s: unknown) => String(s || '').trim()).filter(Boolean)
    : [];

  const rawRec = (parsed.recommendations || {}) as Record<string, any>;
  const normalizedRecommendations: ProjectRecommendations = {
    analystConclusion:
      typeof rawRec.analystConclusion === 'string' ? rawRec.analystConclusion.trim() : '',
    riskMitigationMeasures: Array.isArray(rawRec.riskMitigationMeasures)
      ? rawRec.riskMitigationMeasures.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    crisisAndBottleneckPlan: Array.isArray(rawRec.crisisAndBottleneckPlan)
      ? rawRec.crisisAndBottleneckPlan.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    growthPlanAndMetrics: Array.isArray(rawRec.growthPlanAndMetrics)
      ? rawRec.growthPlanAndMetrics.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    hiddenOpportunitiesAndAlternatives: Array.isArray(rawRec.hiddenOpportunitiesAndAlternatives)
      ? rawRec.hiddenOpportunitiesAndAlternatives
          .map((s: unknown) => String(s || '').trim())
          .filter(Boolean)
      : [],
    dataClarificationFocus: Array.isArray(rawRec.dataClarificationFocus)
      ? rawRec.dataClarificationFocus.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
  };

  const rawInputs = (parsed.baselineInputs || {}) as Record<string, any>;
  return {
    executiveSummary: String(parsed.executiveSummary || '').trim(),
    investmentCommitteeVerdict: normalizedVerdict,
    investmentCommitteeVerdictReason: verdictReason,
    uidfMeta,
    currencyCode: project.currencyCode,
    currencySymbol: project.currencySymbol,
    baselineInputs: {
      investmentAmount: Math.max(1, Math.round(Number(rawInputs.investmentAmount) || 1000000)),
      monthlyRevenue: Math.max(1, Math.round(Number(rawInputs.monthlyRevenue) || 500000)),
      headcount: Math.max(1, Math.round(Number(rawInputs.headcount) || 5)),
      launchMonths: Math.max(1, Math.round(Number(rawInputs.launchMonths) || 6)),
      monthlyOpex: Math.max(1, Math.round(Number(rawInputs.monthlyOpex) || 200000)),
      workingCapitalReservePct: Math.max(
        0,
        Math.min(50, Math.round(Number(rawInputs.workingCapitalReservePct) || 15))
      ),
    },
    payrollPerEmployeeMonthly: Math.max(
      1,
      Math.round(Number(parsed.payrollPerEmployeeMonthly) || 80000)
    ),
    costStructure: Array.isArray(parsed.costStructure) ? parsed.costStructure : [],
    revenueDrivers: Array.isArray(parsed.revenueDrivers)
      ? parsed.revenueDrivers.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    unitEconomicsSummary: String(parsed.unitEconomicsSummary || '').trim(),
    adaptiveKpis: normalizedAdaptiveKpis,
    scenarios: normalizedScenarios,
    independentValuation: normalizedValuation,
    committeeAudit: normalizedAudit,
    legalCompliance: normalizedLegal,
    contradictionsAndGaps,
    risks: normalizedRisks,
    assumptions: Array.isArray(parsed.assumptions)
      ? parsed.assumptions.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    preLaunchSteps: Array.isArray(parsed.preLaunchSteps)
      ? parsed.preLaunchSteps.map((s: unknown) => String(s || '').trim()).filter(Boolean)
      : [],
    recommendations: normalizedRecommendations,
    generatedAt: new Date().toISOString(),
    modelUsed: meta.modelUsed,
    modelId: meta.modelId,
    usedFallbackModel: meta.usedFallbackModel,
  };
}

export const UIDF_CHAT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    reply: {
      type: Type.STRING,
      description: 'Чёткий, проверенный ответ инвестиционного аналитика без воды с опорой на документы, цифры и маркировку [FACT]/[CLAIM]/[GAP].',
    },
    applyOverrides: {
      type: Type.BOOLEAN,
      description: 'true только если пользователь явно просил изменить цифры модели или новые документы требуют корректировки параметров.',
    },
    investmentAmount: { type: Type.NUMBER },
    monthlyRevenue: { type: Type.NUMBER },
    headcount: { type: Type.INTEGER },
    launchMonths: { type: Type.INTEGER },
    monthlyOpex: { type: Type.NUMBER },
  },
  required: ['reply', 'applyOverrides'],
};

export function buildUidfAnalystChatPrompt(params: {
  project: ProjectRecord;
  userMessage: string;
  newDocuments: LocalDocumentDigest[];
  currentEffectiveInputs?: FinancialInputs;
  language: Language;
  contextLevel?: PromptContextLevel;
}): string {
  const {
    project,
    userMessage,
    newDocuments,
    currentEffectiveInputs,
    language,
    contextLevel = 'full',
  } = params;
  const regionLabel =
    project.region === 'Свой вариант' && project.customRegion
      ? project.customRegion
      : project.region;

  const historyDepth = contextLevel === 'minimal' ? 3 : contextLevel === 'compact' ? 6 : 12;
  const msgCharLimit = contextLevel === 'minimal' ? 600 : contextLevel === 'compact' ? 1200 : 4000;
  const historyText = project.dialogue
    .slice(-historyDepth)
    .map(
      (msg: DialogueMessage) =>
        `[${msg.role === 'user' ? 'Инициатор' : 'Аналитик IPDS'}]: ${truncateSmartText(msg.content, msgCharLimit, 'сообщение сокращено')}`
    )
    .join('\n\n');

  const newDocsLevel: PromptContextLevel =
    contextLevel === 'minimal' ? 'minimal' : contextLevel === 'compact' ? 'compact' : 'full';
  const prevDocsLevel: PromptContextLevel =
    contextLevel === 'full' ? 'full' : 'minimal';

  const newDocsBlock =
    newDocuments.length > 0
      ? `\nНОВЫЕ ЛОКАЛЬНЫЕ ДОКУМЕНТЫ, ПРИКРЕПЛЁННЫЕ К ЭТОМУ СООБЩЕНИЮ:\n${buildUidfDocumentsContext(newDocuments, newDocsLevel)}`
      : '';

  const currentModelBlock = currentEffectiveInputs
    ? `\nТЕКУЩИЕ АКТУАЛЬНЫЕ ЦИФРЫ В МОДЕЛИ (${project.currencyCode}):
- Сумма инвестиций: ${currentEffectiveInputs.investmentAmount}
- Ежемесячная выручка: ${currentEffectiveInputs.monthlyRevenue}
- Штат: ${currentEffectiveInputs.headcount} чел.
- Срок запуска: ${currentEffectiveInputs.launchMonths} мес.
- Ежемесячный OPEX: ${currentEffectiveInputs.monthlyOpex}`
    : '';

  const existingContoursBlock = project.analysis
    ? contextLevel === 'minimal'
      ? `\nКРАТКИЙ СТАТУС ОТЧЁТА:
- Вердикт: ${project.analysis.investmentCommitteeVerdict || 'CONDITIONAL_GO'} (${truncateSmartText(project.analysis.investmentCommitteeVerdictReason || '', 260)})
- Надёжность: ${project.analysis.uidfMeta?.dataReliabilityLevel || 'MEDIUM'}
- Ключевые [GAP]: ${(project.analysis.contradictionsAndGaps || []).slice(0, 3).join('; ') || '—'}
- Топ риски: ${project.analysis.risks.slice(0, 4).map((r) => `${r.title} (${r.severity})`).join('; ')}`
      : `\nТЕКУЩИЕ ВЫВОДЫ ПО 3 КОНТУРАМ И UIDF-ПРОВЕРКЕ:
- Вердикт комитета: ${project.analysis.investmentCommitteeVerdict || 'CONDITIONAL_GO'} (${project.analysis.investmentCommitteeVerdictReason || ''})
- Надёжность данных (UIDF): ${project.analysis.uidfMeta?.dataReliabilityLevel || 'MEDIUM'} — ${project.analysis.uidfMeta?.dataReliabilitySummary || '—'}
- Контур 1 (Цифры): ${truncateSmartText(project.analysis.executiveSummary, contextLevel === 'compact' ? 500 : 2000)}
- Независимая переоценка: стоимость=${project.analysis.independentValuation?.realisticProjectValueRange || '—'}; инвест=${project.analysis.independentValuation?.realisticInvestmentAmount || '—'}; окупаемость=${project.analysis.independentValuation?.realisticPaybackBase || '—'} / стресс=${project.analysis.independentValuation?.realisticPaybackStress || '—'}
- Противоречия и [GAP]: ${(project.analysis.contradictionsAndGaps || []).join('; ') || 'не зафиксированы'}
- Красные флаги: ${(project.analysis.committeeAudit?.unverifiedRedFlags || []).join('; ') || 'нет'}
- Правовой срез (${regionLabel}, ОКЭД=${project.okedCode || project.analysis.legalCompliance?.suggestedOkedCode || 'не указан'}): ${(project.analysis.legalCompliance?.legalStopFactors || []).join('; ') || '—'}
- Контур 2 (Риски): ${project.analysis.risks.map((r) => `${r.title} (${r.severity})`).join('; ')}
- Контур 3 (Рекомендации и потенциал): ${
          truncateSmartText(
            project.analysis.recommendations?.analystConclusion ||
              'Рекомендации формируются на базе контуров Цифры и Риски.',
            contextLevel === 'compact' ? 400 : 1500
          )
        }`
    : '';

  const replyLangInstruction =
    language === 'en' ? 'in English' : 'на русском языке';
  const commentStr = project.comment
    ? truncateSmartText(project.comment, contextLevel === 'minimal' ? 600 : contextLevel === 'compact' ? 1500 : 5000)
    : 'Нет';

  const prevDocsSection =
    contextLevel === 'minimal' && project.documents.length > 0
      ? `РАНЕЕ ЗАГРУЖЕННЫЕ ДОКУМЕНТЫ (кратко):\n${project.documents
          .slice(0, 5)
          .map((d, i) => `${i + 1}. ${d.name} (${d.fileType}, ${d.charCount} симв.): ${truncateSmartText(d.extractedText, 450)}`)
          .join('\n')}`
      : `РАНЕЕ ЗАГРУЖЕННЫЕ ДОКУМЕНТЫ:\n${buildUidfDocumentsContext(project.documents, prevDocsLevel)}`;

  return `Ты — старший инвестиционный и правовой аналитик системы «IPDS Терминал» (Intelligent Business Systems), работающий по методологии UIDF.
Мысленно проведи внутреннюю 4-шаговую проверку (сверка с фактами и документами, активизация профильной роли, проверка математики и критических стоп-факторов, тестирование реализуемости), НО не выводи черновики — дай сразу точный, структурированный, критический ответ строго ${replyLangInstruction}.

ПРАВИЛА ОТВЕТА UIDF:
- Не выдумывай факты, цифры, статьи законов и источники; при нехватке данных прямо указывай [GAP] и какое допущение используется.
- Разделяй [FACT] (подтверждено в материалах), [CLAIM] (заявление инициатора), [ANALYSIS] (расчёт) и [GAP] (требует уточнения).
- Подкрепляй значимые выводы ссылкой на документ, раздел, расчёт или правовую норму региона «${regionLabel}».
- Отвечай без воды, чётко по сути вопроса.

ПАСПОРТ ПРОЕКТА:
- Проект: ${project.projectName}
- Регион: ${regionLabel} (${project.currencyCode})
- Категория: ${project.category || 'Не указана'}
- Род деятельности: ${project.businessScope?.trim() || 'Не указан'}
- Вид деятельности: ${project.activityType?.trim() || 'Не указан'}
- Код ОКЭД / классификатор: ${project.okedCode?.trim() || 'Не указан'}
- Комментарий: ${commentStr}
${currentModelBlock}
${existingContoursBlock}

${prevDocsSection}
${newDocsBlock}

ИСТОРИЯ ДИАЛОГА:
${historyText || 'Диалог только начат.'}

НОВЫЙ ВОПРОС / ЗАПРОС ПОЛЬЗОВАТЕЛЯ:
${userMessage}

Если пользователь просит пересчитать или скорректировать какие-либо финансовые параметры (инвестиции, выручку, штат, срок запуска, OPEX) на основе новых данных или сценария, заполни числовые поля и установи applyOverrides = true (иначе applyOverrides = false).`;
}
