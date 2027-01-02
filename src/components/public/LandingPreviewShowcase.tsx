'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import type { PreviewTabId } from '@/components/public/InteractivePreviewSandbox';
import { LandingAuthCtas } from '@/components/public/LandingAuthCtas';

function SandboxSkeleton() {
  return (
    <div className="w-full rounded-2xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-lowest)] p-6 space-y-4 animate-pulse">
      <div className="h-8 w-48 rounded-lg bg-[var(--surface-container-high)]" />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="h-36 rounded-2xl bg-[var(--surface-container-high)]" />
        <div className="h-36 rounded-2xl bg-[var(--surface-container-high)]" />
        <div className="h-36 rounded-2xl bg-[var(--surface-container-high)]" />
      </div>
      <div className="h-56 rounded-2xl bg-[var(--surface-container-high)]" />
    </div>
  );
}

const InteractivePreviewSandbox = dynamic(
  () =>
    import('@/components/public/InteractivePreviewSandbox').then(
      (mod) => mod.InteractivePreviewSandbox
    ),
  {
    ssr: false,
    loading: () => <SandboxSkeleton />,
  }
);

interface LandingPreviewShowcaseProps {
  samplePublicShareUrl: string;
}

const VALID_TABS: PreviewTabId[] = [
  'dashboard',
  'split',
  'groups',
  'directory',
  'detail',
  'reminders',
  'share',
  'analytics',
];

