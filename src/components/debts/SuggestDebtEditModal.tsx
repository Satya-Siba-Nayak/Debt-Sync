'use client';

import React, { useId, useMemo, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Avatar } from '@/components/ui/Avatar';
import { useToast } from '@/components/ui/ToastProvider';
import { CURRENCY_SYMBOLS, SUPPORTED_CURRENCIES, formatCurrency } from '@/lib/utils/currency';
import { round2 } from '@/lib/utils/interest';
import { getCleanDebtNotes } from '@/lib/utils/split-bills';
import { triggerHaptic } from '@/lib/utils/haptics';
import { suggestDebtEdit } from '@/lib/utils/debt-edit-suggestions';
import type { Debt, DebtEditSuggestion } from '@/lib/types/database';

type CompoundFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

const VALID_COMPOUND_FREQS = new Set<CompoundFrequency>(['daily', 'weekly', 'monthly', 'yearly']);
const MAX_PRINCIPAL = 9999999999.99;

function normalizeCompoundFreq(value: string | null | undefined): CompoundFrequency {
  const lowered = (value || '').trim().toLowerCase() as CompoundFrequency;
  return VALID_COMPOUND_FREQS.has(lowered) ? lowered : 'monthly';
}

function normalizeDateKey(value: string | null | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return isoMatch ? isoMatch[1] : '';
}

export function formatSuggestionDueDate(value: string | null | undefined): string {
  const dateKey = normalizeDateKey(value);
  if (!dateKey) return 'None';
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatSuggestionInterestLabel(
  interestType: 'none' | 'simple' | 'compound',
  interestRate: number | null | undefined,
  compoundFreq: CompoundFrequency | null | undefined
): string {
  if (interestType === 'none') return '0% (None)';
  const rate = round2(Math.max(0, Number(interestRate) || 0));
  if (interestType === 'compound') {
    const freq = normalizeCompoundFreq(compoundFreq);
    return `${rate}% Compound (${freq})`;
  }
  return `${rate}% Simple APR`;
}

export interface DebtSuggestionDiffItem {
  field: 'amount' | 'currency' | 'interest' | 'dueDate' | 'notes';
  label: string;
  before: string;
  after: string;
}

export function getDebtSuggestionDiffs(
  debt: Debt,
  proposed: {
    principal: number;
    currency: string;
    interestType: 'none' | 'simple' | 'compound';
    interestRate: number;
    compoundFreq: CompoundFrequency | null;
    dueDate: string | null;
    notes: string | null;
  }
): DebtSuggestionDiffItem[] {
  const diffs: DebtSuggestionDiffItem[] = [];
  const currentCurrency = (debt.currency || 'inr').trim().toLowerCase();
  const proposedCurrency = (proposed.currency || 'inr').trim().toLowerCase();
  const currentPrincipal = round2(Number(debt.principal) || 0);
  const proposedPrincipal = round2(Number(proposed.principal) || 0);

  if (currentCurrency !== proposedCurrency) {
    diffs.push({
      field: 'currency',
      label: 'Currency',
      before: currentCurrency.toUpperCase(),
      after: proposedCurrency.toUpperCase(),
    });
  }

  if (Math.abs(currentPrincipal - proposedPrincipal) > 0.004 || currentCurrency !== proposedCurrency) {
    const hasDecimals =
      Math.abs(currentPrincipal % 1) > 0.004 || Math.abs(proposedPrincipal % 1) > 0.004;
    diffs.push({
      field: 'amount',
      label: 'Amount',
      before: formatCurrency(currentPrincipal, currentCurrency, { showDecimals: hasDecimals }),
      after: formatCurrency(proposedPrincipal, proposedCurrency, { showDecimals: hasDecimals }),
    });
  }

  const currentInterestType = debt.interest_type || 'none';
  const currentInterestRate =
    currentInterestType === 'none' ? 0 : round2(Number(debt.interest_rate) || 0);
  const currentCompoundFreq =
    currentInterestType === 'compound' ? normalizeCompoundFreq(debt.compound_freq) : null;

  const nextInterestType = proposed.interestType || 'none';
  const nextInterestRate =
    nextInterestType === 'none' ? 0 : round2(Math.min(100, Math.max(0, Number(proposed.interestRate) || 0)));
  const nextCompoundFreq =
    nextInterestType === 'compound' ? normalizeCompoundFreq(proposed.compoundFreq) : null;

  if (
    currentInterestType !== nextInterestType ||
    Math.abs(currentInterestRate - nextInterestRate) > 0.001 ||
    currentCompoundFreq !== nextCompoundFreq
  ) {
    diffs.push({
      field: 'interest',
      label: 'Interest',
      before: formatSuggestionInterestLabel(currentInterestType, currentInterestRate, currentCompoundFreq),
      after: formatSuggestionInterestLabel(nextInterestType, nextInterestRate, nextCompoundFreq),
    });
  }

  const currentDue = normalizeDateKey(debt.due_date);
  const nextDue = normalizeDateKey(proposed.dueDate);
  if (currentDue !== nextDue) {
    diffs.push({
      field: 'dueDate',
      label: 'Due',
      before: formatSuggestionDueDate(currentDue),
      after: formatSuggestionDueDate(nextDue),
    });
  }

  const currentNote = getCleanDebtNotes(debt.notes).trim();
  const nextNote = getCleanDebtNotes(proposed.notes).trim();
  if (currentNote !== nextNote) {
    diffs.push({
      field: 'notes',
      label: 'Note',
      before: currentNote || 'None',
      after: nextNote || 'None',
    });
  }

  return diffs;
}

export function getSuggestionDiffsFromRecord(
  debt: Debt,
  suggestion: DebtEditSuggestion
): DebtSuggestionDiffItem[] {
  return getDebtSuggestionDiffs(debt, {
    principal: Number(suggestion.proposed_principal) || 0,
    currency: (suggestion.proposed_currency || debt.currency || 'inr').toLowerCase(),
    interestType: suggestion.proposed_interest_type || 'none',
    interestRate: Number(suggestion.proposed_interest_rate) || 0,
    compoundFreq: suggestion.proposed_compound_freq
      ? normalizeCompoundFreq(suggestion.proposed_compound_freq)
      : null,
    dueDate: suggestion.proposed_due_date,
    notes: suggestion.proposed_notes,
  });
}

export interface SuggestDebtEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  debt: Debt;
  onSubmitted?: () => void;
}

