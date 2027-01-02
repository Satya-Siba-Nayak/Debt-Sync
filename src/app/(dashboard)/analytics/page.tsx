'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Debt, Payment } from '@/lib/types/database';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  isVerifiedEffectivePayment,
  round2,
  SETTLEMENT_TOLERANCE,
} from '@/lib/utils/interest';
import { formatCurrency, formatMultiCurrencySummary } from '@/lib/utils/currency';
import { getDueDateInfo } from '@/lib/utils/due-date';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import {
  ensureRealtimeManager,
  fetchLedgerShared,
  fetchUserSettingsShared,
  getMemoryLedgerCache,
  hydrateLedgerFromSession,
} from '@/lib/stores/ledger-store';
import { SkeletonBalanceCards } from '@/components/ui/Skeleton';
import {
  calculateTrustScore,
  fetchServerTrustScore,
  getCachedServerTrustScore,
  TrustScoreBreakdown,
} from '@/lib/utils/trust-score';
import { PAYMENT_METHOD_LABELS, isUPIMethod, PRIMARY_PAYMENT_METHODS } from '@/lib/utils/upi-link';
import { exportUserDataToCSV } from '@/lib/utils/export-csv';
import { useToast } from '@/components/ui/ToastProvider';
import { triggerHaptic } from '@/lib/utils/haptics';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';

const CashflowChart = dynamic(
  () => import('@/components/dashboard/CashflowChart').then((m) => m.CashflowChart),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 border border-[var(--outline-variant)]/30 shadow-sm h-[340px] animate-pulse" />
    ),
  }
);

/**
 * Parses a YYYY-MM-DD (or ISO timestamp) into a local calendar midnight Date
 * to prevent UTC midnight timezone shift bugs across maturity forecast buckets.
 */
