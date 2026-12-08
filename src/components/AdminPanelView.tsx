import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  CheckCircle2,
  Clock,
  Database,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  FolderKanban,
  KeyRound,
  MessageSquare,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  AdminUserSummary,
  CurrencyCode,
  FxRateMap,
  Language,
  ProjectRecord,
} from '../types/ipds';
import { getTranslations } from '../i18n/translations';
import {
  calculateDerivedMetrics,
  formatCompactMoney,
  getCurrencySymbol,
  getEffectiveCommitteeVerdict,
  getEffectiveInputs,
  getFxConversionFactor,
  getRegionDisplayLabel,
  normalizeCurrencyCode,
} from '../utils/financialModel';
import { deduplicateProjects } from '../utils/projectDedup';
import { exportReportToPdf } from '../utils/pdfExport';

interface AdminPanelViewProps {
  language: Language;
  displayCurrency: CurrencyCode;
  fxRates: FxRateMap;
  adminEmail: string;
  projects: ProjectRecord[];
  users: AdminUserSummary[];
  gasConfigured: boolean;
  firestoreConfigured: boolean;
  creatorDbUnlocked: boolean;
  loading: boolean;
  syncingPending: boolean;
  analyzingProjectId: string | null;
  activeProjectId: string | null;
  creatorSyncError?: string | null;
  onUnlockSharedFeed?: (adminKey: string) => Promise<boolean>;
  onRefresh: () => void;
  onSyncPending: () => void;
  onSelectProject: (projectId: string, targetTab: 'dialogue' | 'report') => void;
  onRunAnalysis: (project: ProjectRecord) => void;
  onDeleteProject: (projectId: string) => void;
  onDeleteUser: (email: string) => Promise<{ ok: boolean; error?: string }>;
}

type AdminSubTab = 'ready' | 'projects' | 'contacts';
type StatusFilter = 'all' | 'ready' | 'draft';

