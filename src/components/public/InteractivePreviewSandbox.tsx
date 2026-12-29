'use client';

import React, { useState, useEffect, useId } from 'react';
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
  | 'analytics';

interface InteractivePreviewSandboxProps {
  activeTab: PreviewTabId;
  fallbackScreenshotUrl?: string;
}

const CHART_SERIES = {
  growth: {
    '30D': {
      yLabels: ['₹1,400', '₹1,000', '₹600', '₹200', '₹0'],
      xLabels: ['Oct 1', 'Oct 8', 'Oct 15', 'Oct 22', 'Oct 29', 'Nov 5', 'Nov 12'],
      lentPath: 'M 40 160 L 120 138 Q 200 112 280 86 T 400 50',
      lentArea: 'M 40 160 L 120 138 Q 200 112 280 86 T 400 50 L 400 160 Z',
      lentProjY: 44,
      owedPath: 'M 40 160 L 160 148 Q 260 132 340 120 T 400 112',
      owedProjY: 108,
      todayLabel: 'Oct 29',
    },
    '90D': {
      yLabels: ['₹1,800', '₹1,350', '₹900', '₹450', '₹0'],
      xLabels: ['Aug 1', 'Aug 21', 'Sep 10', 'Sep 30', 'Oct 20', 'Nov 9', 'Nov 29'],
      lentPath: 'M 40 160 L 110 155 Q 190 128 270 92 T 400 40',
      lentArea: 'M 40 160 L 110 155 Q 190 128 270 92 T 400 40 L 400 160 Z',
      lentProjY: 32,
      owedPath: 'M 40 160 L 150 152 Q 250 140 320 118 T 400 106',
      owedProjY: 100,
      todayLabel: 'Oct 20',
    },
    '1Y': {
      yLabels: ['₹2,400', '₹1,800', '₹1,200', '₹600', '₹0'],
      xLabels: ['Nov', 'Jan', 'Mar', 'May', 'Jul', 'Sep', 'Nov'],
      lentPath: 'M 40 160 L 100 142 Q 180 122 260 72 T 400 28',
      lentArea: 'M 40 160 L 100 142 Q 180 122 260 72 T 400 28 L 400 160 Z',
      lentProjY: 18,
      owedPath: 'M 40 160 L 140 145 Q 240 126 330 108 T 400 94',
      owedProjY: 84,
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

const INITIAL_PEOPLE = [
  {
    id: 'p1',
    name: 'Rohan Verma',
    email: 'rohan.verma@example.com',
    lent: 12000,
    borrowed: 2000,
    net: 10000,
    trustScore: 812,
    status: 'active' as const,
  },
  {
    id: 'p2',
    name: 'Priya Sharma',
    email: 'priya.sharma@example.com',
    lent: 0,
    borrowed: 4500,
    net: -4500,
    trustScore: 785,
    status: 'active' as const,
  },
  {
    id: 'p3',
    name: 'Karan Mehta',
    email: 'karan.m@example.com',
    lent: 5000,
    borrowed: 5000,
    net: 0,
    trustScore: 840,
    status: 'settled' as const,
  },
];

const SAMPLE_DEBT_ID = '81d9115e-d237-49eb-8be5-16bb3a9ea408';

export function InteractivePreviewSandbox({
  activeTab,
  fallbackScreenshotUrl,
}: InteractivePreviewSandboxProps) {
  const svgUid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const lentGradId = `preview-lent-${svgUid}`;

  const [viewMode, setViewMode] = useState<'interactive' | 'screenshot'>('interactive');
  const [isFullSizeOpen, setIsFullSizeOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const [tickerMicro, setTickerMicro] = useState(6903);
  useEffect(() => {
    const interval = setInterval(() => {
      setTickerMicro((prev) => (prev >= 9990 ? 1000 : prev + 7));
    }, 180);
    return () => clearInterval(interval);
  }, []);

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

  const [analyticsTf, setAnalyticsTf] = useState<'1M' | '3M' | '6M' | '1Y'>('3M');

  const resetDemoState = () => {
    setActiveLedgersCount(31);
    setDashToast(null);
    setDirectoryPeople(INITIAL_PEOPLE);
    setDirectoryToast(null);
    setIsReceiptVerified(false);
    setEmailQuota(2);
    setPushQuota(3);
    setReminderDispatched(null);
    setSplitSuccess(false);
  };

  const navItems = [
    { id: 'dashboard', label: 'Home', icon: 'space_dashboard' },
    { id: 'directory', label: 'People', icon: 'group' },
    { id: 'detail', label: 'Transactions', icon: 'receipt_long' },
    { id: 'analytics', label: 'Analytics', icon: 'monitoring' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ];

  const growthData = CHART_SERIES.growth[chartDays];
  const cashflowData = CHART_SERIES.cashflow[chartDays];
  const activeAnalytics = ANALYTICS_DATA[analyticsTf];
  const activeQuota = reminderType === 'email' ? emailQuota : pushQuota;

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
                const isActive =
                  (activeTab === 'dashboard' && item.id === 'dashboard') ||
                  (activeTab === 'directory' && item.id === 'directory') ||
                  (activeTab === 'detail' && item.id === 'detail') ||
                  (activeTab === 'analytics' && item.id === 'analytics') ||
                  (activeTab === 'split' && item.id === 'dashboard') ||
                  (activeTab === 'reminders' && item.id === 'dashboard') ||
                  (activeTab === 'share' && item.id === 'detail');

                return (
                  <div
                    key={item.id}
                    className={`flex items-center gap-3 px-3 py-2 rounded-xl text-xs transition-colors ${
                      isActive
                        ? 'bg-[var(--surface-container-high)] text-[var(--primary)] font-bold'
                        : 'text-[var(--on-surface-variant)] font-medium'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[18px] shrink-0">{item.icon}</span>
                    <span>{item.label}</span>
                  </div>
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
      <div className="flex-1 min-w-0 p-4 sm:p-6 flex flex-col justify-between overflow-x-hidden space-y-5">
        {/* Top Bar Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--outline-variant)]/25">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 flex items-center justify-center text-[var(--primary)] shrink-0">
              <span className="material-symbols-outlined text-[20px]">space_dashboard</span>
            </div>
            <div className="min-w-0">
              <div className="font-heading font-bold text-base sm:text-lg text-[var(--on-surface)] tracking-tight leading-tight truncate">
                Home
              </div>
              <p className="text-xs text-[var(--on-surface-variant)] truncate">
                Your balances, pending approvals &amp; activity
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
              <Avatar name="Aayush Singh" size="xs" />
              <span className="font-semibold">Aayush Singh</span>
            </div>
          </div>
        </div>

        {/* TAB 1: DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
              {/* Net Position Card */}
              <div className="md:col-span-6 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[var(--on-surface-variant)] text-xs uppercase tracking-wider font-semibold">
                      <span className="material-symbols-outlined text-[17px] text-[var(--primary)]">
                        account_balance
                      </span>
                      <span>Net Position</span>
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

              {/* Total Lent */}
              <div className="md:col-span-3 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex items-center justify-between text-[var(--on-surface-variant)] text-xs uppercase tracking-wider font-semibold">
                    <span>Total Lent</span>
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

              {/* Total Owed */}
              <div className="md:col-span-3 rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between shadow-xs">
                <div>
                  <div className="flex items-center justify-between text-[var(--on-surface-variant)] text-xs uppercase tracking-wider font-semibold">
                    <span>Total Owed</span>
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

                  {/* Interactive SVG Chart — dynamically switches curves on Growth/Cashflow & 30D/90D/1Y */}
                  <div className="w-full h-56 relative pt-2">
                    <svg className="w-full h-full" viewBox="0 0 600 200" preserveAspectRatio="none">
                      <defs>
                        <linearGradient id={lentGradId} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#10b981" stopOpacity="0.32" />
                          <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                        </linearGradient>
                      </defs>

                      {[20, 55, 90, 125, 160].map((y, idx) => (
                        <g key={y}>
                          <line x1="46" y1={y} x2="590" y2={y} stroke="var(--outline-variant)" strokeOpacity="0.3" strokeWidth="1" />
                          <text x="40" y={y + 4} fill="var(--on-surface-variant)" fontSize="10" fontFamily="monospace" textAnchor="end">
                            {chartMode === 'growth' ? growthData.yLabels[idx] : cashflowData.yLabels[idx]}
                          </text>
                        </g>
                      ))}

                      {chartMode === 'growth' ? (
                        <>
                          <path d={growthData.lentArea} fill={`url(#${lentGradId})`} />
                          <path d={growthData.lentPath} fill="none" stroke="#10b981" strokeWidth="2.5" />
                          <line x1="400" y1={growthData.lentProjY} x2="590" y2={Math.max(12, growthData.lentProjY - 6)} stroke="#10b981" strokeWidth="2.5" strokeDasharray="5,5" />

                          <path d={growthData.owedPath} fill="none" stroke="#ef4444" strokeWidth="2" />
                          <line x1="400" y1={growthData.owedProjY} x2="590" y2={Math.max(60, growthData.owedProjY - 4)} stroke="#ef4444" strokeWidth="2" strokeDasharray="5,5" />

                          <line x1="400" y1="20" x2="400" y2="160" stroke="var(--outline)" strokeOpacity="0.5" strokeWidth="1" strokeDasharray="3,3" />
                        </>
                      ) : (
                        cashflowData.bars.map((bar, idx) => {
                          const groupX = 72 + idx * 74;
                          return (
                            <g key={idx}>
                              <rect
                                x={groupX}
                                y={160 - bar.inH}
                                width="20"
                                height={bar.inH}
                                rx="4"
                                fill="#10b981"
                                fillOpacity="0.88"
                              />
                              <rect
                                x={groupX + 24}
                                y={160 - bar.outH}
                                width="20"
                                height={bar.outH}
                                rx="4"
                                fill="#ef4444"
                                fillOpacity="0.82"
                              />
                            </g>
                          );
                        })
                      )}
                    </svg>

                    <div className="flex justify-between pl-12 pr-2 pt-1 font-mono text-[10px] text-[var(--on-surface-variant)]">
                      {(chartMode === 'growth' ? growthData.xLabels : cashflowData.xLabels).map((lbl, idx) => (
                        <span
                          key={`${lbl}-${idx}`}
                          className={
                            chartMode === 'growth' && lbl === growthData.todayLabel
                              ? 'text-[var(--primary)] font-bold'
                              : ''
                          }
                        >
                          {lbl}
                        </span>
                      ))}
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
                    <div className="font-numeric-ticker font-extrabold tracking-tight mt-2 flex items-baseline justify-center">
                      <span className="text-3xl text-teal-200 mr-1">₹</span>
                      <span className="text-6xl text-white">2</span>
                      <span className="text-2xl text-teal-200 ml-0.5">.{tickerMicro}</span>
                    </div>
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

            {dashToast && (
              <div className="p-3 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-medium flex items-center gap-2 animate-fadeIn">
                <span className="material-symbols-outlined text-[16px]">check_circle</span>
                <span>{dashToast}</span>
              </div>
            )}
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

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {directoryPeople
                .filter((p) => {
                  if (directoryFilter === 'active' && p.status !== 'active') return false;
                  if (directoryFilter === 'settled' && p.status !== 'settled') return false;
                  if (directorySearch && !p.name.toLowerCase().includes(directorySearch.toLowerCase())) return false;
                  return true;
                })
                .map((p) => (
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
                                item.id === p.id ? { ...item, net: 0, status: 'settled', lent: item.borrowed } : item
                              )
                            );
                            setDirectoryToast(`Settled net balance with ${p.name} to ₹0.`);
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
                    Lender: Satya Nayak &bull; Borrower: Rohan Verma &bull; Due in 14 days
                  </p>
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
                  Hi Rohan, this is a friendly reminder from Satya on DebtSync. A balance of ₹12,000 is coming due in 14 days.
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
                    Payment Reminder from Satya
                  </p>
                  <p className="text-xs text-[var(--on-surface-variant)] leading-snug">
                    Friendly nudge: ₹12,000 for MacBook Pro M3 share is due in 14 days. Tap to view or log a repayment.
                  </p>
                </div>
              </div>
            )}

            {reminderDispatched ? (
              <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold text-xs flex items-center justify-between gap-2">
                <span className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px]">task_alt</span>
                  <span>
                    {reminderDispatched === 'push'
                      ? 'Web Push alert sent! (Push quota updated)'
                      : 'Email reminder sent! (Email quota updated)'}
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
            ) : (
              <button
                type="button"
                disabled={activeQuota <= 0}
                onClick={handleDispatchReminder}
                className="w-full min-h-[44px] py-3 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-[0.99] transition-all shadow-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <span className="material-symbols-outlined text-[18px]">send</span>
                <span>
                  {reminderType === 'push'
                    ? `Send Web Push Alert (${pushQuota}/3 left)`
                    : `Send Email Reminder (${emailQuota}/2 left)`}
                </span>
              </button>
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
                onClick={() => {
                  navigator.clipboard?.writeText(shareUrl).catch(() => {});
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2500);
                }}
                className="px-4 min-h-[44px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-xs hover:opacity-90 active:scale-95 transition-all shadow-xs flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <span className="material-symbols-outlined text-[16px]">{copied ? 'check' : 'content_copy'}</span>
                <span>{copied ? 'Copied' : 'Copy'}</span>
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
                { name: 'You (Payer)', share: Math.round(splitTotal / 3), badge: 'Paid full bill' },
                { name: 'Rohan Verma', share: Math.round(splitTotal / 3), badge: 'Owes you' },
                { name: 'Priya Sharma', share: Math.round(splitTotal / 3), badge: 'Owes you' },
              ].map((p, i) => (
                <div
                  key={i}
                  className="p-3.5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex items-center justify-between"
                >
                  <div className="flex items-center gap-3">
                    <Avatar name={p.name} size="sm" />
                    <div>
                      <div className="font-heading font-bold text-xs text-[var(--on-surface)]">{p.name}</div>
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
            <span className="truncate">debt-sync.satya-nayak.dev/dash</span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 ml-auto md:ml-0">
            <button
              type="button"
              onClick={resetDemoState}
              title="Reset demo state"
              className="px-2.5 min-h-[32px] rounded-lg text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container-high)] text-xs font-semibold transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]">restart_alt</span>
              <span>Reset</span>
            </button>

            <button
              type="button"
              onClick={() => setIsFullSizeOpen(true)}
              title="Open full-size interactive preview"
              className="px-2.5 min-h-[32px] rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/35 text-[var(--primary)] hover:bg-[var(--surface-container-low)] text-xs font-semibold transition-colors flex items-center gap-1 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[15px]">open_in_full</span>
              <span>Expand</span>
            </button>

            {fallbackScreenshotUrl && (
              <div className="flex bg-[var(--surface-container-high)] p-0.5 rounded-lg border border-[var(--outline-variant)]/25 text-xs">
                <button
                  type="button"
                  onClick={() => setViewMode('interactive')}
                  className={`px-2.5 min-h-[28px] rounded-md transition-all font-semibold cursor-pointer ${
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
                  className={`px-2.5 min-h-[28px] rounded-md transition-all font-semibold cursor-pointer ${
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