interface SuggestDebtEditFormProps {
  debt: Debt;
  onClose: () => void;
  onSubmitted?: () => void;
}

function SuggestDebtEditForm({ debt, onClose, onSubmitted }: SuggestDebtEditFormProps) {
  const { toast } = useToast();
  const idPrefix = useId();

  const initialCurrency = (debt.currency || 'inr').trim().toLowerCase();
  const initialPrincipal = Number(debt.principal) || 0;
  const initialInterestType = debt.interest_type || 'none';
  const initialInterestRate =
    initialInterestType === 'none'
      ? 0
      : round2(Math.min(100, Math.max(0, Number(debt.interest_rate) || 0)));
  const initialCompoundFreq = normalizeCompoundFreq(debt.compound_freq);
  const initialDueDate = normalizeDateKey(debt.due_date);
  const initialNotes = getCleanDebtNotes(debt.notes);

  const [principalStr, setPrincipalStr] = useState<string>(() =>
    initialPrincipal > 0 ? String(initialPrincipal) : ''
  );
  const [principal, setPrincipal] = useState<number>(initialPrincipal);
  const [currency, setCurrency] = useState<string>(initialCurrency);
  const [interestOpen, setInterestOpen] = useState<boolean>(initialInterestType !== 'none');
  const [interestType, setInterestType] = useState<'none' | 'simple' | 'compound'>(
    initialInterestType
  );
  const [interestRateStr, setInterestRateStr] = useState<string>(() =>
    initialInterestRate > 0 ? String(initialInterestRate) : '0'
  );
  const [interestRate, setInterestRate] = useState<number>(initialInterestRate);
  const [compoundFreq, setCompoundFreq] = useState<CompoundFrequency>(initialCompoundFreq);
  const [dueDate, setDueDate] = useState<string>(initialDueDate);
  const [notes, setNotes] = useState<string>(initialNotes);
  const [reason, setReason] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const ownerIsLender = debt.created_by === debt.lender_id;
  const ownerProfile = ownerIsLender ? debt.lender : debt.borrower;
  const ownerName = ownerProfile?.full_name || ownerProfile?.email || 'Sender';
  const currencySymbol = CURRENCY_SYMBOLS[currency] || `${currency.toUpperCase()} `;

  const effectiveInterestRate =
    interestType === 'none' ? 0 : round2(Math.min(100, Math.max(0, interestRate)));
  const effectiveCompoundFreq: CompoundFrequency | null =
    interestType === 'compound' ? compoundFreq : null;
  const dueDateIso = dueDate ? `${dueDate}T12:00:00Z` : null;

  const diffs = useMemo(
    () =>
      getDebtSuggestionDiffs(debt, {
        principal,
        currency,
        interestType,
        interestRate: effectiveInterestRate,
        compoundFreq: effectiveCompoundFreq,
        dueDate: dueDateIso,
        notes,
      }),
    [debt, principal, currency, interestType, effectiveInterestRate, effectiveCompoundFreq, dueDateIso, notes]
  );

  const isAmountValid = Number.isFinite(principal) && principal > 0 && principal <= MAX_PRINCIPAL;
  const canSubmit = isAmountValid && diffs.length > 0 && !loading;

  const handlePrincipalChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.]/g, '');
    const parts = cleaned.split('.');
    const sanitized =
      parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    setPrincipalStr(sanitized);
    const parsed = parseFloat(sanitized);
    setPrincipal(Number.isFinite(parsed) ? Math.max(0, parsed) : 0);
  };

  const handleInterestRateChange = (raw: string) => {
    setInterestRateStr(raw);
    const parsed = parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setInterestRate(0);
    } else {
      setInterestRate(Math.min(100, round2(parsed)));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!isAmountValid) {
      const msg =
        principal > MAX_PRINCIPAL
          ? 'Amount exceeds maximum ledger limit.'
          : 'Please enter a valid proposed amount greater than zero.';
      setError(msg);
      triggerHaptic('error');
      return;
    }

    if (diffs.length === 0) {
      setError('Change at least one term before submitting your suggestion.');
      triggerHaptic('error');
      return;
    }

    setLoading(true);
    try {
      const result = await suggestDebtEdit({
        debtId: debt.id,
        principal: round2(principal),
        currency: currency.trim().toLowerCase(),
        interestType,
        interestRate: effectiveInterestRate,
        compoundFreq: effectiveCompoundFreq,
        dueDate: dueDateIso,
        notes: notes.trim() || null,
        reason: reason.trim() || null,
      });

      if (!result.success) {
        triggerHaptic('error');
        const msg =
          result.migrationMissing
            ? 'Edit suggestions are not enabled yet on this database.'
            : result.error || 'Could not submit edit suggestion.';
        setError(msg);
        toast.error(msg);
        return;
      }

      triggerHaptic('success');
      toast.success(`Edit suggestion sent to ${ownerName}.`);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      }
      onSubmitted?.();
      onClose();
    } catch (err) {
      triggerHaptic('error');
      const msg = err instanceof Error ? err.message : 'Failed to submit edit suggestion.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const currencyChoices = useMemo(() => {
    const exists = SUPPORTED_CURRENCIES.some((c) => c.code === initialCurrency);
    if (exists) return SUPPORTED_CURRENCIES;
    return [
      { code: initialCurrency, name: initialCurrency.toUpperCase(), symbol: CURRENCY_SYMBOLS[initialCurrency] || initialCurrency.toUpperCase() },
      ...SUPPORTED_CURRENCIES,
    ];
  }, [initialCurrency]);

  return (
    <form onSubmit={handleSubmit} className="space-y-5 font-sans">
      {error && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs flex items-start gap-2">
          <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5">error</span>
          <span>{error}</span>
        </div>
      )}

      {/* Owner context */}
      <div className="p-3.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar src={ownerProfile?.avatar_url} name={ownerName} size="sm" />
          <div className="min-w-0">
            <span className="text-xs font-semibold text-[var(--on-surface)] block truncate">
              Request changes from {ownerName}
            </span>
            <span className="text-[11px] text-[var(--on-surface-variant)] block truncate">
              Current:{' '}
              <span className="font-mono tabular-nums font-semibold">
                {formatCurrency(initialPrincipal, initialCurrency, {
                  showDecimals: Math.abs(initialPrincipal % 1) > 0.004,
                })}
              </span>
              {initialInterestType !== 'none' ? ` • ${initialInterestRate}% ${initialInterestType}` : ' • 0% Free'}
            </span>
          </div>
        </div>
        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/25 shrink-0">
          Pending
        </span>
      </div>

      {/* Hero Amount + Currency */}
      <div className="rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/35 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`${idPrefix}-amount`}
            className="text-xs font-semibold text-[var(--on-surface-variant)]"
          >
            Proposed Amount
          </label>
          <select
            id={`${idPrefix}-currency`}
            aria-label="Proposed currency"
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toLowerCase())}
            className="px-3 py-1.5 min-h-[40px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono text-base md:text-xs font-semibold uppercase outline-none focus:border-[var(--primary)] cursor-pointer"
          >
            {currencyChoices.map((curr) => (
              <option key={curr.code} value={curr.code}>
                {curr.code.toUpperCase()} ({curr.symbol})
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-baseline gap-2 border-b border-[var(--outline-variant)]/30 pb-2 focus-within:border-[var(--primary)] transition-colors">
          <span className="font-mono text-2xl sm:text-3xl font-bold text-[var(--on-surface-variant)] select-none shrink-0">
            {currencySymbol}
          </span>
          <input
            id={`${idPrefix}-amount`}
            type="text"
            inputMode="decimal"
            value={principalStr}
            onChange={(e) => handlePrincipalChange(e.target.value)}
            onFocus={(e) => e.target.select()}
            placeholder="0.00"
            required
            className="amount-hero-input w-full bg-transparent text-[var(--on-surface)] font-mono tabular-nums text-3xl sm:text-4xl font-bold outline-none placeholder:text-[var(--outline-variant)]"
          />
        </div>
        {principal > MAX_PRINCIPAL && (
          <p className="text-[11px] font-medium text-[var(--error)]">
            Maximum supported amount is {formatCurrency(MAX_PRINCIPAL, currency, { showDecimals: true })}.
          </p>
        )}
      </div>

      {/* Collapsible Interest Accordion */}
      <div className="rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] overflow-hidden">
        <button
          type="button"
          onClick={() => setInterestOpen((prev) => !prev)}
          aria-expanded={interestOpen}
          className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-2 hover:bg-[var(--surface-container)]/60 transition-colors cursor-pointer text-left"
        >
          <span className="flex items-center gap-2 text-xs font-semibold text-[var(--on-surface)]">
            <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">percent</span>
            <span>Interest Terms</span>
          </span>
          <span className="flex items-center gap-2 text-xs text-[var(--on-surface-variant)]">
            <span className="font-mono tabular-nums">
              {formatSuggestionInterestLabel(interestType, effectiveInterestRate, effectiveCompoundFreq)}
            </span>
            <span
              className={`material-symbols-outlined text-[18px] transition-transform duration-200 ${
                interestOpen ? 'rotate-180' : ''
              }`}
            >
              expand_more
            </span>
          </span>
        </button>

        {interestOpen && (
          <div className="px-4 pb-4 pt-2 border-t border-[var(--outline-variant)]/20 space-y-3">
            <div className="grid grid-cols-3 gap-2">
              {(['none', 'simple', 'compound'] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    setInterestType(type);
                    if (type !== 'none' && interestRate === 0) {
                      setInterestRate(5);
                      setInterestRateStr('5');
                    }
                  }}
                  className={`min-h-[44px] p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    interestType === type
                      ? 'border-[var(--primary)] bg-[var(--primary)]/10 ring-1 ring-[var(--primary)]'
                      : 'border-[var(--outline-variant)]/35 bg-[var(--surface)] hover:border-[var(--outline-variant)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--on-surface)] capitalize">
                    {type}
                  </div>
                  <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">
                    {type === 'none' ? '0% APR' : type === 'simple' ? 'Linear APR' : 'Compounded'}
                  </div>
                </button>
              ))}
            </div>

            {interestType !== 'none' && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between gap-3">
                  <label
                    htmlFor={`${idPrefix}-apr`}
                    className="text-xs font-medium text-[var(--on-surface-variant)]"
                  >
                    Annual Rate (APR, 0–100%)
                  </label>
                  <div className="relative w-24">
                    <input
                      id={`${idPrefix}-apr`}
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={interestRateStr}
                      onChange={(e) => handleInterestRateChange(e.target.value)}
                      onFocus={(e) => e.target.select()}
                      className="w-full px-2.5 py-2 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-sm font-bold text-right pr-6 outline-none focus:border-[var(--primary)]"
                    />
                    <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-xs font-bold text-[var(--primary)] pointer-events-none">
                      %
                    </span>
                  </div>
                </div>

                <input
                  type="range"
                  aria-label="Proposed annual interest rate slider"
                  min="0"
                  max="100"
                  step="0.5"
                  value={Math.min(100, Math.max(0, interestRate))}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setInterestRate(val);
                    setInterestRateStr(String(val));
                  }}
                  className="w-full accent-[var(--primary)] cursor-pointer"
                />

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--outline)] mr-1">Presets:</span>
                  {[0, 5, 10, 12, 18, 24].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setInterestRate(preset);
                        setInterestRateStr(String(preset));
                      }}
                      className={`min-h-[34px] px-2.5 py-1 rounded-lg font-mono tabular-nums text-xs border transition-colors cursor-pointer ${
                        interestRate === preset
                          ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] font-bold'
                          : 'border-[var(--outline-variant)]/40 bg-[var(--surface)] hover:bg-[var(--surface-container)] text-[var(--on-surface-variant)]'
                      }`}
                    >
                      {preset}%
                    </button>
                  ))}
                </div>

                {interestType === 'compound' && (
                  <div>
                    <label
                      htmlFor={`${idPrefix}-compound-freq`}
                      className="block text-xs font-medium text-[var(--on-surface-variant)] mb-1"
                    >
                      Compounding Frequency
                    </label>
                    <select
                      id={`${idPrefix}-compound-freq`}
                      value={compoundFreq}
                      onChange={(e) => setCompoundFreq(normalizeCompoundFreq(e.target.value))}
                      className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                    >
                      <option value="daily">Daily</option>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                      <option value="yearly">Yearly</option>
                    </select>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Due Date */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label
            htmlFor={`${idPrefix}-due-date`}
            className="text-xs font-semibold text-[var(--on-surface-variant)]"
          >
            Due Date <span className="font-normal text-[var(--outline)]">(optional)</span>
          </label>
          {dueDate && (
            <button
              type="button"
              onClick={() => setDueDate('')}
              className="text-[11px] font-semibold text-[var(--primary)] hover:underline cursor-pointer"
            >
              Clear date
            </button>
          )}
        </div>
        <input
          id={`${idPrefix}-due-date`}
          type="date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm font-mono tabular-nums outline-none focus:border-[var(--primary)]"
        />
      </div>

      {/* Proposed Note */}
      <div>
        <label
          htmlFor={`${idPrefix}-notes`}
          className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1"
        >
          Proposed Note
        </label>
        <textarea
          id={`${idPrefix}-notes`}
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="e.g. Updated dinner split or agreed terms"
          className="w-full px-3.5 py-2.5 min-h-[76px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] resize-y"
        />
      </div>

      {/* Reason / Message */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label
            htmlFor={`${idPrefix}-reason`}
            className="text-xs font-semibold text-[var(--on-surface-variant)]"
          >
            Why are you suggesting this change?{' '}
            <span className="font-normal text-[var(--outline)]">(optional)</span>
          </label>
          <span className="text-[10px] font-mono tabular-nums text-[var(--outline)]">
            {reason.length}/500
          </span>
        </div>
        <input
          id={`${idPrefix}-reason`}
          type="text"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. We deducted the cab fare I paid earlier"
          className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
        />
      </div>

      {/* Live Diff Banner */}
      {diffs.length > 0 ? (
        <div className="p-3.5 rounded-xl bg-[var(--primary)]/8 border border-[var(--primary)]/25 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--primary)]">
            <span className="material-symbols-outlined text-[15px]">difference</span>
            <span>Summary of Changes ({diffs.length})</span>
          </div>
          <div className="space-y-1.5">
            {diffs.map((item) => (
              <div
                key={item.field}
                className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs text-[var(--on-surface)]"
              >
                <span className="font-semibold text-[var(--on-surface-variant)]">
                  {item.label}:
                </span>
                <span className="line-through opacity-70 font-mono tabular-nums max-w-[140px] truncate">
                  {item.before}
                </span>
                <span className="material-symbols-outlined text-[13px] text-[var(--primary)] self-center">
                  arrow_forward
                </span>
                <span className="font-bold text-[var(--primary)] font-mono tabular-nums max-w-[180px] truncate">
                  {item.after}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 text-xs text-[var(--on-surface-variant)] flex items-center gap-2">
          <span className="material-symbols-outlined text-[16px] text-[var(--outline)]">info</span>
          <span>Adjust any field above to propose an edit to {ownerName}.</span>
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--outline-variant)]/20 pb-[env(safe-area-inset-bottom,0px)]">
        <button
          type="button"
          onClick={onClose}
          className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface-variant)] hover:bg-[var(--surface-container)] transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={!canSubmit}
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 active:scale-[0.98] transition-all shadow-md disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1.5"
        >
          {loading ? (
            <>
              <span className="material-symbols-outlined text-[16px] animate-spin">
                progress_activity
              </span>
              <span>Sending...</span>
            </>
          ) : (
            <>
              <span className="material-symbols-outlined text-[16px]">edit_note</span>
              <span>Send Suggestion</span>
            </>
          )}
        </button>
      </div>
    </form>
  );
}

export function SuggestDebtEditModal({
  isOpen,
  onClose,
  debt,
  onSubmitted,
}: SuggestDebtEditModalProps) {
  const ownerIsLender = debt.created_by === debt.lender_id;
  const ownerProfile = ownerIsLender ? debt.lender : debt.borrower;
  const ownerName = ownerProfile?.full_name || ownerProfile?.email || 'Sender';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Suggest an Edit"
      subtitle={`Propose updated terms for ${ownerName} to review before accepting`}
      maxWidth="max-w-xl"
    >
      {isOpen ? (
        <SuggestDebtEditForm
          key={`${debt.id}-${debt.updated_at || debt.created_at}`}
          debt={debt}
          onClose={onClose}
          onSubmitted={onSubmitted}
        />
      ) : null}
    </Modal>
  );
}
