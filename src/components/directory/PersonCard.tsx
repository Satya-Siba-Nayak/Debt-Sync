'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { formatCurrency, formatMultiCurrencySummary } from '@/lib/utils/currency';
import { Chip } from '../ui/Chip';
import { Avatar } from '../ui/Avatar';
import { detectUPIApp } from '@/lib/utils/upi-link';

export interface PersonSummary {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  avatarUrl?: string | null;
  netBalance: number; // primary currency: positive = they owe you, negative = you owe them
  lentAmount: number;
  owedAmount: number;
  historicalVolume?: number;
  pendingNetBalance?: number;
  pendingBalancesByCurrency?: Record<string, number>;
  balancesByCurrency?: Record<string, number>;
  status: 'active' | 'settled' | 'pending';
  isShadow?: boolean;
  trustScore?: number;
  trustRating?: string;
  upiId?: string | null;
  secondaryEmails?: string[];
  notes?: string[];
  matchingNote?: string;
  lastInteractionAt?: number;
}

interface PersonCardProps {
  person: PersonSummary;
  currency?: string;
  onRecordDebt?: (personId: string) => void;
}

export const PersonCard = React.memo(function PersonCard({ person, currency = 'inr', onRecordDebt }: PersonCardProps) {
  const primaryCode = (currency || 'inr').toLowerCase();
  const isPendingOnly = person.status === 'pending';
  const hasPendingAmounts =
    isPendingOnly &&
    ((person.pendingBalancesByCurrency && Object.keys(person.pendingBalancesByCurrency).length > 0) ||
      Math.abs(person.pendingNetBalance ?? 0) > 0.01);

  const activeBalanceMap = hasPendingAmounts ? person.pendingBalancesByCurrency : person.balancesByCurrency;
  const activePrimaryVal = hasPendingAmounts
    ? (person.pendingBalancesByCurrency?.[primaryCode] ?? person.pendingNetBalance ?? 0)
    : (person.balancesByCurrency ? (person.balancesByCurrency[primaryCode] ?? 0) : person.netBalance);

  const balanceSummary = useMemo(
    () =>
      activeBalanceMap
        ? formatMultiCurrencySummary(activeBalanceMap, primaryCode, true)
        : { primary: formatCurrency(Math.abs(activePrimaryVal), primaryCode, { showDecimals: true }), secondary: [] },
    [activeBalanceMap, activePrimaryVal, primaryCode]
  );

  const detectedUpi = useMemo(
    () => (person.upiId ? detectUPIApp(person.upiId) : null),
    [person.upiId]
  );

  const primaryVal = activePrimaryVal;

  const isNetPositive = primaryVal > 0.01;
  const isNetNegative = primaryVal < -0.01;
  const isSettled = !isNetPositive && !isNetNegative && balanceSummary.secondary.length === 0;
  const isNewScore = person.trustScore === undefined || person.trustScore === -1;

  const displayVolume =
    person.historicalVolume !== undefined
      ? person.historicalVolume
      : person.lentAmount + person.owedAmount;

  const secondaryContactLine = person.phone || person.email;

  return (
    <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 md:p-[18px] border border-[var(--outline-variant)]/30 flex flex-col justify-between hover:shadow-md transition-shadow relative">
      <div>
        {/* Header: Avatar, Name & Badges */}
        <div className="flex items-start justify-between gap-2 mb-3.5">
          <div className="flex items-center gap-3 min-w-0">
            <Link
              href={`/directory/detail?id=${person.id}`}
              className="shrink-0 hover:opacity-85 transition-opacity"
              title={`View ${person.name}'s contact ledger`}
            >
              <Avatar src={person.avatarUrl} name={person.name} size="md" />
            </Link>
            <div className="min-w-0">
              <Link
                href={`/directory/detail?id=${person.id}`}
                className="font-heading font-bold text-base text-[var(--on-surface)] hover:text-[var(--primary)] transition-colors line-clamp-1"
              >
                {person.name}
              </Link>
              <p className="text-xs text-[var(--on-surface-variant)] truncate mt-0.5">
                {secondaryContactLine}
              </p>
            </div>
          </div>

          <Chip
            label={
              person.status === 'active'
                ? 'Active'
                : person.status === 'pending'
                ? 'Pending'
                : 'Settled'
            }
            variant={
              person.status === 'active'
                ? 'active'
                : person.status === 'pending'
                ? 'pending'
                : 'settled'
            }
          />
        </div>

        {/* Metadata Pills: Trust Score & UPI */}
        <div className="flex items-center gap-1.5 flex-wrap mb-4">
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
              isNewScore
                ? 'bg-[var(--surface-container)] border-[var(--outline-variant)]/30 text-[var(--on-surface-variant)]'
                : 'bg-[var(--surface-container)] border-[var(--outline-variant)]/25 text-[var(--on-surface)]'
            }`}
            title={
              isNewScore
                ? 'New contact — trust score builds after confirmed agreements'
                : `Trust Score: ${person.trustScore} (${person.trustRating || 'Good'})`
            }
          >
            <span
              className={`material-symbols-outlined text-[13px] ${
                isNewScore ? 'text-[var(--outline)]' : 'text-[var(--primary)]'
              }`}
            >
              {isNewScore ? 'auto_awesome' : 'verified_user'}
            </span>
            {isNewScore ? (
              <span>New</span>
            ) : (
              <span className="font-mono tabular-nums font-bold">{person.trustScore}</span>
            )}
          </span>

          {person.upiId && detectedUpi && (
            <span
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/20 text-[11px] font-semibold text-[var(--primary)]"
              title={`UPI ID: ${person.upiId} (${detectedUpi.name})`}
            >
              <span className="material-symbols-outlined text-[13px]">{detectedUpi.icon}</span>
              <span>{detectedUpi.isKnownApp ? detectedUpi.shortName : 'UPI'}</span>
            </span>
          )}

          {person.isShadow && (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/25 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
              Invited
            </span>
          )}
        </div>

        {person.matchingNote && (
          <div className="mb-4 px-3 py-2 rounded-xl bg-[var(--surface-container)] text-xs text-[var(--on-surface-variant)] flex items-center gap-2 border border-[var(--outline-variant)]/25">
            <span className="material-symbols-outlined text-[15px] text-[var(--primary)] shrink-0">
              sticky_note_2
            </span>
            <span className="truncate italic">&quot;{person.matchingNote}&quot;</span>
          </div>
        )}
      </div>

      {/* Bottom Net Balance Box */}
      <div className="bg-[var(--surface-container-low)] rounded-xl p-3.5 border border-[var(--outline-variant)]/20">
        <div className="flex items-baseline justify-between mb-1.5 gap-2">
          <span className="text-[11px] uppercase tracking-wider text-[var(--on-surface-variant)] font-semibold">
            {person.status === 'pending'
              ? 'Proposed Balance'
              : isNetPositive
              ? 'They owe you'
              : isNetNegative
              ? 'You owe them'
              : 'Net balance'}
          </span>

          <div
            className={`font-heading tabular-nums text-base font-bold ${
              isPendingOnly
                ? 'text-amber-600 dark:text-amber-400'
                : isNetPositive
                ? 'text-[var(--secondary)]'
                : isNetNegative
                ? 'text-[var(--error)]'
                : 'text-[var(--on-surface-variant)]'
            }`}
          >
            {activeBalanceMap
              ? `${primaryVal > 0.01 ? '+' : ''}${balanceSummary.primary}`
              : `${primaryVal > 0.01 ? '+' : primaryVal < -0.01 ? '-' : ''}${formatCurrency(Math.abs(primaryVal), primaryCode, { showDecimals: true })}`}
          </div>
        </div>

        {balanceSummary.secondary.length > 0 && (
          <div className="flex items-center justify-end gap-1.5 flex-wrap mb-1.5">
            {balanceSummary.secondary.map((sec, idx) => (
              <span
                key={idx}
                className="font-mono tabular-nums text-[11px] font-semibold px-2 py-0.5 rounded bg-[var(--surface-container)] text-[var(--on-surface)]"
              >
                {sec}
              </span>
            ))}
          </div>
        )}

        {person.status === 'pending' ? (
          <div className="flex justify-between items-center text-[11px] text-amber-700 dark:text-amber-400 pt-2 border-t border-[var(--outline-variant)]/15">
            <span className="flex items-center gap-1 font-medium">
              <span className="material-symbols-outlined text-[13px]">schedule</span>
              <span>Awaiting acceptance</span>
            </span>
            <span className="font-semibold">
              {primaryVal >= 0 ? 'Receivable' : 'Payable'}
            </span>
          </div>
        ) : isSettled ? (
          <div className="flex justify-between items-center text-[11px] text-[var(--on-surface-variant)] pt-2 border-t border-[var(--outline-variant)]/15">
            <span>Lifetime volume</span>
            <span className="font-mono tabular-nums font-semibold text-[var(--on-surface)]">
              {formatCurrency(displayVolume, primaryCode)}
            </span>
          </div>
        ) : (
          <div className="flex justify-between items-center text-[11px] text-[var(--on-surface-variant)] pt-2 border-t border-[var(--outline-variant)]/15">
            <span>
              Lent:{' '}
              <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                {formatCurrency(person.lentAmount, primaryCode)}
              </strong>
            </span>
            <span>
              Borrowed:{' '}
              <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                {formatCurrency(person.owedAmount, primaryCode)}
              </strong>
            </span>
          </div>
        )}

        <div className="mt-3 pt-2.5 border-t border-[var(--outline-variant)]/20 flex items-center gap-1.5">
          <Link
            href={`/directory/detail?id=${person.id}`}
            className="flex-1 min-h-[44px] md:min-h-[34px] py-1.5 px-2.5 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container)] rounded-lg text-xs font-semibold text-[var(--on-surface)] transition-colors border border-[var(--outline-variant)]/25 flex items-center justify-center gap-1"
          >
            <span className="material-symbols-outlined text-[15px] text-[var(--primary)]">menu_book</span>
            <span>Ledger</span>
          </Link>

          {person.owedAmount > 0 && person.status === 'active' && (
            <Link
              href={`/directory/detail?id=${person.id}&action=pay`}
              className="min-h-[44px] md:min-h-[34px] py-1.5 px-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold transition-colors flex items-center justify-center gap-1 shadow-2xs"
              title={`Pay or settle balance with ${person.name}`}
            >
              <span className="material-symbols-outlined text-[15px]">payments</span>
              <span>Pay</span>
            </Link>
          )}

          <button
            type="button"
            onClick={() => onRecordDebt?.(person.id)}
            className="min-h-[44px] md:min-h-[34px] py-1.5 px-3 bg-[var(--primary)] text-[var(--on-primary)] rounded-lg text-xs font-bold hover:opacity-90 transition-opacity flex items-center gap-1 cursor-pointer"
            title="Record a new transaction with this person"
          >
            <span className="material-symbols-outlined text-[15px]">add</span>
            <span>Record</span>
          </button>
        </div>
      </div>
    </div>
  );
});