function parseLocalCalendarDate(dateStr: string): Date | null {
  const cleanDateStr = dateStr.trim().split('T')[0];
  const parts = cleanDateStr.split('-').map(Number);
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

export default function AnalyticsPage() {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const [nowMs, setNowMs] = useState<number>(0);

  const [initialCache] = useState(() => getMemoryLedgerCache());
  const [loading, setLoading] = useState(!initialCache);
  const [currency, setCurrency] = useState(initialCache?.currency || 'inr');
  const [currentUserId, setCurrentUserId] = useState<string | null>(initialCache?.userId || null);
  const [debts, setDebts] = useState<Debt[]>(initialCache?.debts || []);
  const [payments, setPayments] = useState<Payment[]>(initialCache?.payments || []);
  const [userFlags, setUserFlags] = useState<{ isIsolated?: boolean; isVerified?: boolean }>({});
  const [serverTrustBreakdown, setServerTrustBreakdown] = useState<TrustScoreBreakdown | null>(null);
  const [showTrustDetails, setShowTrustDetails] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isMoreMenuOpen) return;
    let didLock = false;
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      acquireScrollLock();
      didLock = true;
    }
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        moreMenuRef.current &&
        !moreMenuRef.current.contains(target) &&
        !moreTriggerRef.current?.contains(target)
      ) {
        setIsMoreMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
      if (didLock) releaseScrollLock();
    };
  }, [isMoreMenuOpen]);

  const fetchAnalyticsData = useCallback(
    async (options?: { maxAgeMs?: number }) => {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user) return;
        setCurrentUserId(user.id);
        ensureRealtimeManager(supabase, user.id);

        const sharedOpts = options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : undefined;

        // Run trust score RPC in parallel with shared ledger, settings, and profile flags
        const [settingsData, profileRes, ledgerData, srvTrust] = await Promise.all([
          fetchUserSettingsShared(supabase, user.id, sharedOpts).catch(() => ({
            default_currency: 'inr',
          })),
          supabase.from('profiles').select('is_isolated, is_verified').eq('id', user.id).maybeSingle(),
          fetchLedgerShared(supabase, user.id, sharedOpts),
          fetchServerTrustScore(supabase, user.id).catch(() => null),
        ]);

        const activeCurrency = (settingsData?.default_currency || ledgerData.currency || 'inr').toLowerCase();
        setCurrency(activeCurrency);

        const flags = {
          isIsolated: Boolean(profileRes.data?.is_isolated),
          isVerified: Boolean(profileRes.data?.is_verified),
        };
        setUserFlags(flags);

        const allDebts: Debt[] = ledgerData.debts;
        const allPayments: Payment[] = ledgerData.payments;
        setDebts(allDebts);
        setPayments(allPayments);

        const hasConfirmedDebt = allDebts.some(
          (d) => d.status === 'active' || d.status === 'settled' || d.status === 'disputed'
        );
        if (srvTrust && (srvTrust.isCalibrated || srvTrust.score !== -1 || !hasConfirmedDebt)) {
          setServerTrustBreakdown(srvTrust);
        } else {
          setServerTrustBreakdown(calculateTrustScore(allDebts, allPayments, user.id, flags));
        }
      } catch (err) {
        console.error('Error loading analytics:', err);
      } finally {
        setLoading(false);
      }
    },
    [supabase]
  );

  useEffect(() => {
    const initTimer = setTimeout(() => {
      setNowMs(Date.now());
      if (!initialCache) {
        const hydrated = hydrateLedgerFromSession();
        if (hydrated) {
          setCurrentUserId(hydrated.userId);
          setCurrency(hydrated.currency);
          setDebts(hydrated.debts);
          setPayments(hydrated.payments);
          setLoading(false);
          const cachedTrust = getCachedServerTrustScore(hydrated.userId);
          if (cachedTrust) setServerTrustBreakdown(cachedTrust);
        }
      } else {
        const cachedTrust = getCachedServerTrustScore(initialCache.userId);
        if (cachedTrust) setServerTrustBreakdown(cachedTrust);
      }
      void fetchAnalyticsData();
    }, 0);

    const handleRefresh = () => {
      void fetchAnalyticsData({ maxAgeMs: 0 });
    };
    const handleRtLedger = () => {
      void fetchAnalyticsData();
    };

    window.addEventListener('debtsync:refresh', handleRefresh);
    window.addEventListener('debtsync:rt_ledger', handleRtLedger);

    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('debtsync:refresh', handleRefresh);
      window.removeEventListener('debtsync:rt_ledger', handleRtLedger);
    };
  }, [fetchAnalyticsData, initialCache]);

  const handleExportCSV = async () => {
    if (!currentUserId || exportingCsv) return;
    setExportingCsv(true);
    try {
      await exportUserDataToCSV(supabase, currentUserId);
      toast.success('CSV archive downloaded.');
    } catch {
      toast.error('Could not export CSV archive.');
    } finally {
      setExportingCsv(false);
    }
  };

  const paymentsByDebt = useMemo(() => groupPaymentsByDebt(payments), [payments]);

  // Core analytics computations collapsed into a SINGLE O(D + P) pass aligned strictly with /dash:
  // - Includes 'active' and 'disputed' in active totals
  // - Excludes 'pending', 'declined', and 'purged' from interest, volume, and counterparty stats
  const analytics = useMemo(() => {
    const primaryCode = (currency || 'inr').toLowerCase();
    const emptyPayments: Payment[] = [];
    const hasClientClock = nowMs > 0;
    const asOfMs = hasClientClock ? nowMs : 0;

    const lentByCurr: Record<string, number> = {};
    const owedByCurr: Record<string, number> = {};
    const netByCurr: Record<string, number> = {};

    let totalLent = 0;
    let totalOwed = 0;
    let interestAccrued = 0;
    let borrowingInterestCost = 0;
    let simpleInterestTotal = 0;
    let compoundInterestTotal = 0;
    let totalRepaymentsReceived = 0;
    let totalRepaymentsMade = 0;
    let settledDebtsCount = 0;
    let activeLentCount = 0;
    let activeOwedCount = 0;
    let pendingCount = 0;
    let lifetimeLentPrincipal = 0;
    let lifetimeBorrowedPrincipal = 0;
    let undatedLentTotal = 0;
    let undatedOwedTotal = 0;

    const ageBuckets: Record<string, { amount: number; count: number }> = {
      '0-30d': { amount: 0, count: 0 },
      '31-60d': { amount: 0, count: 0 },
      '61-90d': { amount: 0, count: 0 },
      '91-120d': { amount: 0, count: 0 },
      '>120d': { amount: 0, count: 0 },
    };

    const datedActivePrimary: Array<{
      isLender: boolean;
      balance: number;
      due: Date;
      isOverdue: boolean;
    }> = [];

    const counterpartyMap = new Map<
      string,
      {
        id: string;
        name: string;
        email: string;
        lentBalance: number;
        owedBalance: number;
        totalPaid: number;
        totalPrincipal: number;
        activeCount: number;
        settledCount: number;
      }
    >();

    const confirmedDebtIds = new Set<string>();

    // Single pass computing each debt's balance ONCE and populating KPI, Age Distribution, Undated, and Forecast inputs
    for (let i = 0; i < debts.length; i++) {
      const d = debts[i];
      if (d.status === 'declined' || d.status === 'purged' || isDebtPurgedByAdmin(d)) {
        continue;
      }
      if (d.status === 'pending') {
        pendingCount += 1;
        continue;
      }

      confirmedDebtIds.add(d.id);
      const isSettled = d.status === 'settled';
      const isActiveOrDisputed = d.status === 'active' || d.status === 'disputed';
      if (isSettled) settledDebtsCount += 1;

      const debtPayments = paymentsByDebt.get(d.id) ?? emptyPayments;
      const calc = hasClientClock
        ? calculateDebtBalance(d, debtPayments, asOfMs)
        : {
            principal: round2(Number(d.principal) || 0),
            totalAccruedInterest: 0,
            rawAccruedInterest: 0,
            totalPaid: 0,
            currentBalance: 0,
          };
      const isLender = d.lender_id === currentUserId;
      const code = (d.currency || primaryCode).toLowerCase();

      if (isActiveOrDisputed && calc.currentBalance > SETTLEMENT_TOLERANCE) {
        if (isLender) {
          lentByCurr[code] = round2((lentByCurr[code] || 0) + calc.currentBalance);
          netByCurr[code] = round2((netByCurr[code] || 0) + calc.currentBalance);
        } else {
          owedByCurr[code] = round2((owedByCurr[code] || 0) + calc.currentBalance);
          netByCurr[code] = round2((netByCurr[code] || 0) - calc.currentBalance);
        }
      }

      if (code === primaryCode) {
        if (isLender) {
          lifetimeLentPrincipal += Number(d.principal) || 0;
          if (isActiveOrDisputed && calc.currentBalance > SETTLEMENT_TOLERANCE) {
            totalLent += calc.currentBalance;
            activeLentCount += 1;
          }
          interestAccrued += calc.totalAccruedInterest;
          totalRepaymentsReceived += calc.totalPaid;
        } else {
          lifetimeBorrowedPrincipal += Number(d.principal) || 0;
          if (isActiveOrDisputed && calc.currentBalance > SETTLEMENT_TOLERANCE) {
            totalOwed += calc.currentBalance;
            activeOwedCount += 1;
          }
          borrowingInterestCost += calc.totalAccruedInterest;
          totalRepaymentsMade += calc.totalPaid;
        }

        if (d.interest_type === 'simple') simpleInterestTotal += calc.totalAccruedInterest;
        if (d.interest_type === 'compound') compoundInterestTotal += calc.totalAccruedInterest;

        if (hasClientClock && isActiveOrDisputed && calc.currentBalance > SETTLEMENT_TOLERANCE) {
          const days = Math.floor((asOfMs - Date.parse(d.created_at)) / (1000 * 60 * 60 * 24));
          const key =
            days <= 30
              ? '0-30d'
              : days <= 60
              ? '31-60d'
              : days <= 90
              ? '61-90d'
              : days <= 120
              ? '91-120d'
              : '>120d';
          ageBuckets[key].amount = round2(ageBuckets[key].amount + calc.currentBalance);
          ageBuckets[key].count += 1;

          if (!d.due_date) {
            if (isLender) undatedLentTotal += calc.currentBalance;
            else undatedOwedTotal += calc.currentBalance;
          } else {
            const due = parseLocalCalendarDate(d.due_date);
            if (due) {
              const dueInfo = getDueDateInfo(d.due_date, d.status);
              datedActivePrimary.push({
                isLender,
                balance: calc.currentBalance,
                due,
                isOverdue: Boolean(dueInfo?.isOverdue),
              });
            }
          }
        }

        const otherParty = isLender ? d.borrower : d.lender;
        const cpId = otherParty?.id || (isLender ? d.borrower_id : d.lender_id) || d.id;
        const cpName = otherParty?.full_name || otherParty?.email || 'Counterparty';
        const cpEmail = otherParty?.email || '';
        const existing = counterpartyMap.get(cpId) || {
          id: cpId,
          name: cpName,
          email: cpEmail,
          lentBalance: 0,
          owedBalance: 0,
          totalPaid: 0,
          totalPrincipal: 0,
          activeCount: 0,
          settledCount: 0,
        };

        if (isActiveOrDisputed) {
          if (isLender) existing.lentBalance = round2(existing.lentBalance + calc.currentBalance);
          else existing.owedBalance = round2(existing.owedBalance + calc.currentBalance);
          existing.activeCount += 1;
        } else if (isSettled) {
          existing.settledCount += 1;
        }
        existing.totalPaid = round2(existing.totalPaid + calc.totalPaid);
        existing.totalPrincipal = round2(existing.totalPrincipal + (Number(d.principal) || 0));
        counterpartyMap.set(cpId, existing);
      } else if (isActiveOrDisputed && calc.currentBalance > SETTLEMENT_TOLERANCE) {
        if (isLender) activeLentCount += 1;
        else activeOwedCount += 1;
      }
    }

    totalLent = round2(totalLent);
    totalOwed = round2(totalOwed);
    interestAccrued = round2(interestAccrued);
    borrowingInterestCost = round2(borrowingInterestCost);
    simpleInterestTotal = round2(simpleInterestTotal);
    compoundInterestTotal = round2(compoundInterestTotal);
    totalRepaymentsReceived = round2(totalRepaymentsReceived);
    totalRepaymentsMade = round2(totalRepaymentsMade);
    lifetimeLentPrincipal = round2(lifetimeLentPrincipal);
    lifetimeBorrowedPrincipal = round2(lifetimeBorrowedPrincipal);
    const netPosition = round2(totalLent - totalOwed);

    const topCounterparties = Array.from(counterpartyMap.values())
      .sort(
        (a, b) =>
          b.lentBalance + b.owedBalance + b.totalPrincipal -
          (a.lentBalance + a.owedBalance + a.totalPrincipal)
      )
      .slice(0, 5);

    // Repayment velocity: null when user has 0 confirmed agreements (never falsely claim 100%)
    const grandObligations = totalLent + totalRepaymentsReceived + totalOwed + totalRepaymentsMade;
    const totalRepaidBothWays = totalRepaymentsReceived + totalRepaymentsMade;
    const repaymentVelocityPercent =
      confirmedDebtIds.size === 0 || grandObligations <= SETTLEMENT_TOLERANCE
        ? null
        : Math.min(100, Math.round((totalRepaidBothWays / grandObligations) * 100));

    // Payment channels & UPI TPAP breakdown (verified non-disputed payments on confirmed debts only)
    const channelStats: Record<string, { count: number; volume: number }> = {
      upi: { count: 0, volume: 0 },
      bank_transfer: { count: 0, volume: 0 },
      cash: { count: 0, volume: 0 },
      other: { count: 0, volume: 0 },
    };

    const upiAppBreakdown: Record<string, { label: string; count: number; volume: number }> = {
      gpay: { label: 'Google Pay', count: 0, volume: 0 },
      phonepe: { label: 'PhonePe', count: 0, volume: 0 },
      paytm: { label: 'Paytm', count: 0, volume: 0 },
      other_upi: { label: 'BHIM & Bank UPI', count: 0, volume: 0 },
    };

    for (let i = 0; i < payments.length; i++) {
      const p = payments[i];
      if (!isVerifiedEffectivePayment(p) || !confirmedDebtIds.has(p.debt_id)) continue;
      const mode = (p.payment_method || 'other').toLowerCase();
      const amount = Number(p.amount) || 0;

      if (isUPIMethod(mode)) {
        channelStats.upi.count += 1;
        channelStats.upi.volume = round2(channelStats.upi.volume + amount);

        const noteText = typeof p.note === 'string' ? p.note.toUpperCase() : '';
        if (
          mode === 'gpay' ||
          mode === 'google_pay' ||
          noteText.includes('[UPI: GPAY]') ||
          noteText.includes('GOOGLE PAY')
        ) {
          upiAppBreakdown.gpay.count += 1;
          upiAppBreakdown.gpay.volume = round2(upiAppBreakdown.gpay.volume + amount);
        } else if (
          mode === 'phonepe' ||
          noteText.includes('[UPI: PHONEPE]') ||
          noteText.includes('PHONEPE')
        ) {
          upiAppBreakdown.phonepe.count += 1;
          upiAppBreakdown.phonepe.volume = round2(upiAppBreakdown.phonepe.volume + amount);
        } else if (
          mode === 'paytm' ||
          noteText.includes('[UPI: PAYTM]') ||
          noteText.includes('PAYTM')
        ) {
          upiAppBreakdown.paytm.count += 1;
          upiAppBreakdown.paytm.volume = round2(upiAppBreakdown.paytm.volume + amount);
        } else {
          upiAppBreakdown.other_upi.count += 1;
          upiAppBreakdown.other_upi.volume = round2(upiAppBreakdown.other_upi.volume + amount);
        }
      } else if (mode === 'bank_transfer') {
        channelStats.bank_transfer.count += 1;
        channelStats.bank_transfer.volume = round2(channelStats.bank_transfer.volume + amount);
      } else if (mode === 'cash') {
        channelStats.cash.count += 1;
        channelStats.cash.volume = round2(channelStats.cash.volume + amount);
      } else {
        channelStats.other.count += 1;
        channelStats.other.volume = round2(channelStats.other.volume + amount);
      }
    }

    const bucketAmounts = Object.values(ageBuckets).map((b) => b.amount);
    const totalAgeExposure = round2(bucketAmounts.reduce((s, v) => s + v, 0));
    const maxBucketVal = Math.max(...bucketAmounts, 1);

    // 6-Month Maturity & Liquidity Forecast reusing precomputed balances (no nested calculateDebtBalance!)
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const liquidityForecast = hasClientClock
      ? (() => {
          const nowDate = new Date(asOfMs);
          const projectedOpenInflow = undatedLentTotal > 0 ? undatedLentTotal / 6 : 0;
          const projectedOpenOutflow = undatedOwedTotal > 0 ? undatedOwedTotal / 6 : 0;

          return Array.from({ length: 6 }).map((_, idx) => {
            const targetDate = new Date(nowDate.getFullYear(), nowDate.getMonth() + idx, 1);
            const targetYear = targetDate.getFullYear();
            const targetMonth = targetDate.getMonth();
            const label = `${monthNames[targetMonth]} ${targetYear}`;
            const targetTime = targetDate.getTime();

            let scheduledReceivable = 0;
            let scheduledPayable = 0;
            let dueCount = 0;

            for (let j = 0; j < datedActivePrimary.length; j++) {
              const item = datedActivePrimary[j];
              const isDueThisMonth =
                item.due.getFullYear() === targetYear && item.due.getMonth() === targetMonth;
              const isOverdueIntoCurrentMonth =
                idx === 0 && (item.isOverdue || item.due.getTime() < targetTime);

              if (isDueThisMonth || isOverdueIntoCurrentMonth) {
                dueCount += 1;
                if (item.isLender) scheduledReceivable += item.balance;
                else scheduledPayable += item.balance;
              }
            }

            const totalExpectedInflow = round2(scheduledReceivable + projectedOpenInflow);
            const totalExpectedOutflow = round2(scheduledPayable + projectedOpenOutflow);
            const netFlow = round2(totalExpectedInflow - totalExpectedOutflow);

            return {
              month: label,
              inflow: totalExpectedInflow,
              outflow: totalExpectedOutflow,
              netFlow,
              dueCount,
              status:
                dueCount > 0
                  ? `${dueCount} Scheduled`
                  : totalExpectedInflow > 0 || totalExpectedOutflow > 0
                  ? 'Projected'
                  : 'Clear',
            };
          });
        })()
      : [];

    return {
      totalLent,
      totalOwed,
      netPosition,
      lentSummary: formatMultiCurrencySummary(lentByCurr, primaryCode),
      owedSummary: formatMultiCurrencySummary(owedByCurr, primaryCode),
      netSummary: formatMultiCurrencySummary(netByCurr, primaryCode),
      interestAccrued,
      borrowingInterestCost,
      simpleInterestTotal,
      compoundInterestTotal,
      totalRepaymentsReceived,
      totalRepaymentsMade,
      settledDebtsCount,
      activeLentCount,
      activeOwedCount,
      pendingCount,
      lifetimeLentPrincipal,
      lifetimeBorrowedPrincipal,
      topCounterparties,
      repaymentVelocityPercent,
      channelStats,
      upiAppBreakdown,
      ageBuckets,
      totalAgeExposure,
      maxBucketVal,
      liquidityForecast,
    };
  }, [debts, payments, paymentsByDebt, currentUserId, currency, nowMs]);

  const trustBreakdown = useMemo(
    () =>
      serverTrustBreakdown ||
      calculateTrustScore(debts, payments, currentUserId || undefined, userFlags),
    [serverTrustBreakdown, debts, payments, currentUserId, userFlags]
  );

  const trustScore = trustBreakdown.score;
  const isNewScore = trustScore === -1;

  return (
    <div className="page-enter space-y-5 md:space-y-6">
      {/* Compact Header Bar (TopBar already renders desktop H1) */}
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs sm:text-sm text-[var(--on-surface-variant)] min-w-0">
          Portfolio health, trust score, exposure, and maturity schedule
        </p>

        {/* Subtle overflow More Menu (Export CSV Archive + Refresh Analytics) */}
        <div className="relative shrink-0">
          <button
            ref={moreTriggerRef}
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setIsMoreMenuOpen((prev) => !prev);
            }}
            aria-label="More analytics actions"
            aria-haspopup="menu"
            aria-expanded={isMoreMenuOpen}
            className="w-11 h-11 md:w-10 md:h-10 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] flex items-center justify-center transition-all cursor-pointer active:scale-95 native-tap"
            title="More actions"
          >
            <span className="material-symbols-outlined text-[20px]">more_horiz</span>
          </button>

          {isMoreMenuOpen && (
            <>
              <div
                className="md:hidden fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] animate-in fade-in duration-150 touch-none"
                onClick={() => setIsMoreMenuOpen(false)}
                aria-hidden="true"
              />
              <div
                ref={moreMenuRef}
                role="menu"
                className="fixed inset-x-0 bottom-0 md:inset-x-auto md:bottom-auto md:absolute md:right-0 md:top-full md:mt-2 md:w-56 bg-[var(--surface-container-lowest)] rounded-t-3xl md:rounded-2xl border-t md:border border-[var(--outline-variant)]/35 shadow-2xl z-[60] p-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:p-1.5 space-y-1 modal-animate-in"
              >
                <div className="w-12 h-1.5 rounded-full bg-[var(--outline-variant)]/50 mx-auto mb-2 md:hidden" />
                <div className="px-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)] md:hidden">
                  Analytics Actions
                </div>
                <button
                  type="button"
                  role="menuitem"
                  disabled={exportingCsv || !currentUserId}
                  onClick={() => {
                    triggerHaptic('light');
                    setIsMoreMenuOpen(false);
                    void handleExportCSV();
                  }}
                  className="w-full min-h-[44px] md:min-h-[38px] px-3 rounded-xl hover:bg-[var(--surface-container)] text-xs font-semibold text-[var(--on-surface)] flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-50 active:scale-[0.98] native-tap"
                >
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    download
                  </span>
                  <span>{exportingCsv ? 'Exporting CSV...' : 'Export CSV Archive'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    triggerHaptic('light');
                    setIsMoreMenuOpen(false);
                    void fetchAnalyticsData({ maxAgeMs: 0 });
                    toast.info('Analytics refreshed.');
                  }}
                  className="w-full min-h-[44px] md:min-h-[38px] px-3 rounded-xl hover:bg-[var(--surface-container)] text-xs font-semibold text-[var(--on-surface)] flex items-center gap-2.5 transition-colors cursor-pointer active:scale-[0.98] native-tap"
                >
                  <span className="material-symbols-outlined text-[18px] text-[var(--secondary)]">
                    refresh
                  </span>
                  <span>Refresh Analytics</span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Position #1: KPI Summary Strip (compact hero + 2-col strip on < sm, 4-col grid on lg) */}
      {loading && debts.length === 0 ? (
        <SkeletonBalanceCards />
      ) : (
        <>
          {/* Compact Mobile KPI Strip (< sm) */}
          <section className="sm:hidden space-y-2.5" aria-label="Portfolio KPI summary">
            {/* Net Position Hero */}
            <div className="hero-accent-card p-4 rounded-2xl shadow-md relative overflow-hidden">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] uppercase tracking-wider font-semibold text-teal-100/90">
                  Net Position
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/15 text-white border border-white/15">
                  {analytics.netPosition > 0 ? 'Creditor' : analytics.netPosition < 0 ? 'Borrower' : 'Balanced'}
                </span>
              </div>
              <div className="font-heading tabular-nums text-2xl font-bold text-white">
                {analytics.netPosition > 0 ? '+' : ''}
                {analytics.netSummary.primary}
              </div>
              {analytics.netSummary.secondary.length > 0 && (
                <div className="font-mono tabular-nums text-[11px] text-teal-100/85 mt-0.5">
                  +{analytics.netSummary.secondary.join(', ')}
                </div>
              )}
              <div className="mt-2.5 pt-2 border-t border-white/15 flex items-center justify-between text-[11px] text-teal-50/90">
                <span>
                  Volume:{' '}
                  <span className="font-mono tabular-nums font-semibold">
                    {formatCurrency(analytics.lifetimeLentPrincipal + analytics.lifetimeBorrowedPrincipal, currency)}
                  </span>
                </span>
                <span>
                  <span className="font-mono tabular-nums">{analytics.settledDebtsCount}</span> settled
                </span>
              </div>
            </div>

            {/* Compact 2-Column Metric Strip */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="bg-[var(--surface-container-lowest)] p-3.5 rounded-2xl border border-[var(--outline-variant)]/30 shadow-2xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
                    Receivable
                  </span>
                  <span className="material-symbols-outlined text-[15px] text-[var(--secondary)]">
                    call_made
                  </span>
                </div>
                <div className="font-heading tabular-nums text-lg font-bold text-[var(--on-surface)] truncate">
                  {analytics.lentSummary.primary}
                </div>
                <div className="text-[10px] text-[var(--on-surface-variant)] mt-0.5">
                  <span className="font-mono tabular-nums">{analytics.activeLentCount}</span> active
                </div>
              </div>

              <div className="bg-[var(--surface-container-lowest)] p-3.5 rounded-2xl border border-[var(--outline-variant)]/30 shadow-2xs">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
                    Payable
                  </span>
                  <span className="material-symbols-outlined text-[15px] text-[var(--error)]">
                    call_received
                  </span>
                </div>
                <div className="font-heading tabular-nums text-lg font-bold text-[var(--error)] truncate">
                  {analytics.owedSummary.primary}
                </div>
                <div className="text-[10px] text-[var(--on-surface-variant)] mt-0.5">
                  <span className="font-mono tabular-nums">{analytics.activeOwedCount}</span> active
                </div>
              </div>

              <div className="col-span-2 bg-[var(--surface-container-lowest)] px-3.5 py-3 rounded-2xl border border-[var(--outline-variant)]/30 shadow-2xs flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                    <span className="material-symbols-outlined text-[17px]">monitoring</span>
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold block">
                      Interest Yield
                    </span>
                    <span className="text-[10px] text-[var(--on-surface-variant)]">
                      Cost:{' '}
                      <span className="font-mono tabular-nums">
                        {formatCurrency(analytics.borrowingInterestCost, currency, { showDecimals: true })}
                      </span>
                    </span>
                  </div>
                </div>
                <div className="font-heading tabular-nums text-lg font-bold text-[var(--secondary)] shrink-0">
                  +{formatCurrency(analytics.interestAccrued, currency, { showDecimals: true })}
                </div>
              </div>
            </div>
          </section>

          {/* Desktop / Tablet 4-Column KPI Grid (>= sm) */}
          <section className="hidden sm:grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Active Receivable */}
            <div className="bg-[var(--surface-container-lowest)] p-4 md:p-5 rounded-2xl border border-[var(--outline-variant)]/30 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
                    Active Receivable
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/12 text-[var(--secondary)] flex items-center justify-center">
                    <span className="material-symbols-outlined text-[16px]">call_made</span>
                  </div>
                </div>
                <div className="font-heading tabular-nums text-2xl lg:text-[1.75rem] leading-tight font-bold text-[var(--on-surface)]">
                  {analytics.lentSummary.primary}
                </div>
                {analytics.lentSummary.secondary.length > 0 && (
                  <div className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)] mt-1">
                    +{analytics.lentSummary.secondary.join(', ')}
                  </div>
                )}
              </div>
              <div className="mt-4 pt-3 border-t border-[var(--outline-variant)]/15 flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                <span>
                  Collected:{' '}
                  <strong className="font-mono tabular-nums text-[var(--secondary)]">
                    {formatCurrency(analytics.totalRepaymentsReceived, currency)}
                  </strong>
                </span>
                <span>
                  <span className="font-mono tabular-nums">{analytics.activeLentCount}</span> active
                </span>
              </div>
            </div>

            {/* Active Payable */}
            <div className="bg-[var(--surface-container-lowest)] p-4 md:p-5 rounded-2xl border border-[var(--outline-variant)]/30 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
                    Active Payable
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-red-500/12 text-[var(--error)] flex items-center justify-center">
                    <span className="material-symbols-outlined text-[16px]">call_received</span>
                  </div>
                </div>
                <div className="font-heading tabular-nums text-2xl lg:text-[1.75rem] leading-tight font-bold text-[var(--error)]">
                  {analytics.owedSummary.primary}
                </div>
                {analytics.owedSummary.secondary.length > 0 && (
                  <div className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)] mt-1">
                    +{analytics.owedSummary.secondary.join(', ')}
                  </div>
                )}
              </div>
              <div className="mt-4 pt-3 border-t border-[var(--outline-variant)]/15 flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                <span>
                  Repaid:{' '}
                  <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                    {formatCurrency(analytics.totalRepaymentsMade, currency)}
                  </strong>
                </span>
                <span>
                  <span className="font-mono tabular-nums">{analytics.activeOwedCount}</span> active
                </span>
              </div>
            </div>

            {/* Net Portfolio Position (.hero-accent-card for guaranteed >8:1 contrast in light & dark modes) */}
            <div className="hero-accent-card p-4 md:p-5 rounded-2xl shadow-md flex flex-col justify-between relative overflow-hidden">
              <div className="relative z-10">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] uppercase tracking-wider font-semibold text-teal-100/90">
                    Net Position
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/15 text-white border border-white/15">
                    {analytics.netPosition > 0 ? 'Creditor' : analytics.netPosition < 0 ? 'Borrower' : 'Balanced'}
                  </span>
                </div>
                <div className="font-heading tabular-nums text-2xl lg:text-[1.75rem] leading-tight font-bold text-white">
                  {analytics.netPosition > 0 ? '+' : ''}
                  {analytics.netSummary.primary}
                </div>
                {analytics.netSummary.secondary.length > 0 && (
                  <div className="font-mono tabular-nums text-[11px] text-teal-100/85 mt-1">
                    +{analytics.netSummary.secondary.join(', ')}
                  </div>
                )}
              </div>
              <div className="relative z-10 mt-4 pt-3 border-t border-white/15 flex items-center justify-between text-xs text-teal-50/90">
                <span>
                  Volume:{' '}
                  <span className="font-mono tabular-nums font-semibold">
                    {formatCurrency(analytics.lifetimeLentPrincipal + analytics.lifetimeBorrowedPrincipal, currency)}
                  </span>
                </span>
                <span>
                  <span className="font-mono tabular-nums">{analytics.settledDebtsCount}</span> settled
                </span>
              </div>
            </div>

            {/* Accrued Interest Yield */}
            <div className="bg-[var(--surface-container-lowest)] p-4 md:p-5 rounded-2xl border border-[var(--outline-variant)]/30 shadow-sm flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
                    Interest Yield
                  </span>
                  <div className="w-7 h-7 rounded-lg bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center">
                    <span className="material-symbols-outlined text-[16px]">monitoring</span>
                  </div>
                </div>
                <div className="font-heading tabular-nums text-2xl lg:text-[1.75rem] leading-tight font-bold text-[var(--secondary)]">
                  +{formatCurrency(analytics.interestAccrued, currency, { showDecimals: true })}
                </div>
              </div>
              <div className="mt-4 pt-3 border-t border-[var(--outline-variant)]/15 flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                <span>
                  Cost:{' '}
                  <span className="font-mono tabular-nums">
                    {formatCurrency(analytics.borrowingInterestCost, currency, { showDecimals: true })}
                  </span>
                </span>
                <span>{analytics.pendingCount > 0 ? `${analytics.pendingCount} pending` : 'Verified'}</span>
              </div>
            </div>
          </section>
        </>
      )}

      {/* Position #2: Elevated Network Trust Score (visible immediately on both phone & desktop!) */}
      <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 border border-[var(--outline-variant)]/30 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center gap-5 md:gap-7">
          {/* Diamond Score Badge */}
          <div className="flex items-center gap-5 md:gap-6 shrink-0">
            <div className="relative w-24 h-24 sm:w-28 sm:h-28 flex items-center justify-center shrink-0">
              <div
                className={`absolute inset-1 border-2 rotate-45 rounded-2xl ${
                  isNewScore ? 'border-[var(--outline-variant)]/60' : 'border-[var(--primary)]'
                }`}
              />
              <div className="relative z-10 flex flex-col items-center">
                {isNewScore ? (
                  <>
                    <span className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)]">
                      New
                    </span>
                    <span className="text-[10px] font-semibold text-[var(--on-surface-variant)]">
                      Unrated
                    </span>
                  </>
                ) : (
                  <>
                    <span className="font-heading tabular-nums text-2xl sm:text-3xl font-bold text-[var(--on-surface)]">
                      {trustScore}
                    </span>
                    <span className={`text-[10px] font-bold uppercase ${trustBreakdown.ratingColor}`}>
                      {trustBreakdown.rating}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="md:hidden min-w-0 flex-1 space-y-1">
              <div className="flex items-center gap-1.5">
                <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                  {isNewScore ? 'auto_awesome' : 'verified_user'}
                </span>
                <span className="text-xs uppercase tracking-wider font-bold text-[var(--on-surface)]">
                  Network Trust Score
                </span>
              </div>
              <p className="text-xs text-[var(--on-surface-variant)] leading-snug">
                {isNewScore
                  ? '300–850 score activates after your first accepted agreement.'
                  : `${analytics.settledDebtsCount} settled cycles • ${trustBreakdown.pillars.debtClearance}% clearance`}
              </p>
            </div>
          </div>

          {/* Right Info + 4 Pillars */}
          <div className="flex-1 min-w-0 space-y-3.5">
            <div className="hidden md:flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    {isNewScore ? 'auto_awesome' : 'verified_user'}
                  </span>
                  <h2 className="font-heading text-base font-bold text-[var(--on-surface)]">
                    Network Trust Score
                  </h2>
                  {!isNewScore && (
                    <span className="text-[11px] font-mono tabular-nums px-2 py-0.5 rounded-full bg-[var(--primary)]/12 text-[var(--primary)] font-bold">
                      300–850 Scale
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  {isNewScore
                    ? 'No confirmed agreements on-ledger yet. Your network score (300–850) activates automatically once your first agreement is accepted or settled.'
                    : `Calibrated across ${analytics.settledDebtsCount} settled cycles, ${trustBreakdown.pillars.debtClearance}% clearance, and on-time records.`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setShowTrustDetails(!showTrustDetails);
                }}
                className="min-h-[40px] px-3.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--primary)] text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shrink-0 active:scale-[0.98] native-tap"
              >
                <span className="material-symbols-outlined text-[16px]">tune</span>
                <span>{showTrustDetails ? 'Hide Breakdown' : 'How Score Works'}</span>
              </button>
            </div>

            {!isNewScore && (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {[
                  { label: 'Punctuality', val: trustBreakdown.pillars.paymentHistory },
                  { label: 'Clearance', val: trustBreakdown.pillars.debtClearance },
                  { label: 'Peer Breadth', val: trustBreakdown.pillars.networkBreadth },
                  { label: 'Dispute-Free', val: trustBreakdown.pillars.disputeCleanliness },
                ].map((pil) => (
                  <div
                    key={pil.label}
                    className="p-2.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/20"
                  >
                    <div className="flex items-center justify-between text-[11px] mb-1">
                      <span className="text-[var(--on-surface-variant)] truncate">{pil.label}</span>
                      <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] ml-1">
                        {pil.val}%
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[var(--surface-container-highest)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--primary)] rounded-full transition-all duration-500"
                        style={{ width: `${pil.val}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setShowTrustDetails(!showTrustDetails);
              }}
              className="md:hidden w-full min-h-[44px] py-2 px-3 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--primary)] text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs active:scale-[0.98] native-tap"
            >
              <span className="material-symbols-outlined text-[16px]">tune</span>
              <span>{showTrustDetails ? 'Hide Breakdown' : 'How Score Works'}</span>
            </button>
          </div>
        </div>

        {showTrustDetails && (
          <div className="w-full mt-5 text-left space-y-4 pt-4 border-t border-[var(--outline-variant)]/20 animate-in fade-in duration-200">
            <div>
              <span className="text-[11px] uppercase tracking-wider font-bold text-[var(--on-surface)] block mb-2">
                Score Contributions
              </span>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5">
                {trustBreakdown.factors.map((f) => (
                  <div
                    key={f.name}
                    className="p-2.5 rounded-xl bg-[var(--surface-container)] flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="material-symbols-outlined text-[16px] text-[var(--primary)] shrink-0">
                        {f.icon}
                      </span>
                      <div className="min-w-0">
                        <span className="font-bold text-[var(--on-surface)] block truncate text-[11px]">
                          {f.name}
                        </span>
                        <span className="text-[10px] text-[var(--on-surface-variant)] block leading-tight">
                          {f.description}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`font-mono tabular-nums font-bold text-xs shrink-0 ml-2 ${
                        f.points > 0
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : f.points < 0
                          ? 'text-[var(--error)]'
                          : 'text-[var(--on-surface-variant)]'
                      }`}
                    >
                      {f.points > 0 ? `+${f.points}` : f.points}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25 space-y-1.5">
                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 text-[11px] font-bold uppercase tracking-wider">
                  <span className="material-symbols-outlined text-[15px]">trending_up</span>
                  <span>How to Improve</span>
                </div>
                <ul className="text-[11px] text-[var(--on-surface)] space-y-1 pl-4 list-disc marker:text-emerald-500">
                  <li>Settle dated agreements on or before the due date (+18 pts each).</li>
                  <li>Maintain clearance ≥ 85% (+30 pts) with zero overdue balances (+15 pts).</li>
                  <li>Build verified settlements across 3+ distinct contacts (+25 to +40 pts).</li>
                </ul>
              </div>

              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 space-y-1.5">
                <div className="flex items-center gap-1.5 text-red-700 dark:text-red-400 text-[11px] font-bold uppercase tracking-wider">
                  <span className="material-symbols-outlined text-[15px]">warning</span>
                  <span>What Lowers Your Score</span>
                </div>
                <ul className="text-[11px] text-[var(--on-surface)] space-y-1 pl-4 list-disc marker:text-red-500">
                  <li>Overdue active debts incur graduated penalties (-25 to -65 pts each).</li>
                  <li>Disputed transactions deduct -40 points until resolved.</li>
                  <li>Settling past the agreed due date (-12 pts) or rejected proposals (-20 pts).</li>
                </ul>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Interactive Financial Growth & Cashflow Chart */}
      <CashflowChart
        debts={debts}
        payments={payments}
        currentUserId={currentUserId}
        currency={currency}
      />

      {/* 2-Column Analytics Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-8 space-y-6">
          {/* Debt Age Distribution */}
          <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
            <div className="flex justify-between items-center mb-6 flex-wrap gap-2">
              <div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Active Debt Age Distribution
                </h3>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Unpaid active balance grouped by days elapsed since origination
                </p>
              </div>
              <span className="text-xs font-bold text-[var(--on-surface)] bg-[var(--surface-container)] px-3 py-1.5 rounded-xl border border-[var(--outline-variant)]/20">
                Exposure:{' '}
                <span className="font-mono tabular-nums">
                  {formatCurrency(analytics.totalAgeExposure, currency)}
                </span>
              </span>
            </div>

            <div className="h-52 flex items-end gap-2.5 sm:gap-5 pt-6 border-b border-[var(--outline-variant)]/20 pb-3">
              {Object.entries(analytics.ageBuckets).map(([bucket, data], idx) => {
                const { amount, count } = data;
                const heightPercent =
                  amount > 0 ? Math.max(14, Math.round((amount / analytics.maxBucketVal) * 100)) : 3;
                const shareOfTotal =
                  analytics.totalAgeExposure > 0
                    ? Math.round((amount / analytics.totalAgeExposure) * 100)
                    : 0;
                const isOverdueRisk = idx >= 3;
                return (
                  <div
                    key={bucket}
                    className="flex-1 flex flex-col items-center gap-1.5 group h-full justify-end min-w-0"
                  >
                    <span
                      className={`font-mono tabular-nums text-[10px] sm:text-[11px] font-bold truncate max-w-full ${
                        amount > 0
                          ? isOverdueRisk
                            ? 'text-[var(--error)]'
                            : 'text-[var(--on-surface)]'
                          : 'text-[var(--outline)]'
                      }`}
                    >
                      {formatCurrency(amount, currency)}
                    </span>
                    <div className="w-full flex-1 flex items-end justify-center">
                      <div
                        className={`w-full max-w-[64px] rounded-t-lg transition-all duration-300 ${
                          amount === 0
                            ? 'bg-[var(--outline-variant)]/30'
                            : isOverdueRisk
                            ? 'bg-[var(--error)]/80 group-hover:bg-[var(--error)] shadow-xs'
                            : 'bg-[var(--secondary)]/85 group-hover:bg-[var(--secondary)] shadow-xs'
                        }`}
                        style={{ height: `${heightPercent}%` }}
                        title={`${bucket}: ${formatCurrency(amount, currency)} (${count} active)`}
                      />
                    </div>
                    <div className="text-center mt-1">
                      <span className="font-mono tabular-nums text-xs text-[var(--on-surface)] font-semibold block">
                        {bucket}
                      </span>
                      <span className="text-[10px] text-[var(--on-surface-variant)] block">
                        {amount > 0 ? (
                          <span className="font-mono tabular-nums">
                            {shareOfTotal}% ({count})
                          </span>
                        ) : (
                          '0'
                        )}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 6-Month Liquidity & Maturity Forecast (Mobile Cards + Desktop Table) */}
          <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
            <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
              <div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  6-Month Maturity Schedule
                </h3>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Scheduled due-date settlements combined with amortized open balances
                </p>
              </div>
              <span className="text-xs font-semibold text-[var(--on-surface-variant)] bg-[var(--surface-container)] px-2.5 py-1 rounded-lg">
                Rolling 6 Months
              </span>
            </div>

            {/* Mobile Card Rows */}
            <div className="md:hidden space-y-2.5">
              {analytics.liquidityForecast.map((row) => (
                <div
                  key={row.month}
                  className="p-3.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono tabular-nums text-sm font-bold text-[var(--on-surface)]">
                      {row.month}
                    </span>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                        row.dueCount > 0
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                          : row.inflow > 0 || row.outflow > 0
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                          : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                      }`}
                    >
                      {row.status}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 text-xs pt-1.5 border-t border-[var(--outline-variant)]/15">
                    <div>
                      <span className="text-[10px] text-[var(--on-surface-variant)] block">Inflow</span>
                      <span className="font-mono tabular-nums font-bold text-[var(--secondary)]">
                        +{formatCurrency(row.inflow, currency)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[var(--on-surface-variant)] block">Outflow</span>
                      <span className="font-mono tabular-nums font-semibold text-[var(--error)]">
                        {row.outflow > 0 ? `-${formatCurrency(row.outflow, currency)}` : formatCurrency(0, currency)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-[var(--on-surface-variant)] block">Net</span>
                      <span
                        className={`font-mono tabular-nums font-bold ${
                          row.netFlow > 0
                            ? 'text-[var(--primary)]'
                            : row.netFlow < 0
                            ? 'text-[var(--error)]'
                            : 'text-[var(--on-surface-variant)]'
                        }`}
                      >
                        {row.netFlow > 0 ? '+' : ''}
                        {formatCurrency(row.netFlow, currency)}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--outline-variant)]/20 text-[var(--on-surface-variant)] uppercase tracking-wider">
                    <th className="pb-3 font-semibold pr-3">Period</th>
                    <th className="pb-3 font-semibold pr-3">Expected Inflow</th>
                    <th className="pb-3 font-semibold pr-3">Payable Outflow</th>
                    <th className="pb-3 font-semibold pr-3">Net Cashflow</th>
                    <th className="pb-3 font-semibold text-right">Schedule</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-variant)]/10">
                  {analytics.liquidityForecast.map((row) => (
                    <tr key={row.month} className="hover:bg-[var(--surface-container-low)]/50">
                      <td className="py-3 pr-3 font-mono tabular-nums font-semibold text-[var(--on-surface)]">
                        {row.month}
                      </td>
                      <td className="py-3 pr-3 font-mono tabular-nums font-bold text-[var(--secondary)]">
                        +{formatCurrency(row.inflow, currency)}
                      </td>
                      <td className="py-3 pr-3 font-mono tabular-nums text-[var(--error)]">
                        {row.outflow > 0 ? `-${formatCurrency(row.outflow, currency)}` : formatCurrency(0, currency)}
                      </td>
                      <td
                        className={`py-3 pr-3 font-mono tabular-nums font-bold ${
                          row.netFlow > 0
                            ? 'text-[var(--primary)]'
                            : row.netFlow < 0
                            ? 'text-[var(--error)]'
                            : 'text-[var(--on-surface-variant)]'
                        }`}
                      >
                        {row.netFlow > 0 ? '+' : ''}
                        {formatCurrency(row.netFlow, currency)}
                      </td>
                      <td className="py-3 text-right">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                            row.dueCount > 0
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                              : row.inflow > 0 || row.outflow > 0
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                              : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Counterparty Exposure */}
          {analytics.topCounterparties.length > 0 && (
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
              <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                <div>
                  <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                    Top Counterparty Exposure
                  </h3>
                  <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                    Bilateral concentration and repayment progress by contact
                  </p>
                </div>
                <Link
                  href="/directory"
                  className="text-xs font-bold text-[var(--primary)] hover:underline flex items-center gap-0.5"
                >
                  <span>Directory</span>
                  <span className="material-symbols-outlined text-[15px]">chevron_right</span>
                </Link>
              </div>

              <div className="space-y-3">
                {analytics.topCounterparties.map((cp) => {
                  const cpNet = round2(cp.lentBalance - cp.owedBalance);
                  const cpTotalObligation = cp.lentBalance + cp.owedBalance + cp.totalPaid;
                  const cpRepaidPct =
                    cpTotalObligation > 0
                      ? Math.min(100, Math.round((cp.totalPaid / cpTotalObligation) * 100))
                      : 0;

                  return (
                    <Link
                      key={cp.id}
                      href={`/directory/detail?id=${cp.id}`}
                      className="block p-3.5 rounded-xl bg-[var(--surface-container-low)]/70 hover:bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 transition-colors"
                    >
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <div className="min-w-0">
                          <div className="font-heading font-bold text-sm text-[var(--on-surface)] truncate">
                            {cp.name}
                          </div>
                          <div className="text-[11px] text-[var(--on-surface-variant)]">
                            <span className="font-mono tabular-nums">{cp.activeCount}</span> active •{' '}
                            <span className="font-mono tabular-nums">{cp.settledCount}</span> settled • Repaid{' '}
                            <span className="font-mono tabular-nums">{cpRepaidPct}%</span>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div
                            className={`font-mono tabular-nums text-sm font-bold ${
                              cpNet > 0
                                ? 'text-[var(--secondary)]'
                                : cpNet < 0
                                ? 'text-[var(--error)]'
                                : 'text-[var(--on-surface-variant)]'
                            }`}
                          >
                            {cpNet > 0 ? '+' : ''}
                            {formatCurrency(cpNet, currency)}
                          </div>
                          <span className="text-[10px] text-[var(--on-surface-variant)]">
                            {cpNet > 0 ? 'Owes you' : cpNet < 0 ? 'You owe' : 'Settled'}
                          </span>
                        </div>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-[var(--surface-container-high)] overflow-hidden">
                        <div
                          className="h-full bg-[var(--primary)] rounded-full transition-all duration-500"
                          style={{ width: `${cpRepaidPct}%` }}
                        />
                      </div>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          {/* Payment Channels */}
          <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
            <div className="flex justify-between items-center mb-4">
              <div>
                <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                  Payment Channels
                </h3>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Verified repayment volumes grouped by method
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
              {PRIMARY_PAYMENT_METHODS.map((mode) => {
                const meta = PAYMENT_METHOD_LABELS[mode];
                const stats = analytics.channelStats[mode] || { count: 0, volume: 0 };
                return (
                  <div
                    key={mode}
                    className="p-3.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 flex flex-col justify-between"
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                        {meta?.icon || 'payment'}
                      </span>
                      <span className="font-mono tabular-nums text-[10px] px-1.5 py-0.5 rounded bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] font-semibold">
                        {stats.count}
                      </span>
                    </div>
                    <div>
                      <span className="text-xs text-[var(--on-surface-variant)] block">
                        {meta?.label || mode}
                      </span>
                      <span className="font-mono tabular-nums font-bold text-sm text-[var(--on-surface)]">
                        {formatCurrency(stats.volume, currency)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {analytics.channelStats.upi.count > 0 && (
              <div className="mt-4 p-3.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--on-surface)]">
                    <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">apps</span>
                    <span>UPI App Ecosystem</span>
                  </div>
                  <span className="text-[11px] text-[var(--on-surface-variant)]">
                    NPCI Unified Payments Interface
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {Object.entries(analytics.upiAppBreakdown).map(([key, stat]) => (
                    <div
                      key={key}
                      className="p-2.5 rounded-lg bg-[var(--surface-container-high)]/70 border border-[var(--outline-variant)]/15 text-xs"
                    >
                      <div className="flex items-center justify-between text-[10px] text-[var(--on-surface-variant)] mb-1">
                        <span className="font-semibold">{stat.label}</span>
                        <span className="font-mono tabular-nums px-1.5 py-0.5 rounded bg-[var(--surface-container)]">
                          {stat.count}
                        </span>
                      </div>
                      <div className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                        {formatCurrency(stat.volume, currency)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Column: Velocity & Interest Yield Breakdown */}
        <div className="lg:col-span-4 space-y-6">
          {/* Repayment Velocity Card */}
          <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 border border-[var(--outline-variant)]/30 shadow-sm">
            <div className="flex justify-between items-center mb-2 gap-2">
              <span className="text-xs uppercase tracking-wider font-semibold text-[var(--on-surface-variant)]">
                Repayment Velocity
              </span>
              {analytics.repaymentVelocityPercent !== null ? (
                <span className="font-mono tabular-nums text-xs text-[var(--secondary)] font-bold">
                  {analytics.repaymentVelocityPercent}% Completed
                </span>
              ) : (
                <span className="text-xs text-[var(--on-surface-variant)] font-medium">
                  No history
                </span>
              )}
            </div>

            {analytics.repaymentVelocityPercent === null ? (
              <div className="py-3 space-y-1">
                <div className="font-mono tabular-nums text-3xl font-bold text-[var(--outline)]">
                  —
                </div>
                <p className="text-xs text-[var(--on-surface-variant)]">
                  No settled agreements yet
                </p>
              </div>
            ) : (
              <>
                <div className="font-mono tabular-nums text-3xl font-bold text-[var(--on-surface)] my-2">
                  {analytics.repaymentVelocityPercent}%
                </div>

                <div className="w-full h-2.5 bg-[var(--surface-container)] rounded-full overflow-hidden flex my-3">
                  <div
                    className="bg-[var(--secondary)] h-full rounded-full transition-all"
                    style={{ width: `${analytics.repaymentVelocityPercent}%` }}
                  />
                  <div
                    className="bg-[var(--error)]/70 h-full rounded-full transition-all"
                    style={{ width: `${100 - analytics.repaymentVelocityPercent}%` }}
                  />
                </div>

                <div className="flex justify-between text-[11px] text-[var(--on-surface-variant)]">
                  <span>Repaid to date</span>
                  <span>Remaining balance</span>
                </div>
              </>
            )}
          </div>

          {/* Interest Yield Breakdown */}
          <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 border border-[var(--outline-variant)]/30 shadow-sm">
            <span className="text-xs uppercase tracking-wider font-semibold text-[var(--on-surface-variant)] block mb-1">
              Interest Yield Breakdown
            </span>
            <div className="font-mono tabular-nums text-2xl font-bold text-[var(--on-surface)]">
              {formatCurrency(analytics.interestAccrued, currency, { showDecimals: true })}
            </div>

            <div className="mt-4 space-y-2 text-xs">
              <div className="flex justify-between text-[var(--on-surface-variant)]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--primary)]" />
                  Compound Accrual
                </span>
                <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                  {formatCurrency(analytics.compoundInterestTotal, currency, { showDecimals: true })}
                </span>
              </div>
              <div className="flex justify-between text-[var(--on-surface-variant)]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[var(--secondary)]" />
                  Simple Accrual
                </span>
                <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                  {formatCurrency(analytics.simpleInterestTotal, currency, { showDecimals: true })}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
