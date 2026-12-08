import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Menu, Plus } from 'lucide-react';
import { AdminPanelView } from './components/AdminPanelView';
import { AnalystDialogue } from './components/AnalystDialogue';
import { CreateProjectModal } from './components/CreateProjectModal';
import { EmailAuthModal } from './components/EmailAuthModal';
import { ProjectsListView } from './components/ProjectsListView';
import { ReportView } from './components/ReportView';
import { ActiveTab, Sidebar } from './components/Sidebar';
import { TopBarControls } from './components/TopBarControls';
import { WelcomeHero } from './components/WelcomeHero';
import { getTranslations } from './i18n/translations';
import {
  DEFAULT_FX_RATES,
  getRegionDefaults,
  normalizeCurrencyCode,
} from './utils/financialModel';
import {
  analyzeProjectSmart,
  getRuntimeServerInfo,
  MissingGeminiKeyError,
} from './utils/clientGemini';
import {
  deduplicateProjectPreviews,
  deduplicateProjects,
  mergeProjectRecordsList,
  upsertUniqueProject,
} from './utils/projectDedup';
import {
  deleteSharedAnalysis,
  deleteUserFromRegistryAsCreator,
  fetchAllSharedAnalysesAsCreator,
  fetchAllUsersAsCreator,
  fetchMySharedAnalyses,
  getAdminEmail,
  isFirestoreConfigured,
  readDeletedUsersMap,
  readLocalUsersRegistry,
  recordUserActivity,
  syncProjectToSharedDb,
  testFirestoreConnection,
} from './utils/sharedDatabase';
import type {
  AdminUserSummary,
  CurrencyCode,
  FinancialInputs,
  FxRateMap,
  FxRatesState,
  Language,
  ProjectRecord,
  PublicProjectPreview,
  UserSession,
} from './types/ipds';

const ADMIN_EMAIL = getAdminEmail();
const LS_PROJECTS_KEY = 'ipds_projects_v1';
const LS_SESSION_KEY = 'ipds_session_v1';
const LS_ACTIVE_PROJECT_KEY = 'ipds_active_project_v1';
const LS_LANGUAGE_KEY = 'ipds_language_v1';
const LS_DISPLAY_CURRENCY_KEY = 'ipds_display_currency_v1';
const LS_FX_STATE_KEY = 'ipds_fx_state_v1';
const LS_ADMIN_KEY_MODE = 'ipds_admin_key_mode_v1';
const SYNC_CHANNEL_NAME = 'ipds_terminal_sync';

function readJsonFromStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export default function App() {
  const urlParams = useMemo(() => new URLSearchParams(window.location.search), []);
  const isReportRoute = urlParams.get('view') === 'report';
  const routeProjectId = urlParams.get('projectId');

  const [projects, setProjects] = useState<ProjectRecord[]>(() => {
    const raw = readJsonFromStorage<ProjectRecord[]>(LS_PROJECTS_KEY, []);
    const deduped = deduplicateProjects(raw);
    if (deduped.length !== raw.length) {
      try {
        localStorage.setItem(LS_PROJECTS_KEY, JSON.stringify(deduped));
      } catch {
        // ignore storage errors
      }
    }
    return deduped;
  });
  const [session, setSession] = useState<UserSession | null>(() => {
    const stored = readJsonFromStorage<UserSession | null>(LS_SESSION_KEY, null);
    const storedEmail = stored?.email?.trim().toLowerCase() || '';
    if (storedEmail && stored?.sessionToken?.trim() && storedEmail !== ADMIN_EMAIL) {
      return { ...stored, email: storedEmail, isAdmin: false };
    }
    return null;
  });
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() =>
    routeProjectId || localStorage.getItem(LS_ACTIVE_PROJECT_KEY)
  );
  const gasWebhookUrl = useMemo(
    () => ((import.meta.env.VITE_GAS_WEBHOOK_URL as string | undefined) || '').trim(),
    []
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    if (isReportRoute) return 'report';
    return 'welcome';
  });

  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'user' | 'creator'>('user');
  const [authModalInitialEmail, setAuthModalInitialEmail] = useState('');
  const [pendingActionAfterAuth, setPendingActionAfterAuth] = useState<
    null | 'create' | ActiveTab
  >(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [analyzingProjectId, setAnalyzingProjectId] = useState<string | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [creatorAdminKey, setCreatorAdminKey] = useState<string>('');
  const [sharedCreatorProjects, setSharedCreatorProjects] = useState<ProjectRecord[]>([]);
  const [sharedCreatorUsers, setSharedCreatorUsers] = useState<AdminUserSummary[]>([]);
  const [usersRegistryRevision, setUsersRegistryRevision] = useState(0);
  const [creatorSyncError, setCreatorSyncError] = useState<string | null>(null);
  const overrideSyncTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const firestoreConfigured = isFirestoreConfigured();
  const [adminKeyMode] = useState<boolean>(() => {
    try {
      const adminParam = urlParams.get('admin');
      if (adminParam === '1') {
        localStorage.setItem(LS_ADMIN_KEY_MODE, '1');
        return true;
      }
      if (adminParam === '0') {
        localStorage.removeItem(LS_ADMIN_KEY_MODE);
        return false;
      }
      return localStorage.getItem(LS_ADMIN_KEY_MODE) === '1';
    } catch {
      return false;
    }
  });
  const [serverGeminiConfigured, setServerGeminiConfigured] = useState<boolean | null>(
    () => getRuntimeServerInfo().serverGeminiConfigured
  );
  const [forceShowKeyInput, setForceShowKeyInput] = useState(false);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminSyncingPending, setAdminSyncingPending] = useState(false);

  const [language, setLanguage] = useState<Language>(() => {
    const stored = localStorage.getItem(LS_LANGUAGE_KEY);
    return stored === 'en' ? 'en' : 'ru';
  });

  const [displayCurrency, setDisplayCurrency] = useState<CurrencyCode>(() => {
    const stored = localStorage.getItem(LS_DISPLAY_CURRENCY_KEY);
    if (stored === 'RUB' || stored === 'KZT' || stored === 'USD') {
      return stored;
    }
    const savedProjects = deduplicateProjects(
      readJsonFromStorage<ProjectRecord[]>(LS_PROJECTS_KEY, [])
    );
    const savedActiveId = routeProjectId || localStorage.getItem(LS_ACTIVE_PROJECT_KEY);
    const target =
      savedProjects.find((p) => p.id === savedActiveId) ?? savedProjects[0];
    return target ? normalizeCurrencyCode(target.currencyCode) : 'RUB';
  });

  const [fxState, setFxState] = useState<FxRatesState>(() =>
    readJsonFromStorage<FxRatesState>(LS_FX_STATE_KEY, {
      rates: DEFAULT_FX_RATES,
      source: 'fallback',
      updatedAt: new Date().toISOString(),
      provider: 'default',
    })
  );
  const [fxLoading, setFxLoading] = useState(false);

  const t = useMemo(() => getTranslations(language), [language]);

  // Local-First сохранение состояния в localStorage
  useEffect(() => {
    try {
      localStorage.setItem(LS_PROJECTS_KEY, JSON.stringify(projects));
    } catch {
      // Игнорируем переполнение quota, данные остаются в памяти/на сервере
    }
  }, [projects]);

  useEffect(() => {
    try {
      if (session && !session.isAdmin && session.email.trim().toLowerCase() !== ADMIN_EMAIL) {
        localStorage.setItem(
          LS_SESSION_KEY,
          JSON.stringify({ ...session, isAdmin: false })
        );
      } else {
        localStorage.removeItem(LS_SESSION_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, [session]);

  const initialSessionRef = useRef(session);

  useEffect(() => {
    const initial = initialSessionRef.current;
    if (!initial || initial.isAdmin || initial.email.trim().toLowerCase() === ADMIN_EMAIL) {
      return;
    }
    if (!getRuntimeServerInfo().hasBackend) return;
    let cancelled = false;
    void fetch('/api/auth/session', {
      headers: { Authorization: `Bearer ${initial.sessionToken}` },
    })
      .then(async (res) => {
        if (cancelled || res.ok) return;
        const loginRes = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: initial.email }),
        });
        if (!loginRes.ok || cancelled) return;
        const data = await loginRes.json();
        if (data?.sessionToken && !cancelled) {
          setSession((prev) =>
            prev && prev.email === initial.email && !prev.isAdmin
              ? { ...prev, sessionToken: String(data.sessionToken), isAdmin: false }
              : prev
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (activeProjectId) {
      localStorage.setItem(LS_ACTIVE_PROJECT_KEY, activeProjectId);
    } else {
      localStorage.removeItem(LS_ACTIVE_PROJECT_KEY);
    }
  }, [activeProjectId]);

  useEffect(() => {
    localStorage.setItem(LS_LANGUAGE_KEY, language);
    document.documentElement.lang = language;
    document.title =
      language === 'en'
        ? 'IPDS Terminal — Investment & Project Analytics'
        : 'IPDS Терминал — Инвестиционная и проектная аналитика';
  }, [language]);

  useEffect(() => {
    localStorage.setItem(LS_DISPLAY_CURRENCY_KEY, displayCurrency);
  }, [displayCurrency]);

  useEffect(() => {
    try {
      localStorage.setItem(LS_FX_STATE_KEY, JSON.stringify(fxState));
    } catch {
      // ignore storage errors
    }
  }, [fxState]);

  const broadcastPrefs = useCallback(
    (nextPrefs: {
      language?: Language;
      displayCurrency?: CurrencyCode;
      fxState?: FxRatesState;
    }) => {
      if (typeof BroadcastChannel === 'undefined') return;
      try {
        const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        channel.postMessage({ type: 'prefs_updated', ...nextPrefs });
        channel.close();
      } catch {
        // ignore
      }
    },
    []
  );

  const fetchLiveFxRates = useCallback(async () => {
    setFxLoading(true);
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch('https://open.er-api.com/v6/latest/USD', {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const rub = Number(data?.rates?.RUB);
        const kzt = Number(data?.rates?.KZT);
        if (Number.isFinite(rub) && rub > 0 && Number.isFinite(kzt) && kzt > 0) {
          const nextFx: FxRatesState = {
            rates: {
              USD: 1,
              RUB: Number(rub.toFixed(2)),
              KZT: Number(kzt.toFixed(2)),
            },
            source: 'live',
            updatedAt: data.time_last_update_utc
              ? new Date(data.time_last_update_utc).toISOString()
              : new Date().toISOString(),
            provider: 'open.er-api.com',
          };
          setFxState(nextFx);
          broadcastPrefs({ fxState: nextFx });
          setFxLoading(false);
          return;
        }
      }
    } catch {
      // fallback
    }

    setFxState((prev) => ({
      ...prev,
      source: prev.source === 'manual' ? 'manual' : 'fallback',
      updatedAt: prev.updatedAt || new Date().toISOString(),
    }));
    setFxLoading(false);
  }, [broadcastPrefs]);

  // Автоматическая загрузка актуального курса FX при старте (если не включён ручной курс)
  useEffect(() => {
    const initialStored = readJsonFromStorage<FxRatesState | null>(LS_FX_STATE_KEY, null);
    if (initialStored?.source === 'manual') return;
    void fetchLiveFxRates();
  }, [fetchLiveFxRates]);

  const handleChangeLanguage = useCallback(
    (nextLang: Language) => {
      setLanguage(nextLang);
      broadcastPrefs({ language: nextLang });
    },
    [broadcastPrefs]
  );

  const handleChangeCurrency = useCallback(
    (nextCurrency: CurrencyCode) => {
      setDisplayCurrency(nextCurrency);
      broadcastPrefs({ displayCurrency: nextCurrency });
    },
    [broadcastPrefs]
  );

  const handleApplyManualFx = useCallback(
    (rates: FxRateMap) => {
      const nextFx: FxRatesState = {
        rates,
        source: 'manual',
        updatedAt: new Date().toISOString(),
        provider: 'manual',
      };
      setFxState(nextFx);
      broadcastPrefs({ fxState: nextFx });
    },
    [broadcastPrefs]
  );

  const handleResetManualFx = useCallback(() => {
    void fetchLiveFxRates();
  }, [fetchLiveFxRates]);

  const activeUserEmail = useMemo(
    () => (session?.email ? session.email.trim().toLowerCase() : null),
    [session?.email]
  );

  const isAuthenticated = Boolean(session?.sessionToken && activeUserEmail);
  const isAdmin = Boolean(
    isAuthenticated && ADMIN_EMAIL && activeUserEmail === ADMIN_EMAIL && session?.isAdmin === true
  );
  const creatorDbUnlocked = firestoreConfigured
    ? Boolean(isAdmin && creatorAdminKey)
    : isAdmin;
  const canManageGeminiKey = isAdmin || adminKeyMode;
  const adminGasConfigured = Boolean(gasWebhookUrl);

  const adminProjects = useMemo(
    () =>
      isAdmin ? deduplicateProjects([...projects, ...sharedCreatorProjects]) : [],
    [isAdmin, projects, sharedCreatorProjects]
  );

  const adminUsers = useMemo<AdminUserSummary[]>(() => {
    if (!isAdmin) return [];
    const map = new Map<string, AdminUserSummary>();

    const mergeEntry = (entry: AdminUserSummary) => {
      const email = entry.email.trim().toLowerCase();
      if (!email) return;
      const existing = map.get(email);
      if (!existing) {
        map.set(email, { ...entry, email });
        return;
      }
      const earliest =
        new Date(entry.createdAt).getTime() < new Date(existing.createdAt).getTime()
          ? entry.createdAt
          : existing.createdAt;
      const latest =
        new Date(entry.lastActivityAt).getTime() > new Date(existing.lastActivityAt).getTime()
          ? entry.lastActivityAt
          : existing.lastActivityAt;
      const count = Math.max(existing.projectCount, entry.projectCount);
      const hasProjects = existing.hasProjects || entry.hasProjects || count > 0;
      map.set(email, {
        email,
        createdAt: earliest,
        lastActivityAt: latest,
        projectCount: count,
        hasLoggedIn: existing.hasLoggedIn || entry.hasLoggedIn,
        hasProjects,
        fullName: entry.fullName || existing.fullName,
      });
    };

    for (const localU of readLocalUsersRegistry()) {
      mergeEntry(localU);
    }
    for (const remoteU of sharedCreatorUsers) {
      mergeEntry(remoteU);
    }

    const projectStats = new Map<
      string,
      { count: number; earliest: string; latest: string; fullName?: string }
    >();
    for (const p of adminProjects) {
      const email = (p.email || '').trim().toLowerCase();
      if (!email) continue;
      const cur = projectStats.get(email);
      const created = p.createdAt || p.updatedAt;
      const updated = p.updatedAt || p.createdAt;
      if (!cur) {
        projectStats.set(email, {
          count: 1,
          earliest: created,
          latest: updated,
          fullName: p.fullName?.trim() || undefined,
        });
      } else {
        cur.count += 1;
        if (new Date(created).getTime() < new Date(cur.earliest).getTime()) {
          cur.earliest = created;
        }
        if (new Date(updated).getTime() > new Date(cur.latest).getTime()) {
          cur.latest = updated;
          if (p.fullName?.trim()) cur.fullName = p.fullName.trim();
        }
      }
    }

    const deletedUsersMap = readDeletedUsersMap();

    for (const [email, stat] of projectStats.entries()) {
      const deletedAt = deletedUsersMap[email];
      const deletedAfterLastProject =
        Boolean(deletedAt) &&
        new Date(deletedAt).getTime() >= new Date(stat.latest).getTime();

      if (!map.has(email) && deletedAfterLastProject) {
        continue;
      }

      mergeEntry({
        email,
        createdAt: stat.earliest,
        lastActivityAt: stat.latest,
        projectCount: stat.count,
        hasLoggedIn: true,
        hasProjects: true,
        fullName: stat.fullName,
      });
    }

    return Array.from(map.values()).sort(
      (a, b) => new Date(b.lastActivityAt).getTime() - new Date(a.lastActivityAt).getTime()
    );
  }, [isAdmin, adminProjects, sharedCreatorUsers, usersRegistryRevision]);

  const previewProjects = useMemo<PublicProjectPreview[]>(() => {
    if (isAuthenticated) return [];
    const mapped = deduplicateProjects(projects).map((p) => ({
      id: p.id,
      projectName: p.projectName,
      region: p.region,
      customRegion: p.customRegion,
      category: p.category,
      updatedAt: p.updatedAt,
      hasAnalysis: Boolean(p.analysis),
    }));
    return deduplicateProjectPreviews(mapped).slice(0, 5);
  }, [isAuthenticated, projects]);

  // Проверка соединения с Firebase Firestore при запуске
  useEffect(() => {
    if (!firestoreConfigured) return;
    void testFirestoreConnection();
  }, [firestoreConfigured]);

  // Автозагрузка проектов из общей базы только после подтверждённого входа разработчика
  useEffect(() => {
    if (!firestoreConfigured || !isAuthenticated || !activeUserEmail) return;
    let cancelled = false;
    void fetchMySharedAnalyses(activeUserEmail).then((res) => {
      if (cancelled || !res.ok || res.projects.length === 0) return;
      setProjects((prev) => mergeProjectRecordsList(prev, res.projects));
    });
    return () => {
      cancelled = true;
    };
  }, [firestoreConfigured, isAuthenticated, activeUserEmail]);

  const handleUnlockSharedFeed = useCallback(
    async (adminKey: string): Promise<boolean> => {
      if (!ADMIN_EMAIL || !activeUserEmail || activeUserEmail !== ADMIN_EMAIL) return false;
      setAdminLoading(true);
      setCreatorSyncError(null);
      try {
        const [res, usersRes] = await Promise.all([
          fetchAllSharedAnalysesAsCreator(activeUserEmail, adminKey),
          fetchAllUsersAsCreator(activeUserEmail, adminKey),
        ]);
        if (!res.ok) {
          setCreatorSyncError(
            res.error ||
              (language === 'en'
                ? 'Invalid administrator key.'
                : 'Неверный ключ администратора.')
          );
          return false;
        }
        setCreatorAdminKey(adminKey);
        setSharedCreatorProjects(res.projects);
        setSharedCreatorUsers(usersRes.users);
        return true;
      } finally {
        setAdminLoading(false);
      }
    },
    [activeUserEmail, language]
  );

  const refreshAdminLocal = useCallback(() => {
    setAdminLoading(true);
    setCreatorSyncError(null);
    setProjects(deduplicateProjects(readJsonFromStorage<ProjectRecord[]>(LS_PROJECTS_KEY, [])));
    if (firestoreConfigured && isAdmin && creatorAdminKey && activeUserEmail) {
      void Promise.all([
        fetchAllSharedAnalysesAsCreator(activeUserEmail, creatorAdminKey),
        fetchAllUsersAsCreator(activeUserEmail, creatorAdminKey),
      ])
        .then(([res, usersRes]) => {
          if (res.ok) {
            setSharedCreatorProjects(res.projects);
          } else if (res.error) {
            setCreatorSyncError(res.error);
          }
          if (usersRes.ok || usersRes.users.length > 0) {
            setSharedCreatorUsers(usersRes.users);
          }
          setUsersRegistryRevision((n) => n + 1);
        })
        .finally(() => setAdminLoading(false));
      return;
    }
    if (isAdmin) {
      setSharedCreatorUsers(readLocalUsersRegistry());
      setUsersRegistryRevision((n) => n + 1);
    }
    setAdminLoading(false);
  }, [firestoreConfigured, isAdmin, creatorAdminKey, activeUserEmail]);

  const handleAdminSyncPending = useCallback(async () => {
    if (!session?.sessionToken) return;
    if (!gasWebhookUrl) {
      setGlobalError(
        language === 'en'
          ? 'Google Sheets webhook URL is not configured.'
          : 'URL вебхука Google Таблицы не настроен.'
      );
      return;
    }
    setAdminSyncingPending(true);
    setGlobalError(null);
    try {
      const pending = projects.filter((p) => p.leadSyncStatus !== 'synced');
      for (const proj of pending) {
        await fetch(gasWebhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            id: proj.id,
            fullName: proj.fullName,
            email: proj.email,
            projectName: proj.projectName,
            region: proj.region,
            customRegion: proj.customRegion,
            category: proj.category,
            comment: proj.comment,
            currencyCode: proj.currencyCode,
            createdAt: proj.createdAt,
          }),
        });
      }
      setProjects((prev) =>
        prev.map((p) =>
          p.leadSyncStatus !== 'synced'
            ? { ...p, leadSyncStatus: 'synced', updatedAt: new Date().toISOString() }
            : p
        )
      );
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : language === 'en'
          ? 'Background sync error.'
          : 'Ошибка фоновой синхронизации.'
      );
    } finally {
      setAdminSyncingPending(false);
    }
  }, [gasWebhookUrl, language, projects, session?.sessionToken]);

  // Строгая изоляция: пользователь видит ТОЛЬКО проекты своего E-mail
  const userProjects = useMemo(() => {
    if (!isAuthenticated || !activeUserEmail) return [];
    return deduplicateProjects(projects).filter(
      (p) => (p.email || '').trim().toLowerCase() === activeUserEmail
    );
  }, [projects, isAuthenticated, activeUserEmail]);

  // Кросс-вкладочная синхронизация пересчитанных цифр и настроек языка/валюты между окнами
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    channel.onmessage = (event) => {
      const payload = event.data as {
        type?: string;
        project?: ProjectRecord;
        language?: Language;
        displayCurrency?: CurrencyCode;
        fxState?: FxRatesState;
      };
      if (payload?.type === 'project_updated' && payload.project) {
        setProjects((prev) => upsertUniqueProject(prev, payload.project!));
      } else if (payload?.type === 'prefs_updated') {
        if (payload.language) setLanguage(payload.language);
        if (payload.displayCurrency) setDisplayCurrency(payload.displayCurrency);
        if (payload.fxState) setFxState(payload.fxState);
      } else if (payload?.type === 'session_cleared') {
        setSession(null);
        setActiveProjectId(null);
        setCreatorAdminKey('');
        setSharedCreatorProjects([]);
        setSharedCreatorUsers([]);
      }
    };
    return () => channel.close();
  }, []);

  const broadcastProjectUpdate = useCallback((updated: ProjectRecord) => {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      channel.postMessage({ type: 'project_updated', project: updated });
      channel.close();
    } catch {
      // ignore
    }
  }, []);

  const activeProject = useMemo(() => {
    if (!isAuthenticated || !activeUserEmail) return null;
    if (activeProjectId) {
      const fromUser = userProjects.find((p) => p.id === activeProjectId);
      if (fromUser) return fromUser;
      if (isAdmin) {
        const fromAdmin = adminProjects.find((p) => p.id === activeProjectId);
        if (fromAdmin) return fromAdmin;
      }
    }
    return userProjects[0] ?? null;
  }, [isAuthenticated, activeUserEmail, userProjects, activeProjectId, isAdmin, adminProjects]);

  // Защита от попадания на закрытые вкладки без активного подтверждённого E-mail или прав разработчика
  useEffect(() => {
    if (
      !isReportRoute &&
      !isAuthenticated &&
      (activeTab === 'dialogue' || activeTab === 'report' || activeTab === 'admin')
    ) {
      setActiveTab('projects');
    } else if (!isReportRoute && activeTab === 'admin' && !isAdmin) {
      setActiveTab('projects');
    }
  }, [isReportRoute, isAuthenticated, activeTab, isAdmin]);

  const syncToSharedDatabaseNow = useCallback(
    (updated: ProjectRecord) => {
      if (!firestoreConfigured) return;
      void syncProjectToSharedDb(updated).then((res) => {
        if (!res.synced) return;
        const applyMeta = (list: ProjectRecord[]) =>
          list.map((p) =>
            p.id === updated.id
              ? {
                  ...p,
                  sharedSyncStatus: 'synced' as const,
                  sharedSyncedAt: new Date().toISOString(),
                }
              : p
          );
        setProjects(applyMeta);
        if (updated.sharedFromDatabase) {
          setSharedCreatorProjects(applyMeta);
        }
      });
    },
    [firestoreConfigured]
  );

  const upsertLocalProject = useCallback(
    (updated: ProjectRecord, options?: { skipSharedSync?: boolean }) => {
      if (updated.sharedFromDatabase) {
        setSharedCreatorProjects((prev) => upsertUniqueProject(prev, updated));
      } else {
        setProjects((prev) => upsertUniqueProject(prev, updated));
        broadcastProjectUpdate(updated);
      }
      if (!options?.skipSharedSync) {
        syncToSharedDatabaseNow(updated);
        const ownerEmail = (updated.email || '').trim().toLowerCase();
        if (ownerEmail) {
          const count = upsertUniqueProject(projects, updated).filter(
            (p) => (p.email || '').trim().toLowerCase() === ownerEmail
          ).length;
          void recordUserActivity({
            email: ownerEmail,
            fullName: updated.fullName,
            event: 'project_saved',
            knownProjectsCount: Math.max(1, count),
          }).then(() => setUsersRegistryRevision((n) => n + 1));
          setUsersRegistryRevision((n) => n + 1);
        }
      }
    },
    [broadcastProjectUpdate, projects, syncToSharedDatabaseNow]
  );

  const handleProjectCreated = (
    project: ProjectRecord,
    sessionToken: string,
    accessKeyHint?: string
  ) => {
    const normalizedEmail = project.email.trim().toLowerCase();
    if (normalizedEmail === ADMIN_EMAIL && !isAdmin) {
      openDeveloperLoginModal('create', ADMIN_EMAIL);
      return;
    }

    const keepCreatorAdmin = Boolean(isAdmin && ADMIN_EMAIL && normalizedEmail === ADMIN_EMAIL);
    const nextProjects = upsertUniqueProject(projects, project);
    const userProjectCount = nextProjects.filter(
      (p) => (p.email || '').trim().toLowerCase() === normalizedEmail
    ).length;

    setProjects(nextProjects);
    broadcastProjectUpdate(project);
    syncToSharedDatabaseNow(project);
    void recordUserActivity({
      email: normalizedEmail,
      fullName: project.fullName,
      event: 'project_saved',
      knownProjectsCount: Math.max(1, userProjectCount),
    }).then(() => setUsersRegistryRevision((n) => n + 1));
    setUsersRegistryRevision((n) => n + 1);

    if (getRuntimeServerInfo().hasBackend) {
      void fetch('/api/projects', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.sessionToken ? { Authorization: `Bearer ${session.sessionToken}` } : {}),
        },
        body: JSON.stringify({ project, gasWebhookUrl }),
      })
        .then(async (res) => {
          if (!res.ok) return;
          const data = await res.json();
          if (data?.sessionToken) {
            setSession((prev) =>
              prev && prev.email === normalizedEmail
                ? { ...prev, sessionToken: String(data.sessionToken), isAdmin: keepCreatorAdmin }
                : {
                    email: normalizedEmail,
                    sessionToken: String(data.sessionToken),
                    accessKeyHint,
                    verifiedAt: new Date().toISOString(),
                    isAdmin: keepCreatorAdmin,
                  }
            );
          }
        })
        .catch(() => {});
    }

    setActiveProjectId(project.id);
    if (!keepCreatorAdmin) {
      setCreatorAdminKey('');
      setSharedCreatorProjects([]);
      setSharedCreatorUsers([]);
    }

    const resolvedToken =
      sessionToken ||
      (session && activeUserEmail === normalizedEmail ? session.sessionToken : '') ||
      `user_sess_${Date.now()}`;

    setSession({
      email: normalizedEmail,
      sessionToken: resolvedToken,
      accessKeyHint,
      verifiedAt: new Date().toISOString(),
      isAdmin: keepCreatorAdmin,
    });
    setActiveTab('dialogue');
  };

  const handleAuthenticated = (
    newSession: UserSession,
    localProjects: ProjectRecord[],
    options?: {
      creatorKey?: string;
      creatorRemoteProjects?: ProjectRecord[];
      creatorRemoteUsers?: AdminUserSummary[];
    }
  ) => {
    const verifiedEmail = newSession.email.trim().toLowerCase();
    const isAdminAccount = Boolean(ADMIN_EMAIL && verifiedEmail === ADMIN_EMAIL);

    if (isAdminAccount && newSession.isAdmin !== true) {
      setGlobalError(
        language === 'en'
          ? 'Developer key verification required for this account.'
          : 'Для входа под аккаунтом разработчика требуется ключ доступа.'
      );
      return;
    }

    const adminUser = Boolean(isAdminAccount && newSession.isAdmin === true);
    const mergedProjects = deduplicateProjects([...projects, ...localProjects]);
    const scopedUserProjects = mergedProjects.filter(
      (p) => (p.email || '').trim().toLowerCase() === verifiedEmail
    );

    void recordUserActivity({
      email: verifiedEmail,
      event: 'login',
      knownProjectsCount: scopedUserProjects.length,
    }).then(() => setUsersRegistryRevision((n) => n + 1));
    setUsersRegistryRevision((n) => n + 1);

    setSession({ ...newSession, email: verifiedEmail, isAdmin: adminUser });
    setProjects(mergedProjects);
    setCreatorSyncError(null);
    setGlobalError(null);

    const pending = pendingActionAfterAuth;
    setPendingActionAfterAuth(null);

    if (adminUser) {
      setCreatorAdminKey(options?.creatorKey || '');
      const remoteList = options?.creatorRemoteProjects || [];
      setSharedCreatorProjects(remoteList);
      setSharedCreatorUsers(options?.creatorRemoteUsers || []);
      const combinedAdmin = deduplicateProjects([...mergedProjects, ...remoteList]);
      if (combinedAdmin.length > 0) {
        setActiveProjectId(combinedAdmin[0].id);
      }
      if (pending === 'create') {
        setActiveTab('projects');
        setCreateModalOpen(true);
      } else if (pending && pending !== 'welcome') {
        setActiveTab(pending);
      } else {
        setActiveTab('admin');
      }
      return;
    }

    setCreatorAdminKey('');
    setSharedCreatorProjects([]);
    setSharedCreatorUsers([]);

    if (scopedUserProjects.length > 0) {
      setActiveProjectId(scopedUserProjects[0].id);
      if (pending === 'dialogue' || pending === 'report') {
        setActiveTab(pending);
      } else {
        setActiveTab('projects');
      }
    } else {
      setActiveProjectId(null);
      if (pending === 'create') {
        setActiveTab('projects');
        setCreateModalOpen(true);
      } else {
        setActiveTab(activeTab === 'projects' ? 'projects' : 'welcome');
      }
    }
  };

  const resetToUnauthenticatedState = useCallback(
    (nextTab: ActiveTab) => {
      const currentToken = session?.sessionToken;
      if (currentToken && getRuntimeServerInfo().hasBackend) {
        void fetch('/api/auth/logout', {
          method: 'POST',
          headers: { Authorization: `Bearer ${currentToken}` },
        }).catch(() => {});
      }
      setSession(null);
      setActiveProjectId(null);
      setCreatorAdminKey('');
      setSharedCreatorProjects([]);
      setSharedCreatorUsers([]);
      setCreatorSyncError(null);
      setCreateModalOpen(false);
      localStorage.removeItem(LS_SESSION_KEY);
      localStorage.removeItem(LS_ACTIVE_PROJECT_KEY);
      setActiveTab(nextTab);
      if (typeof BroadcastChannel !== 'undefined') {
        try {
          const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
          channel.postMessage({ type: 'session_cleared' });
          channel.close();
        } catch {
          // ignore
        }
      }
    },
    [session?.sessionToken]
  );

  const handleLogout = useCallback(() => {
    setPendingActionAfterAuth(null);
    resetToUnauthenticatedState(
      activeTab === 'dialogue' || activeTab === 'report' || activeTab === 'admin'
        ? 'welcome'
        : activeTab
    );
  }, [activeTab, resetToUnauthenticatedState]);

  const openUserLoginModal = useCallback(
    (pending: null | 'create' | ActiveTab = null, prefillEmail = '') => {
      setPendingActionAfterAuth(pending);
      setAuthModalInitialEmail(prefillEmail);
      setAuthModalMode('user');
      setAuthModalOpen(true);
    },
    []
  );

  const openDeveloperLoginModal = useCallback(
    (pending: null | 'create' | ActiveTab = null, prefillEmail = ADMIN_EMAIL) => {
      setPendingActionAfterAuth(pending);
      setAuthModalInitialEmail(prefillEmail);
      setAuthModalMode('creator');
      setAuthModalOpen(true);
    },
    []
  );

  const handleSwitchEmail = useCallback(() => {
    setPendingActionAfterAuth(null);
    resetToUnauthenticatedState(
      activeTab === 'dialogue' || activeTab === 'report' || activeTab === 'admin'
        ? 'projects'
        : activeTab
    );
    openUserLoginModal();
  }, [activeTab, openUserLoginModal, resetToUnauthenticatedState]);

  const handleRequestCreateProject = useCallback(() => {
    setCreateModalOpen(true);
  }, []);

  const handleSelectTab = useCallback(
    (tab: ActiveTab) => {
      if (tab === 'admin' && !isAdmin) {
        openDeveloperLoginModal('admin');
        return;
      }
      if ((tab === 'dialogue' || tab === 'report') && !isAuthenticated) {
        openUserLoginModal(tab);
        return;
      }
      setActiveTab(tab);
    },
    [isAdmin, isAuthenticated, openDeveloperLoginModal, openUserLoginModal]
  );

  const handleRunAnalysis = async (targetProject: ProjectRecord) => {
    setAnalyzingProjectId(targetProject.id);
    setGlobalError(null);
    try {
      const { analysis, usedFallbackNoServerKey } = await analyzeProjectSmart(
        targetProject,
        language,
        session?.sessionToken,
        serverGeminiConfigured
      );
      if (usedFallbackNoServerKey && serverGeminiConfigured) {
        setServerGeminiConfigured(false);
      }
      const updated: ProjectRecord = {
        ...targetProject,
        analysis,
        docsCount:
          targetProject.documents.length > 0
            ? targetProject.documents.length
            : targetProject.docsCount ?? 0,
        manualOverrides: {},
        updatedAt: new Date().toISOString(),
      };
      upsertLocalProject(updated);
      setActiveProjectId(updated.id);
      setActiveTab('report');
    } catch (err) {
      if (err instanceof MissingGeminiKeyError) {
        setForceShowKeyInput(true);
        setServerGeminiConfigured(false);
      }
      setGlobalError(
        err instanceof Error
          ? err.message
          : language === 'en'
          ? 'Project analysis failed via Gemini API.'
          : 'Ошибка анализа проекта через Gemini API.'
      );
    } finally {
      setAnalyzingProjectId(null);
    }
  };

  const handleUpdateOverrides = useCallback(
    (project: ProjectRecord, overrides: Partial<FinancialInputs>) => {
      const updated: ProjectRecord = {
        ...project,
        manualOverrides: overrides,
        updatedAt: new Date().toISOString(),
      };
      upsertLocalProject(updated, { skipSharedSync: true });
      if (firestoreConfigured) {
        const existingTimer = overrideSyncTimersRef.current[project.id];
        if (existingTimer) clearTimeout(existingTimer);
        overrideSyncTimersRef.current[project.id] = setTimeout(() => {
          syncToSharedDatabaseNow(updated);
        }, 800);
      }
    },
    [upsertLocalProject, firestoreConfigured, syncToSharedDatabaseNow]
  );

  const handleUpdateProjectMeta = useCallback(
    (
      project: ProjectRecord,
      patch: Partial<
        Pick<
          ProjectRecord,
          'businessScope' | 'activityType' | 'okedCode' | 'region' | 'customRegion'
        >
      >
    ) => {
      const nextRegion = patch.region ?? project.region;
      const nextCustomRegion =
        nextRegion === 'Свой вариант'
          ? patch.customRegion ?? project.customRegion
          : undefined;
      const regionChanged = nextRegion !== project.region;
      const regionDefaults = regionChanged
        ? getRegionDefaults(nextRegion, nextCustomRegion, language)
        : null;

      const nextScope =
        patch.businessScope !== undefined ? patch.businessScope : project.businessScope;
      const nextActivity =
        patch.activityType !== undefined ? patch.activityType : project.activityType;
      const nextOked =
        patch.okedCode !== undefined ? patch.okedCode : project.okedCode;

      const hasMissing =
        !nextScope?.trim() || !nextActivity?.trim() || !nextOked?.trim();

      const updated: ProjectRecord = {
        ...project,
        region: nextRegion,
        customRegion: nextCustomRegion,
        businessScope: nextScope?.trim() || undefined,
        activityType: nextActivity?.trim() || undefined,
        okedCode: nextOked?.trim() || undefined,
        currencyCode: regionDefaults ? regionDefaults.currencyCode : project.currencyCode,
        currencySymbol: regionDefaults ? regionDefaults.currencySymbol : project.currencySymbol,
        analysis: project.analysis?.legalCompliance
          ? {
              ...project.analysis,
              legalCompliance: {
                ...project.analysis.legalCompliance,
                activityClassificationStatus: hasMissing ? 'missing_suggested' : 'provided',
              },
            }
          : project.analysis,
        updatedAt: new Date().toISOString(),
      };
      upsertLocalProject(updated);
    },
    [upsertLocalProject, language]
  );

  const handleDeleteProject = (projectId: string) => {
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    setSharedCreatorProjects((prev) => prev.filter((p) => p.id !== projectId));
    if (activeProjectId === projectId) {
      setActiveProjectId(null);
    }
    if (firestoreConfigured && activeUserEmail) {
      void deleteSharedAnalysis(
        projectId,
        activeUserEmail,
        isAdmin ? creatorAdminKey : undefined
      );
    }
  };

  const handleDeleteAdminUser = useCallback(
    async (targetEmail: string): Promise<{ ok: boolean; error?: string }> => {
      if (!isAdmin || !activeUserEmail) {
        return {
          ok: false,
          error:
            language === 'en'
              ? 'Developer authorization required.'
              : 'Требуется авторизация разработчика.',
        };
      }
      const normalizedTarget = targetEmail.trim().toLowerCase();
      const res = await deleteUserFromRegistryAsCreator(
        normalizedTarget,
        activeUserEmail,
        creatorAdminKey
      );
      if (!res.ok) {
        return res;
      }

      if (getRuntimeServerInfo().hasBackend && session?.sessionToken) {
        try {
          await fetch(`/api/admin/users/${encodeURIComponent(normalizedTarget)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${session.sessionToken}` },
          });
        } catch {
          // ignore network errors if backend offline
        }
      }

      setSharedCreatorUsers((prev) =>
        prev.filter((u) => u.email.trim().toLowerCase() !== normalizedTarget)
      );
      setUsersRegistryRevision((n) => n + 1);
      return { ok: true };
    },
    [activeUserEmail, creatorAdminKey, isAdmin, language, session?.sessionToken]
  );

  // ============================================================================
  // ОТДЕЛЬНОЕ ОКНО ОТЧЁТА (?view=report&projectId=...)
  // ============================================================================
  if (isReportRoute) {
    const reportProject = activeUserEmail
      ? userProjects.find((p) => p.id === routeProjectId) ??
        (isAdmin
          ? projects.find((p) => p.id === routeProjectId) ??
            adminProjects.find((p) => p.id === routeProjectId)
          : undefined) ??
        activeProject
      : null;

    return (
      <div className="min-h-screen bg-[#F5F3EE] text-[#1E2022] flex flex-col">
        <header className="no-print border-b border-[#2A2D32] bg-[#16181A] px-4 sm:px-8 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <img
              src="/ibs_logo_transparent.png"
              alt="Intelligent Business Systems"
              className="h-9 w-auto object-contain"
              onError={(e) => {
                const target = e.currentTarget;
                if (!target.dataset.fallbackApplied) {
                  target.dataset.fallbackApplied = '1';
                  target.src = '/assets/aistudio/ibs_logo_transparent_98656fe4.png';
                }
              }}
            />
            <div className="hidden sm:block border-l border-[#2A2D32] pl-4">
              <div className="text-sm font-bold text-[#FAF8F5]">{t.common.appName}</div>
              <div className="text-[11px] text-[#C99B52]">{t.common.reportSubtitle}</div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <TopBarControls
              variant="dark"
              language={language}
              onChangeLanguage={handleChangeLanguage}
              displayCurrency={displayCurrency}
              onChangeCurrency={handleChangeCurrency}
              fxState={fxState}
              fxLoading={fxLoading}
              onRefreshFx={() => void fetchLiveFxRates()}
              onApplyManualFx={handleApplyManualFx}
              onResetManualFx={handleResetManualFx}
              canManageGeminiKey={canManageGeminiKey}
              serverGeminiConfigured={serverGeminiConfigured}
              forceShowKeyButton={forceShowKeyInput}
              onKeySaved={() => {
                setForceShowKeyInput(false);
                setGlobalError(null);
              }}
            />
            <a
              href="/"
              className="text-xs font-medium text-[#D3D1CB] hover:text-[#C99B52] transition-colors whitespace-nowrap"
            >
              {t.common.openMainTerminal}
            </a>
          </div>
        </header>

        <main className="flex-1">
          {isAuthenticated && reportProject ? (
            <ReportView
              project={reportProject}
              isStandaloneWindow={true}
              language={language}
              displayCurrency={displayCurrency}
              fxRates={fxState.rates}
              onUpdateOverrides={(overrides) =>
                handleUpdateOverrides(reportProject, overrides)
              }
              onUpdateProjectMeta={(patch) =>
                handleUpdateProjectMeta(reportProject, patch)
              }
              onRunAnalysis={() => void handleRunAnalysis(reportProject)}
              analyzing={analyzingProjectId === reportProject.id}
            />
          ) : (
            <div className="max-w-xl mx-auto py-16 px-6 text-center space-y-4">
              <h2 className="text-xl font-bold text-[#1E2022]">
                {isAuthenticated ? t.report.notFoundTitle : t.projects.lockedBadge}
              </h2>
              <p className="text-sm text-[#5C6066]">{t.report.notFoundDesc}</p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {!isAuthenticated && (
                  <button
                    type="button"
                    onClick={() => openUserLoginModal('report')}
                    className="inline-flex items-center px-5 py-2.5 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer"
                  >
                    {t.projects.unlockBtn}
                  </button>
                )}
                <a
                  href="/"
                  className="inline-flex items-center px-5 py-2.5 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors"
                >
                  {t.common.goToTerminal}
                </a>
              </div>
            </div>
          )}
        </main>

        <footer className="no-print border-t border-[#2A2D32] bg-[#16181A] px-4 sm:px-8 py-3 text-xs text-[#9A9EA6] flex items-center justify-end">
          <a
            href="https://t.me/AllexMaster"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[#C99B52] hover:text-[#E0B56E] hover:underline transition-colors"
          >
            <span>Intelligent Business Systems® 2026</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </footer>

        <EmailAuthModal
          isOpen={authModalOpen}
          initialEmail={authModalInitialEmail}
          initialMode={authModalMode}
          gasWebhookUrl={gasWebhookUrl}
          language={language}
          onClose={() => {
            setAuthModalOpen(false);
            setPendingActionAfterAuth(null);
          }}
          onAuthenticated={handleAuthenticated}
        />
      </div>
    );
  }

  // ============================================================================
  // ОСНОВНОЙ РАБОЧИЙ ТЕРМИНАЛ
  // ============================================================================
  const currentBreadcrumb =
    activeTab === 'welcome'
      ? t.header.breadcrumbWelcome
      : activeTab === 'projects'
      ? t.header.breadcrumbProjects
      : activeTab === 'admin'
      ? t.header.breadcrumbAdmin
      : activeTab === 'dialogue'
      ? `${t.header.breadcrumbDialoguePrefix} / ${
          activeProject?.projectName || t.header.breadcrumbDialogueFallback
        }`
      : `${t.header.breadcrumbReportPrefix} / ${
          activeProject?.projectName || t.header.breadcrumbReportFallback
        }`;

  return (
    <div className="min-h-screen bg-[#F5F3EE] text-[#1E2022] flex">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenAuthModal={() => openUserLoginModal()}
        onOpenCreatorAuthModal={() => openDeveloperLoginModal()}
        onSwitchEmail={handleSwitchEmail}
        onLogout={handleLogout}
        isAuthenticated={isAuthenticated}
        isAdmin={isAdmin}
        adminProjectsCount={adminProjects.length}
        activeUserEmail={isAuthenticated ? activeUserEmail : null}
        projects={userProjects}
        previewCount={previewProjects.length}
        activeProject={activeProject}
        onSelectProject={(id) => {
          if (!isAuthenticated) {
            openUserLoginModal('dialogue');
            return;
          }
          setActiveProjectId(id);
          const target = userProjects.find((p) => p.id === id);
          setActiveTab(target?.analysis ? 'report' : 'dialogue');
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        language={language}
      />

      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Верхняя рабочая панель */}
        <header className="no-print sticky top-0 z-30 bg-[#FAF8F5]/95 backdrop-blur-md border-b border-[#E5E0D5] px-4 sm:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={t.header.openNav}
              className="lg:hidden p-2 -ml-2 rounded-lg border border-[#C9C1B2] hover:border-[#8C6D3F] text-[#1E2022] hover:bg-[#EAE5DB] transition-colors"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-[#5C6066] truncate">
              {currentBreadcrumb}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <TopBarControls
              variant="light"
              language={language}
              onChangeLanguage={handleChangeLanguage}
              displayCurrency={displayCurrency}
              onChangeCurrency={handleChangeCurrency}
              fxState={fxState}
              fxLoading={fxLoading}
              onRefreshFx={() => void fetchLiveFxRates()}
              onApplyManualFx={handleApplyManualFx}
              onResetManualFx={handleResetManualFx}
              canManageGeminiKey={canManageGeminiKey}
              serverGeminiConfigured={serverGeminiConfigured}
              forceShowKeyButton={forceShowKeyInput}
              onKeySaved={() => {
                setForceShowKeyInput(false);
                setGlobalError(null);
              }}
            />

            {activeProject?.analysis && !activeProject.sharedFromDatabase && (
              <a
                href={`/?view=report&projectId=${encodeURIComponent(activeProject.id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors whitespace-nowrap shadow-xs"
              >
                <ExternalLink className="w-3.5 h-3.5 text-[#F5F3EE]" />
                <span>{t.common.getReport}</span>
              </a>
            )}
            <button
              type="button"
              onClick={handleRequestCreateProject}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
            >
              <Plus className="w-3.5 h-3.5 text-[#F5F3EE]" />
              <span>{t.common.createProject}</span>
            </button>
          </div>
        </header>

        {/* Системное уведомление об ошибке */}
        {globalError && (
          <div className="mx-4 sm:mx-8 mt-4 rounded-lg bg-rose-50 border border-rose-200 px-4 py-3 text-xs text-rose-800 flex items-center justify-between gap-3">
            <span>{globalError}</span>
            <button
              type="button"
              onClick={() => setGlobalError(null)}
              className="text-rose-700 hover:text-rose-950 font-semibold cursor-pointer shrink-0"
            >
              {t.common.hide}
            </button>
          </div>
        )}

        {/* Основная рабочая область */}
        <main className="flex-1">
          {activeTab === 'welcome' && (
            <WelcomeHero
              session={isAuthenticated ? session : null}
              projectsCount={userProjects.length}
              latestProject={activeProject}
              language={language}
              onOpenCreateModal={handleRequestCreateProject}
              onOpenAuthModal={() => openUserLoginModal()}
              onOpenLatestProject={() => {
                if (!isAuthenticated) {
                  openUserLoginModal('projects');
                  return;
                }
                if (activeProject) {
                  setActiveTab(activeProject.analysis ? 'report' : 'dialogue');
                } else {
                  setActiveTab('projects');
                }
              }}
            />
          )}

          {activeTab === 'projects' && (
            <ProjectsListView
              isAuthenticated={isAuthenticated}
              activeUserEmail={activeUserEmail}
              projects={userProjects}
              previewProjects={previewProjects}
              activeProjectId={activeProject?.id ?? null}
              analyzingProjectId={analyzingProjectId}
              language={language}
              displayCurrency={displayCurrency}
              fxRates={fxState.rates}
              onSelectProject={(id, targetTab) => {
                setActiveProjectId(id);
                setActiveTab(targetTab);
              }}
              onRunAnalysis={(proj) => void handleRunAnalysis(proj)}
              onDeleteProject={handleDeleteProject}
              onOpenCreateModal={handleRequestCreateProject}
              onOpenAuthModal={() => openUserLoginModal()}
            />
          )}

          {isAuthenticated && activeTab === 'dialogue' && activeProject && (
            <AnalystDialogue
              project={activeProject}
              sessionToken={session?.sessionToken}
              serverGeminiConfigured={serverGeminiConfigured}
              analyzing={analyzingProjectId === activeProject.id}
              language={language}
              displayCurrency={displayCurrency}
              fxRates={fxState.rates}
              onRunAnalysis={() => void handleRunAnalysis(activeProject)}
              onProjectUpdated={upsertLocalProject}
              onApplySuggestedOverrides={(overrides) =>
                handleUpdateOverrides(activeProject, {
                  ...activeProject.manualOverrides,
                  ...overrides,
                })
              }
              onOpenReportTab={() => setActiveTab('report')}
              onMissingApiKey={() => {
                setForceShowKeyInput(true);
                setServerGeminiConfigured(false);
              }}
              onFallbackToClientKey={() => setServerGeminiConfigured(false)}
            />
          )}

          {isAuthenticated && activeTab === 'report' && activeProject && (
            <ReportView
              project={activeProject}
              language={language}
              displayCurrency={displayCurrency}
              fxRates={fxState.rates}
              onUpdateOverrides={(overrides) =>
                handleUpdateOverrides(activeProject, overrides)
              }
              onUpdateProjectMeta={(patch) =>
                handleUpdateProjectMeta(activeProject, patch)
              }
              onRunAnalysis={() => void handleRunAnalysis(activeProject)}
              analyzing={analyzingProjectId === activeProject.id}
            />
          )}
          {isAuthenticated && activeTab === 'admin' && isAdmin && (
            <AdminPanelView
              language={language}
              displayCurrency={displayCurrency}
              fxRates={fxState.rates}
              adminEmail={ADMIN_EMAIL}
              projects={adminProjects}
              users={adminUsers}
              gasConfigured={adminGasConfigured}
              firestoreConfigured={firestoreConfigured}
              creatorDbUnlocked={creatorDbUnlocked}
              creatorSyncError={creatorSyncError}
              loading={adminLoading}
              syncingPending={adminSyncingPending}
              analyzingProjectId={analyzingProjectId}
              activeProjectId={activeProject?.id ?? null}
              onUnlockSharedFeed={handleUnlockSharedFeed}
              onRefresh={refreshAdminLocal}
              onSyncPending={() => void handleAdminSyncPending()}
              onSelectProject={(id, targetTab) => {
                setActiveProjectId(id);
                setActiveTab(targetTab);
              }}
              onRunAnalysis={(proj) => void handleRunAnalysis(proj)}
              onDeleteProject={handleDeleteProject}
              onDeleteUser={handleDeleteAdminUser}
            />
          )}
        </main>

        {/* Основной футер с тёмной графитовой заливкой и ссылкой на Telegram */}
        <footer className="no-print border-t border-[#2A2D32] bg-[#16181A] px-4 sm:px-8 py-3.5 text-xs text-[#9A9EA6] flex items-center justify-end">
          <a
            href="https://t.me/AllexMaster"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-[#C99B52] hover:text-[#E0B56E] hover:underline transition-colors"
          >
            <span>Intelligent Business Systems® 2026</span>
            <ExternalLink className="w-3 h-3" />
          </a>
        </footer>
      </div>

      {/* Модальные окна */}
      <CreateProjectModal
        isOpen={createModalOpen}
        defaultEmail={session?.email || ''}
        isDeveloperAuthenticated={isAdmin}
        gasWebhookUrl={gasWebhookUrl}
        language={language}
        onClose={() => setCreateModalOpen(false)}
        onCreated={handleProjectCreated}
      />

      <EmailAuthModal
        isOpen={authModalOpen}
        initialEmail={authModalInitialEmail}
        initialMode={authModalMode}
        gasWebhookUrl={gasWebhookUrl}
        language={language}
        onClose={() => {
          setAuthModalOpen(false);
          setPendingActionAfterAuth(null);
        }}
        onAuthenticated={handleAuthenticated}
      />
    </div>
  );
}
