import React, { useEffect, useState } from 'react';
import { KeyRound, Loader2, Mail, ShieldCheck, X } from 'lucide-react';
import type { AdminUserSummary, Language, ProjectRecord, UserSession } from '../types/ipds';
import { getTranslations } from '../i18n/translations';
import { getRuntimeServerInfo } from '../utils/clientGemini';
import { mergeProjectRecordsList } from '../utils/projectDedup';
import {
  fetchAllSharedAnalysesAsCreator,
  fetchAllUsersAsCreator,
  fetchMySharedAnalyses,
  getAdminEmail,
  isFirestoreConfigured,
  verifyCreatorCredentials,
} from '../utils/sharedDatabase';

interface EmailAuthModalProps {
  isOpen: boolean;
  initialEmail?: string;
  initialMode?: 'user' | 'creator';
  gasWebhookUrl?: string;
  language: Language;
  onClose: () => void;
  onAuthenticated: (
    session: UserSession,
    projects: ProjectRecord[],
    options?: {
      creatorKey?: string;
      creatorRemoteProjects?: ProjectRecord[];
      creatorRemoteUsers?: AdminUserSummary[];
    }
  ) => void;
}

export const EmailAuthModal: React.FC<EmailAuthModalProps> = ({
  isOpen,
  initialEmail = '',
  initialMode = 'user',
  language,
  onClose,
  onAuthenticated,
}) => {
  const t = getTranslations(language);
  const expectedAdminEmail = getAdminEmail();

  const [emailInput, setEmailInput] = useState(initialEmail);
  const [adminKeyInput, setAdminKeyInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    if (initialMode === 'creator') {
      setEmailInput(initialEmail || expectedAdminEmail);
    } else {
      setEmailInput(initialEmail || '');
    }
    setAdminKeyInput('');
    setError(null);
  }, [isOpen, initialEmail, initialMode, expectedAdminEmail]);

  if (!isOpen) return null;

  const normalizedTypedEmail = emailInput.trim().toLowerCase();
  const requiresDeveloperKey = normalizedTypedEmail === expectedAdminEmail;
  const showDeveloperBadge = initialMode === 'creator' || requiresDeveloperKey;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalizedEmail = emailInput.trim().toLowerCase();
    const trimmedKey = adminKeyInput.trim();

    if (!normalizedEmail) {
      setError(t.authModal.errEmpty);
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError(t.authModal.errEmail);
      return;
    }

    const isDevAttempt = normalizedEmail === expectedAdminEmail;

    if (isDevAttempt && !trimmedKey) {
      setError(t.authModal.creatorEnterKeyErr);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const hasBackend = getRuntimeServerInfo().hasBackend;

      if (isDevAttempt) {
        let serverSessionToken = '';
        let serverProjects: ProjectRecord[] = [];
        let accessKeyHint: string | undefined;

        if (hasBackend) {
          try {
            const res = await fetch('/api/auth/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                email: normalizedEmail,
                credential: trimmedKey,
                mode: 'key',
              }),
            });
            const data = await res.json();
            if (!res.ok) {
              setError(
                data?.error ||
                  (language === 'en'
                    ? 'Invalid developer E-mail or access key.'
                    : 'Неверный E-mail разработчика или ключ доступа.')
              );
              return;
            }
            serverSessionToken = String(data.sessionToken || '');
            serverProjects = Array.isArray(data.projects) ? data.projects : [];
            accessKeyHint = data.accessKeyHint;
          } catch {
            // При недоступном backend выполняется строгая локальная SHA-256 проверка ниже
          }
        }

        const credCheck = await verifyCreatorCredentials(normalizedEmail, trimmedKey);
        if (!credCheck.ok) {
          setError(
            credCheck.error ||
              (language === 'en'
                ? 'Invalid developer E-mail or access key.'
                : 'Неверный E-mail разработчика или ключ доступа.')
          );
          return;
        }

        if (hasBackend && !serverSessionToken) {
          setError(
            language === 'en'
              ? 'Unable to verify developer session on the server.'
              : 'Не удалось подтвердить сессию разработчика на сервере.'
          );
          return;
        }

        let remoteProjects: ProjectRecord[] = [];
        let remoteUsers: AdminUserSummary[] = [];

        if (isFirestoreConfigured()) {
          const [sharedRes, usersRes] = await Promise.all([
            fetchAllSharedAnalysesAsCreator(normalizedEmail, trimmedKey),
            fetchAllUsersAsCreator(normalizedEmail, trimmedKey),
          ]);
          if (sharedRes.ok) {
            remoteProjects = sharedRes.projects;
          }
          remoteUsers = usersRes.users;
        }

        onAuthenticated(
          {
            email: normalizedEmail,
            sessionToken: serverSessionToken || `dev_sess_${Date.now()}`,
            accessKeyHint,
            verifiedAt: new Date().toISOString(),
            isAdmin: true,
          },
          serverProjects,
          {
            creatorKey: trimmedKey,
            creatorRemoteProjects: remoteProjects,
            creatorRemoteUsers: remoteUsers,
          }
        );
        onClose();
        return;
      }

      // Обычный вход пользователя / тестировщика по любому валидному E-mail (строгая изоляция данных)
      let userSessionToken = '';
      let userProjects: ProjectRecord[] = [];
      let accessKeyHint: string | undefined;

      if (hasBackend) {
        try {
          const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: normalizedEmail }),
          });
          const data = await res.json();
          if (!res.ok) {
            setError(
              data?.error ||
                (language === 'en'
                  ? 'Failed to sign in with this E-mail.'
                  : 'Не удалось выполнить вход по указанному E-mail.')
            );
            return;
          }
          userSessionToken = String(data.sessionToken || '');
          userProjects = Array.isArray(data.projects) ? data.projects : [];
          accessKeyHint = data.accessKeyHint;
        } catch {
          // Если backend недоступен в статическом предпросмотре, продолжаем в клиентском режиме
        }
      }

      if (isFirestoreConfigured()) {
        const myRes = await fetchMySharedAnalyses(normalizedEmail);
        if (myRes.ok && myRes.projects.length > 0) {
          userProjects = mergeProjectRecordsList(userProjects, myRes.projects);
        }
      }

      onAuthenticated(
        {
          email: normalizedEmail,
          sessionToken: userSessionToken || `user_sess_${Date.now()}`,
          accessKeyHint,
          verifiedAt: new Date().toISOString(),
          isAdmin: false,
        },
        userProjects
      );
      onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div className="w-full max-w-md rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] text-[#1E2022] shadow-2xl overflow-hidden">
        <div className="px-6 py-4 bg-[#16181A] border-b border-[#2A2D32] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            {showDeveloperBadge ? (
              <ShieldCheck className="w-5 h-5 text-[#C99B52]" />
            ) : (
              <Mail className="w-5 h-5 text-[#C99B52]" />
            )}
            <div>
              <h2 className="text-base font-bold text-[#FAF8F5]">
                {showDeveloperBadge ? t.sidebar.creatorLogin : t.authModal.title}
              </h2>
              <p className="text-xs text-[#9A9EA6]">{t.authModal.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.authModal.closeAria}
            className="p-1.5 rounded-md border border-white/[0.22] hover:border-white/[0.36] text-[#9A9EA6] hover:text-white hover:bg-[#22252A] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-6 space-y-4">
          {error && (
            <div className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800">
              {error}
            </div>
          )}

          {requiresDeveloperKey && (
            <div className="rounded-lg bg-[#EFECE4] border border-[#D8C7A5] px-3.5 py-2.5 text-xs text-[#4B4333] leading-relaxed">
              {t.authModal.creatorDbHint}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#3A3D42] mb-1.5">
              {requiresDeveloperKey ? t.authModal.labelCreatorEmail : t.authModal.labelEmail}
            </label>
            <input
              type="email"
              required
              autoComplete="email"
              value={emailInput}
              onChange={(e) => {
                setEmailInput(e.target.value);
                if (error) setError(null);
              }}
              placeholder={
                initialMode === 'creator' ? expectedAdminEmail : t.createModal.placeholderEmail
              }
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-sm text-[#1E2022]"
            />
          </div>

          {requiresDeveloperKey && (
            <div>
              <label className="block text-xs font-semibold text-[#3A3D42] mb-1.5">
                {t.authModal.labelAdminKey}
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={adminKeyInput}
                onChange={(e) => {
                  setAdminKeyInput(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={t.authModal.placeholderAdminKey}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#FFFFFF] border border-[#E5E0D5] focus:border-[#B88B4A] focus:outline-none text-sm font-mono-tabular text-[#1E2022]"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] disabled:opacity-60 text-[#F5F3EE] font-semibold text-sm flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin text-[#F5F3EE]" />
            ) : requiresDeveloperKey ? (
              <KeyRound className="w-4 h-4 text-[#F5F3EE]" />
            ) : (
              <Mail className="w-4 h-4 text-[#F5F3EE]" />
            )}
            <span>
              {loading
                ? t.authModal.checking
                : requiresDeveloperKey
                ? t.authModal.creatorVerifyBtn
                : t.authModal.verifyBtn}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
};
