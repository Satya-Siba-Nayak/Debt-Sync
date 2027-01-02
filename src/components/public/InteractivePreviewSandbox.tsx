'use client';

import React, { useState, useEffect, useId, useRef } from 'react';
import { Avatar } from '@/components/ui/Avatar';
import { BrandIcon } from '@/components/ui/BrandLogo';
import { Chip } from '@/components/ui/Chip';
import { Modal } from '@/components/ui/Modal';

export type PreviewTabId =
  | 'dashboard'
  | 'directory'
  | 'detail'
  | 'reminders'
  | 'share'
  | 'split'
  | 'groups'
  | 'analytics';

interface InteractivePreviewSandboxProps {
  activeTab: PreviewTabId;
  fallbackScreenshotUrl?: string;
  onTabChange?: (tab: PreviewTabId) => void;
}

const TAB_CHROME: Record<
  PreviewTabId,
  { title: string; subtitle: string; icon: string; url: string }
> = {
  dashboard: {
    title: 'Home',
    subtitle: 'Your balances, pending approvals & activity',
    icon: 'space_dashboard',
    url: 'debt-sync.satya-nayak.dev/dash',
  },
  split: {
    title: 'Split Bills',
    subtitle: 'Equal or custom group expense splits',
    icon: 'call_split',
    url: 'debt-sync.satya-nayak.dev/dash?action=split',
  },
  groups: {
    title: 'Groups & Projects',
    subtitle: 'Majority-consensus expenses, receipts & equalizer',
    icon: 'groups',
    url: 'debt-sync.satya-nayak.dev/groups',
  },
  directory: {
    title: 'People',
    subtitle: 'Private contacts & automatic net balances',
    icon: 'group',
    url: 'debt-sync.satya-nayak.dev/directory',
  },
  detail: {
    title: 'Receipts',
    subtitle: 'Repayment timeline & mutual verification',
    icon: 'receipt_long',
    url: 'debt-sync.satya-nayak.dev/transactions',
  },
  reminders: {
    title: 'Reminders',
    subtitle: 'Gentle email & push nudges with weekly caps',
    icon: 'alarm',
    url: 'debt-sync.satya-nayak.dev/reminders',
  },
  share: {
    title: 'Share Links',
    subtitle: 'Public masked receipts & private links',
    icon: 'public',
    url: 'debt-sync.satya-nayak.dev/share',
  },
  analytics: {
    title: 'Analytics',
    subtitle: 'Repayment velocity & trust score overview',
    icon: 'monitoring',
    url: 'debt-sync.satya-nayak.dev/analytics',
  },
};

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.top = '-999999px';
    textArea.style.left = '-999999px';
    textArea.setAttribute('readonly', '');
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textArea);
    return ok;
  } catch {
    return false;
  }
}

