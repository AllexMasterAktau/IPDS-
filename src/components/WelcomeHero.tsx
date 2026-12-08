import React from 'react';
import {
  ArrowRight,
  Calculator,
  FileSpreadsheet,
  KeyRound,
  Plus,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import type { Language, ProjectRecord, UserSession } from '../types/ipds';
import { getTranslations } from '../i18n/translations';

interface WelcomeHeroProps {
  language: Language;
  session: UserSession | null;
  projectsCount: number;
  latestProject: ProjectRecord | null;
  onOpenCreateModal: () => void;
  onOpenAuthModal: () => void;
  onOpenLatestProject: () => void;
}

export const WelcomeHero: React.FC<WelcomeHeroProps> = ({
  language,
  session,
  projectsCount,
  latestProject,
  onOpenCreateModal,
  onOpenAuthModal,
  onOpenLatestProject,
}) => {
  const t = getTranslations(language);
  const icons = [
    <FileSpreadsheet key="0" className="w-5 h-5 text-[#B88B4A]" />,
    <Calculator key="1" className="w-5 h-5 text-[#B88B4A]" />,
    <SlidersHorizontal key="2" className="w-5 h-5 text-[#B88B4A]" />,
    <ShieldAlert key="3" className="w-5 h-5 text-[#B88B4A]" />,
  ];

  const capabilities = t.welcome.capabilities.map((cap, idx) => ({
    icon: icons[idx],
    title: cap.title,
    description: cap.description,
  }));

  return (
    <div className="w-full max-w-[1600px] mx-auto py-4 px-4 sm:px-6 lg:px-8 space-y-4">
      {/* Главный приветственный блок */}
      <section className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] shadow-[0_2px_12px_rgba(22,24,26,0.04)] p-5 sm:p-6">
        <div className="text-xs font-semibold text-[#9A6E2E] mb-1.5">
          {t.welcome.kicker}
        </div>

        <h2 className="text-xl sm:text-3xl font-bold text-[#1E2022] tracking-tight leading-[1.18] max-w-5xl flex flex-col gap-1 sm:gap-1.5 text-left">
          <span>{t.welcome.headlineLine1}</span>
          <span>{t.welcome.headlineLine2}</span>
        </h2>

        <div className="mt-2.5 w-full text-left text-xs sm:text-sm text-[#5C6066] leading-snug space-y-0.5">
          <p>{t.welcome.subtitleLine1}</p>
          <p>{t.welcome.subtitleLine2}</p>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenCreateModal}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
          >
            <Plus className="w-4 h-4 text-[#F5F3EE] shrink-0" />
            <span>{t.common.createProject}</span>
          </button>

          {!session ? (
            <button
              type="button"
              onClick={onOpenAuthModal}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
            >
              <KeyRound className="w-4 h-4 text-[#F5F3EE] shrink-0" />
              <span>{t.welcome.restoreAccess}</span>
            </button>
          ) : latestProject ? (
            <button
              type="button"
              onClick={onOpenLatestProject}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
            >
              <span>
                {t.welcome.openLatestProject} ({projectsCount})
              </span>
              <ArrowRight className="w-4 h-4 text-[#F5F3EE] shrink-0" />
            </button>
          ) : null}
        </div>
      </section>

      {/* Сетка возможностей системы */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {capabilities.map((item) => (
          <div
            key={item.title}
            className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] shadow-[0_2px_10px_rgba(22,24,26,0.03)] p-4 space-y-1.5"
          >
            <div className="flex items-center gap-2">
              {item.icon}
              <h3 className="text-sm font-semibold text-[#1E2022] leading-snug">{item.title}</h3>
            </div>
            <p className="text-xs sm:text-[13px] text-[#5C6066] leading-snug">{item.description}</p>
          </div>
        ))}
      </section>

      {/* Быстрый старт: как запустить анализ (тестовый режим) */}
      <section
        aria-label={t.welcome.quickStart.ariaLabel}
        className="rounded-xl border border-[#E5E0D5] bg-[#FAF8F3] p-5 sm:p-6 shadow-[0_2px_10px_rgba(22,24,26,0.03)]"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-base sm:text-lg font-semibold text-[#1E2022] leading-snug">
            {t.welcome.quickStart.title}
          </h2>
          <span className="inline-flex items-center rounded-lg border border-[#E5E0D5] bg-[#EFECE4] px-3 py-1 text-xs font-medium text-[#5C4620]">
            {t.welcome.quickStart.badge}
          </span>
        </div>

        <ol className="space-y-2.5 text-sm text-[#5C6066] list-decimal pl-5 leading-snug">
          <li>
            <span className="font-semibold text-[#1E2022]">
              {t.welcome.quickStart.step1Title}
            </span>{' '}
            {t.welcome.quickStart.step1BeforeBtn}
            <span className="font-medium text-[#1E2022]">
              {t.welcome.quickStart.step1Btn}
            </span>
            {t.welcome.quickStart.step1AfterBtn}
          </li>
          <li>
            <span className="font-semibold text-[#1E2022]">
              {t.welcome.quickStart.step2Title}
            </span>{' '}
            {t.welcome.quickStart.step2BeforeFiles}
            <span className="font-semibold text-[#1E2022]">
              {t.welcome.quickStart.step2FilesCount}
            </span>
            {t.welcome.quickStart.step2Between}
            <span className="font-semibold text-[#1E2022]">
              {t.welcome.quickStart.step2FileSize}
            </span>
            {t.welcome.quickStart.step2AfterSize}
          </li>
          <li>
            <span className="font-semibold text-[#1E2022]">
              {t.welcome.quickStart.step3Title}
            </span>{' '}
            {t.welcome.quickStart.step3BeforeCreate}
            <span className="font-medium text-[#1E2022]">
              {t.welcome.quickStart.step3CreateBtn}
            </span>
            {t.welcome.quickStart.step3BetweenCreateAndDialogue}
            <span className="font-medium text-[#1E2022]">
              {t.welcome.quickStart.step3DialogueBtn}
            </span>
            {t.welcome.quickStart.step3BetweenDialogueAndPdf}
            <span className="font-medium text-[#1E2022]">
              {t.welcome.quickStart.step3Pdf}
            </span>
            {t.welcome.quickStart.step3AfterPdf}
          </li>
        </ol>

        <div className="mt-4 rounded-lg border border-[#E5E0D5] bg-[#FFFFFF] px-4 py-3 text-xs sm:text-sm text-[#5C6066] leading-snug">
          <span className="font-semibold text-[#1E2022]">
            {t.welcome.quickStart.privacyTitle}
          </span>{' '}
          {t.welcome.quickStart.privacyBody}
        </div>
      </section>

      {/* Быстрый сценарий работы */}
      <section className="rounded-xl bg-[#FAF8F3] border border-[#E5E0D5] shadow-[0_2px_10px_rgba(22,24,26,0.03)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#1E2022] leading-snug">
            {t.welcome.bottomTitle}
          </h3>
          <p className="text-xs text-[#5C6066] leading-snug mt-0.5">
            {t.welcome.bottomDesc}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenCreateModal}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-[#1A1C1F] hover:bg-[#26292E] active:bg-[#141618] border border-white/[0.22] hover:border-white/[0.36] text-[#F5F3EE] font-semibold text-xs sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1A1C1F]/40 transition-colors cursor-pointer whitespace-nowrap shrink-0 shadow-xs"
        >
          <Plus className="w-4 h-4 text-[#F5F3EE] shrink-0" />
          <span>{t.common.createProject}</span>
        </button>
      </section>
    </div>
  );
};