function parseShowcaseTabFromHash(hash: string): PreviewTabId | null {
  if (!hash) return null;
  const clean = hash.replace(/^#/, '').toLowerCase();
  if (clean.startsWith('screenshots-')) {
    const candidate = clean.slice('screenshots-'.length).split('?')[0] as PreviewTabId;
    if (VALID_TABS.includes(candidate)) return candidate;
  }
  if (clean.startsWith('screenshots?')) {
    try {
      const sp = new URLSearchParams(clean.slice('screenshots?'.length));
      const tab = sp.get('tab') as PreviewTabId | null;
      if (tab && VALID_TABS.includes(tab)) return tab;
    } catch {}
  }
  return null;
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

function subscribeToHash(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('hashchange', callback);
  return () => window.removeEventListener('hashchange', callback);
}

function getHashTabSnapshot(): PreviewTabId | null {
  if (typeof window === 'undefined') return null;
  return parseShowcaseTabFromHash(window.location.hash);
}

export function LandingPreviewShowcase({ samplePublicShareUrl }: LandingPreviewShowcaseProps) {
  const [selectedTab, setSelectedTab] = useState<PreviewTabId | null>(null);
  const [shouldMountSandbox, setShouldMountSandbox] = useState(false);
  const sandboxSlotRef = useRef<HTMLDivElement | null>(null);
  const hashTab = useSyncExternalStore(subscribeToHash, getHashTabSnapshot, () => null);
  const isThemeDark = useSyncExternalStore(
    subscribeToTheme,
    getThemeSnapshot,
    getThemeServerSnapshot
  );

  const activeScreenshotTab: PreviewTabId = selectedTab ?? hashTab ?? 'dashboard';

  useEffect(() => {
    if (shouldMountSandbox) return;
    if (typeof window === 'undefined') return;
    if (window.location.hash.toLowerCase().startsWith('#screenshots')) {
      const id = requestAnimationFrame(() => setShouldMountSandbox(true));
      return () => cancelAnimationFrame(id);
    }
    const slot = sandboxSlotRef.current;
    if (!slot || typeof IntersectionObserver === 'undefined') {
      const id = requestAnimationFrame(() => setShouldMountSandbox(true));
      return () => cancelAnimationFrame(id);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldMountSandbox(true);
          observer.disconnect();
        }
      },
      { rootMargin: '400px' }
    );
    observer.observe(slot);
    return () => observer.disconnect();
  }, [shouldMountSandbox]);

  useEffect(() => {
    const scrollToShowcaseIfMatched = (tab: PreviewTabId | null) => {
      if (!tab) return;
      const el = document.getElementById('screenshots');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    const handleHashChange = () => {
      const tab = parseShowcaseTabFromHash(window.location.hash);
      if (tab) {
        setShouldMountSandbox(true);
        setSelectedTab(tab);
        scrollToShowcaseIfMatched(tab);
      } else if (window.location.hash.toLowerCase().startsWith('#screenshots')) {
        setShouldMountSandbox(true);
      }
    };

    const handleCustomTabEvent = (e: Event) => {
      const custom = e as CustomEvent<unknown>;
      const rawTab =
        typeof custom.detail === 'string'
          ? custom.detail
          : typeof custom.detail === 'object' && custom.detail !== null && 'tab' in custom.detail
          ? String((custom.detail as { tab?: unknown }).tab || '')
          : '';
      const tab = rawTab.toLowerCase() as PreviewTabId;
      if (VALID_TABS.includes(tab)) {
        setShouldMountSandbox(true);
        setSelectedTab(tab);
      }
    };

    const handleAnchorClick = (e: MouseEvent) => {
      const target = e.target instanceof Element ? e.target.closest('a[href^="#screenshots"]') : null;
      if (!target) return;
      setShouldMountSandbox(true);
      const href = target.getAttribute('href') || '';
      const tab = parseShowcaseTabFromHash(href);
      if (tab) {
        e.preventDefault();
        setSelectedTab(tab);
        if (window.location.hash !== href) {
          window.history.replaceState(null, '', href);
        }
        scrollToShowcaseIfMatched(tab);
      }
    };

    window.addEventListener('hashchange', handleHashChange);
    window.addEventListener('debtsync:showcase_tab', handleCustomTabEvent);
    document.addEventListener('click', handleAnchorClick);
    return () => {
      window.removeEventListener('hashchange', handleHashChange);
      window.removeEventListener('debtsync:showcase_tab', handleCustomTabEvent);
      document.removeEventListener('click', handleAnchorClick);
    };
  }, []);

  const screenshots: Record<
    PreviewTabId,
    { desktop: string; title: string; desc: string; tag: string }
  > = {
    dashboard: {
      desktop: isThemeDark ? '/screenshots/dashboard-desktop.webp' : '/screenshots/dashboard-light.webp',
      title: 'Live Balances & Interest',
      desc: 'See what friends owe you, what you owe, and live daily interest accruals in one clean view.',
      tag: 'Desktop & Mobile App',
    },
    split: {
      desktop: '/screenshots/split-bill-mobile.webp',
      title: 'Group Expense Splitting',
      desc: 'Divide dinners, trips, and rent equally or with custom shares—each person confirms their part.',
      tag: 'Dinners & Trips',
    },
    groups: {
      desktop: '/screenshots/groups-desktop.webp',
      title: 'Consensus Groups & Projects',
      desc: 'Track shared trips or team expenses with receipt photos, >50% member approval, and automatic minimum-transfer settlements.',
      tag: 'Majority Verified',
    },
    directory: {
      desktop: isThemeDark ? '/screenshots/directory-desktop.webp' : '/screenshots/directory-desktop-light.webp',
      title: 'People & Net Balances',
      desc: 'Automatically offset mutual IOUs with each friend into a single net balance you can settle in 1 tap.',
      tag: 'Net Offsetting',
    },
    detail: {
      desktop: '/screenshots/debt-detail-upscroll-desktop.webp',
      title: 'Repayment Receipts & Notes',
      desc: 'Every repayment is confirmed by both sides, with payment references and personal notes side by side.',
      tag: 'Mutual Proof',
    },
    reminders: {
      desktop: '/screenshots/reminders-mobile.webp',
      title: 'Friendly Payment Reminders',
      desc: 'Send gentle email or push nudges with strict weekly limits so nobody ever gets spammed.',
      tag: 'Zero Spam',
    },
    share: {
      desktop: '/screenshots/share-public-mobile.webp',
      title: 'Public & Private Share Links',
      desc: 'Send a read-only receipt with masked emails to anyone, or keep a link private to members only.',
      tag: 'Privacy First',
    },
    analytics: {
      desktop: '/screenshots/analytics-desktop-scrollup.webp',
      title: 'Repayment Trends & Insights',
      desc: 'Track how quickly balances get settled, total recovered, and interest earned across any timeframe.',
      tag: 'Clear Insights',
    },
  };

  const currentShot = screenshots[activeScreenshotTab];

  const handleSelectTab = (tab: PreviewTabId) => {
    setShouldMountSandbox(true);
    setSelectedTab(tab);
  };

  return (
    <>
      <div className="flex overflow-x-auto no-scrollbar sm:flex-wrap sm:justify-center gap-2 mb-6 sm:mb-8 pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 text-xs">
        {[
          { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
          { id: 'split', label: 'Split Bills', icon: 'call_split' },
          { id: 'groups', label: 'Groups', icon: 'groups' },
          { id: 'directory', label: 'People', icon: 'group' },
          { id: 'detail', label: 'Receipts', icon: 'receipt_long' },
          { id: 'reminders', label: 'Reminders', icon: 'alarm' },
          { id: 'share', label: 'Share Links', icon: 'public' },
          { id: 'analytics', label: 'Analytics', icon: 'analytics' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => handleSelectTab(tab.id as PreviewTabId)}
            className={`shrink-0 whitespace-nowrap px-4 py-2 rounded-xl border flex items-center gap-2 cursor-pointer transition-all min-h-[44px] ${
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

      <div className="bg-[var(--surface-container-low)] rounded-2xl sm:rounded-3xl border border-[var(--outline-variant)]/30 p-3.5 sm:p-8 shadow-lg space-y-5 sm:space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 sm:gap-5 pb-4 sm:pb-5 border-b border-[var(--outline-variant)]/20">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
              <span className="material-symbols-outlined text-[14px]">verified</span>
              <span>{currentShot.tag}</span>
            </div>
            <h3 className="font-heading text-xl sm:text-3xl font-extrabold text-[var(--on-surface)] leading-snug">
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

        <div ref={sandboxSlotRef}>
          {shouldMountSandbox ? (
            <InteractivePreviewSandbox
              activeTab={activeScreenshotTab}
              fallbackScreenshotUrl={currentShot.desktop}
              onTabChange={handleSelectTab}
            />
          ) : (
            <SandboxSkeleton />
          )}
        </div>
      </div>
    </>
  );
}
