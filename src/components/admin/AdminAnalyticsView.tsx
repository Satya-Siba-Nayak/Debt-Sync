'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Chart,
  LineController,
  BarController,
  DoughnutController,
  LineElement,
  BarElement,
  ArcElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js';
import type { Debt, Payment, Profile } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  isVerifiedEffectivePayment,
  round2,
} from '@/lib/utils/interest';
import { calculateTrustScore } from '@/lib/utils/trust-score';
import { isUPIMethod } from '@/lib/utils/upi-link';
import { Avatar } from '@/components/ui/Avatar';

Chart.register(
  LineController,
  BarController,
  DoughnutController,
  LineElement,
  BarElement,
  ArcElement,
  PointElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Filler
);

const SYSTEM_PURGED_USER_ID = '00000000-0000-0000-0000-000000000001';

interface AdminAnalyticsViewProps {
  debts: Debt[];
  payments: Payment[];
  profiles: Profile[];
  currency?: string;
}

function isDisputedPayment(p: Payment): boolean {
  return (
    (p.is_verified === false && p.verified_at != null) ||
    (typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
  );
}

export function AdminAnalyticsView({
  debts = [],
  payments = [],
  profiles = [],
  currency = 'inr',
}: AdminAnalyticsViewProps) {
  const volumeChartRef = useRef<HTMLCanvasElement | null>(null);
  const volumeChartInstance = useRef<Chart | null>(null);

  const statusChartRef = useRef<HTMLCanvasElement | null>(null);
  const statusChartInstance = useRef<Chart | null>(null);

  const methodChartRef = useRef<HTMLCanvasElement | null>(null);
  const methodChartInstance = useRef<Chart | null>(null);

  const [timeRange, setTimeRange] = useState<'3M' | '6M' | '1Y'>('6M');
  const [statusMetricMode, setStatusMetricMode] = useState<'volume' | 'count'>('volume');
  const [themeKey, setThemeKey] = useState(0);
  const [nowMs] = useState(() => Date.now());

  useEffect(() => {
    const handleThemeChange = () => setThemeKey((k) => k + 1);
    window.addEventListener('debtsync:theme_change', handleThemeChange);
    return () => window.removeEventListener('debtsync:theme_change', handleThemeChange);
  }, []);

  const activeProfiles = useMemo(
    () => profiles.filter((p) => p.id !== SYSTEM_PURGED_USER_ID && !p.is_purged),
    [profiles]
  );

  const activeUserIds = useMemo(() => new Set(activeProfiles.map((p) => p.id)), [activeProfiles]);

  // Exclude purged and declined agreements from volume & KPIs
  const validDebts = useMemo(
    () =>
      debts.filter(
        (d) =>
          activeUserIds.has(d.lender_id) &&
          activeUserIds.has(d.borrower_id) &&
          !isDebtPurgedByAdmin(d) &&
          d.status !== 'purged' &&
          d.status !== 'declined'
      ),
    [debts, activeUserIds]
  );

  const validDebtIds = useMemo(() => new Set(validDebts.map((d) => d.id)), [validDebts]);

  const validPayments = useMemo(
    () =>
      payments.filter(
        (p) => validDebtIds.has(p.debt_id) && p.paid_by != null && activeUserIds.has(p.paid_by)
      ),
    [payments, validDebtIds, activeUserIds]
  );

  const validPaymentsByDebt = useMemo(
    () => groupPaymentsByDebt(validPayments),
    [validPayments]
  );

  const metrics = useMemo(() => {
    let totalPrincipalVolume = 0;
    let settledPrincipalVolume = 0;
    let activePrincipalVolume = 0;
    let pendingPrincipalVolume = 0;
    let disputedPrincipalVolume = 0;

    let settledCount = 0;
    let activeCount = 0;
    let pendingCount = 0;
    let disputedCount = 0;
    let totalOutstandingVolume = 0;

    const settlementDaysList: number[] = [];
    const debtsByUser = new Map<string, Debt[]>();
    const emptyPayments: Payment[] = [];

    for (let i = 0; i < validDebts.length; i++) {
      const d = validDebts[i];
      const pAmt = Number(d.principal) || 0;
      totalPrincipalVolume += pAmt;

      let lBucket = debtsByUser.get(d.lender_id);
      if (!lBucket) {
        lBucket = [];
        debtsByUser.set(d.lender_id, lBucket);
      }
      lBucket.push(d);
      if (d.borrower_id !== d.lender_id) {
        let bBucket = debtsByUser.get(d.borrower_id);
        if (!bBucket) {
          bBucket = [];
          debtsByUser.set(d.borrower_id, bBucket);
        }
        bBucket.push(d);
      }

      if (d.status === 'settled') {
        settledCount++;
        settledPrincipalVolume += pAmt;
        const createdDate = Date.parse(d.created_at);
        const settledDate = d.settled_at ? Date.parse(d.settled_at) : createdDate;
        settlementDaysList.push(Math.max(0, Math.round((settledDate - createdDate) / (1000 * 60 * 60 * 24))));
      } else if (d.status === 'active') {
        activeCount++;
        activePrincipalVolume += pAmt;
      } else if (d.status === 'pending') {
        pendingCount++;
        pendingPrincipalVolume += pAmt;
      } else if (d.status === 'disputed') {
        disputedCount++;
        disputedPrincipalVolume += pAmt;
      }

      if (d.status === 'active' || d.status === 'disputed') {
        const dPayments = validPaymentsByDebt.get(d.id) ?? emptyPayments;
        totalOutstandingVolume += calculateDebtBalance(d, dPayments, nowMs).currentBalance;
      }
    }

    let totalRepaymentsVolume = 0;
    let pendingRepaymentsVolume = 0;
    let unverifiedPaymentsCount = 0;
    for (let i = 0; i < validPayments.length; i++) {
      const p = validPayments[i];
      const amt = Number(p.amount) || 0;
      if (isVerifiedEffectivePayment(p)) {
        totalRepaymentsVolume += amt;
      } else if (!p.is_verified && !isDisputedPayment(p)) {
        pendingRepaymentsVolume += amt;
        unverifiedPaymentsCount++;
      }
    }

    const avgSettlementDays =
      settlementDaysList.length > 0
        ? Math.round(
            (settlementDaysList.reduce((a, b) => a + b, 0) / settlementDaysList.length) * 10
          ) / 10
        : 0;

    const totalResolvedOrActive = settledCount + activeCount;
    const settlementRate =
      totalResolvedOrActive > 0 ? Math.round((settledCount / totalResolvedOrActive) * 100) : 0;

    const recoveryRatio =
      totalPrincipalVolume > 0
        ? Math.min(100, Math.round((totalRepaymentsVolume / totalPrincipalVolume) * 100))
        : null;

    let scoredSum = 0;
    let scoredCount = 0;
    let isolatedCount = 0;
    for (let i = 0; i < activeProfiles.length; i++) {
      const p = activeProfiles[i];
      if (p.is_isolated) isolatedCount++;
      const uDebts = debtsByUser.get(p.id) ?? [];
      const uPayments: Payment[] = [];
      for (let j = 0; j < uDebts.length; j++) {
        const dp = validPaymentsByDebt.get(uDebts[j].id);
        if (dp) {
          for (let k = 0; k < dp.length; k++) uPayments.push(dp[k]);
        }
      }
      const score = calculateTrustScore(uDebts, uPayments, p.id, {
        isIsolated: p.is_isolated,
        isVerified: p.is_verified,
      }).score;
      if (score > 0) {
        scoredSum += score;
        scoredCount++;
      }
    }
    const avgTrustScore = scoredCount > 0 ? Math.round(scoredSum / scoredCount) : -1;

    const avgLoanSize =
      validDebts.length > 0 ? Math.round(totalPrincipalVolume / validDebts.length) : 0;

    return {
      totalPrincipalVolume: round2(totalPrincipalVolume),
      settledPrincipalVolume: round2(settledPrincipalVolume),
      activePrincipalVolume: round2(activePrincipalVolume),
      pendingPrincipalVolume: round2(pendingPrincipalVolume),
      disputedPrincipalVolume: round2(disputedPrincipalVolume),
      totalOutstandingVolume: round2(totalOutstandingVolume),
      totalRepaymentsVolume: round2(totalRepaymentsVolume),
      pendingRepaymentsVolume: round2(pendingRepaymentsVolume),
      settledCount,
      activeCount,
      pendingCount,
      disputedCount,
      totalDebts: validDebts.length,
      avgSettlementDays,
      settlementRate,
      recoveryRatio,
      avgTrustScore,
      avgLoanSize,
      unverifiedPaymentsCount,
      activeUsersCount: activeProfiles.length,
      isolatedCount,
    };
  }, [validDebts, validPayments, validPaymentsByDebt, activeProfiles, nowMs]);

  const monthlyData = useMemo(() => {
    const numMonths = timeRange === '3M' ? 3 : timeRange === '6M' ? 6 : 12;
    const now = new Date();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const baseMonthIndex = now.getFullYear() * 12 + now.getMonth() - (numMonths - 1);

    const labels = new Array<string>(numMonths);
    const lendingBuckets = new Float64Array(numMonths);
    const repaymentBuckets = new Float64Array(numMonths);

    for (let i = 0; i < numMonths; i++) {
      const mDate = new Date(now.getFullYear(), now.getMonth() - (numMonths - 1 - i), 1);
      labels[i] = `${monthNames[mDate.getMonth()]} ${String(mDate.getFullYear()).slice(-2)}`;
    }

    for (let i = 0; i < validDebts.length; i++) {
      const d = validDebts[i];
      const dt = new Date(d.created_at);
      const idx = dt.getFullYear() * 12 + dt.getMonth() - baseMonthIndex;
      if (idx >= 0 && idx < numMonths) {
        lendingBuckets[idx] += Number(d.principal) || 0;
      }
    }

    for (let i = 0; i < validPayments.length; i++) {
      const p = validPayments[i];
      if (!isVerifiedEffectivePayment(p)) continue;
      const dt = new Date(p.created_at);
      const idx = dt.getFullYear() * 12 + dt.getMonth() - baseMonthIndex;
      if (idx >= 0 && idx < numMonths) {
        repaymentBuckets[idx] += Number(p.amount) || 0;
      }
    }

    const lendingVolume = new Array<number>(numMonths);
    const repaymentsVolume = new Array<number>(numMonths);
    const netVolume = new Array<number>(numMonths);
    for (let i = 0; i < numMonths; i++) {
      const lent = Math.round(lendingBuckets[i]);
      const repaid = Math.round(repaymentBuckets[i]);
      lendingVolume[i] = lent;
      repaymentsVolume[i] = repaid;
      netVolume[i] = Math.round(lendingBuckets[i] - repaymentBuckets[i]);
    }

    return { labels, lendingVolume, repaymentsVolume, netVolume };
  }, [validDebts, validPayments, timeRange]);

  // Verified settlement volume ONLY
  const paymentMethodsData = useMemo(() => {
    let upiVolume = 0;
    let upiCount = 0;
    let bankVolume = 0;
    let bankCount = 0;
    let cashVolume = 0;
    let cashCount = 0;
    let otherVolume = 0;
    let otherCount = 0;

    for (const p of validPayments) {
      if (!isVerifiedEffectivePayment(p)) continue;
      const amt = Number(p.amount) || 0;
      const m = (p.payment_method || '').toLowerCase();

      if (
        isUPIMethod(m) ||
        m.includes('upi') ||
        m.includes('gpay') ||
        m.includes('phonepe') ||
        m.includes('paytm')
      ) {
        upiVolume += amt;
        upiCount++;
      } else if (m.includes('bank') || m.includes('neft') || m.includes('imps') || m.includes('transfer')) {
        bankVolume += amt;
        bankCount++;
      } else if (m.includes('cash')) {
        cashVolume += amt;
        cashCount++;
      } else {
        otherVolume += amt;
        otherCount++;
      }
    }

    return {
      channels: [
        { label: 'UPI (GPay/PhonePe/Paytm)', volume: Math.round(upiVolume), count: upiCount, color: '#0891b2' },
        { label: 'Bank Transfer', volume: Math.round(bankVolume), count: bankCount, color: '#2563eb' },
        { label: 'Cash', volume: Math.round(cashVolume), count: cashCount, color: '#059669' },
        { label: 'Other', volume: Math.round(otherVolume), count: otherCount, color: '#7c3aed' },
      ],
    };
  }, [validPayments]);

  const topCounterparties = useMemo(() => {
    const map = new Map<
      string,
      { profile: Profile; lentVolume: number; repaidVolume: number; settledCount: number }
    >();

    for (const p of activeProfiles) {
      map.set(p.id, { profile: p, lentVolume: 0, repaidVolume: 0, settledCount: 0 });
    }

    for (const d of validDebts) {
      const pAmt = Number(d.principal) || 0;
      const lenderEntry = map.get(d.lender_id);
      if (lenderEntry) {
        lenderEntry.lentVolume += pAmt;
        if (d.status === 'settled') lenderEntry.settledCount++;
      }
      const borrowerEntry = map.get(d.borrower_id);
      if (borrowerEntry && d.status === 'settled') {
        borrowerEntry.settledCount++;
      }
    }

    for (const p of validPayments) {
      if (!isVerifiedEffectivePayment(p) || !p.paid_by) continue;
      const payerEntry = map.get(p.paid_by);
      if (payerEntry) payerEntry.repaidVolume += Number(p.amount) || 0;
    }

    return Array.from(map.values())
      .filter((e) => e.lentVolume > 0 || e.repaidVolume > 0 || e.settledCount > 0)
      .sort((a, b) => b.lentVolume + b.repaidVolume - (a.lentVolume + a.repaidVolume))
      .slice(0, 5);
  }, [activeProfiles, validDebts, validPayments]);

  // Chart 1: Volume Trend
  useEffect(() => {
    if (!volumeChartRef.current) return;
    const ctx = volumeChartRef.current.getContext('2d');
    if (!ctx) return;

    if (volumeChartInstance.current) {
      volumeChartInstance.current.destroy();
      volumeChartInstance.current = null;
    }

    const isDark = document.documentElement.classList.contains('dark');
    const gridColor = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)';
    const textColor = isDark ? '#94a3b8' : '#475569';
    const tooltipBg = isDark ? '#0f172a' : '#ffffff';
    const tooltipText = isDark ? '#f8fafc' : '#0f172a';
    const tooltipBorder = isDark ? '#334155' : '#cbd5e1';

    const gradLent = ctx.createLinearGradient(0, 0, 0, 260);
    gradLent.addColorStop(0, 'rgba(6, 182, 212, 0.35)');
    gradLent.addColorStop(1, 'rgba(6, 182, 212, 0.01)');

    const gradRepaid = ctx.createLinearGradient(0, 0, 0, 260);
    gradRepaid.addColorStop(0, 'rgba(16, 185, 129, 0.35)');
    gradRepaid.addColorStop(1, 'rgba(16, 185, 129, 0.01)');

    volumeChartInstance.current = new Chart(ctx, {
      type: 'line',
      data: {
        labels: monthlyData.labels,
        datasets: [
          {
            label: 'New Debt Issued',
            data: monthlyData.lendingVolume,
            borderColor: '#0891b2',
            backgroundColor: gradLent,
            fill: true,
            borderWidth: 2.5,
            tension: 0.35,
            pointRadius: 4,
            pointHoverRadius: 6,
            pointBackgroundColor: '#0891b2',
          },
          {
            label: 'Repayments Verified',
            data: monthlyData.repaymentsVolume,
            borderColor: '#059669',
            backgroundColor: gradRepaid,
            fill: true,
            borderWidth: 2.5,
            tension: 0.35,
            pointRadius: 4,
            pointHoverRadius: 6,
            pointBackgroundColor: '#059669',
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              color: textColor,
              font: { family: 'Plus Jakarta Sans, system-ui, sans-serif', size: 11 },
            },
          },
          tooltip: {
            backgroundColor: tooltipBg,
            titleColor: tooltipText,
            bodyColor: tooltipText,
            borderColor: tooltipBorder,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 10,
            callbacks: {
              label: (c) => ` ${c.dataset.label}: ${formatCurrency(Number(c.parsed.y) || 0, currency)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, ui-monospace, monospace', size: 10 },
            },
          },
          y: {
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, ui-monospace, monospace', size: 10 },
              callback: (val) => formatCurrency(Number(val) || 0, currency),
            },
          },
        },
      },
    });

    return () => {
      if (volumeChartInstance.current) {
        volumeChartInstance.current.destroy();
        volumeChartInstance.current = null;
      }
    };
  }, [monthlyData, themeKey, currency]);

  // Chart 2: Status Doughnut
  useEffect(() => {
    if (!statusChartRef.current) return;
    const ctx = statusChartRef.current.getContext('2d');
    if (!ctx) return;

    if (statusChartInstance.current) {
      statusChartInstance.current.destroy();
      statusChartInstance.current = null;
    }

    const isDark = document.documentElement.classList.contains('dark');
    const tooltipBg = isDark ? '#0f172a' : '#ffffff';
    const tooltipText = isDark ? '#f8fafc' : '#0f172a';
    const tooltipBorder = isDark ? '#334155' : '#cbd5e1';

    const values =
      statusMetricMode === 'volume'
        ? [
            metrics.settledPrincipalVolume,
            metrics.activePrincipalVolume,
            metrics.pendingPrincipalVolume,
            metrics.disputedPrincipalVolume,
          ]
        : [metrics.settledCount, metrics.activeCount, metrics.pendingCount, metrics.disputedCount];

    const totalVal = values.reduce((a, b) => a + b, 0);
    statusChartInstance.current = new Chart(ctx, {
      type: 'doughnut',
      data: {
        labels:
          totalVal > 0
            ? ['Settled', 'Active', 'Pending', 'Disputed']
            : ['No Agreements'],
        datasets: [
          {
            data: totalVal > 0 ? values : [1],
            backgroundColor:
              totalVal > 0 ? ['#059669', '#0891b2', '#d97706', '#dc2626'] : ['rgba(148, 163, 184, 0.25)'],
            borderWidth: 2,
            borderColor: isDark ? '#121820' : '#ffffff',
            hoverOffset: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '72%',
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tooltipBg,
            titleColor: tooltipText,
            bodyColor: tooltipText,
            borderColor: tooltipBorder,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 10,
            callbacks: {
              label: (c) => {
                if (totalVal === 0) return ' No recorded transactions';
                const v = Number(c.parsed) || 0;
                if (statusMetricMode === 'volume') {
                  return ` ${c.label}: ${formatCurrency(v, currency)} (${Math.round((v / totalVal) * 100)}%)`;
                }
                return ` ${c.label}: ${v} agreements (${Math.round((v / totalVal) * 100)}%)`;
              },
            },
          },
        },
      },
    });

    return () => {
      if (statusChartInstance.current) {
        statusChartInstance.current.destroy();
        statusChartInstance.current = null;
      }
    };
  }, [metrics, statusMetricMode, themeKey, currency]);

  // Chart 3: Verified Payment Channels Bar Chart
  useEffect(() => {
    if (!methodChartRef.current) return;
    const ctx = methodChartRef.current.getContext('2d');
    if (!ctx) return;

    if (methodChartInstance.current) {
      methodChartInstance.current.destroy();
      methodChartInstance.current = null;
    }

    const isDark = document.documentElement.classList.contains('dark');
    const gridColor = isDark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(0, 0, 0, 0.06)';
    const textColor = isDark ? '#94a3b8' : '#475569';
    const tooltipBg = isDark ? '#0f172a' : '#ffffff';
    const tooltipText = isDark ? '#f8fafc' : '#0f172a';
    const tooltipBorder = isDark ? '#334155' : '#cbd5e1';

    methodChartInstance.current = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: paymentMethodsData.channels.map((c) => c.label),
        datasets: [
          {
            data: paymentMethodsData.channels.map((c) => c.volume),
            backgroundColor: paymentMethodsData.channels.map((c) => c.color),
            borderRadius: 8,
            borderSkipped: false,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: tooltipBg,
            titleColor: tooltipText,
            bodyColor: tooltipText,
            borderColor: tooltipBorder,
            borderWidth: 1,
            padding: 10,
            cornerRadius: 10,
            callbacks: {
              label: (c) => ` Verified Volume: ${formatCurrency(Number(c.parsed.x) || 0, currency)}`,
            },
          },
        },
        scales: {
          x: {
            grid: { color: gridColor },
            ticks: {
              color: textColor,
              font: { family: 'JetBrains Mono, ui-monospace, monospace', size: 10 },
              callback: (val) => formatCurrency(Number(val) || 0, currency),
            },
          },
          y: {
            grid: { display: false },
            ticks: {
              color: textColor,
              font: { family: 'Plus Jakarta Sans, system-ui, sans-serif', size: 11 },
            },
          },
        },
      },
    });

    return () => {
      if (methodChartInstance.current) {
        methodChartInstance.current.destroy();
        methodChartInstance.current = null;
      }
    };
  }, [paymentMethodsData, themeKey, currency]);

  return (
    <div className="space-y-6 font-sans">
      {/* Scope Header */}
      <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-cyan-500/10 via-indigo-500/5 to-transparent border border-cyan-500/20 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-cyan-500/15 text-cyan-700 dark:text-cyan-400 flex items-center justify-center shrink-0">
            <span className="material-symbols-outlined text-[22px]">verified</span>
          </div>
          <div>
            <h3 className="font-bold text-sm sm:text-base text-[var(--on-surface)] flex items-center gap-2 flex-wrap">
              <span>Platform Financial Analytics</span>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/15 text-cyan-700 dark:text-cyan-400 border border-cyan-500/30">
                Active Accounts Only
              </span>
            </h3>
            <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
              Excludes purged, declined, and tombstone records for accurate ledger metrics.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap text-xs">
          <div className="px-3 py-1.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
            <span className="text-[var(--on-surface-variant)]">Users: </span>
            <span className="font-mono tabular-nums font-bold text-cyan-700 dark:text-cyan-400">
              {metrics.activeUsersCount}
            </span>
          </div>
          <div className="px-3 py-1.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
            <span className="text-[var(--on-surface-variant)]">Loans: </span>
            <span className="font-mono tabular-nums font-bold text-indigo-700 dark:text-indigo-400">
              {metrics.totalDebts}
            </span>
          </div>
          <div className="px-3 py-1.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
            <span className="text-[var(--on-surface-variant)]">Settled: </span>
            <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
              {metrics.settledCount}
            </span>
          </div>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
        <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-emerald-500/20 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
              Settled Volume
            </span>
            <span className="material-symbols-outlined text-[18px] text-emerald-700 dark:text-emerald-400">
              task_alt
            </span>
          </div>
          <div className="font-mono tabular-nums text-xl font-bold text-emerald-700 dark:text-emerald-400">
            {formatCurrency(metrics.settledPrincipalVolume, currency)}
          </div>
          <div className="text-[11px] text-[var(--on-surface-variant)] flex items-center justify-between">
            <span>{metrics.settledCount} settled</span>
            <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-bold">
              {metrics.settledCount + metrics.activeCount > 0 ? `${metrics.settlementRate}%` : '—'}
            </span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-cyan-500/20 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-cyan-700 dark:text-cyan-400 font-semibold">
              Active Outstanding
            </span>
            <span className="material-symbols-outlined text-[18px] text-cyan-700 dark:text-cyan-400">
              sync_alt
            </span>
          </div>
          <div className="font-mono tabular-nums text-xl font-bold text-[var(--on-surface)]">
            {formatCurrency(metrics.totalOutstandingVolume, currency)}
          </div>
          <div className="text-[11px] text-[var(--on-surface-variant)] flex items-center justify-between">
            <span>{metrics.activeCount} active</span>
            <span className="text-cyan-700 dark:text-cyan-400 font-semibold">Open</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--on-surface-variant)] font-semibold">
              Verified Repayments
            </span>
            <span className="material-symbols-outlined text-[18px] text-emerald-700 dark:text-emerald-400">
              payments
            </span>
          </div>
          <div className="font-mono tabular-nums text-xl font-bold text-[var(--on-surface)]">
            {formatCurrency(metrics.totalRepaymentsVolume, currency)}
          </div>
          <div className="text-[11px] text-[var(--on-surface-variant)] flex items-center justify-between">
            <span>Recovery</span>
            <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400 font-bold">
              {metrics.recoveryRatio !== null ? `${metrics.recoveryRatio}%` : '—'}
            </span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--on-surface-variant)] font-semibold">
              Settlement Speed
            </span>
            <span className="material-symbols-outlined text-[18px] text-amber-700 dark:text-amber-400">
              speed
            </span>
          </div>
          <div className="font-mono tabular-nums text-xl font-bold text-[var(--on-surface)]">
            {metrics.settledCount > 0 ? (
              <>
                {metrics.avgSettlementDays}{' '}
                <span className="text-xs font-sans font-normal text-[var(--on-surface-variant)]">days</span>
              </>
            ) : (
              '—'
            )}
          </div>
          <div className="text-[11px] text-[var(--on-surface-variant)]">Avg days to settle</div>
        </div>

        <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--on-surface-variant)] font-semibold">
              Total Principal
            </span>
            <span className="material-symbols-outlined text-[18px] text-indigo-700 dark:text-indigo-400">
              account_balance_wallet
            </span>
          </div>
          <div className="font-mono tabular-nums text-xl font-bold text-[var(--on-surface)]">
            {formatCurrency(metrics.totalPrincipalVolume, currency)}
          </div>
          <div className="text-[11px] text-[var(--on-surface-variant)]">
            Avg:{' '}
            <span className="font-mono tabular-nums">
              {formatCurrency(metrics.avgLoanSize, currency)}
            </span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[var(--surface-container-lowest)] border border-purple-500/20 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-purple-700 dark:text-purple-300 font-semibold">
              Avg Trust Score
            </span>
            <span className="material-symbols-outlined text-[18px] text-purple-700 dark:text-purple-300">
              shield
            </span>
          </div>
          <div className="font-mono tabular-nums text-xl font-bold text-purple-700 dark:text-purple-300">
            {metrics.avgTrustScore > 0 ? (
              <>
                {metrics.avgTrustScore}{' '}
                <span className="text-xs font-normal text-[var(--on-surface-variant)]">/ 850</span>
              </>
            ) : (
              <span className="font-sans text-[var(--on-surface-variant)]">New</span>
            )}
          </div>
          <div className="text-[11px] text-[var(--on-surface-variant)] flex items-center justify-between">
            <span>{metrics.disputedCount} disputed</span>
            <span className="text-purple-700 dark:text-purple-300 font-semibold">
              {metrics.isolatedCount} isolated
            </span>
          </div>
        </div>
      </div>

      {/* Main Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h4 className="font-bold text-sm text-[var(--on-surface)]">
                Platform Cashflow &amp; Lending Volume
              </h4>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                New loans issued vs verified repayments
              </p>
            </div>
            <div className="flex items-center gap-1 bg-[var(--surface-container)] p-1 rounded-xl self-start sm:self-auto text-xs">
              {(['3M', '6M', '1Y'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setTimeRange(r)}
                  className={`px-3 py-1 rounded-lg font-mono font-bold transition-all cursor-pointer ${
                    timeRange === r
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-sm'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="h-64 sm:h-72 w-full relative">
            <canvas ref={volumeChartRef} />
          </div>

          <div className="pt-2 border-t border-[var(--outline-variant)]/20 grid grid-cols-3 gap-2 text-center text-xs">
            <div>
              <span className="text-[11px] text-[var(--on-surface-variant)] block">Issued</span>
              <span className="font-mono tabular-nums font-bold text-cyan-700 dark:text-cyan-400">
                {formatCurrency(
                  monthlyData.lendingVolume.reduce((a, b) => a + b, 0),
                  currency
                )}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-[var(--on-surface-variant)] block">Repaid</span>
              <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400">
                {formatCurrency(
                  monthlyData.repaymentsVolume.reduce((a, b) => a + b, 0),
                  currency
                )}
              </span>
            </div>
            <div>
              <span className="text-[11px] text-[var(--on-surface-variant)] block">Net Flow</span>
              <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                {formatCurrency(
                  monthlyData.netVolume.reduce((a, b) => a + b, 0),
                  currency
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h4 className="font-bold text-sm text-[var(--on-surface)]">Status Breakdown</h4>
              <div className="flex items-center gap-1 bg-[var(--surface-container)] p-0.5 rounded-lg text-[11px]">
                <button
                  type="button"
                  onClick={() => setStatusMetricMode('volume')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    statusMetricMode === 'volume'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] font-semibold'
                      : 'text-[var(--on-surface-variant)]'
                  }`}
                >
                  Volume
                </button>
                <button
                  type="button"
                  onClick={() => setStatusMetricMode('count')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    statusMetricMode === 'count'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] font-semibold'
                      : 'text-[var(--on-surface-variant)]'
                  }`}
                >
                  Count
                </button>
              </div>
            </div>
          </div>

          <div className="relative h-48 w-full flex items-center justify-center my-2">
            <canvas ref={statusChartRef} />
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="font-mono tabular-nums font-extrabold text-xl text-[var(--on-surface)]">
                {metrics.settledCount + metrics.activeCount > 0 ? `${metrics.settlementRate}%` : '—'}
              </span>
              <span className="text-[10px] text-[var(--on-surface-variant)] font-medium">
                Settled Rate
              </span>
            </div>
          </div>

          <div className="space-y-1.5 text-xs pt-2 border-t border-[var(--outline-variant)]/20">
            <div className="flex items-center justify-between text-emerald-700 dark:text-emerald-400">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
                Settled
              </span>
              <span className="font-mono tabular-nums font-bold">
                {statusMetricMode === 'volume'
                  ? formatCurrency(metrics.settledPrincipalVolume, currency)
                  : metrics.settledCount}
              </span>
            </div>
            <div className="flex items-center justify-between text-cyan-700 dark:text-cyan-400">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-cyan-600 inline-block" />
                Active
              </span>
              <span className="font-mono tabular-nums font-bold">
                {statusMetricMode === 'volume'
                  ? formatCurrency(metrics.activePrincipalVolume, currency)
                  : metrics.activeCount}
              </span>
            </div>
            <div className="flex items-center justify-between text-amber-700 dark:text-amber-400">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-amber-600 inline-block" />
                Pending
              </span>
              <span className="font-mono tabular-nums font-bold">
                {statusMetricMode === 'volume'
                  ? formatCurrency(metrics.pendingPrincipalVolume, currency)
                  : metrics.pendingCount}
              </span>
            </div>
            {metrics.disputedCount > 0 && (
              <div className="flex items-center justify-between text-red-600 dark:text-red-400">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" />
                  Disputed
                </span>
                <span className="font-mono tabular-nums font-bold">
                  {statusMetricMode === 'volume'
                    ? formatCurrency(metrics.disputedPrincipalVolume, currency)
                    : metrics.disputedCount}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Secondary Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-4">
          <div>
            <h4 className="font-bold text-sm text-[var(--on-surface)] flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-cyan-700 dark:text-cyan-400">
                qr_code_2
              </span>
              <span>Verified Settlement Methods</span>
            </h4>
            <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
              Verified repayment volume split across payment channels
            </p>
          </div>

          <div className="h-44 w-full relative">
            <canvas ref={methodChartRef} />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[var(--outline-variant)]/20 text-[11px]">
            {paymentMethodsData.channels.map((c) => (
              <div key={c.label} className="p-2.5 rounded-xl bg-[var(--surface-container)] space-y-0.5">
                <span className="text-[10px] text-[var(--on-surface-variant)] block truncate">
                  {c.label}
                </span>
                <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] block">
                  {formatCurrency(c.volume, currency)}
                </span>
                <span className="font-mono tabular-nums text-[10px] text-[var(--on-surface-variant)]">
                  {c.count} txns
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-sm space-y-4 flex flex-col justify-between">
          <div>
            <h4 className="font-bold text-sm text-[var(--on-surface)] flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-purple-700 dark:text-purple-300">
                group
              </span>
              <span>Top Active Participants</span>
            </h4>
            <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
              Highest-volume accounts with verified settlements
            </p>
          </div>

          <div className="divide-y divide-[var(--outline-variant)]/15 text-xs">
            {topCounterparties.length === 0 ? (
              <div className="py-8 text-center text-[var(--on-surface-variant)]">
                No active transactions yet.
              </div>
            ) : (
              topCounterparties.map(({ profile, lentVolume, repaidVolume, settledCount }) => (
                <div key={profile.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Avatar
                      src={profile.avatar_url}
                      name={profile.full_name || profile.email}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <span className="font-semibold text-[var(--on-surface)] block truncate">
                        {profile.full_name || profile.email}
                      </span>
                      <span className="text-[11px] text-[var(--on-surface-variant)] block truncate">
                        {profile.email}
                      </span>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] block">
                      {formatCurrency(lentVolume + repaidVolume, currency)}
                    </span>
                    <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium block">
                      {settledCount} settled
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-between text-xs">
            <span className="text-purple-700 dark:text-purple-300 font-medium">
              Platform Recovery Ratio
            </span>
            <span className="font-mono tabular-nums font-bold text-purple-700 dark:text-purple-300">
              {metrics.recoveryRatio !== null ? `${metrics.recoveryRatio}% Recovered` : '—'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
