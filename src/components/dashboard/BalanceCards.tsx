'use client';

import React, { useMemo, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { formatCurrency, formatMultiCurrencySummary } from '@/lib/utils/currency';

const PRIVACY_BLUR_KEY = 'debtsync_privacy_blur';
const PRIVACY_BLUR_EVENT = 'debtsync:privacy_blur_changed';

function subscribePrivacyBlur(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(PRIVACY_BLUR_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(PRIVACY_BLUR_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getPrivacyBlurSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(PRIVACY_BLUR_KEY) === 'true';
  } catch {
    return false;
  }
}

interface BalanceCardsProps {
  netPosition: number;
  totalLent: number;
  totalOwed: number;
  activeLentCount: number;
  activeOwedCount: number;
  currency?: string;
  monthlyGrowth?: number;
  totalInterestAccrued?: number;
  borrowingInterestAccrued?: number;
  netByCurrency?: Record<string, number>;
  lentByCurrency?: Record<string, number>;
  owedByCurrency?: Record<string, number>;
}

export const BalanceCards = React.memo(function BalanceCards({
  netPosition,
  totalLent,
  totalOwed,
  activeLentCount,
  activeOwedCount,
  currency = 'inr',
  monthlyGrowth = 0,
  totalInterestAccrued = 0,
  borrowingInterestAccrued = 0,
  netByCurrency,
  lentByCurrency,
  owedByCurrency,
}: BalanceCardsProps) {
  const privacyBlur = useSyncExternalStore(
    subscribePrivacyBlur,
    getPrivacyBlurSnapshot,
    () => false
  );

  const togglePrivacyBlur = () => {
    const next = !privacyBlur;
    try {
      localStorage.setItem(PRIVACY_BLUR_KEY, next ? 'true' : 'false');
    } catch {}
    window.dispatchEvent(new CustomEvent(PRIVACY_BLUR_EVENT));
  };

  const primaryCode = (currency || 'inr').toLowerCase();

  const netSummary = useMemo(
    () =>
      netByCurrency
        ? formatMultiCurrencySummary(netByCurrency, primaryCode)
        : { primary: formatCurrency(netPosition, primaryCode), secondary: [] },
    [netByCurrency, netPosition, primaryCode]
  );
  const lentSummary = useMemo(
    () =>
      lentByCurrency
        ? formatMultiCurrencySummary(lentByCurrency, primaryCode)
        : { primary: formatCurrency(totalLent, primaryCode), secondary: [] },
    [lentByCurrency, totalLent, primaryCode]
  );
  const owedSummary = useMemo(
    () =>
      owedByCurrency
        ? formatMultiCurrencySummary(owedByCurrency, primaryCode)
        : { primary: formatCurrency(totalOwed, primaryCode), secondary: [] },
    [owedByCurrency, totalOwed, primaryCode]
  );

  const primaryNetVal = netByCurrency ? (netByCurrency[primaryCode] ?? 0) : netPosition;
  const primaryLentVal = lentByCurrency ? (lentByCurrency[primaryCode] ?? 0) : totalLent;
  const primaryOwedVal = owedByCurrency ? (owedByCurrency[primaryCode] ?? 0) : totalOwed;

  const totalExposure = primaryLentVal + primaryOwedVal;
  const lentSharePercent = totalExposure > 0 ? Math.round((primaryLentVal / totalExposure) * 100) : 50;
  const owedSharePercent = totalExposure > 0 ? 100 - lentSharePercent : 50;

  const formattedNetPrimary = primaryNetVal > 0 ? `+${netSummary.primary}` : netSummary.primary;
  const blurClass = privacyBlur ? 'blur-md select-none transition-[filter] duration-200' : 'transition-[filter] duration-200';
  const statusLabel = primaryNetVal > 0 ? 'Net Creditor' : primaryNetVal < 0 ? 'Net Borrower' : 'Balanced';

  return (
    <section aria-label="Portfolio balance summary">
      {/* Compact Mobile Hero Card (< md) — Keeps approvals & recent activity above the fold */}
      <div className="md:hidden hero-accent-card rounded-2xl p-4 shadow-md relative overflow-hidden">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold tracking-wide text-teal-100/90 uppercase">
              Overall Balance
            </span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white/15 text-white border border-white/15">
              {statusLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={togglePrivacyBlur}
            aria-label={privacyBlur ? 'Show balance amounts' : 'Hide balance amounts'}
            aria-pressed={privacyBlur}
            className="w-10 h-10 -my-1 -mr-1 rounded-xl bg-white/12 hover:bg-white/20 text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[19px]">
              {privacyBlur ? 'visibility_off' : 'visibility'}
            </span>
          </button>
        </div>

        <div className="mt-1.5 flex items-baseline gap-2 flex-wrap">
          <div className={`font-heading tabular-nums text-3xl font-bold tracking-tight text-white ${blurClass}`}>
            {formattedNetPrimary}
          </div>
          {netSummary.secondary.length > 0 && (
            <div className={`flex items-center gap-1.5 flex-wrap ${blurClass}`}>
              {netSummary.secondary.map((sec, idx) => (
                <span
                  key={idx}
                  className="font-mono tabular-nums text-xs font-semibold px-2 py-0.5 rounded-full bg-white/15 text-teal-50"
                >
                  {sec}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Compact Side-by-Side Receivable / Payable Pills */}
        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <Link
            href="/transactions?filter=lent"
            className="rounded-xl bg-white/12 hover:bg-white/18 border border-white/15 px-3 py-2.5 flex flex-col gap-0.5 transition-colors"
          >
            <span className="text-[11px] font-medium text-teal-100/85 flex items-center gap-1">
              <span className="material-symbols-outlined text-[14px] text-emerald-300">call_made</span>
              <span>You&apos;re owed</span>
            </span>
            <span className={`font-heading tabular-nums text-base font-bold text-white ${blurClass}`}>
              {lentSummary.primary}
            </span>
            {lentSummary.secondary.length > 0 && (
              <span className={`font-mono tabular-nums text-[10px] text-teal-100/80 ${blurClass}`}>
                +{lentSummary.secondary.join(', ')}
              </span>
            )}
          </Link>

          <Link
            href="/transactions?filter=borrowed"
            className="rounded-xl bg-white/12 hover:bg-white/18 border border-white/15 px-3 py-2.5 flex flex-col gap-0.5 transition-colors"
          >
            <span className="text-[11px] font-medium text-teal-100/85 flex items-center gap-1">
              <span className="material-symbols-outlined text-[14px] text-rose-300">call_received</span>
              <span>You owe</span>
            </span>
            <span className={`font-heading tabular-nums text-base font-bold text-white ${blurClass}`}>
              {owedSummary.primary}
            </span>
            {owedSummary.secondary.length > 0 && (
              <span className={`font-mono tabular-nums text-[10px] text-teal-100/80 ${blurClass}`}>
                +{owedSummary.secondary.join(', ')}
              </span>
            )}
          </Link>
        </div>

        <div className="mt-3 pt-2.5 border-t border-white/15 flex items-center justify-between text-[11px] text-teal-50/90">
          <span className="flex items-center gap-1">
            {monthlyGrowth > 0 ? (
              <>
                <span className="material-symbols-outlined text-[14px] text-emerald-300">trending_up</span>
                <span className={`font-mono tabular-nums font-semibold text-emerald-200 ${blurClass}`}>
                  +{formatCurrency(monthlyGrowth, primaryCode)}
                </span>
                <span className="text-teal-100/80">/ 30d</span>
              </>
            ) : monthlyGrowth < 0 ? (
              <>
                <span className="material-symbols-outlined text-[14px] text-rose-300">trending_down</span>
                <span className={`font-mono tabular-nums font-semibold text-rose-200 ${blurClass}`}>
                  {formatCurrency(monthlyGrowth, primaryCode)}
                </span>
                <span className="text-teal-100/80">/ 30d</span>
              </>
            ) : (
              <span>
                <span className="font-mono tabular-nums font-semibold">{activeLentCount + activeOwedCount}</span>{' '}
                active {activeLentCount + activeOwedCount === 1 ? 'ledger' : 'ledgers'}
              </span>
            )}
          </span>
          <Link
            href="/analytics"
            className="font-semibold text-white hover:underline flex items-center gap-0.5"
          >
            <span>Analytics</span>
            <span className="material-symbols-outlined text-[14px]">chevron_right</span>
          </Link>
        </div>
      </div>

      {/* Desktop Grid (md:grid-cols-4 matching SkeletonBalanceCards) */}
      <div className="hidden md:grid md:grid-cols-4 gap-4">
        {/* Featured Overall Balance Card */}
        <div className="md:col-span-2 bg-[var(--surface-container-lowest)] rounded-2xl p-5 lg:p-6 border border-[var(--outline-variant)]/30 flex flex-col justify-between relative overflow-hidden group shadow-sm hover:shadow-md transition-all">
          <div className="absolute right-[-24px] top-[-24px] w-44 h-44 bg-[var(--secondary-container)]/20 rounded-full blur-3xl group-hover:scale-125 transition-transform duration-700 pointer-events-none" />

          <div className="relative z-10">
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 text-[var(--on-surface-variant)]">
                <div className="w-7 h-7 rounded-lg bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center">
                  <span className="material-symbols-outlined text-[16px]">account_balance</span>
                </div>
                <span className="text-[11px] uppercase tracking-wider font-semibold">
                  Overall Balance
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide border ${
                    primaryNetVal > 0
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
                      : primaryNetVal < 0
                      ? 'bg-red-500/10 text-[var(--error)] border-red-500/25'
                      : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/30'
                  }`}
                >
                  {statusLabel}
                </span>

                <button
                  type="button"
                  onClick={togglePrivacyBlur}
                  aria-label={privacyBlur ? 'Show balance amounts' : 'Hide balance amounts'}
                  aria-pressed={privacyBlur}
                  title={privacyBlur ? 'Show amounts' : 'Blur amounts for privacy'}
                  className="w-8 h-8 rounded-lg border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] flex items-center justify-center transition-colors cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">
                    {privacyBlur ? 'visibility_off' : 'visibility'}
                  </span>
                </button>
              </div>
            </div>

            <div className="mt-1.5 flex items-baseline gap-2.5 flex-wrap">
              <div
                className={`font-heading tabular-nums text-3xl lg:text-[2.5rem] leading-none font-bold tracking-tight ${blurClass} ${
                  primaryNetVal > 0
                    ? 'text-[var(--primary)]'
                    : primaryNetVal < 0
                    ? 'text-[var(--error)]'
                    : 'text-[var(--on-surface)]'
                }`}
              >
                {formattedNetPrimary}
              </div>
              {netSummary.secondary.length > 0 && (
                <div className={`flex items-center gap-1.5 flex-wrap ${blurClass}`}>
                  {netSummary.secondary.map((sec, idx) => (
                    <span
                      key={idx}
                      className="font-mono tabular-nums text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[var(--surface-container)] text-[var(--on-surface)] border border-[var(--outline-variant)]/25"
                    >
                      {sec}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Visual Portfolio Allocation Bar */}
            <div className="mt-5 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[var(--secondary)] inline-block" />
                  <span>
                    Owed to you (<span className="font-mono tabular-nums">{totalExposure > 0 ? `${lentSharePercent}%` : '0%'}</span>)
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  <span>
                    You owe (<span className="font-mono tabular-nums">{totalExposure > 0 ? `${owedSharePercent}%` : '0%'}</span>)
                  </span>
                  <span className="w-2 h-2 rounded-full bg-[var(--error)] inline-block" />
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-[var(--surface-container-high)] overflow-hidden flex">
                {totalExposure > 0 ? (
                  <>
                    <div
                      className="h-full bg-[var(--secondary)] transition-all duration-500"
                      style={{ width: `${lentSharePercent}%` }}
                    />
                    <div
                      className="h-full bg-[var(--error)]/80 transition-all duration-500"
                      style={{ width: `${owedSharePercent}%` }}
                    />
                  </>
                ) : (
                  <div className="h-full w-full bg-[var(--outline-variant)]/30" />
                )}
              </div>
            </div>
          </div>

          <div className="relative z-10 mt-5 flex items-center justify-between flex-wrap gap-2 border-t border-[var(--outline-variant)]/20 pt-3.5">
            <div className="text-xs flex items-center gap-1 font-semibold">
              {monthlyGrowth > 0 ? (
                <span className="text-[var(--secondary)] flex items-center gap-1">
                  <span className="material-symbols-outlined text-[16px]">trending_up</span>
                  <span className={`font-mono tabular-nums ${blurClass}`}>
                    +{formatCurrency(monthlyGrowth, primaryCode)}
                  </span>
                  <span className="font-medium text-[var(--on-surface-variant)]">est. 30-day interest</span>
                </span>
              ) : monthlyGrowth < 0 ? (
                <span className="text-[var(--error)] flex items-center gap-1">
                  <span className="material-symbols-outlined text-[16px]">trending_down</span>
                  <span className={`font-mono tabular-nums ${blurClass}`}>
                    {formatCurrency(monthlyGrowth, primaryCode)}
                  </span>
                  <span className="font-medium text-[var(--on-surface-variant)]">est. 30-day cost</span>
                </span>
              ) : (
                <span className="text-[var(--on-surface-variant)] flex items-center gap-1 font-medium">
                  <span className="material-symbols-outlined text-[16px]">verified</span>
                  <span>Interest-free portfolio</span>
                </span>
              )}
            </div>
            <Link
              href="/analytics"
              className="text-xs font-semibold text-[var(--primary)] hover:underline flex items-center gap-0.5"
            >
              <span>
                <span className="font-mono tabular-nums">{activeLentCount + activeOwedCount}</span> Active{' '}
                {activeLentCount + activeOwedCount === 1 ? 'Ledger' : 'Ledgers'}
              </span>
              <span className="material-symbols-outlined text-[15px]">chevron_right</span>
            </Link>
          </div>
        </div>

        {/* You're owed Card */}
        <Link
          href="/transactions?filter=lent"
          className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 lg:p-6 border border-[var(--outline-variant)]/30 hover:border-[var(--secondary)]/45 flex flex-col justify-between shadow-sm hover:shadow-md transition-all group cursor-pointer"
        >
          <div>
            <div className="flex items-center justify-between text-[var(--on-surface-variant)] mb-2.5">
              <span className="text-[11px] uppercase tracking-wider font-semibold group-hover:text-[var(--on-surface)] transition-colors">
                You&apos;re owed
              </span>
              <div className="w-7 h-7 rounded-lg bg-emerald-500/12 text-[var(--secondary)] flex items-center justify-center group-hover:scale-105 transition-transform">
                <span className="material-symbols-outlined text-[16px]">call_made</span>
              </div>
            </div>
            <div className={`font-heading tabular-nums text-2xl lg:text-[1.75rem] leading-tight font-bold text-[var(--on-surface)] ${blurClass}`}>
              {lentSummary.primary}
            </div>
            {lentSummary.secondary.length > 0 && (
              <div className={`mt-1.5 flex items-center gap-1 flex-wrap ${blurClass}`}>
                {lentSummary.secondary.map((sec, idx) => (
                  <span
                    key={idx}
                    className="font-mono tabular-nums text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[var(--surface-container)] text-[var(--on-surface-variant)]"
                  >
                    + {sec}
                  </span>
                ))}
              </div>
            )}
            {totalInterestAccrued > 0 && (
              <div className={`mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/10 text-[var(--secondary)] text-[11px] font-semibold ${blurClass}`}>
                <span className="material-symbols-outlined text-[13px]">add_chart</span>
                <span className="font-mono tabular-nums">
                  +{formatCurrency(totalInterestAccrued, primaryCode, { showDecimals: true })}
                </span>
                <span>interest</span>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[var(--outline-variant)]/20 mt-5 flex items-center justify-between">
            <span className="text-xs text-[var(--on-surface-variant)]">
              {activeLentCount === 0
                ? 'No active receivables'
                : `${activeLentCount} active ${activeLentCount === 1 ? 'receivable' : 'receivables'}`}
            </span>
            <span className="material-symbols-outlined text-[16px] text-[var(--on-surface-variant)] group-hover:text-[var(--secondary)] group-hover:translate-x-0.5 transition-all">
              arrow_forward
            </span>
          </div>
        </Link>

        {/* You owe Card */}
        <Link
          href="/transactions?filter=borrowed"
          className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 lg:p-6 border border-[var(--outline-variant)]/30 hover:border-[var(--error)]/45 flex flex-col justify-between shadow-sm hover:shadow-md transition-all group cursor-pointer"
        >
          <div>
            <div className="flex items-center justify-between text-[var(--on-surface-variant)] mb-2.5">
              <span className="text-[11px] uppercase tracking-wider font-semibold group-hover:text-[var(--on-surface)] transition-colors">
                You owe
              </span>
              <div className="w-7 h-7 rounded-lg bg-red-500/12 text-[var(--error)] flex items-center justify-center group-hover:scale-105 transition-transform">
                <span className="material-symbols-outlined text-[16px]">call_received</span>
              </div>
            </div>
            <div className={`font-heading tabular-nums text-2xl lg:text-[1.75rem] leading-tight font-bold text-[var(--on-surface)] ${blurClass}`}>
              {owedSummary.primary}
            </div>
            {owedSummary.secondary.length > 0 && (
              <div className={`mt-1.5 flex items-center gap-1 flex-wrap ${blurClass}`}>
                {owedSummary.secondary.map((sec, idx) => (
                  <span
                    key={idx}
                    className="font-mono tabular-nums text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[var(--surface-container)] text-[var(--on-surface-variant)]"
                  >
                    + {sec}
                  </span>
                ))}
              </div>
            )}
            {borrowingInterestAccrued > 0 && (
              <div className={`mt-2 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/10 text-[var(--error)] text-[11px] font-semibold ${blurClass}`}>
                <span className="material-symbols-outlined text-[13px]">trending_up</span>
                <span className="font-mono tabular-nums">
                  +{formatCurrency(borrowingInterestAccrued, primaryCode, { showDecimals: true })}
                </span>
                <span>interest</span>
              </div>
            )}
          </div>

          <div className="pt-4 border-t border-[var(--outline-variant)]/20 mt-5 flex items-center justify-between">
            <span className="text-xs text-[var(--on-surface-variant)]">
              {activeOwedCount === 0
                ? 'All obligations clear'
                : `${activeOwedCount} active ${activeOwedCount === 1 ? 'payable' : 'payables'}`}
            </span>
            <span className="material-symbols-outlined text-[16px] text-[var(--on-surface-variant)] group-hover:text-[var(--error)] group-hover:translate-x-0.5 transition-all">
              arrow_forward
            </span>
          </div>
        </Link>
      </div>
    </section>
  );
});