async function copyText(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    if (navigator?.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  return fallbackCopyText(text);
}

const CHART_SERIES = {
  growth: {
    '30D': {
      yLabels: ['₹1,400', '₹1,000', '₹600', '₹200', '₹0'],
      xLabels: ['Oct 1', 'Oct 8', 'Oct 15', 'Oct 22', 'Oct 29', 'Nov 5', 'Nov 12'],
      lentPath: 'M 0 160 L 80 138 Q 160 112 240 86 T 360 50',
      lentArea: 'M 0 160 L 80 138 Q 160 112 240 86 T 360 50 L 360 160 Z',
      lentProjStartY: 50,
      lentProjEndY: 36,
      owedPath: 'M 0 160 L 120 148 Q 220 132 300 120 T 360 112',
      owedProjStartY: 112,
      owedProjEndY: 104,
      todayLabel: 'Oct 29',
    },
    '90D': {
      yLabels: ['₹1,800', '₹1,350', '₹900', '₹450', '₹0'],
      xLabels: ['Aug 1', 'Aug 21', 'Sep 10', 'Sep 30', 'Oct 20', 'Nov 9', 'Nov 29'],
      lentPath: 'M 0 160 L 70 155 Q 150 128 230 92 T 360 40',
      lentArea: 'M 0 160 L 70 155 Q 150 128 230 92 T 360 40 L 360 160 Z',
      lentProjStartY: 40,
      lentProjEndY: 26,
      owedPath: 'M 0 160 L 110 152 Q 210 140 280 118 T 360 106',
      owedProjStartY: 106,
      owedProjEndY: 96,
      todayLabel: 'Oct 20',
    },
    '1Y': {
      yLabels: ['₹2,400', '₹1,800', '₹1,200', '₹600', '₹0'],
      xLabels: ['Nov', 'Jan', 'Mar', 'May', 'Jul', 'Sep', 'Nov'],
      lentPath: 'M 0 160 L 60 142 Q 140 122 220 72 T 360 28',
      lentArea: 'M 0 160 L 60 142 Q 140 122 220 72 T 360 28 L 360 160 Z',
      lentProjStartY: 28,
      lentProjEndY: 16,
      owedPath: 'M 0 160 L 100 145 Q 200 126 290 108 T 360 94',
      owedProjStartY: 94,
      owedProjEndY: 84,
      todayLabel: 'Jul',
    },
  },
  cashflow: {
    '30D': {
      yLabels: ['₹800', '₹600', '₹400', '₹200', '₹0'],
      xLabels: ['Oct 1', 'Oct 8', 'Oct 15', 'Oct 22', 'Oct 29', 'Nov 5', 'Nov 12'],
      bars: [
        { inH: 48, outH: 28 },
        { inH: 72, outH: 36 },
        { inH: 38, outH: 52 },
        { inH: 94, outH: 24 },
        { inH: 64, outH: 44 },
        { inH: 108, outH: 32 },
        { inH: 82, outH: 26 },
      ],
    },
    '90D': {
      yLabels: ['₹1,600', '₹1,200', '₹800', '₹400', '₹0'],
      xLabels: ['Aug 1', 'Aug 21', 'Sep 10', 'Sep 30', 'Oct 20', 'Nov 9', 'Nov 29'],
      bars: [
        { inH: 62, outH: 45 },
        { inH: 90, outH: 55 },
        { inH: 78, outH: 60 },
        { inH: 112, outH: 38 },
        { inH: 96, outH: 48 },
        { inH: 120, outH: 42 },
        { inH: 88, outH: 34 },
      ],
    },
    '1Y': {
      yLabels: ['₹4,000', '₹3,000', '₹2,000', '₹1,000', '₹0'],
      xLabels: ['Nov', 'Jan', 'Mar', 'May', 'Jul', 'Sep', 'Nov'],
      bars: [
        { inH: 55, outH: 42 },
        { inH: 84, outH: 50 },
        { inH: 102, outH: 58 },
        { inH: 74, outH: 64 },
        { inH: 118, outH: 46 },
        { inH: 96, outH: 38 },
        { inH: 126, outH: 30 },
      ],
    },
  },
} as const;

const ANALYTICS_DATA = {
  '1M': { recovered: '₹8,500', rate: '74% recovery rate', outstanding: '₹14,350', active: '2 active loans', settleDays: '14.2 days', score: '92% on-time' },
  '3M': { recovered: '₹24,000', rate: '81% recovery rate', outstanding: '₹11,900', active: '3 active loans', settleDays: '12.6 days', score: '94% on-time' },
  '6M': { recovered: '₹48,200', rate: '86% recovery rate', outstanding: '₹9,400', active: '2 active loans', settleDays: '10.8 days', score: '96% on-time' },
  '1Y': { recovered: '₹96,750', rate: '91% recovery rate', outstanding: '₹6,250', active: '1 active loan', settleDays: '9.4 days', score: '98% on-time' },
} as const;

const INITIAL_PEOPLE: Array<{
  id: string;
  name: string;
  email: string;
  lent: number;
  borrowed: number;
  net: number;
  trustScore: number;
  status: 'active' | 'settled';
}> = [
  {
    id: 'p1',
    name: 'Rohan Verma',
    email: 'rohan.verma@example.com',
    lent: 12000,
    borrowed: 2000,
    net: 10000,
    trustScore: 812,
    status: 'active',
  },
  {
    id: 'p2',
    name: 'Priya Sharma',
    email: 'priya.sharma@example.com',
    lent: 0,
    borrowed: 4500,
    net: -4500,
    trustScore: 785,
    status: 'active',
  },
  {
    id: 'p3',
    name: 'Kabir Joshi',
    email: 'kabir.joshi@example.com',
    lent: 5000,
    borrowed: 5000,
    net: 0,
    trustScore: 840,
    status: 'settled',
  },
];

const SAMPLE_DEBT_ID = '81d9115e-d237-49eb-8be5-16bb3a9ea408';

function DemoLiveTicker({ resetKey }: { resetKey: number }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const wholeRef = useRef<HTMLSpanElement | null>(null);
  const fracRef = useRef<HTMLSpanElement | null>(null);
  const valRef = useRef(26903);

  useEffect(() => {
    valRef.current = 26903;
    if (wholeRef.current) wholeRef.current.textContent = '2';
    if (fracRef.current) fracRef.current.textContent = '.6903';
  }, [resetKey]);

  useEffect(() => {
    const container = containerRef.current;
    let isVisible = false;
    let intervalId: ReturnType<typeof setInterval> | null = null;

    const updateDom = () => {
      const val = valRef.current;
      if (wholeRef.current) wholeRef.current.textContent = String(Math.floor(val / 10000));
      if (fracRef.current) fracRef.current.textContent = `.${String(val % 10000).padStart(4, '0')}`;
    };

    const start = () => {
      if (intervalId || !isVisible || document.hidden) return;
      intervalId = setInterval(() => {
        valRef.current += 7;
        updateDom();
      }, 180);
    };

    const stop = () => {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) stop();
      else start();
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined' && container) {
      observer = new IntersectionObserver(
        (entries) => {
          isVisible = Boolean(entries[0]?.isIntersecting);
          if (isVisible && !document.hidden) start();
          else stop();
        },
        { threshold: 0 }
      );
      observer.observe(container);
    } else {
      isVisible = true;
      start();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      stop();
      observer?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="font-numeric-ticker font-extrabold tracking-tight mt-2 flex items-baseline justify-center"
    >
      <span className="text-3xl text-teal-200 mr-1">₹</span>
      <span ref={wholeRef} className="text-6xl text-white">2</span>
      <span ref={fracRef} className="text-2xl text-teal-200 ml-0.5">.6903</span>
    </div>
  );
}

export function InteractivePreviewSandbox({
  activeTab,
  fallbackScreenshotUrl,
  onTabChange,
}: InteractivePreviewSandboxProps) {
  const svgUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const lentGradId = `preview-lent-${svgUid}`;

  const [viewMode, setViewMode] = useState<'interactive' | 'screenshot'>('interactive');
  const [isFullSizeOpen, setIsFullSizeOpen] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');

  const [tickerResetKey, setTickerResetKey] = useState(0);

  const [chartMode, setChartMode] = useState<'growth' | 'cashflow'>('growth');
  const [chartDays, setChartDays] = useState<'30D' | '90D' | '1Y'>('30D');
  const [activeLedgersCount, setActiveLedgersCount] = useState(31);
  const [dashToast, setDashToast] = useState<string | null>(null);

  const [directorySearch, setDirectorySearch] = useState('');
  const [directoryFilter, setDirectoryFilter] = useState<'all' | 'active' | 'settled'>('all');
  const [directoryPeople, setDirectoryPeople] = useState(INITIAL_PEOPLE);
  const [directoryToast, setDirectoryToast] = useState<string | null>(null);

  const [isReceiptVerified, setIsReceiptVerified] = useState(false);
  const [activeNoteTab, setActiveNoteTab] = useState<'my' | 'counterparty'>('my');

  const [reminderType, setReminderType] = useState<'email' | 'push'>('email');
  const [emailQuota, setEmailQuota] = useState(2);
  const [pushQuota, setPushQuota] = useState(3);
  const [reminderDispatched, setReminderDispatched] = useState<'email' | 'push' | null>(null);

  const [sharePrivacyMode, setSharePrivacyMode] = useState<'public' | 'private'>('public');

  const [splitTotal, setSplitTotal] = useState(3600);
  const [splitSuccess, setSplitSuccess] = useState(false);

  const [isGroupExpenseApproved, setIsGroupExpenseApproved] = useState(false);
  const [isGroupReceiptOpen, setIsGroupReceiptOpen] = useState(false);

  const [analyticsTf, setAnalyticsTf] = useState<'1M' | '3M' | '6M' | '1Y'>('3M');

  const resetDemoState = () => {
    setViewMode('interactive');
    setTickerResetKey((k) => k + 1);
    setChartMode('growth');
    setChartDays('30D');
    setActiveLedgersCount(31);
    setDashToast(null);
    setDirectorySearch('');
    setDirectoryFilter('all');
    setDirectoryPeople(INITIAL_PEOPLE);
    setDirectoryToast(null);
    setIsReceiptVerified(false);
    setActiveNoteTab('my');
    setReminderType('email');
    setEmailQuota(2);
    setPushQuota(3);
    setReminderDispatched(null);
    setSharePrivacyMode('public');
    setCopyState('idle');
    setSplitTotal(3600);
    setSplitSuccess(false);
    setIsGroupExpenseApproved(false);
    setIsGroupReceiptOpen(false);
    setAnalyticsTf('3M');
  };

  const navItems: Array<{ id: PreviewTabId | 'settings'; label: string; icon: string }> = [
    { id: 'dashboard', label: 'Home', icon: 'space_dashboard' },
    { id: 'split', label: 'Split Bills', icon: 'call_split' },
    { id: 'groups', label: 'Groups', icon: 'groups' },
    { id: 'directory', label: 'People', icon: 'group' },
    { id: 'detail', label: 'Receipts', icon: 'receipt_long' },
    { id: 'reminders', label: 'Reminders', icon: 'alarm' },
    { id: 'share', label: 'Share Links', icon: 'public' },
    { id: 'analytics', label: 'Analytics', icon: 'monitoring' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ];

  const currentChrome = TAB_CHROME[activeTab];
  const growthData = CHART_SERIES.growth[chartDays];
  const cashflowData = CHART_SERIES.cashflow[chartDays];
  const activeAnalytics = ANALYTICS_DATA[analyticsTf];
  const activeQuota = reminderType === 'email' ? emailQuota : pushQuota;

  const filteredPeople = directoryPeople.filter((p) => {
    if (directoryFilter === 'active' && p.status !== 'active') return false;
    if (directoryFilter === 'settled' && p.status !== 'settled') return false;
    if (directorySearch && !p.name.toLowerCase().includes(directorySearch.toLowerCase())) return false;
    return true;
  });

  const handleDispatchReminder = () => {
    if (reminderType === 'email') {
      if (emailQuota <= 0) return;
      setEmailQuota((q) => Math.max(0, q - 1));
      setReminderDispatched('email');
    } else {
      if (pushQuota <= 0) return;
      setPushQuota((q) => Math.max(0, q - 1));
      setReminderDispatched('push');
    }
  };

  const shareUrl =
    sharePrivacyMode === 'public'
      ? `https://debt-sync.satya-nayak.dev/share?id=${SAMPLE_DEBT_ID}&token=gsh_hitjra5bqn7dy2tsdf`
      : `https://debt-sync.satya-nayak.dev/share?id=${SAMPLE_DEBT_ID}&mode=participants`;

  const renderWorkspace = (withSidebar: boolean) => (
    <div className="flex bg-[var(--surface)] text-[var(--on-surface)] w-full transition-colors">
      {withSidebar && (
        <aside className="hidden lg:flex w-[224px] border-r border-[var(--outline-variant)]/25 bg-[var(--surface-container)] flex-col justify-between p-4 shrink-0 select-none">
          <div className="space-y-4">
            <div className="flex items-center gap-2.5 px-1">
              <BrandIcon size={34} />
              <div>
                <div className="font-heading font-extrabold text-base text-[var(--on-surface)] tracking-tight leading-none">
                  Debt<span className="text-[var(--primary)]">Sync</span>
                </div>
                <span className="text-[10px] text-[var(--on-surface-variant)] font-medium">
                  Synced Ledgers
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setDashToast('Opened Record Debt / Loan Modal (Demo)');
                setTimeout(() => setDashToast(null), 3000);
              }}
              className="w-full py-2.5 px-3 min-h-[40px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm hover:opacity-95 transition-opacity cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">add_circle</span>
              <span>Record Debt / Loan</span>
            </button>

            <nav aria-label="Preview workspace navigation" className="space-y-1">
              {navItems.map((item) => {
                const isActive = item.id === activeTab;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id === 'settings') {
                        setDashToast('Settings preview — sign in free to customize your account.');
                        setTimeout(() => setDashToast(null), 3000);
                        return;
                      }
                      onTabChange?.(item.id);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2 min-h-[38px] rounded-xl text-xs transition-colors cursor-pointer text-left ${
                      isActive
                        ? 'bg-[var(--surface-container-high)] text-[var(--primary)] font-bold'
                        : 'text-[var(--on-surface-variant)] hover:bg-[var(--surface-container-high)]/60 hover:text-[var(--on-surface)] font-medium'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[18px] shrink-0">{item.icon}</span>
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="pt-3 border-t border-[var(--outline-variant)]/25 text-xs text-[var(--on-surface-variant)] space-y-2">
            <div className="flex items-center gap-2 px-1">
              <span className="material-symbols-outlined text-[16px]">verified_user</span>
              <span>Interactive Demo</span>
            </div>
          </div>
        </aside>
      )}

      {/* Main Responsive Workspace Canvas */}
      <div className="flex-1 min-w-0 p-3.5 sm:p-6 flex flex-col justify-between overflow-x-hidden space-y-5">
        {/* Top Bar Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--outline-variant)]/25">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 flex items-center justify-center text-[var(--primary)] shrink-0">
              <span className="material-symbols-outlined text-[20px]">{currentChrome.icon}</span>
            </div>
            <div className="min-w-0">
              <div className="font-heading font-bold text-base sm:text-lg text-[var(--on-surface)] tracking-tight leading-tight truncate">
                {currentChrome.title}
              </div>
              <p className="text-xs text-[var(--on-surface-variant)] truncate">
                {currentChrome.subtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setDashToast('Opened Split Bill Modal (Demo)');
                setTimeout(() => setDashToast(null), 3000);
              }}
              className="px-3 min-h-[38px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-[var(--on-surface)] text-xs font-semibold hover:bg-[var(--surface-container)] transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">call_split</span>
              <span>Split Bill</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setDashToast('Opened Record Loan Modal (Demo)');
                setTimeout(() => setDashToast(null), 3000);
              }}
              className="px-3 min-h-[38px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-xs flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
              <span>New Entry</span>
            </button>

            <div className="hidden sm:flex items-center gap-2 pl-1.5 py-1 pr-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 text-xs text-[var(--on-surface)]">
              <Avatar name="Aarav Mehta" size="xs" />
              <span className="font-semibold">Aarav Mehta</span>
            </div>
          </div>
        </div>

        {/* Global Toast across ALL tabs */}
        {dashToast && (
          <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-medium flex items-center justify-between gap-2 animate-fadeIn">
            <span className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[16px] shrink-0">check_circle</span>
              <span>{dashToast}</span>
            </span>
            <button
              type="button"
              onClick={() => setDashToast(null)}
              aria-label="Dismiss notification"
              className="text-emerald-700 dark:text-emerald-300 hover:opacity-75 cursor-pointer p-0.5"
            >
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          </div>
        )}

        {/* TAB 1: DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              {/* Overall Balance Card */}
              <div className="md:col-span-6 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[var(--on-surface-variant)] text-xs uppercase tracking-wider font-semibold">
                      <span className="material-symbols-outlined text-[17px] text-[var(--primary)]">
                        account_balance
                      </span>
                      <span>Overall Balance</span>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/25">
                      Net Creditor
                    </span>
                  </div>

                  <div className="font-numeric-ticker text-4xl sm:text-5xl font-extrabold text-[var(--primary)] tracking-tight mt-2.5">
                    +₹508
                  </div>
                </div>

                <div className="mt-4 space-y-1.5 text-xs text-[var(--on-surface-variant)]">
                  <div className="flex justify-between">
                    <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" />
                      <span>Receivable (63%)</span>
                    </span>
                    <span className="flex items-center gap-1.5 text-red-600 dark:text-red-400 font-medium">
                      <span>Payable (37%)</span>
                      <span className="w-2 h-2 rounded-full bg-red-500 inline-block" />
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[var(--surface-container-high)] overflow-hidden flex">
                    <div className="h-full bg-emerald-500" style={{ width: '63%' }} />
                    <div className="h-full bg-red-500" style={{ width: '37%' }} />
                  </div>
                </div>

                <div className="pt-3 mt-3 border-t border-[var(--outline-variant)]/20 flex items-center justify-between text-xs">
                  <span className="text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1 font-numeric-ticker">
                    <span className="material-symbols-outlined text-[15px]">trending_up</span>
                    <span>+₹4 / 30d yield</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveLedgersCount((c) => c + 1);
                      setDashToast('Reconciled 1 additional peer record!');
                      setTimeout(() => setDashToast(null), 3000);
                    }}
                    className="text-[var(--primary)] font-bold hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <span className="font-mono tabular-nums">{activeLedgersCount}</span>
                    <span>Active Records</span>
                    <span className="material-symbols-outlined text-[15px]">chevron_right</span>
                  </button>
                </div>
              </div>

              {/* You're owed */}
              <div className="md:col-span-3 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex items-center justify-between text-[var(--on-surface-variant)] text-xs uppercase tracking-wider font-semibold">
                    <span>You&apos;re owed</span>
                    <div className="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[15px]">north_east</span>
                    </div>
                  </div>
                  <div className="font-numeric-ticker text-3xl font-extrabold text-[var(--on-surface)] mt-1">
                    ₹1,226
                  </div>
                  <div className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold inline-flex items-center gap-1 mt-2 border border-emerald-500/25 font-numeric-ticker">
                    <span className="material-symbols-outlined text-[13px]">bar_chart</span>
                    <span>+₹2.69</span>
                  </div>
                </div>
                <div className="pt-3 mt-3 border-t border-[var(--outline-variant)]/20 flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                  <span>24 receivables</span>
                  <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
                </div>
              </div>

              {/* You owe */}
              <div className="md:col-span-3 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex items-center justify-between text-[var(--on-surface-variant)] text-xs uppercase tracking-wider font-semibold">
                    <span>You owe</span>
                    <div className="w-7 h-7 rounded-lg bg-red-500/15 text-red-600 dark:text-red-400 flex items-center justify-center">
                      <span className="material-symbols-outlined text-[15px]">south_west</span>
                    </div>
                  </div>
                  <div className="font-numeric-ticker text-3xl font-extrabold text-[var(--on-surface)] mt-1">
                    ₹718
                  </div>
                  <div className="px-2 py-0.5 rounded-md bg-red-500/15 text-red-700 dark:text-red-300 text-xs font-bold inline-flex items-center gap-1 mt-2 border border-red-500/25 font-numeric-ticker">
                    <span className="material-symbols-outlined text-[13px]">show_chart</span>
                    <span>+₹0.94</span>
                  </div>
                </div>
                <div className="pt-3 mt-3 border-t border-[var(--outline-variant)]/20 flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                  <span>7 payables</span>
                  <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
                </div>
              </div>
            </div>

            {/* Chart & Live Interest Engine */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-8 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="font-heading font-bold text-base text-[var(--on-surface)]">
                          {chartMode === 'growth' ? 'Portfolio Growth & Projection' : 'Monthly Cashflow Comparison'}
                        </div>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                          <span>{chartDays}</span>
                        </span>
                      </div>
                      <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                        {chartMode === 'growth'
                          ? 'Historical balances with compound interest projections'
                          : 'Incoming repayments vs outgoing loans over time'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <div className="flex bg-[var(--surface-container)] p-0.5 rounded-lg border border-[var(--outline-variant)]/30 gap-0.5">
                        <button
                          type="button"
                          onClick={() => setChartMode('growth')}
                          className={`px-2.5 min-h-[30px] rounded-md font-semibold transition-all cursor-pointer ${
                            chartMode === 'growth'
                              ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-2xs font-bold'
                              : 'text-[var(--on-surface-variant)]'
                          }`}
                        >
                          Growth
                        </button>
                        <button
                          type="button"
                          onClick={() => setChartMode('cashflow')}
                          className={`px-2.5 min-h-[30px] rounded-md font-semibold transition-all cursor-pointer ${
                            chartMode === 'cashflow'
                              ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-2xs font-bold'
                              : 'text-[var(--on-surface-variant)]'
                          }`}
                        >
                          Cashflow
                        </button>
                      </div>

                      <div className="flex bg-[var(--surface-container)] p-0.5 rounded-lg border border-[var(--outline-variant)]/30 gap-0.5">
                        {(['30D', '90D', '1Y'] as const).map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setChartDays(d)}
                            className={`px-2.5 min-h-[30px] min-w-[38px] rounded-md font-mono font-bold transition-all cursor-pointer ${
                              chartDays === d
                                ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-2xs'
                                : 'text-[var(--on-surface-variant)]'
                            }`}
                          >
                            {d}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Interactive SVG Chart — HTML Y-axis labels so text never stretches; aligned projection endpoints */}
                  <div className="w-full pt-2 space-y-1.5">
                    <div className="flex items-stretch gap-2 h-48">
                      <div className="flex flex-col justify-between text-right font-mono text-[10px] text-[var(--on-surface-variant)] shrink-0 py-[1px] select-none w-11">
                        {(chartMode === 'growth' ? growthData.yLabels : cashflowData.yLabels).map((yl) => (
                          <span key={yl} className="leading-none">
                            {yl}
                          </span>
                        ))}
                      </div>

                      <div className="flex-1 min-w-0 h-full">
                        <svg className="w-full h-full overflow-visible" viewBox="0 0 540 160" preserveAspectRatio="none">
                          <defs>
                            <linearGradient id={lentGradId} x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#10b981" stopOpacity="0.32" />
                              <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                            </linearGradient>
                          </defs>

                          {[0, 40, 80, 120, 160].map((y) => (
                            <line
                              key={y}
                              x1="0"
                              y1={y}
                              x2="540"
                              y2={y}
                              stroke="var(--outline-variant)"
                              strokeOpacity="0.3"
                              strokeWidth="1"
                              vectorEffect="non-scaling-stroke"
                            />
                          ))}

                          {chartMode === 'growth' ? (
                            <>
                              <path d={growthData.lentArea} fill={`url(#${lentGradId})`} />
                              <path
                                d={growthData.lentPath}
                                fill="none"
                                stroke="#10b981"
                                strokeWidth="2.5"
                                vectorEffect="non-scaling-stroke"
                              />
                              <line
                                x1="360"
                                y1={growthData.lentProjStartY}
                                x2="540"
                                y2={growthData.lentProjEndY}
                                stroke="#10b981"
                                strokeWidth="2.5"
                                strokeDasharray="6,5"
                                vectorEffect="non-scaling-stroke"
                              />

                              <path
                                d={growthData.owedPath}
                                fill="none"
                                stroke="#ef4444"
                                strokeWidth="2"
                                vectorEffect="non-scaling-stroke"
                              />
                              <line
                                x1="360"
                                y1={growthData.owedProjStartY}
                                x2="540"
                                y2={growthData.owedProjEndY}
                                stroke="#ef4444"
                                strokeWidth="2"
                                strokeDasharray="6,5"
                                vectorEffect="non-scaling-stroke"
                              />

                              <line
                                x1="360"
                                y1="0"
                                x2="360"
                                y2="160"
                                stroke="var(--outline)"
                                strokeOpacity="0.5"
                                strokeWidth="1"
                                strokeDasharray="3,3"
                                vectorEffect="non-scaling-stroke"
                              />
                            </>
                          ) : (
                            cashflowData.bars.map((bar, idx) => {
                              const groupX = 18 + idx * 75;
                              return (
                                <g key={idx}>
                                  <rect
                                    x={groupX}
                                    y={160 - bar.inH}
                                    width="20"
                                    height={bar.inH}
                                    rx="3"
                                    fill="#10b981"
                                    fillOpacity="0.88"
                                  />
                                  <rect
                                    x={groupX + 24}
                                    y={160 - bar.outH}
                                    width="20"
                                    height={bar.outH}
                                    rx="3"
                                    fill="#ef4444"
                                    fillOpacity="0.82"
                                  />
                                </g>
                              );
                            })
                          )}
                        </svg>
                      </div>
                    </div>

                    <div className="flex justify-between pl-13 pr-0.5 font-mono text-[10px] text-[var(--on-surface-variant)]">
                      {(chartMode === 'growth' ? growthData.xLabels : cashflowData.xLabels).map((lbl, idx) => {
                        const isToday = chartMode === 'growth' && lbl === growthData.todayLabel;
                        const hideOnMobile = !isToday && idx % 2 === 1 && idx !== 0 && idx !== 6;
                        return (
                          <span
                            key={`${lbl}-${idx}`}
                            className={`${hideOnMobile ? 'hidden sm:inline' : ''} ${
                              isToday ? 'text-[var(--primary)] font-bold' : ''
                            }`}
                          >
                            {lbl}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="pt-3 mt-2 border-t border-[var(--outline-variant)]/20 flex flex-wrap items-center justify-between text-xs text-[var(--on-surface-variant)] gap-2">
                  <div className="flex items-center gap-4">
                    <span className="flex items-center gap-1.5 text-[var(--on-surface)] font-medium">
                      <span className="w-2 h-2 rounded-full bg-emerald-500" />
                      <span>{chartMode === 'growth' ? 'Owed to You' : 'Repaid In'}</span>
                    </span>
                    <span className="flex items-center gap-1.5 text-[var(--on-surface)] font-medium">
                      <span className="w-2 h-2 rounded-full bg-red-500" />
                      <span>{chartMode === 'growth' ? 'You Owe' : 'Lent Out'}</span>
                    </span>
                  </div>
                  <span>
                    {chartMode === 'growth'
                      ? 'Dashed line = projected compounding'
                      : `Showing ${chartDays} activity bars`}
                  </span>
                </div>
              </div>

              {/* High-contrast hero accent card (>8:1 in both Light & Dark mode) */}
              <div className="lg:col-span-4 hero-accent-card rounded-2xl p-6 shadow-xl flex flex-col justify-between relative overflow-hidden">
                <div>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-teal-100 text-xs font-bold uppercase tracking-wider">
                      <span className="material-symbols-outlined text-[16px]">timelapse</span>
                      <span>Interest Engine</span>
                    </div>
                    <span className="bg-white/15 text-white px-2.5 py-0.5 rounded-full text-[10px] font-bold border border-white/25">
                      Compounding
                    </span>
                  </div>

                  <div className="text-center pt-6 pb-3">
                    <div className="text-[11px] uppercase tracking-wider text-teal-100/90 font-semibold">
                      Accrued Interest Earned
                    </div>
                    <DemoLiveTicker resetKey={tickerResetKey} />
                    <div className="text-xs text-teal-100/90 mt-2 flex items-center justify-center gap-3 font-numeric-ticker">
                      <span>
                        Earned: <strong className="text-white">+₹2.69</strong>
                      </span>
                      <span>
                        Owed: <strong className="text-white">-₹0.94</strong>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="space-y-3">
                  <div className="bg-black/25 rounded-xl p-3 border border-white/15 flex items-center justify-between text-xs">
                    <div>
                      <div className="text-teal-100/80 text-[10px] uppercase font-semibold">Daily Rate</div>
                      <div className="font-numeric-ticker text-white font-bold mt-0.5">+₹0.14 / day</div>
                    </div>
                    <div className="text-right">
                      <div className="text-teal-100/80 text-[10px] uppercase font-semibold">Monthly Est.</div>
                      <div className="font-numeric-ticker text-white font-bold mt-0.5">+₹4.20</div>
                    </div>
                  </div>
                  <div className="text-[11px] text-teal-100/90 flex items-center justify-center gap-1.5">
                    <span className="material-symbols-outlined text-[15px]">verified</span>
                    <span>Synced to agreed terms</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: DIRECTORY */}
        {activeTab === 'directory' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-[var(--surface-container-lowest)] p-3 rounded-2xl border border-[var(--outline-variant)]/30">
              <div className="relative flex-1">
                <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)]">
                  search
                </span>
                <input
                  type="text"
                  aria-label="Search friends by name"
                  placeholder="Search friends by name..."
                  value={directorySearch}
                  onChange={(e) => setDirectorySearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 min-h-[40px] rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 text-base md:text-sm text-[var(--on-surface)] outline-none focus:border-[var(--primary)]"
                />
              </div>

              <div className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/25 text-xs gap-0.5">
                {(['all', 'active', 'settled'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setDirectoryFilter(f)}
                    className={`px-3 min-h-[34px] rounded-lg capitalize font-semibold transition-all cursor-pointer ${
                      directoryFilter === f
                        ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-2xs font-bold'
                        : 'text-[var(--on-surface-variant)]'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            {filteredPeople.length === 0 ? (
              <div className="p-8 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 text-center space-y-2">
                <span className="material-symbols-outlined text-2xl text-[var(--on-surface-variant)]">
                  person_search
                </span>
                <div className="font-heading font-bold text-sm text-[var(--on-surface)]">
                  No matching people found
                </div>
                <p className="text-xs text-[var(--on-surface-variant)]">
                  Try clearing your search or switching the status filter.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setDirectorySearch('');
                    setDirectoryFilter('all');
                  }}
                  className="mt-1 px-3.5 min-h-[36px] rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--primary)] hover:bg-[var(--surface-container)] cursor-pointer"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredPeople.map((p) => (
                  <div
                    key={p.id}
                    className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 hover:border-[var(--primary)]/40 transition-all shadow-xs space-y-3"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar name={p.name} size="md" />
                        <div className="min-w-0">
                          <div className="font-heading font-bold text-sm text-[var(--on-surface)] flex items-center gap-2 flex-wrap">
                            <span className="truncate">{p.name}</span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-mono tabular-nums">
                              Score {p.trustScore}
                            </span>
                          </div>
                          <div className="text-xs text-[var(--on-surface-variant)] truncate">{p.email}</div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className={`font-numeric-ticker font-bold text-base ${
                            p.net > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : p.net < 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-[var(--on-surface-variant)]'
                          }`}
                        >
                          {p.net > 0 ? `+₹${p.net.toLocaleString()}` : p.net < 0 ? `-₹${Math.abs(p.net).toLocaleString()}` : '₹0'}
                        </div>
                        <span className="text-[11px] text-[var(--on-surface-variant)]">
                          {p.net > 0 ? 'Owes you' : p.net < 0 ? 'You owe' : 'Settled'}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2.5 border-t border-[var(--outline-variant)]/20 text-xs gap-2">
                      <div className="text-[var(--on-surface-variant)] font-numeric-ticker">
                        Lent: <span className="text-[var(--on-surface)] font-bold">₹{p.lent.toLocaleString()}</span> &bull; Borrowed: <span className="text-[var(--on-surface)] font-bold">₹{p.borrowed.toLocaleString()}</span>
                      </div>

                      {p.net !== 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setDirectoryPeople((prev) =>
                              prev.map((item) =>
                                item.id === p.id ? { ...item, net: 0, status: 'settled' } : item
                              )
                            );
                            setDirectoryToast(
                              `Settled ${p.net > 0 ? 'receivable' : 'repayment'} of ₹${Math.abs(p.net).toLocaleString()} with ${p.name}. Net balance is now ₹0.`
                            );
                            setTimeout(() => setDirectoryToast(null), 3500);
                          }}
                          className="px-3 min-h-[36px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-xs flex items-center gap-1 cursor-pointer shrink-0"
                        >
                          <span className="material-symbols-outlined text-[15px]">handshake</span>
                          <span>Settle Net</span>
                        </button>
                      ) : (
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold text-xs flex items-center gap-1 shrink-0">
                          <span className="material-symbols-outlined text-[15px]">verified</span>
                          <span>Settled</span>
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {directoryToast && (
              <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-medium flex items-center gap-2 animate-fadeIn">
                <span className="material-symbols-outlined text-[16px]">check_circle</span>
                <span>{directoryToast}</span>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: DETAIL AUDIT TRAIL */}
        {activeTab === 'detail' && (
          <div className="space-y-4">
            <div className="p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Avatar name="Rohan Verma" size="lg" />
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="font-heading font-bold text-base text-[var(--on-surface)]">
                      MacBook Pro M3 Share
                    </div>
                    <Chip variant="active" label="Active" size="sm" />
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
                      10% Simple APR
                    </span>
                  </div>
                  <p className="text-xs text-[var(--on-surface-variant)] mt-1">
                    Lender: Aarav Mehta &bull; Borrower: Rohan Verma &bull; Due in 14 days
                  </p>
                  <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-[var(--surface-container)] text-[var(--on-surface-variant)] border border-[var(--outline-variant)]/30">
                    <span className="material-symbols-outlined text-[14px] text-[var(--primary)]">edit_note</span>
                    <span>Counterparty Edit Suggestions: receiver suggests change &rarr; owner accepts</span>
                  </div>
                </div>
              </div>

              <div className="text-left md:text-right">
                <span className="text-xs text-[var(--on-surface-variant)]">Remaining Balance</span>
                <div className="font-numeric-ticker font-extrabold text-2xl text-[var(--primary)]">
                  {isReceiptVerified ? '₹8,000.00' : '₹12,000.00'}
                </div>
              </div>
            </div>

            <div className="p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-heading font-bold text-[var(--on-surface)] text-sm">
                  Repayment Timeline
                </span>
                <span className="text-xs text-[var(--on-surface-variant)]">
                  Click &quot;Verify Receipt&quot; to test mutual confirmation
                </span>
              </div>

              <div className="p-4 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="font-bold text-sm text-[var(--on-surface)] font-numeric-ticker">
                    ₹4,000.00 via UPI Transfer
                  </div>
                  <div className="text-xs text-[var(--on-surface-variant)] mt-0.5 font-mono tabular-nums">
                    Ref: UPI/9823481239 &bull; Nov 05, 2026 &bull; GPay
                  </div>
                </div>

                {isReceiptVerified ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold text-xs border border-emerald-500/25">
                    <span className="material-symbols-outlined text-[16px]">verified</span>
                    <span>Verified</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsReceiptVerified(true)}
                    className="px-4 min-h-[40px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">done_all</span>
                    <span>Verify Receipt</span>
                  </button>
                )}
              </div>

              <div className="p-4 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold uppercase tracking-wider text-[var(--on-surface-variant)] text-[11px]">
                    Two-Sided Notes
                  </span>
                  <div className="flex bg-[var(--surface-container)] p-0.5 rounded-lg border border-[var(--outline-variant)]/30 gap-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setActiveNoteTab('my')}
                      className={`px-3 min-h-[30px] rounded font-semibold cursor-pointer transition-all ${
                        activeNoteTab === 'my'
                          ? 'bg-[var(--primary)] text-[var(--on-primary)] font-bold'
                          : 'text-[var(--on-surface-variant)]'
                      }`}
                    >
                      My Note
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveNoteTab('counterparty')}
                      className={`px-3 min-h-[30px] rounded font-semibold cursor-pointer transition-all ${
                        activeNoteTab === 'counterparty'
                          ? 'bg-[var(--primary)] text-[var(--on-primary)] font-bold'
                          : 'text-[var(--on-surface-variant)]'
                      }`}
                    >
                      Rohan&apos;s Note
                    </button>
                  </div>
                </div>
                <p className="p-3 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 text-xs text-[var(--on-surface)] italic leading-relaxed">
                  {activeNoteTab === 'my'
                    ? '“Approved simple APR at 10% annual. Repayments on the 5th of each month.”'
                    : '“Acknowledged. Sent ₹4,000 installment via GPay ref #9823481239.”'}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: REMINDERS */}
        {activeTab === 'reminders' && (
          <div className="space-y-4 max-w-2xl mx-auto w-full">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30">
                <div className="flex justify-between text-[var(--on-surface-variant)] text-[11px] font-semibold">
                  <span>Email Quota</span>
                  <span className="font-mono tabular-nums text-[var(--on-surface)]">{emailQuota}/2 left</span>
                </div>
                <div className="w-full bg-[var(--surface-container-high)] h-2 rounded-full mt-2 overflow-hidden">
                  <div className="bg-[var(--primary)] h-full rounded-full transition-all" style={{ width: `${(emailQuota / 2) * 100}%` }} />
                </div>
              </div>
              <div className="p-3.5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30">
                <div className="flex justify-between text-[var(--on-surface-variant)] text-[11px] font-semibold">
                  <span>Push Quota</span>
                  <span className="font-mono tabular-nums text-[var(--on-surface)]">{pushQuota}/3 left</span>
                </div>
                <div className="w-full bg-[var(--surface-container-high)] h-2 rounded-full mt-2 overflow-hidden">
                  <div className="bg-emerald-500 h-full rounded-full transition-all" style={{ width: `${(pushQuota / 3) * 100}%` }} />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <button
                type="button"
                onClick={() => {
                  setReminderType('email');
                  setReminderDispatched(null);
                }}
                className={`p-3 min-h-[44px] rounded-xl border flex items-center justify-center gap-2 font-bold cursor-pointer transition-all ${
                  reminderType === 'email'
                    ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-xs'
                    : 'bg-[var(--surface-container-lowest)] text-[var(--on-surface)] border-[var(--outline-variant)]/35'
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">mail</span>
                <span>Email Reminder</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setReminderType('push');
                  setReminderDispatched(null);
                }}
                className={`p-3 min-h-[44px] rounded-xl border flex items-center justify-center gap-2 font-bold cursor-pointer transition-all ${
                  reminderType === 'push'
                    ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-xs'
                    : 'bg-[var(--surface-container-lowest)] text-[var(--on-surface)] border-[var(--outline-variant)]/35'
                }`}
              >
                <span className="material-symbols-outlined text-[18px]">notifications_active</span>
                <span>Web Push Alert</span>
              </button>
            </div>

            {/* Channel-specific preview */}
            {reminderType === 'email' ? (
              <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-2 text-xs">
                <div className="text-[11px] text-[var(--on-surface-variant)] font-semibold flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px] text-emerald-500">mail</span>
                  <span>Email Preview &bull; To: rohan.verma@example.com</span>
                </div>
                <div className="font-bold text-[var(--on-surface)] text-sm">
                  Friendly reminder: MacBook Pro M3 share (₹12,000 due in 14 days)
                </div>
                <p className="text-[var(--on-surface-variant)] leading-relaxed">
                  Hi Rohan, this is a friendly reminder from Aarav on DebtSync. A balance of ₹12,000 is coming due in 14 days.
                </p>
              </div>
            ) : (
              <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--primary)]/35 shadow-sm flex items-start gap-3">
                <BrandIcon size={36} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[var(--on-surface)]">DebtSync Push Alert</span>
                    <span className="text-[10px] text-[var(--on-surface-variant)]">now</span>
                  </div>
                  <p className="text-xs font-semibold text-[var(--on-surface)]">
                    Payment Reminder from Aarav
                  </p>
                  <p className="text-xs text-[var(--on-surface-variant)] leading-snug">
                    Friendly nudge: ₹12,000 for MacBook Pro M3 share is due in 14 days. Tap to view or log a repayment.
                  </p>
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={activeQuota <= 0}
              onClick={handleDispatchReminder}
              className="w-full min-h-[44px] py-3 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-[0.99] transition-all shadow-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-[18px]">send</span>
              <span>
                {activeQuota <= 0
                  ? `${reminderType === 'push' ? 'Push' : 'Email'} weekly quota reached (reset below)`
                  : reminderType === 'push'
                  ? `Send Web Push Alert (${pushQuota}/3 left)`
                  : `Send Email Reminder (${emailQuota}/2 left)`}
              </span>
            </button>

            {(reminderDispatched || emailQuota < 2 || pushQuota < 3) && (
              <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold text-xs flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] shrink-0">task_alt</span>
                  <span>
                    {reminderDispatched === 'push'
                      ? `Web Push alert sent! (${pushQuota}/3 left this week)`
                      : reminderDispatched === 'email'
                      ? `Email reminder sent! (${emailQuota}/2 left this week)`
                      : 'Demo quotas modified. Click reset anytime.'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setReminderDispatched(null);
                    setEmailQuota(2);
                    setPushQuota(3);
                  }}
                  className="underline cursor-pointer shrink-0"
                >
                  Reset
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 5: SHARE */}
        {activeTab === 'share' && (
          <div className="space-y-4 max-w-2xl mx-auto w-full">
            <div className="flex bg-[var(--surface-container)] p-1 rounded-2xl border border-[var(--outline-variant)]/30 text-xs gap-1">
              <button
                type="button"
                onClick={() => setSharePrivacyMode('public')}
                className={`flex-1 min-h-[40px] rounded-xl font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  sharePrivacyMode === 'public'
                    ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                    : 'text-[var(--on-surface-variant)]'
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">public</span>
                <span>Public Receipt</span>
              </button>
              <button
                type="button"
                onClick={() => setSharePrivacyMode('private')}
                className={`flex-1 min-h-[40px] rounded-xl font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  sharePrivacyMode === 'private'
                    ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                    : 'text-[var(--on-surface-variant)]'
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">lock</span>
                <span>Participants Only</span>
              </button>
            </div>

            <div className="p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-3 text-xs">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
                  Viewer Privacy Mode
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    sharePrivacyMode === 'public'
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  {sharePrivacyMode === 'public' ? 'Emails masked • Notes hidden' : 'Verified members only'}
                </span>
              </div>

              <div className="space-y-2.5 bg-[var(--surface-container-low)] p-3.5 rounded-xl border border-[var(--outline-variant)]/20">
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--on-surface-variant)]">Agreement</span>
                  <strong className="text-[var(--on-surface)]">MacBook Pro M3 Share</strong>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--on-surface-variant)]">Borrower Email</span>
                  <span className="font-mono font-semibold text-[var(--on-surface)]">
                    {sharePrivacyMode === 'public' ? 'r***a@example.com' : 'rohan.verma@example.com'}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--on-surface-variant)]">Remaining Balance</span>
                  <span className="font-numeric-ticker font-bold text-emerald-600 dark:text-emerald-400">
                    ₹12,000.00
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--on-surface-variant)]">Private Notes</span>
                  <span className="italic text-[var(--on-surface-variant)]">
                    {sharePrivacyMode === 'public' ? 'Hidden on public link' : 'Approved simple APR at 10%'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0 px-3.5 py-2.5 min-h-[44px] flex items-center rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/35 text-xs font-mono truncate text-[var(--on-surface-variant)]">
                {shareUrl}
              </div>
              <button
                type="button"
                onClick={async () => {
                  const ok = await copyText(shareUrl);
                  setCopyState(ok ? 'copied' : 'error');
                  setTimeout(() => setCopyState('idle'), 2500);
                }}
                className={`px-4 min-h-[44px] rounded-xl font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-xs flex items-center gap-1.5 cursor-pointer shrink-0 ${
                  copyState === 'error'
                    ? 'bg-red-600 text-white'
                    : copyState === 'copied'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-[var(--primary)] text-[var(--on-primary)]'
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">
                  {copyState === 'copied' ? 'check' : copyState === 'error' ? 'error' : 'content_copy'}
                </span>
                <span>{copyState === 'copied' ? 'Copied' : copyState === 'error' ? 'Failed' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}

        {/* TAB 6: SPLIT BILL */}
        {activeTab === 'split' && (
          <div className="space-y-4 max-w-2xl mx-auto w-full">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">restaurant</span>
                </div>
                <div>
                  <div className="font-heading font-bold text-sm text-[var(--on-surface)]">
                    Team Dinner &amp; Drinks
                  </div>
                  <p className="text-xs text-[var(--on-surface-variant)]">
                    3 people &bull; Split equally
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Decrease bill total"
                  onClick={() => setSplitTotal((t) => Math.max(900, t - 300))}
                  className="w-10 h-10 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/35 font-bold text-base text-[var(--on-surface)] hover:bg-[var(--surface-container-high)] flex items-center justify-center cursor-pointer"
                >
                  -
                </button>
                <span className="font-numeric-ticker font-extrabold text-lg text-[var(--on-surface)] px-2 min-w-[82px] text-center">
                  ₹{splitTotal.toLocaleString()}
                </span>
                <button
                  type="button"
                  aria-label="Increase bill total"
                  onClick={() => setSplitTotal((t) => t + 300)}
                  className="w-10 h-10 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/35 font-bold text-base text-[var(--on-surface)] hover:bg-[var(--surface-container-high)] flex items-center justify-center cursor-pointer"
                >
                  +
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {[
                { avatarName: 'You', label: 'You (Payer)', share: Math.round(splitTotal / 3), badge: 'Paid full bill' },
                { avatarName: 'Rohan Verma', label: 'Rohan Verma', share: Math.round(splitTotal / 3), badge: 'Owes you' },
                { avatarName: 'Priya Sharma', label: 'Priya Sharma', share: Math.round(splitTotal / 3), badge: 'Owes you' },
              ].map((p, i) => (
                <div
                  key={i}
                  className="p-3.5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex items-center justify-between"
                >
                  <div className="flex items-center gap-3">
                    <Avatar name={p.avatarName} size="sm" />
                    <div>
                      <div className="font-heading font-bold text-xs text-[var(--on-surface)]">{p.label}</div>
                      <div className="text-[11px] text-[var(--on-surface-variant)]">{p.badge}</div>
                    </div>
                  </div>
                  <span className="font-numeric-ticker font-bold text-sm text-[var(--primary)]">
                    ₹{p.share.toLocaleString()}
                  </span>
                </div>
              ))}
            </div>

            {splitSuccess ? (
              <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold text-xs flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px]">check_circle</span>
                  <span>2 split records sent to Rohan &amp; Priya!</span>
                </span>
                <button type="button" onClick={() => setSplitSuccess(false)} className="underline cursor-pointer">
                  Reset
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSplitSuccess(true)}
                className="w-full min-h-[44px] py-3 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-[0.99] transition-all shadow-xs flex items-center justify-center gap-2 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">call_split</span>
                <span>Split ₹{Math.round(splitTotal / 3).toLocaleString()} each</span>
              </button>
            )}
          </div>
        )}

        {/* TAB 6B: GROUPS & PROJECTS */}
        {activeTab === 'groups' && (() => {
          const confirmedTotal = isGroupExpenseApproved ? 16000 : 12000;
          const fairShare = isGroupExpenseApproved ? 4000 : 3000;
          const approvalCount = isGroupExpenseApproved ? 2 : 1;
          const members = [
            { name: 'Aarav Mehta', paid: 12000, net: isGroupExpenseApproved ? 8000 : 9000, role: 'Admin' },
            { name: 'Priya Sharma', paid: isGroupExpenseApproved ? 4000 : 0, net: isGroupExpenseApproved ? 0 : -3000, role: 'Member' },
            { name: 'Rohan Verma', paid: 0, net: isGroupExpenseApproved ? -4000 : -3000, role: 'Member' },
            { name: 'Neha Kapoor', paid: 0, net: isGroupExpenseApproved ? -4000 : -3000, role: 'Member' },
          ];
          const transfers = isGroupExpenseApproved
            ? [
                { from: 'Rohan Verma', to: 'Aarav Mehta', amount: 4000 },
                { from: 'Neha Kapoor', to: 'Aarav Mehta', amount: 4000 },
              ]
            : [
                { from: 'Priya Sharma', to: 'Aarav Mehta', amount: 3000 },
                { from: 'Rohan Verma', to: 'Aarav Mehta', amount: 3000 },
                { from: 'Neha Kapoor', to: 'Aarav Mehta', amount: 3000 },
              ];

          return (
            <div className="space-y-4">
              {/* Group Overview & Hero Summary */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-heading font-extrabold text-lg text-[var(--on-surface)] tracking-tight">
                          Goa Offsite 2027
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25">
                          4 Members
                        </span>
                      </div>
                      <p className="text-xs text-[var(--on-surface-variant)]">
                        Equal split &bull; Majority consensus (&gt;50%) locks expenses into the equalizer
                      </p>
                    </div>

                    <div className="flex -space-x-2 shrink-0" aria-label="Group members">
                      {members.map((m) => (
                        <div key={m.name} className="ring-2 ring-[var(--surface-container-lowest)] rounded-full">
                          <Avatar name={m.name} size="sm" />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {members.map((m) => (
                      <div
                        key={m.name}
                        className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Avatar name={m.name} size="sm" />
                          <div className="min-w-0">
                            <div className="font-heading font-bold text-xs text-[var(--on-surface)] truncate">
                              {m.name}
                            </div>
                            <div className="text-[11px] text-[var(--on-surface-variant)] font-mono tabular-nums">
                              Paid ₹{m.paid.toLocaleString()}
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div
                            className={`font-numeric-ticker font-bold text-sm ${
                              m.net > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : m.net < 0
                                ? 'text-red-600 dark:text-red-400'
                                : 'text-emerald-600 dark:text-emerald-400'
                            }`}
                          >
                            {m.net > 0
                              ? `+₹${m.net.toLocaleString()}`
                              : m.net < 0
                              ? `-₹${Math.abs(m.net).toLocaleString()}`
                              : '₹0'}
                          </div>
                          <span className="text-[10px] font-semibold text-[var(--on-surface-variant)]">
                            {m.net > 0 ? 'Gets back' : m.net < 0 ? 'Owes pool' : 'Settled'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-5 hero-accent-card rounded-2xl p-5 shadow-xl flex flex-col justify-between gap-4 relative overflow-hidden">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-teal-100 text-xs font-bold uppercase tracking-wider">
                        <span className="material-symbols-outlined text-[16px]">account_balance_wallet</span>
                        <span>Confirmed Pool</span>
                      </div>
                      <span className="bg-white/15 text-white px-2.5 py-0.5 rounded-full text-[10px] font-bold border border-white/25">
                        {isGroupExpenseApproved ? 'All Approved' : '1 Pending Vote'}
                      </span>
                    </div>

                    <div className="pt-4">
                      <div className="text-[11px] uppercase tracking-wider text-teal-100/85 font-semibold">
                        Approved Group Spend
                      </div>
                      <div className="font-numeric-ticker text-4xl sm:text-5xl font-extrabold text-white tracking-tight mt-1">
                        ₹{confirmedTotal.toLocaleString()}
                      </div>
                      <div className="text-xs text-teal-100/90 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-numeric-ticker">
                        <span>
                          Fair share: <strong className="text-white">₹{fairShare.toLocaleString()}</strong>/ea
                        </span>
                        <span>
                          Pending:{' '}
                          <strong className="text-white">
                            {isGroupExpenseApproved ? '₹0' : '₹4,000'}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="bg-black/25 rounded-xl p-3 border border-white/15 flex items-center justify-between text-xs gap-2">
                    <div>
                      <div className="text-teal-100/80 text-[10px] uppercase font-semibold">
                        Equalizer Transfers
                      </div>
                      <div className="font-numeric-ticker text-white font-bold mt-0.5">
                        {transfers.length} minimum payments
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded-lg bg-white/15 text-white text-[11px] font-bold shrink-0">
                      {isGroupExpenseApproved ? '1 saved!' : 'Live preview'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Consensus Expense Feed & Minimum-Transfer Equalizer */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 space-y-3">
                  {/* Interactive Expense Card */}
                  <div
                    className={`p-4 sm:p-5 rounded-2xl bg-[var(--surface-container-lowest)] border transition-colors shadow-xs space-y-3.5 ${
                      isGroupExpenseApproved
                        ? 'border-emerald-500/40'
                        : 'border-amber-500/40'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                          <span className="material-symbols-outlined text-[20px]">restaurant</span>
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-heading font-bold text-sm text-[var(--on-surface)]">
                              Beachside Team Dinner
                            </span>
                            <Chip
                              variant={isGroupExpenseApproved ? 'settled' : 'pending'}
                              label={isGroupExpenseApproved ? 'Approved (2/2)' : 'Pending (1/2)'}
                              size="sm"
                            />
                          </div>
                          <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                            Paid by Priya Sharma &bull; ₹1,000 each &bull; Equal 4-way split
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="font-numeric-ticker font-extrabold text-lg text-[var(--on-surface)]">
                          ₹4,000
                        </div>
                        <button
                          type="button"
                          onClick={() => setIsGroupReceiptOpen((open) => !open)}
                          className="mt-1 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 text-[11px] font-semibold text-[var(--primary)] cursor-pointer transition-colors"
                        >
                          <span className="material-symbols-outlined text-[14px]">photo_library</span>
                          <span>Receipt photo</span>
                        </button>
                      </div>
                    </div>

                    {isGroupReceiptOpen && (
                      <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-dashed border-[var(--outline-variant)]/45 text-xs space-y-2 animate-fadeIn">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="material-symbols-outlined text-[17px] text-[var(--primary)]">
                              receipt_long
                            </span>
                            <span className="font-mono text-[11px] font-semibold text-[var(--on-surface)] truncate">
                              dinner-receipt.jpg
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setIsGroupReceiptOpen(false)}
                            aria-label="Close receipt preview"
                            className="text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer p-0.5"
                          >
                            <span className="material-symbols-outlined text-[16px]">close</span>
                          </button>
                        </div>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] font-mono text-[var(--on-surface-variant)] pt-1 border-t border-[var(--outline-variant)]/20">
                          <span>Merchant: Coastal Grill</span>
                          <span className="text-right">Uploaded: Priya</span>
                          <span>Subtotal: ₹3,810</span>
                          <span className="text-right font-bold text-[var(--on-surface)]">Total: ₹4,000</span>
                        </div>
                      </div>
                    )}

                    {/* >50% Consensus Progress Bar */}
                    <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--on-surface)] flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                            how_to_vote
                          </span>
                          <span>2 of 3 teammates (&gt;50%) required</span>
                        </span>
                        <span className="font-mono font-bold tabular-nums text-[var(--on-surface)]">
                          {approvalCount}/2 approved
                        </span>
                      </div>

                      <div className="w-full h-2.5 rounded-full bg-[var(--surface-container-high)] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            isGroupExpenseApproved ? 'bg-emerald-500' : 'bg-amber-500'
                          }`}
                          style={{ width: `${(approvalCount / 2) * 100}%` }}
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold">
                          <span className="material-symbols-outlined text-[13px]">check</span>
                          <span>Rohan Verma</span>
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-semibold transition-colors ${
                            isGroupExpenseApproved
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <span className="material-symbols-outlined text-[13px]">
                            {isGroupExpenseApproved ? 'check' : 'schedule'}
                          </span>
                          <span>Aarav Mehta (You)</span>
                        </span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] font-medium">
                          <span>Neha Kapoor &bull; optional</span>
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-xs text-[var(--on-surface-variant)]">
                        {isGroupExpenseApproved
                          ? 'Majority reached — equalizer updated live!'
                          : 'Click Approve to cast the deciding vote.'}
                      </span>

                      {isGroupExpenseApproved ? (
                        <button
                          type="button"
                          onClick={() => setIsGroupExpenseApproved(false)}
                          className="px-4 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-low)] text-[var(--on-surface)] font-bold text-xs hover:bg-[var(--surface-container)] transition-colors flex items-center gap-1.5 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[16px]">restart_alt</span>
                          <span>Reset</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setIsGroupExpenseApproved(true)}
                          className="px-5 min-h-[44px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-xs flex items-center gap-1.5 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[16px]">done_all</span>
                          <span>Approve</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Baseline Approved Expense */}
                  <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-teal-500/15 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
                        <span className="material-symbols-outlined text-[19px]">villa</span>
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-heading font-bold text-xs text-[var(--on-surface)]">
                            Beachfront Villa Booking
                          </span>
                          <Chip variant="settled" label="Approved (3/3)" size="sm" />
                        </div>
                        <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5 flex items-center gap-1.5">
                          <span>Paid by Aarav Mehta</span>
                          <span>&bull;</span>
                          <span className="inline-flex items-center gap-0.5 text-[var(--primary)] font-medium">
                            <span className="material-symbols-outlined text-[13px]">attach_file</span>
                            <span>villa-invoice.pdf</span>
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="font-numeric-ticker font-bold text-sm text-[var(--on-surface)] shrink-0">
                      ₹12,000
                    </div>
                  </div>
                </div>

                {/* Who Pays Whom Equalizer */}
                <div className="lg:col-span-5 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-xs flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-heading font-bold text-sm text-[var(--on-surface)]">
                          Who Pays Whom Equalizer
                        </div>
                        <p className="text-[11px] text-[var(--on-surface-variant)]">
                          Auto-minimized settlement plan
                        </p>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-[var(--surface-container)] text-[var(--primary)] border border-[var(--outline-variant)]/30">
                        {transfers.length} transfers
                      </span>
                    </div>

                    <div className="space-y-2.5">
                      {transfers.map((tr) => (
                        <div
                          key={`${tr.from}-${tr.to}`}
                          className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Avatar name={tr.from} size="xs" />
                            <div className="min-w-0 text-xs">
                              <span className="font-bold text-[var(--on-surface)] truncate block sm:inline">
                                {tr.from.split(' ')[0]}
                              </span>
                              <span className="material-symbols-outlined text-[14px] text-[var(--on-surface-variant)] mx-1 align-middle">
                                arrow_forward
                              </span>
                              <span className="font-semibold text-[var(--on-surface-variant)]">
                                {tr.to.split(' ')[0]}
                              </span>
                            </div>
                          </div>
                          <span className="font-numeric-ticker font-extrabold text-sm text-[var(--primary)] shrink-0">
                            ₹{tr.amount.toLocaleString()}
                          </span>
                        </div>
                      ))}

                      {isGroupExpenseApproved && (
                        <div className="p-3 rounded-xl bg-emerald-500/12 border border-emerald-500/30 flex items-center justify-between gap-2 animate-fadeIn">
                          <div className="flex items-center gap-2 min-w-0 text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
                            <span className="material-symbols-outlined text-[16px] shrink-0">verified</span>
                            <span className="truncate">Priya is settled (₹0 owed)</span>
                          </div>
                          <span className="font-mono text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300 shrink-0">
                            Eliminated
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[var(--outline-variant)]/20 text-[11px] text-[var(--on-surface-variant)] flex items-start gap-1.5 leading-relaxed">
                    <span className="material-symbols-outlined text-[15px] text-[var(--primary)] shrink-0 mt-0.5">
                      auto_fix_high
                    </span>
                    <span>
                      {isGroupExpenseApproved
                        ? 'Approving Priya’s ₹4,000 dinner cancelled her villa share — cutting 3 transfers down to 2.'
                        : 'Pending expenses wait outside the equalizer until >50% of teammates approve.'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* TAB 7: ANALYTICS */}
        {activeTab === 'analytics' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-heading font-bold text-sm text-[var(--on-surface)]">
                Repayment Performance
              </div>
              <div className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/30 text-xs gap-0.5">
                {(['1M', '3M', '6M', '1Y'] as const).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setAnalyticsTf(tf)}
                    className={`px-3 min-h-[32px] min-w-[40px] rounded-lg font-mono font-bold transition-all cursor-pointer ${
                      analyticsTf === tf
                        ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-2xs'
                        : 'text-[var(--on-surface-variant)]'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30">
                <span className="text-[11px] text-[var(--on-surface-variant)] uppercase font-semibold">
                  Total Recovered
                </span>
                <div className="font-numeric-ticker text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-1">
                  {activeAnalytics.recovered}
                </div>
                <span className="text-xs text-[var(--on-surface-variant)]">{activeAnalytics.rate}</span>
              </div>

              <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30">
                <span className="text-[11px] text-[var(--on-surface-variant)] uppercase font-semibold">
                  Outstanding
                </span>
                <div className="font-numeric-ticker text-2xl font-extrabold text-red-600 dark:text-red-400 mt-1">
                  {activeAnalytics.outstanding}
                </div>
                <span className="text-xs text-[var(--on-surface-variant)]">{activeAnalytics.active}</span>
              </div>

              <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30">
                <span className="text-[11px] text-[var(--on-surface-variant)] uppercase font-semibold">
                  Avg Settle Time
                </span>
                <div className="font-numeric-ticker text-2xl font-extrabold text-[var(--primary)] mt-1">
                  {activeAnalytics.settleDays}
                </div>
                <span className="text-xs text-[var(--on-surface-variant)]">{activeAnalytics.score}</span>
              </div>
            </div>

            {/* Mini Network Trust Score Card */}
            <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase font-semibold tracking-wider text-[var(--on-surface-variant)]">
                    Network Trust Score
                  </div>
                  <div className="flex items-baseline gap-2 mt-0.5">
                    <span className="font-numeric-ticker text-2xl font-extrabold text-[var(--on-surface)]">
                      792
                    </span>
                    <span className="text-xs font-mono text-[var(--on-surface-variant)]">/ 850</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                      Very Good
                    </span>
                  </div>
                </div>
                <span className="text-[11px] text-[var(--on-surface-variant)] font-mono tabular-nums">
                  Baseline 650 &bull; Range 300–850
                </span>
              </div>

              <div className="space-y-1">
                <div className="w-full h-2 rounded-full bg-[var(--surface-container-high)] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[var(--primary)] to-emerald-500"
                    style={{ width: `${((792 - 300) / (850 - 300)) * 100}%` }}
                  />
                </div>
                <div className="flex justify-between text-[10px] font-mono text-[var(--on-surface-variant)]">
                  <span>300</span>
                  <span>650 baseline</span>
                  <span>850</span>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-xs">
                {[
                  { label: 'Payment History', value: '94%' },
                  { label: 'Clearance Pace', value: '88%' },
                  { label: 'Peer Diversity', value: '82%' },
                  { label: 'Dispute Clean', value: '100%' },
                ].map((pillar) => (
                  <div
                    key={pillar.label}
                    className="p-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 space-y-1"
                  >
                    <div className="text-[10px] text-[var(--on-surface-variant)] truncate">{pillar.label}</div>
                    <div className="font-numeric-ticker font-bold text-sm text-[var(--on-surface)]">
                      {pillar.value}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--on-surface-variant)]">
          <span className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400 font-medium">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            <span>Live interactive sample data</span>
          </span>
          <span className="hidden sm:inline">Click controls above to explore!</span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div className="w-full rounded-2xl overflow-hidden border border-[var(--outline-variant)]/35 bg-[var(--surface)] shadow-xl transition-colors">
        {/* Browser Chrome */}
        <div className="flex flex-wrap items-center justify-between px-3 sm:px-4 py-2.5 border-b border-[var(--outline-variant)]/25 bg-[var(--surface-container)] gap-2.5 select-none">
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="w-2.5 h-2.5 rounded-full bg-red-400 inline-block" />
            <span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block" />
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block" />
          </div>

          <div className="hidden md:flex flex-1 max-w-md mx-auto items-center justify-center gap-1.5 px-3 py-1 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 text-xs font-mono text-[var(--on-surface-variant)] truncate">
            <span className="material-symbols-outlined text-[14px] text-emerald-500">lock</span>
            <span className="truncate">{currentChrome.url}</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 ml-auto md:ml-0">
            <button
              type="button"
              onClick={resetDemoState}
              title="Reset demo state"
              className="px-3 min-h-[36px] rounded-lg text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container-high)] text-xs font-semibold transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">restart_alt</span>
              <span>Reset</span>
            </button>

            <button
              type="button"
              onClick={() => setIsFullSizeOpen(true)}
              title="Open full-size interactive preview"
              className="px-3 min-h-[36px] rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/35 text-[var(--primary)] hover:bg-[var(--surface-container-low)] text-xs font-semibold transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">open_in_full</span>
              <span>Expand</span>
            </button>

            {fallbackScreenshotUrl && (
              <div className="flex bg-[var(--surface-container-high)] p-0.5 rounded-lg border border-[var(--outline-variant)]/25 text-xs min-h-[36px] items-center">
                <button
                  type="button"
                  onClick={() => setViewMode('interactive')}
                  className={`px-3 min-h-[32px] rounded-md transition-all font-semibold cursor-pointer ${
                    viewMode === 'interactive'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] font-bold'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  Live
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('screenshot')}
                  className={`px-3 min-h-[32px] rounded-md transition-all font-semibold cursor-pointer ${
                    viewMode === 'screenshot'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] font-bold'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  Shot
                </button>
              </div>
            )}
          </div>
        </div>

        {viewMode === 'screenshot' && fallbackScreenshotUrl ? (
          <div className="w-full bg-[var(--surface-container-low)] p-3 flex items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={fallbackScreenshotUrl}
              alt="DebtSync application screenshot"
              width={1440}
              height={900}
              loading="lazy"
              decoding="async"
              className="w-full h-auto rounded-xl object-contain max-h-[560px] mx-auto shadow-lg"
            />
          </div>
        ) : (
          renderWorkspace(false)
        )}
      </div>

      <Modal
        isOpen={isFullSizeOpen}
        onClose={() => setIsFullSizeOpen(false)}
        title="Interactive Workspace Preview"
        subtitle="Full-size layout with sample demo data"
        maxWidth="max-w-6xl"
      >
        <div className="rounded-xl overflow-hidden border border-[var(--outline-variant)]/30 bg-[var(--surface)]">
          {renderWorkspace(true)}
        </div>
      </Modal>
    </>
  );
}
