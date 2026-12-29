'use client';

import React, { useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import type { PreviewTabId } from '@/components/public/InteractivePreviewSandbox';
import { LandingAuthCtas } from '@/components/public/LandingAuthCtas';

const InteractivePreviewSandbox = dynamic(
  () =>
    import('@/components/public/InteractivePreviewSandbox').then(
      (mod) => mod.InteractivePreviewSandbox
    ),
  {
    ssr: false,
    loading: () => (
      <div className="w-full rounded-2xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-lowest)] p-6 space-y-4 animate-pulse">
        <div className="h-8 w-48 rounded-lg bg-[var(--surface-container-high)]" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="h-36 rounded-2xl bg-[var(--surface-container-high)]" />
          <div className="h-36 rounded-2xl bg-[var(--surface-container-high)]" />
          <div className="h-36 rounded-2xl bg-[var(--surface-container-high)]" />
        </div>
        <div className="h-56 rounded-2xl bg-[var(--surface-container-high)]" />
      </div>
    ),
  }
);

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
  if (typeof document === 'undefined') return false;
  return document.documentElement.classList.contains('dark');
}

function getThemeServerSnapshot() {
  return false;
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
      title: 'Live Balances & Interest',
      desc: 'See what friends owe you, what you owe, and live daily interest accruals in one clean view.',
      tag: 'Desktop & Mobile App',
    },
    split: {
      desktop: '/screenshots/split-bill-mobile.png',
      title: 'Group Expense Splitting',
      desc: 'Divide dinners, trips, and rent equally or with custom shares—each person confirms their part.',
      tag: 'Dinners & Trips',
    },
    directory: {
      desktop: isThemeDark ? '/screenshots/directory-desktop.png' : '/screenshots/directory-desktop-light.png',
      title: 'People & Net Balances',
      desc: 'Automatically offset mutual IOUs with each friend into a single net balance you can settle in 1 tap.',
      tag: 'Net Offsetting',
    },
    detail: {
      desktop: '/screenshots/debt-detail-upscroll-desktop.png',
      title: 'Repayment Receipts & Notes',
      desc: 'Every repayment is confirmed by both sides, with payment references and personal notes side by side.',
      tag: 'Mutual Proof',
    },
    reminders: {
      desktop: '/screenshots/reminders-mobile.png',
      title: 'Friendly Payment Reminders',
      desc: 'Send gentle email or push nudges with strict weekly limits so nobody ever gets spammed.',
      tag: 'Zero Spam',
    },
    share: {
      desktop: '/screenshots/share-public-mobile.png',
      title: 'Public & Private Share Links',
      desc: 'Send a read-only receipt with masked emails to anyone, or keep a link private to members only.',
      tag: 'Privacy First',
    },
    analytics: {
      desktop: '/screenshots/analytics-desktop-scrollup.png',
      title: 'Repayment Trends & Insights',
      desc: 'Track how quickly balances get settled, total recovered, and interest earned across any timeframe.',
      tag: 'Clear Insights',
    },
  };

  const currentShot = screenshots[activeScreenshotTab];

  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-2 mb-8 text-xs">
        {[
          { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
          { id: 'split', label: 'Split Bills', icon: 'call_split' },
          { id: 'directory', label: 'People', icon: 'group' },
          { id: 'detail', label: 'Receipts', icon: 'receipt_long' },
          { id: 'reminders', label: 'Reminders', icon: 'alarm' },
          { id: 'share', label: 'Share Links', icon: 'public' },
          { id: 'analytics', label: 'Analytics', icon: 'analytics' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveScreenshotTab(tab.id as PreviewTabId)}
            className={`px-4 py-2 rounded-xl border flex items-center gap-2 cursor-pointer transition-all min-h-[44px] ${
              activeScreenshotTab === tab.id
                ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] font-bold shadow-xs'
                : 'border-[var(--outline-variant)]/35 bg-[var(--surface-container-lowest)] text-[var(--on-surface-variant)] hover:bg-[var(--surface-container)] hover:text-[var(--on-surface)] font-semibold'
            }`}
          >
            <span className="material-symbols-outlined text-[17px]">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      <div className="bg-[var(--surface-container-low)] rounded-3xl border border-[var(--outline-variant)]/30 p-5 sm:p-8 shadow-lg space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 pb-5 border-b border-[var(--outline-variant)]/20">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
              <span className="material-symbols-outlined text-[14px]">verified</span>
              <span>{currentShot.tag}</span>
            </div>
            <h3 className="font-heading text-2xl sm:text-3xl font-extrabold text-[var(--on-surface)] leading-snug">
              {currentShot.title}
            </h3>
            <p className="text-sm sm:text-base text-[var(--on-surface-variant)] leading-relaxed">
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