export const AdminPanelView: React.FC<AdminPanelViewProps> = ({
  language,
  displayCurrency,
  fxRates,
  adminEmail,
  projects,
  users,
  gasConfigured,
  firestoreConfigured,
  creatorDbUnlocked,
  loading,
  syncingPending,
  analyzingProjectId,
  activeProjectId,
  creatorSyncError,
  onUnlockSharedFeed,
  onRefresh,
  onSyncPending,
  onSelectProject,
  onRunAnalysis,
  onDeleteProject,
  onDeleteUser,
}) => {
  const t = getTranslations(language);
  const displaySymbol = getCurrencySymbol(displayCurrency);

  const [subTab, setSubTab] = useState<AdminSubTab>('ready');
  const [query, setQuery] = useState('');
  const [userEmailQuery, setUserEmailQuery] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'with_projects' | 'login_only'>('all');
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [pendingDeleteUserEmail, setPendingDeleteUserEmail] = useState<string | null>(null);
  const [deletingUserEmail, setDeletingUserEmail] = useState<string | null>(null);
  const [deleteUserError, setDeleteUserError] = useState<string | null>(null);
  const [unlockKeyInput, setUnlockKeyInput] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [pdfProjectId, setPdfProjectId] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const filteredUsers = useMemo(() => {
    const q = userEmailQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (userStatusFilter === 'with_projects' && !u.hasProjects && u.projectCount === 0) {
        return false;
      }
      if (userStatusFilter === 'login_only' && (u.hasProjects || u.projectCount > 0)) {
        return false;
      }
      if (!q) return true;
      return (
        u.email.toLowerCase().includes(q) ||
        (u.fullName || '').toLowerCase().includes(q)
      );
    });
  }, [users, userEmailQuery, userStatusFilter]);

  const uniqueProjects = useMemo(() => deduplicateProjects(projects), [projects]);

  const analytics = useMemo(() => {
    let analyzedCount = 0;
    let draftCount = 0;
    let totalInvestments = 0;
    let totalMonthlyRevenue = 0;
    let paybackSum = 0;
    let paybackCount = 0;
    let totalDocs = 0;
    let totalMsgs = 0;
    let syncedCount = 0;
    let pendingCount = 0;

    const uniqueEmails = new Set<string>();
    const regionCounts = new Map<string, number>();
    const categoryCounts = new Map<string, number>();

    for (const proj of uniqueProjects) {
      const em = proj.email.trim().toLowerCase();
      if (em) uniqueEmails.add(em);

      totalDocs += proj.documents.length > 0 ? proj.documents.length : proj.docsCount ?? 0;
      totalMsgs += proj.dialogue.length;

      if (proj.leadSyncStatus === 'synced') {
        syncedCount += 1;
      } else {
        pendingCount += 1;
      }

      const regLabel = getRegionDisplayLabel(proj.region, proj.customRegion, language);
      regionCounts.set(regLabel, (regionCounts.get(regLabel) ?? 0) + 1);

      if (proj.category?.trim()) {
        const cat = proj.category.trim();
        categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
      }

      if (proj.analysis) {
        analyzedCount += 1;
        const baseCurrency = normalizeCurrencyCode(
          proj.analysis.currencyCode || proj.currencyCode
        );
        const fxFactor = getFxConversionFactor(baseCurrency, displayCurrency, fxRates);
        const derived = calculateDerivedMetrics(
          proj.analysis,
          proj.manualOverrides,
          fxFactor,
          t.common.monthPrefix
        );
        totalInvestments += derived.investmentAmount;
        totalMonthlyRevenue += derived.monthlyRevenue;
        if (derived.paybackMonths !== null && Number.isFinite(derived.paybackMonths)) {
          paybackSum += derived.paybackMonths;
          paybackCount += 1;
        }
      } else {
        draftCount += 1;
      }
    }

    const totalProjects = uniqueProjects.length;
    const regionBreakdown = Array.from(regionCounts.entries())
      .map(([label, count]) => ({
        label,
        count,
        sharePct: totalProjects > 0 ? Math.round((count / totalProjects) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const categoryBreakdown = Array.from(categoryCounts.entries())
      .map(([label, count]) => ({
        label,
        count,
        sharePct: totalProjects > 0 ? Math.round((count / totalProjects) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 18);

    const avgPaybackMonths =
      paybackCount > 0 ? Math.round((paybackSum / paybackCount) * 10) / 10 : null;

    return {
      totalProjects,
      analyzedCount,
      draftCount,
      uniqueContactsCount: users.length,
      totalInvestments,
      totalMonthlyRevenue,
      avgPaybackMonths,
      totalDocs,
      totalMsgs,
      syncedCount,
      pendingCount,
      regionBreakdown,
      categoryBreakdown,
    };
  }, [uniqueProjects, users.length, displayCurrency, fxRates, language, t.common.monthPrefix]);

  const availableRegions = useMemo(() => {
    const set = new Set<string>();
    for (const p of uniqueProjects) {
      set.add(getRegionDisplayLabel(p.region, p.customRegion, language));
    }
    return Array.from(set).sort();
  }, [uniqueProjects, language]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return uniqueProjects.filter((proj) => {
      const regLabel = getRegionDisplayLabel(proj.region, proj.customRegion, language);
      if (regionFilter !== 'all' && regLabel !== regionFilter) return false;
      if (subTab === 'ready' && !proj.analysis) return false;
      if (subTab !== 'ready') {
        if (statusFilter === 'ready' && !proj.analysis) return false;
        if (statusFilter === 'draft' && proj.analysis) return false;
      }
      if (!q) return true;
      return (
        proj.projectName.toLowerCase().includes(q) ||
        proj.fullName.toLowerCase().includes(q) ||
        proj.email.toLowerCase().includes(q) ||
        (proj.okedCode || '').toLowerCase().includes(q) ||
        (proj.businessScope || '').toLowerCase().includes(q) ||
        (proj.category || '').toLowerCase().includes(q) ||
        (proj.comment || '').toLowerCase().includes(q) ||
        regLabel.toLowerCase().includes(q)
      );
    });
  }, [uniqueProjects, query, regionFilter, statusFilter, subTab, language]);

  const contactRows = useMemo(() => {
    const map = new Map<
      string,
      {
        email: string;
        fullName: string;
        projects: ProjectRecord[];
        regions: Set<string>;
        categories: Set<string>;
        latestComment: string;
        latestUpdatedAt: string;
        allSynced: boolean;
      }
    >();

    for (const proj of filteredProjects) {
      const email = proj.email.trim().toLowerCase();
      const regLabel = getRegionDisplayLabel(proj.region, proj.customRegion, language);
      const existing = map.get(email);
      if (!existing) {
        map.set(email, {
          email,
          fullName: proj.fullName,
          projects: [proj],
          regions: new Set([regLabel]),
          categories: new Set(proj.category?.trim() ? [proj.category.trim()] : []),
          latestComment: proj.comment?.trim() || '',
          latestUpdatedAt: proj.updatedAt,
          allSynced: proj.leadSyncStatus === 'synced',
        });
      } else {
        existing.projects.push(proj);
        existing.regions.add(regLabel);
        if (proj.category?.trim()) existing.categories.add(proj.category.trim());
        if (!existing.latestComment && proj.comment?.trim()) {
          existing.latestComment = proj.comment.trim();
        }
        if (new Date(proj.updatedAt) > new Date(existing.latestUpdatedAt)) {
          existing.latestUpdatedAt = proj.updatedAt;
          existing.fullName = proj.fullName;
        }
        if (proj.leadSyncStatus !== 'synced') {
          existing.allSynced = false;
        }
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => new Date(b.latestUpdatedAt).getTime() - new Date(a.latestUpdatedAt).getTime()
    );
  }, [filteredProjects, language]);

  const handleDownloadCardPdf = async (proj: ProjectRecord) => {
    if (!proj.analysis) return;
    setPdfProjectId(proj.id);
    setPdfError(null);
    try {
      const baseCurrency = normalizeCurrencyCode(
        proj.analysis.currencyCode || proj.currencyCode
      );
      const fxFactor = getFxConversionFactor(baseCurrency, displayCurrency, fxRates);
      const effectiveInputs = getEffectiveInputs(proj.analysis, proj.manualOverrides);
      const metrics = calculateDerivedMetrics(
        proj.analysis,
        proj.manualOverrides,
        fxFactor,
        t.common.monthPrefix
      );
      const convertedCostStructure = proj.analysis.costStructure.map((item) => ({
        ...item,
        amount: Math.round(item.amount * fxFactor),
      }));
      await exportReportToPdf({
        project: proj,
        analysis: proj.analysis,
        effectiveInputs,
        metrics,
        convertedCostStructure,
        language,
        displayCurrency,
        displaySymbol,
        hasOverrides: Object.keys(proj.manualOverrides || {}).length > 0,
      });
    } catch (err) {
      setPdfError(
        err instanceof Error
          ? err.message
          : language === 'en'
          ? 'Failed to generate PDF.'
          : 'Не удалось сформировать PDF.'
      );
    } finally {
      setPdfProjectId(null);
    }
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUnlockSharedFeed || !unlockKeyInput.trim()) return;
    setUnlocking(true);
    try {
      const ok = await onUnlockSharedFeed(unlockKeyInput.trim());
      if (ok) {
        setUnlockKeyInput('');
      }
    } finally {
      setUnlocking(false);
    }
  };

  const handleExportCsv = () => {
    const escapeCell = (val: unknown) => {
      const s = String(val ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };

    const headers = [
      'ID',
      t.admin.colInitiator,
      t.admin.colEmail,
      t.createModal.labelProjectName,
      t.admin.colRegion,
      t.admin.colCategory,
      t.admin.colComment,
      displayCurrency,
      t.projects.kpiInvestments,
      t.projects.kpiRevenue,
      t.projects.kpiPayback,
      t.admin.colSync,
      t.admin.colDate,
    ];

    const lines = [headers.map(escapeCell).join(';')];

    for (const proj of filteredProjects) {
      const regLabel = getRegionDisplayLabel(proj.region, proj.customRegion, language);
      const baseCurrency = normalizeCurrencyCode(
        proj.analysis?.currencyCode || proj.currencyCode
      );
      const fxFactor = getFxConversionFactor(baseCurrency, displayCurrency, fxRates);
      const derived = proj.analysis
        ? calculateDerivedMetrics(
            proj.analysis,
            proj.manualOverrides,
            fxFactor,
            t.common.monthPrefix
          )
        : null;

      lines.push(
        [
          proj.id,
          proj.fullName,
          proj.email,
          proj.projectName,
          regLabel,
          proj.category || '',
          proj.comment || '',
          displayCurrency,
          derived ? Math.round(derived.investmentAmount) : '',
          derived ? Math.round(derived.monthlyRevenue) : '',
          derived?.paybackMonths ?? '',
          proj.leadSyncStatus,
          proj.updatedAt,
        ]
          .map(escapeCell)
          .join(';')
      );
    }

    const csvContent = `\uFEFF${lines.join('\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ipds-admin-projects-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const renderSyncBadge = (proj: ProjectRecord) => {
    if (proj.sharedFromDatabase) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EFECE4] border border-[#D8C7A5] text-[11px] font-medium text-[#7B551F]">
          <Database className="w-3 h-3 shrink-0" />
          <span>{t.admin.sharedSourceBadge}</span>
        </span>
      );
    }
    if (proj.leadSyncStatus === 'synced') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-emerald-700">
          <CheckCircle2 className="w-3 h-3 shrink-0" />
          <span>{t.admin.syncSynced}</span>
        </span>
      );
    }
    if (proj.leadSyncStatus === 'error') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-[11px] font-medium text-rose-700">
          <Clock className="w-3 h-3 shrink-0" />
          <span>{t.admin.syncError}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EFECE4] border border-[#D8C7A5] text-[11px] font-medium text-[#9A6E2E]">
        <Clock className="w-3 h-3 shrink-0" />
        <span>
          {proj.leadSyncStatus === 'unconfigured'
            ? t.admin.syncUnconfigured
            : t.admin.syncPending}
        </span>
      </span>
    );
  };

  return (
    <div className="w-full max-w-[1600px] mx-auto py-4 px-4 sm:px-6 lg:px-8 space-y-4">
      {/* Шапка панели администратора */}
      <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-4 sm:p-5 shadow-[0_2px_12px_rgba(22,24,26,0.04)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1 leading-snug">
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-[#9A6E2E]">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              <span>{t.admin.badge}</span>
            </span>
            <span className="text-[#8B8F96]">·</span>
            <span className="font-mono-tabular text-[#5C6066]">{adminEmail}</span>
            <span className="text-[#8B8F96]">·</span>
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                firestoreConfigured ? 'text-emerald-700' : 'text-[#5C6066]'
              }`}
            >
              <Database className="w-3.5 h-3.5" />
              <span>
                {t.admin.dbStatusLabel}{' '}
                {firestoreConfigured ? t.admin.dbConnected : t.admin.dbLocalOnly}
              </span>
            </span>
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-[#1E2022] tracking-tight leading-snug">
            {t.admin.title}
          </h2>
          <p className="text-xs text-[#5C6066] leading-snug">{t.admin.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={loading}
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] disabled:opacity-60 text-xs font-semibold text-[#F5F3EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#F5F3EE] ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? t.admin.refreshing : t.admin.refreshBtn}</span>
          </button>

          {gasConfigured && analytics.pendingCount > 0 && (
            <button
              type="button"
              disabled={syncingPending}
              onClick={onSyncPending}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] disabled:opacity-60 text-xs font-semibold text-[#F5F3EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer"
            >
              <Send className={`w-3.5 h-3.5 text-[#F5F3EE] ${syncingPending ? 'animate-pulse' : ''}`} />
              <span>
                {syncingPending
                  ? t.admin.syncingPending
                  : t.admin.syncPendingBtn.replace('{count}', String(analytics.pendingCount))}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={filteredProjects.length === 0}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] disabled:opacity-50 text-xs font-semibold text-[#F5F3EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#F5F3EE]" />
            <span>{t.admin.exportCsvBtn}</span>
          </button>
        </div>
      </div>

      {/* Подтверждение ключа администратора после перезагрузки страницы (когда подключена Firestore) */}
      {firestoreConfigured && !creatorDbUnlocked && onUnlockSharedFeed && (
        <form
          onSubmit={(e) => void handleUnlockSubmit(e)}
          className="rounded-xl bg-[#EFECE4] border border-[#D8C7A5] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
        >
          <div className="space-y-0.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1E2022]">
              <KeyRound className="w-4 h-4 text-[#9A6E2E]" />
              <span>{t.admin.unlockTitle}</span>
            </div>
            <p className="text-xs text-[#4B4333]">{t.admin.unlockDesc}</p>
            {creatorSyncError && (
              <p className="text-xs font-medium text-rose-700 pt-1">{creatorSyncError}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <input
              type="password"
              required
              value={unlockKeyInput}
              onChange={(e) => setUnlockKeyInput(e.target.value)}
              placeholder={t.admin.unlockPlaceholder}
              className="px-3 py-2 rounded-lg bg-[#FFFFFF] border border-[#C9C1B2] focus:border-[#B88B4A] focus:outline-none text-xs font-mono-tabular text-[#1E2022] w-52"
            />
            <button
              type="submit"
              disabled={unlocking || !unlockKeyInput.trim()}
              className="px-3.5 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] disabled:opacity-60 text-xs font-semibold text-[#F5F3EE] cursor-pointer whitespace-nowrap"
            >
              {unlocking ? t.admin.unlocking : t.admin.unlockBtn}
            </button>
          </div>
        </form>
      )}

      {pdfError && (
        <div className="rounded-lg bg-rose-50 border border-rose-200 px-4 py-2.5 text-xs text-rose-800 flex items-center justify-between">
          <span>{pdfError}</span>
          <button
            type="button"
            onClick={() => setPdfError(null)}
            className="font-semibold text-rose-700 hover:text-rose-950 cursor-pointer"
          >
            {t.common.hide}
          </button>
        </div>
      )}

      {/* Сводные KPI-карточки */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-4 space-y-1.5 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <div className="flex items-center justify-between text-xs text-[#5C6066]">
            <span>{t.admin.kpiTotalProjects}</span>
            <FolderKanban className="w-4 h-4 text-[#B88B4A]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#1E2022]">
            {analytics.totalProjects}
          </div>
          <div className="text-[11px] text-[#5C6066]">
            {t.admin.kpiProjectsSub
              .replace('{ready}', String(analytics.analyzedCount))
              .replace('{drafts}', String(analytics.draftCount))}
          </div>
        </div>

        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-4 space-y-1.5 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <div className="flex items-center justify-between text-xs text-[#5C6066]">
            <span>{t.admin.kpiUniqueContacts}</span>
            <Users className="w-4 h-4 text-[#B88B4A]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#1E2022]">
            {analytics.uniqueContactsCount}
          </div>
          <div className="text-[11px] text-[#5C6066]">
            {t.admin.kpiContactsSub
              .replace('{docs}', String(analytics.totalDocs))
              .replace('{msgs}', String(analytics.totalMsgs))}
          </div>
        </div>

        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-4 space-y-1.5 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <div className="flex items-center justify-between text-xs text-[#5C6066]">
            <span>
              {t.admin.kpiTotalInvestments} ({displayCurrency})
            </span>
            <BarChart3 className="w-4 h-4 text-[#B88B4A]" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#9A6E2E]">
            {formatCompactMoney(analytics.totalInvestments, displaySymbol, language)}
          </div>
          <div className="text-[11px] text-[#5C6066]">
            {t.admin.kpiInvestmentsSub.replace('{count}', String(analytics.analyzedCount))}
          </div>
        </div>

        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-4 space-y-1.5 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <div className="flex items-center justify-between text-xs text-[#5C6066]">
            <span>
              {t.admin.kpiTotalRevenue} ({displayCurrency})
            </span>
            <BarChart3 className="w-4 h-4 text-emerald-700" />
          </div>
          <div className="text-2xl font-bold font-mono-tabular text-[#1E2022]">
            {formatCompactMoney(analytics.totalMonthlyRevenue, displaySymbol, language)}
          </div>
          <div className="text-[11px] text-[#5C6066]">
            {t.admin.kpiPaybackSub.replace(
              '{months}',
              analytics.avgPaybackMonths !== null
                ? `${analytics.avgPaybackMonths} ${t.common.monthsShort}`
                : '—'
            )}
          </div>
        </div>
      </div>

      {/* Сводная аналитика: география, отрасли и фоновая синхронизация */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-5 space-y-3 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <div className="text-sm font-bold text-[#1E2022]">{t.admin.regionsTitle}</div>
          {analytics.regionBreakdown.length === 0 ? (
            <div className="text-xs text-[#5C6066]">{t.admin.emptyAll}</div>
          ) : (
            <div className="space-y-2.5">
              {analytics.regionBreakdown.map((item) => (
                <div key={item.label} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#1E2022] font-medium truncate">{item.label}</span>
                    <span className="font-mono-tabular text-[#5C6066] shrink-0">
                      {item.count} ({item.sharePct}%)
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#EAE5DB] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#1A1C1F]"
                      style={{ width: `${Math.max(4, item.sharePct)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-5 space-y-4 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-bold text-[#1E2022]">{t.admin.categoriesTitle}</span>
            <span className="text-[11px] font-mono-tabular text-[#5C6066]">
              {t.admin.gasBgStatusLabel}{' '}
              <span className={gasConfigured ? 'text-emerald-700 font-semibold' : 'text-[#9A6E2E] font-semibold'}>
                {gasConfigured ? t.admin.gasBgConfigured : t.admin.gasBgUnconfigured}
              </span>
            </span>
          </div>

          {analytics.categoryBreakdown.length === 0 ? (
            <div className="text-xs text-[#5C6066]">{t.admin.noCategories}</div>
          ) : (
            <div className="space-y-2">
              {analytics.categoryBreakdown.map((cat) => (
                <div key={cat.label} className="flex items-center justify-between text-xs gap-3">
                  <span className="text-[#1E2022] truncate">{cat.label}</span>
                  <span className="font-mono-tabular text-[#5C6066] shrink-0">
                    {cat.count} ({cat.sharePct}%)
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="pt-3 border-t border-[#E5E0D5] grid grid-cols-2 gap-3 text-xs">
            <div className="rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] px-3 py-2">
              <div className="text-[11px] text-[#5C6066]">{t.admin.syncedCountLabel}</div>
              <div className="font-mono-tabular font-bold text-emerald-700 text-sm mt-0.5">
                {analytics.syncedCount}
              </div>
            </div>
            <div className="rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] px-3 py-2">
              <div className="text-[11px] text-[#5C6066]">{t.admin.pendingCountLabel}</div>
              <div className="font-mono-tabular font-bold text-[#9A6E2E] text-sm mt-0.5">
                {analytics.pendingCount}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Отдельный раздел: Пользователи и E-mail (входы и проекты) */}
      <section className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-4 sm:p-5 space-y-3.5 shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Users className="w-4 h-4 text-[#9A6E2E]" />
              <h3 className="text-sm font-bold text-[#1E2022]">
                {t.admin.usersRegistryTitle}
              </h3>
              <span className="px-2 py-0.5 rounded-md bg-[#EFECE4] border border-[#D8C7A5] font-mono-tabular text-[11px] font-semibold text-[#7B551F]">
                {users.length}
              </span>
            </div>
            <p className="text-xs text-[#5C6066]">{t.admin.usersRegistrySubtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[210px] sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#5C6066] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={userEmailQuery}
                onChange={(e) => setUserEmailQuery(e.target.value)}
                placeholder={t.admin.usersSearchPlaceholder}
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-xs text-[#1E2022] placeholder:text-[#8B8F96]"
              />
            </div>

            <select
              value={userStatusFilter}
              onChange={(e) =>
                setUserStatusFilter(e.target.value as 'all' | 'with_projects' | 'login_only')
              }
              className="px-2.5 py-1.5 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-xs text-[#1E2022]"
            >
              <option value="all">{t.admin.usersFilterAll}</option>
              <option value="with_projects">{t.admin.usersFilterWithProjects}</option>
              <option value="login_only">{t.admin.usersFilterLoginOnly}</option>
            </select>
          </div>
        </div>

        {filteredUsers.length === 0 ? (
          <div className="rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] px-4 py-6 text-center text-xs text-[#5C6066]">
            {users.length === 0 ? t.admin.usersEmpty : t.admin.emptyFiltered}
          </div>
        ) : (
          <div className="rounded-lg border border-[#E5E0D5] overflow-x-auto bg-[#FFFFFF]">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-[#EFECE4] text-[#3A3D42] border-b border-[#E5E0D5]">
                <tr>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colUserEmail}</th>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colInitiator}</th>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colUserStatus}</th>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap text-right">
                    {t.admin.colUserProjectsCount}
                  </th>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap">
                    {t.admin.colUserFirstLogin}
                  </th>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap">
                    {t.admin.colUserLastActivity}
                  </th>
                  <th className="px-3 py-2 font-semibold whitespace-nowrap text-right">
                    {t.admin.colUserAction}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E0D5]">
                {filteredUsers.map((u) => {
                  const hasProj = u.hasProjects || u.projectCount > 0;
                  const locale = language === 'en' ? 'en-US' : 'ru-RU';
                  const normalizedRowEmail = u.email.trim().toLowerCase();
                  const isProtectedDeveloper =
                    normalizedRowEmail === adminEmail.trim().toLowerCase() ||
                    normalizedRowEmail === 'allmasters13@gmail.com';
                  const isDeletingRow = deletingUserEmail === u.email;
                  return (
                    <tr key={u.email} className="hover:bg-[#FAF8F3] leading-snug">
                      <td className="px-3 py-2 font-mono-tabular font-semibold text-[#9A6E2E] whitespace-nowrap">
                        {u.email}
                      </td>
                      <td className="px-3 py-2 text-[#1E2022] whitespace-nowrap">
                        {u.fullName || '—'}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {hasProj ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-emerald-700">
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span>{t.admin.statusCreatedProjects}</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EFECE4] border border-[#D8C7A5] text-[11px] font-medium text-[#7B551F]">
                            <Clock className="w-3 h-3 shrink-0" />
                            <span>{t.admin.statusLoggedInOnly}</span>
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono-tabular font-bold text-[#1E2022] text-right whitespace-nowrap">
                        {u.projectCount}
                      </td>
                      <td className="px-3 py-2 font-mono-tabular text-[#5C6066] whitespace-nowrap">
                        {new Date(u.createdAt).toLocaleString(locale, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </td>
                      <td className="px-3 py-2 font-mono-tabular text-[#1E2022] whitespace-nowrap">
                        {new Date(u.lastActivityAt).toLocaleString(locale, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-right">
                        {isProtectedDeveloper ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EFECE4] border border-[#D8C7A5] text-[11px] font-medium text-[#7B551F]">
                            <ShieldCheck className="w-3 h-3 shrink-0" />
                            <span>{t.admin.userProtectedBadge}</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={isDeletingRow}
                            onClick={() => {
                              setDeleteUserError(null);
                              setPendingDeleteUserEmail(u.email);
                            }}
                            aria-label={`${t.admin.deleteUserAria} ${u.email}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#D8D1C3] hover:border-rose-300 text-[11px] font-medium text-[#5C6066] hover:text-rose-700 hover:bg-rose-50 disabled:opacity-50 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {isDeletingRow ? t.admin.btnDeletingUser : t.admin.btnDeleteUser}
                            </span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Панель переключения вкладок и фильтров */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="inline-grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#EAE5DB] border border-[#C9C1B2] self-start">
          <button
            type="button"
            onClick={() => setSubTab('ready')}
            className={`px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer border whitespace-nowrap ${
              subTab === 'ready'
                ? 'bg-[#1A1C1F] border-white/[0.26] hover:border-white/[0.38] text-[#F5F3EE] font-semibold'
                : 'border-transparent hover:border-[#8C8476]/50 text-[#5C6066] hover:text-[#1E2022]'
            }`}
          >
            {t.admin.tabReadyFeed} ({analytics.analyzedCount})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('projects')}
            className={`px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer border whitespace-nowrap ${
              subTab === 'projects'
                ? 'bg-[#1A1C1F] border-white/[0.26] hover:border-white/[0.38] text-[#F5F3EE] font-semibold'
                : 'border-transparent hover:border-[#8C8476]/50 text-[#5C6066] hover:text-[#1E2022]'
            }`}
          >
            {t.admin.tabProjects} ({analytics.totalProjects})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('contacts')}
            className={`px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer border whitespace-nowrap ${
              subTab === 'contacts'
                ? 'bg-[#1A1C1F] border-white/[0.26] hover:border-white/[0.38] text-[#F5F3EE] font-semibold'
                : 'border-transparent hover:border-[#8C8476]/50 text-[#5C6066] hover:text-[#1E2022]'
            }`}
          >
            {t.admin.tabContacts} ({contactRows.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px] sm:w-64">
            <Search className="w-4 h-4 text-[#5C6066] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.admin.searchPlaceholder}
              className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-xs text-[#1E2022] placeholder:text-[#8B8F96]"
            />
          </div>

          <select
            value={regionFilter}
            onChange={(e) => setRegionFilter(e.target.value)}
            className="px-3 py-2 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-xs text-[#1E2022]"
          >
            <option value="all">{t.admin.filterAllRegions}</option>
            {availableRegions.map((reg) => (
              <option key={reg} value={reg}>
                {reg}
              </option>
            ))}
          </select>

          {subTab !== 'ready' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
              className="px-3 py-2 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-xs text-[#1E2022]"
            >
              <option value="all">{t.admin.filterAllStatuses}</option>
              <option value="ready">{t.admin.filterReady}</option>
              <option value="draft">{t.admin.filterDraft}</option>
            </select>
          )}
        </div>
      </div>

      {/* Содержимое вкладок: Готовые анализы / Все проекты / Контакты */}
      {filteredProjects.length === 0 ? (
        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] p-10 text-center space-y-3 text-sm text-[#5C6066]">
          <div>{uniqueProjects.length === 0 ? t.admin.emptyAll : t.admin.emptyFiltered}</div>
          {subTab === 'ready' && uniqueProjects.length > 0 && (
            <button
              type="button"
              onClick={() => setSubTab('projects')}
              className="px-3.5 py-1.5 rounded-lg bg-[#1A1C1F] text-[#F5F3EE] text-xs font-semibold cursor-pointer"
            >
              {t.admin.tabProjects} ({analytics.totalProjects})
            </button>
          )}
        </div>
      ) : subTab !== 'contacts' ? (
        <div className="space-y-3">
          {filteredProjects.map((proj) => {
            const isSelected = proj.id === activeProjectId;
            const isAnalyzing = analyzingProjectId === proj.id;
            const isGeneratingPdf = pdfProjectId === proj.id;
            const regionLabel = getRegionDisplayLabel(proj.region, proj.customRegion, language);
            const baseCurrency = normalizeCurrencyCode(
              proj.analysis?.currencyCode || proj.currencyCode
            );
            const fxFactor = getFxConversionFactor(baseCurrency, displayCurrency, fxRates);
            const derived = proj.analysis
              ? calculateDerivedMetrics(
                  proj.analysis,
                  proj.manualOverrides,
                  fxFactor,
                  t.common.monthPrefix
                )
              : null;
            const verdict =
              proj.analysis && derived
                ? getEffectiveCommitteeVerdict(proj.analysis, derived, language)
                : null;
            const docsDisplayCount =
              proj.documents.length > 0 ? proj.documents.length : proj.docsCount ?? 0;
            const reportTabUrl = `/?view=report&projectId=${encodeURIComponent(proj.id)}`;

            return (
              <div
                key={proj.id}
                className={`rounded-xl p-3.5 sm:p-4 border transition-all shadow-[0_2px_10px_rgba(22,24,26,0.03)] ${
                  isSelected
                    ? 'bg-[#FFFFFF] border-[#1A1C1F]'
                    : 'bg-[#FAF8F3] border-[#E5E0D5] hover:border-[#C9BFA9]'
                }`}
              >
                <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0 leading-snug flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C6066]">
                      <span className="font-semibold text-[#1E2022]">{proj.fullName}</span>
                      <span>·</span>
                      <span className="font-mono-tabular text-[#9A6E2E]">{proj.email}</span>
                      <span>·</span>
                      <span>{regionLabel}</span>
                      {proj.okedCode && (
                        <>
                          <span>·</span>
                          <span className="font-mono-tabular text-[#3A3D42]">
                            ОКЭД {proj.okedCode}
                          </span>
                        </>
                      )}
                      {proj.category && (
                        <>
                          <span>·</span>
                          <span>{proj.category}</span>
                        </>
                      )}
                      <span>·</span>
                      <span className="font-mono-tabular">
                        {new Date(proj.updatedAt).toLocaleDateString(
                          language === 'en' ? 'en-US' : 'ru-RU'
                        )}
                      </span>
                      {renderSyncBadge(proj)}
                      {verdict && (
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-bold ${
                            verdict.verdict === 'GO'
                              ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                              : verdict.verdict === 'CONDITIONAL_GO'
                              ? 'bg-amber-50 border-amber-300 text-amber-800'
                              : 'bg-rose-50 border-rose-300 text-rose-800'
                          }`}
                        >
                          {verdict.verdict === 'CONDITIONAL_GO' ? 'CONDITIONAL GO' : verdict.verdict}
                        </span>
                      )}
                    </div>

                    <h3 className="text-base font-bold text-[#1E2022] truncate">
                      {proj.projectName}
                    </h3>

                    {proj.analysis?.executiveSummary ? (
                      <p className="text-xs text-[#3A3D42] line-clamp-2">
                        {proj.analysis.executiveSummary}
                      </p>
                    ) : proj.comment ? (
                      <p className="text-xs text-[#5C6066] line-clamp-2">{proj.comment}</p>
                    ) : null}

                    <div className="text-xs text-[#5C6066] flex flex-wrap gap-x-4 gap-y-1">
                      <span>
                        {proj.sharedFromDatabase
                          ? `${t.admin.docsAtAnalysisLabel} ${docsDisplayCount}`
                          : `${docsDisplayCount} ${t.admin.docsShort}`}
                      </span>
                      <span>
                        {proj.dialogue.length} {t.admin.msgsShort}
                      </span>
                      <span>
                        {proj.analysis ? t.admin.filterReady : t.admin.filterDraft}
                      </span>
                    </div>
                  </div>

                  {derived && (
                    <div className="grid grid-cols-3 gap-4 lg:gap-6 text-right shrink-0 border-t xl:border-t-0 pt-3 xl:pt-0 border-[#E5E0D5]">
                      <div>
                        <div className="text-[11px] text-[#5C6066]">{t.projects.kpiInvestments}</div>
                        <div className="text-xs font-mono-tabular font-semibold text-[#9A6E2E] mt-0.5">
                          {formatCompactMoney(derived.investmentAmount, displaySymbol, language)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#5C6066]">{t.projects.kpiRevenue}</div>
                        <div className="text-xs font-mono-tabular font-semibold text-[#1E2022] mt-0.5">
                          {formatCompactMoney(derived.monthlyRevenue, displaySymbol, language)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#5C6066]">{t.projects.kpiPayback}</div>
                        <div className="text-xs font-mono-tabular font-semibold text-emerald-700 mt-0.5">
                          {derived.paybackMonths
                            ? `${derived.paybackMonths} ${t.common.monthsShort}`
                            : t.common.moreThan60Months}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!proj.analysis ? (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectProject(proj.id, 'dialogue')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-xs font-semibold text-[#F5F3EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <MessageSquare className="w-3.5 h-3.5 text-[#F5F3EE]" />
                          <span>{t.admin.btnDialogue}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isAnalyzing}
                          onClick={() => onRunAnalysis(proj)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] disabled:opacity-60 text-[#F5F3EE] font-semibold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Play className="w-3.5 h-3.5 text-[#F5F3EE]" />
                          <span>{isAnalyzing ? t.admin.btnAnalyzing : t.admin.btnAnalyze}</span>
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onSelectProject(proj.id, 'report')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-xs font-semibold text-[#F5F3EE] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <FileText className="w-3.5 h-3.5 text-[#F5F3EE]" />
                          <span>{t.admin.btnOpenReview}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isGeneratingPdf}
                          onClick={() => void handleDownloadCardPdf(proj)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#FAF8F3] hover:bg-[#EFECE4] border border-[#C9C1B2] hover:border-[#8C6D3F] disabled:opacity-60 text-xs font-semibold text-[#1E2022] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <FileDown className="w-3.5 h-3.5 text-[#9A6E2E]" />
                          <span>
                            {isGeneratingPdf ? t.admin.downloadingPdf : t.admin.btnDownloadPdf}
                          </span>
                        </button>
                        {!proj.sharedFromDatabase && (
                          <a
                            href={reportTabUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors whitespace-nowrap"
                          >
                            <ExternalLink className="w-3.5 h-3.5 text-[#F5F3EE]" />
                            <span>{t.admin.btnReport}</span>
                          </a>
                        )}
                      </>
                    )}

                    {confirmDeleteId === proj.id ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteProject(proj.id);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 border border-rose-500 text-xs font-semibold text-white cursor-pointer"
                        >
                          {t.admin.btnDeleteConfirm}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2.5 py-1.5 rounded-lg border border-[#C9C1B2] text-xs text-[#5C6066] hover:text-[#1E2022] cursor-pointer"
                        >
                          {t.admin.btnCancelDelete}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(proj.id)}
                        aria-label={`${t.admin.deleteAria} ${proj.projectName}`}
                        className="p-2 rounded-lg border border-[#D8D1C3] hover:border-rose-300 text-[#7A7E85] hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] overflow-x-auto shadow-[0_2px_10px_rgba(22,24,26,0.03)]">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-[#EFECE4] text-[#3A3D42] border-b border-[#E5E0D5]">
              <tr>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colInitiator}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colEmail}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colProjects}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colRegion}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colCategory}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colComment}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colSync}</th>
                <th className="px-3 py-2 font-semibold whitespace-nowrap">{t.admin.colDate}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E0D5] bg-[#FFFFFF]">
              {contactRows.map((c) => (
                <tr key={c.email} className="hover:bg-[#FAF8F3] align-top leading-snug">
                  <td className="px-3 py-2 font-medium text-[#1E2022] whitespace-nowrap">
                    {c.fullName}
                  </td>
                  <td className="px-3 py-2 font-mono-tabular text-[#9A6E2E] whitespace-nowrap">
                    {c.email}
                  </td>
                  <td className="px-3 py-2 min-w-[200px]">
                    <div className="space-y-0.5">
                      <div className="text-[11px] font-mono-tabular text-[#5C6066]">
                        {c.projects.length} {t.admin.projectsCountWord}
                      </div>
                      <div className="flex flex-col gap-0.5">
                        {c.projects.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() =>
                              onSelectProject(p.id, p.analysis ? 'report' : 'dialogue')
                            }
                            className="text-left text-xs font-medium text-[#1E2022] hover:text-[#9A6E2E] hover:underline cursor-pointer truncate max-w-[240px]"
                          >
                            {p.projectName}
                          </button>
                        ))}
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-[#5C6066] whitespace-nowrap">
                    {Array.from(c.regions).join(', ')}
                  </td>
                  <td className="px-3 py-2 text-[#5C6066] max-w-[160px] truncate">
                    {Array.from(c.categories).join(', ') || '—'}
                  </td>
                  <td className="px-3 py-2 text-[#5C6066] max-w-[220px]">
                    <span className="line-clamp-2">{c.latestComment || '—'}</span>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {c.allSynced ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-emerald-700">
                        <CheckCircle2 className="w-3 h-3" />
                        <span>{t.admin.syncSynced}</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EFECE4] border border-[#D8C7A5] text-[11px] font-medium text-[#9A6E2E]">
                        <Clock className="w-3 h-3" />
                        <span>{t.admin.syncPending}</span>
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 font-mono-tabular text-[#5C6066] whitespace-nowrap">
                    {new Date(c.latestUpdatedAt).toLocaleDateString(
                      language === 'en' ? 'en-US' : 'ru-RU'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Окно подтверждения удаления адреса пользователя */}
      {pendingDeleteUserEmail && (
        <div
          className="fixed inset-0 z-50 bg-[#16181A]/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-user-modal-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-[#FAF8F3] border border-[#E5E0D5] shadow-xl p-5 space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-rose-700">
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>{t.admin.deleteUserModalTitle}</span>
              </div>
              <h4
                id="delete-user-modal-title"
                className="text-base font-bold text-[#1E2022] leading-snug break-all"
              >
                {t.admin.deleteUserModalQuestion.replace('{email}', pendingDeleteUserEmail)}
              </h4>
              <p className="text-xs text-[#5C6066] leading-relaxed">
                {t.admin.deleteUserModalHint}
              </p>
            </div>

            {deleteUserError && (
              <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-800">
                {deleteUserError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={Boolean(deletingUserEmail)}
                onClick={() => {
                  setPendingDeleteUserEmail(null);
                  setDeleteUserError(null);
                }}
                className="px-3.5 py-2 rounded-lg border border-[#C9C1B2] bg-[#FFFFFF] hover:bg-[#EFECE4] text-xs font-medium text-[#3A3D42] disabled:opacity-50 transition-colors cursor-pointer"
              >
                {t.admin.btnCancelDelete}
              </button>
              <button
                type="button"
                disabled={Boolean(deletingUserEmail)}
                onClick={async () => {
                  const target = pendingDeleteUserEmail;
                  if (!target) return;
                  setDeletingUserEmail(target);
                  setDeleteUserError(null);
                  try {
                    const res = await onDeleteUser(target);
                    if (res.ok) {
                      setPendingDeleteUserEmail(null);
                    } else {
                      setDeleteUserError(
                        res.error ||
                          (language === 'en'
                            ? 'Failed to remove address.'
                            : 'Не удалось удалить адрес.')
                      );
                    }
                  } finally {
                    setDeletingUserEmail(null);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 text-xs font-semibold text-white disabled:opacity-60 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {deletingUserEmail ? t.admin.btnDeletingUser : t.admin.btnDeleteUserConfirm}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
