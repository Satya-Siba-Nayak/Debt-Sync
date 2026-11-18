'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { InteractivePreviewSandbox, PreviewTabId } from '@/components/public/InteractivePreviewSandbox';
import { LandingAuthCtas } from '@/components/public/LandingAuthCtas';

interface LandingPreviewShowcaseProps {
  samplePublicShareUrl: string;
}

function subscribeToTheme(callback: () => void) {
  if (typeof document === 'undefined') return () => {};
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  return () => observer.disconnect();
}

function getThemeSnapshot() {
  if (typeof document === 'undefined') return true;
  return document.documentElement.classList.contains('dark');
}

function getThemeServerSnapshot() {
  return true;
}

export function LandingPreviewShowcase({ samplePublicShareUrl }: LandingPreviewShowcaseProps) {
  const [activeScreenshotTab, setActiveScreenshotTab] = useState<PreviewTabId>('dashboard');
  const isThemeDark = useSyncExternalStore(
    subscribeToTheme,
    getThemeSnapshot,
    getThemeServerSnapshot
  );

  const screenshots: Record<
    PreviewTabId,
    { desktop: string; title: string; desc: string; tag: string }
  > = {
    dashboard: {
      desktop: isThemeDark ? '/screenshots/dashboard-desktop.png' : '/screenshots/dashboard-light.png',
      title: 'Real-Time Portfolio & Balances',
      desc: 'Live financial position overview, daily interest accrual tickers, active agreement cards, and quick repayment access.',
      tag: 'Desktop & Phone PWA',
    },
    directory: {
      desktop: isThemeDark ? '/screenshots/directory-desktop.png' : '/screenshots/directory-desktop-light.png',
      title: 'People Directory & Bilateral Ledgers',
      desc: 'Consolidate multiple loans with the same person into a single bilateral net balance, review mutual history, and settle balances in 1 tap.',
      tag: 'Bilateral Ledgers',
    },
    detail: {
      desktop: '/screenshots/debt-detail-upscroll-desktop.png',
      title: 'Agreement Audit Trail & Receipts',
      desc: 'Immutable timeline of every repayment, verified receipts, interest breakdown, and two-sided personal notes.',
      tag: 'Mutual Verification',
    },
    reminders: {
      desktop: '/screenshots/reminders-mobile.png',
      title: 'Automated & Rate-Limited Reminders',
      desc: 'Lenders can dispatch polite payment reminders via Email (max 2/wk) and Web Push (max 3/wk) + automated 1-day due date alerts.',
      tag: 'Quota-Protected',
    },
    share: {
      desktop: '/screenshots/share-public-mobile.png',
      title: 'Dual Share Links (Public & Private)',
      desc: 'Share public links with masked emails and hidden notes for anyone to view without login, or private links restricted to participants.',
      tag: 'Privacy Shielded',
    },
    split: {
      desktop: '/screenshots/split-bill-mobile.png',
      title: 'Group Expense Splitting',
      desc: 'Divide group meals, rent, and trips with clear individual participant shares, payer tags, and mutual settlement.',
      tag: 'Group Dinners & Trips',
    },
    analytics: {
      desktop: '/screenshots/analytics-desktop-scrollup.png',
      title: 'Cashflow Insights & Projections',
      desc: 'Deep analytics tracking outstanding loans, cumulative repayments, net portfolio trajectory, and historical settlement metrics.',
      tag: 'Visual Analytics',
    },
  };

  const currentShot = screenshots[activeScreenshotTab];

  return (
    <>
      {/* Tab Selectors */}
      <div className="flex flex-wrap items-center justify-center gap-2 mb-10 font-mono text-xs">
        {[
          { id: 'dashboard', label: 'Portfolio Dashboard', icon: 'dashboard' },
          { id: 'directory', label: 'People & Ledgers', icon: 'contacts' },
          { id: 'detail', label: 'Audit Trail & Receipts', icon: 'receipt_long' },
          { id: 'reminders', label: 'Payment Reminders', icon: 'alarm' },
          { id: 'share', label: 'Public Share Links', icon: 'public' },
          { id: 'split', label: 'Split Bills', icon: 'call_split' },
          { id: 'analytics', label: 'Cashflow Analytics', icon: 'analytics' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveScreenshotTab(tab.id as PreviewTabId)}
            className={`px-4 py-2.5 rounded-xl border flex items-center gap-2 cursor-pointer transition-all min-h-[44px] ${
              activeScreenshotTab === tab.id
                ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] font-bold shadow-xs'
                : 'border-[var(--outline-variant)]/30 bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:bg-[var(--surface-container-high)] hover:text-[var(--on-surface)] font-semibold'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* Showcase Stage (Full-width responsive sandbox so controls stay 1:1 and readable) */}
      <div className="bg-[var(--surface-container-low)] rounded-3xl border border-[var(--outline-variant)]/30 p-5 sm:p-8 shadow-lg space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 pb-5 border-b border-[var(--outline-variant)]/20">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-mono font-bold bg-[var(--primary)]/15 text-[var(--primary)] border border-[var(--primary)]/30">
              <span className="material-symbols-outlined text-[13px]">verified</span>
              <span>{currentShot.tag}</span>
            </div>
            <h3 className="font-heading text-2xl sm:text-3xl font-extrabold text-[var(--on-surface)] leading-snug">
              {currentShot.title}
            </h3>
            <p className="font-mono text-xs sm:text-sm text-[var(--on-surface-variant)] leading-relaxed">
              {currentShot.desc}
            </p>
          </div>

          <div className="shrink-0">
            <LandingAuthCtas variant="showcase" samplePublicShareUrl={samplePublicShareUrl} />
          </div>
        </div>

        <InteractivePreviewSandbox
          activeTab={activeScreenshotTab}
          fallbackScreenshotUrl={currentShot.desktop}
        />
      </div>
    </>
  );
}
