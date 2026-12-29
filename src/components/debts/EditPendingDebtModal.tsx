'use client';

import React, { useState, useEffect, useId, useMemo } from 'react';
import Link from 'next/link';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import { formatCurrency, SUPPORTED_CURRENCIES } from '@/lib/utils/currency';
import { round2 } from '@/lib/utils/interest';
import {
  parseSplitDetails,
  getCleanDebtNotes,
  buildSplitNotes,
  buildDebtNotesWithMetadata,
} from '@/lib/utils/split-bills';
import type { Debt, SplitBillDetails } from '@/lib/types/database';
import { Avatar } from '../ui/Avatar';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { useToast } from '@/components/ui/ToastProvider';

export interface EditPendingDebtModalProps {
  isOpen: boolean;
  debt: Debt;
  onClose: () => void;
  onDebtUpdated?: () => void;
}

export function EditPendingDebtModal({
  isOpen,
  debt,
  onClose,
  onDebtUpdated,
}: EditPendingDebtModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const idPrefix = useId();

  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [principalStr, setPrincipalStr] = useState<string>(() => String(debt.principal || ''));
  const [principal, setPrincipal] = useState<number>(() => Number(debt.principal) || 0);
  const [currency, setCurrency] = useState<string>(() => debt.currency || 'inr');
  const [interestType, setInterestType] = useState<'none' | 'simple' | 'compound'>(
    () => debt.interest_type || 'none'
  );
  const [interestRateStr, setInterestRateStr] = useState<string>(() =>
    debt.interest_rate !== null && debt.interest_rate !== undefined ? String(debt.interest_rate) : '0.00'
  );
  const [interestRate, setInterestRate] = useState<number>(() => Number(debt.interest_rate) || 0);
  const [compoundFreq, setCompoundFreq] = useState<'daily' | 'weekly' | 'monthly' | 'yearly'>(
    () => (debt.compound_freq as 'daily' | 'weekly' | 'monthly' | 'yearly') || 'monthly'
  );
  const [dueDate, setDueDate] = useState<string>(() =>
    debt.due_date ? debt.due_date.split('T')[0] : ''
  );
  const [notes, setNotes] = useState<string>(() => getCleanDebtNotes(debt.notes));

  const split = parseSplitDetails(debt);
  const isSplit = Boolean(split);
  const [splitTitle, setSplitTitle] = useState<string>(() => split?.title || '');
  const [applyToAllGroup, setApplyToAllGroup] = useState<boolean>(true);

  const prevIsOpenRef = React.useRef(false);
  const prevDebtIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      prevIsOpenRef.current = false;
      return;
    }

    const isJustOpening = !prevIsOpenRef.current;
    const isDifferentDebt = prevDebtIdRef.current !== debt.id;

    async function initUser() {
      const user = await getCurrentUserFast(supabase);
      if (user) setCurrentUserId(user.id);
    }
    initUser();

    if (isJustOpening || isDifferentDebt) {
      setPrincipal(Number(debt.principal) || 0);
      setPrincipalStr(String(debt.principal || ''));
      setCurrency(debt.currency || 'inr');
      setInterestType(debt.interest_type || 'none');
      setInterestRate(Number(debt.interest_rate) || 0);
      setInterestRateStr(
        debt.interest_rate !== null && debt.interest_rate !== undefined
          ? String(debt.interest_rate)
          : '0.00'
      );
      setCompoundFreq((debt.compound_freq as 'daily' | 'weekly' | 'monthly' | 'yearly') || 'monthly');
      setDueDate(debt.due_date ? debt.due_date.split('T')[0] : '');
      setNotes(getCleanDebtNotes(debt.notes));

      const s = parseSplitDetails(debt);
      setSplitTitle(s?.title || '');
      setError('');
      prevDebtIdRef.current = debt.id;
    }

    prevIsOpenRef.current = true;
  }, [isOpen, debt, supabase]);

  const isLender = currentUserId ? debt.lender_id === currentUserId : true;
  const otherParty = isLender ? debt.borrower : debt.lender;
  const otherName = otherParty?.full_name || otherParty?.email || 'Friend';

  const handlePrincipalChange = (val: string) => {
    const sanitized = val.replace(/^0+(?=\d)/, '');
    setPrincipalStr(sanitized);
    setPrincipal(Math.max(0, parseFloat(sanitized) || 0));
  };

  const handleInterestRateChange = (val: string) => {
    setInterestRateStr(val);
    const parsed = parseFloat(val);
    if (isNaN(parsed) || parsed < 0) {
      setInterestRate(0);
    } else {
      setInterestRate(Math.min(500, round2(parsed)));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (debt.status !== 'pending') {
      const msg = 'This agreement was already accepted or declined.';
      toast.info(msg);
      onDebtUpdated?.();
      onClose();
      return;
    }

    const numericPrincipal = round2(principal);
    if (!Number.isFinite(numericPrincipal) || numericPrincipal <= 0) {
      setError('Please enter a valid amount greater than zero.');
      return;
    }

    setLoading(true);

    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) throw new Error('Your session expired. Please sign in again.');

      const cleanNote = notes.trim();
      const clampedRate =
        interestType === 'none' ? null : round2(Math.min(500, Math.max(0, interestRate)));
      const dueDateIso = dueDate ? `${dueDate}T12:00:00Z` : null;

      const updatePayload: Record<string, unknown> = {
        principal: numericPrincipal,
        currency,
        interest_type: interestType,
        interest_rate: clampedRate,
        compound_freq: interestType === 'compound' ? compoundFreq : null,
        due_date: dueDateIso,
        notes: buildDebtNotesWithMetadata(debt, { userNote: cleanNote }) || null,
      };

      let updatedSplitDetails: SplitBillDetails | null = null;
      if (isSplit && split) {
        const updatedTitle = splitTitle.trim() || split.title;
        const targetUserId = isLender ? debt.borrower_id : debt.lender_id;
        const updatedParticipants = split.participants.map((pt) =>
          pt.userId === targetUserId ? { ...pt, shareAmount: numericPrincipal } : pt
        );
        const recalculatedTotal = round2(
          updatedParticipants.reduce((sum, pt) => sum + (Number(pt.shareAmount) || 0), 0)
        );

        updatedSplitDetails = {
          ...split,
          title: updatedTitle,
          totalAmount: recalculatedTotal,
          interestType,
          interestRate: clampedRate,
          compoundFreq: interestType === 'compound' ? compoundFreq : null,
          dueDate: dueDateIso,
          participants: updatedParticipants,
        };

        updatePayload.notes = buildSplitNotes(updatedSplitDetails, cleanNote, debt.notes);
        updatePayload.split_details = updatedSplitDetails;
      }

      // Verify at least 1 pending row was actually updated
      let updatedRows: Array<{ id: string }> | null = null;
      const primaryRes = await supabase
        .from('debts')
        .update(updatePayload)
        .eq('id', debt.id)
        .eq('status', 'pending')
        .select('id');

      if (!primaryRes.error) {
        updatedRows = primaryRes.data as Array<{ id: string }> | null;
      } else {
        const fallbackPayload = { ...updatePayload };
        delete fallbackPayload.split_details;
        const fallbackRes = await supabase
          .from('debts')
          .update(fallbackPayload)
          .eq('id', debt.id)
          .eq('status', 'pending')
          .select('id');
        if (fallbackRes.error) throw fallbackRes.error;
        updatedRows = fallbackRes.data as Array<{ id: string }> | null;
      }

      if (!updatedRows || updatedRows.length === 0) {
        toast.warning('This agreement was already accepted or declined.');
        invalidateLedgerCache();
        window.dispatchEvent(new CustomEvent('debtsync:refresh'));
        onDebtUpdated?.();
        onClose();
        return;
      }

      // Batch sync pending sibling rows in split group only after main row succeeded
      if (isSplit && split && updatedSplitDetails && applyToAllGroup && split.groupId) {
        try {
          const { data: userPendingDebts } = await supabase
            .from('debts')
            .select('id, notes, split_group_id')
            .eq('created_by', user.id)
            .eq('status', 'pending');

          if (userPendingDebts && userPendingDebts.length > 0) {
            const matchingOtherDebts = userPendingDebts.filter(
              (d: { id: string; notes: string | null; split_group_id?: string | null }) =>
                d.id !== debt.id &&
                (d.split_group_id === split.groupId ||
                  (typeof d.notes === 'string' && d.notes.includes(split.groupId)))
            );

            for (const other of matchingOtherDebts) {
              const otherCleanNote = getCleanDebtNotes(other.notes);
              const otherEncodedNotes = buildSplitNotes(
                updatedSplitDetails,
                otherCleanNote,
                other.notes
              );

              const otherPayload: Record<string, unknown> = {
                interest_type: interestType,
                interest_rate: clampedRate,
                compound_freq: interestType === 'compound' ? compoundFreq : null,
                due_date: dueDateIso,
                notes: otherEncodedNotes,
              };

              const res = await supabase
                .from('debts')
                .update({ ...otherPayload, split_details: updatedSplitDetails })
                .eq('id', other.id)
                .eq('status', 'pending');

              if (res.error) {
                await supabase
                  .from('debts')
                  .update(otherPayload)
                  .eq('id', other.id)
                  .eq('status', 'pending');
              }
            }
          }
        } catch (e) {
          console.warn('Batch group update notice:', e);
        }
      }

      await supabase.from('activity_log').insert({
        user_id: user.id,
        debt_id: debt.id,
        action: 'debt_pending_edited',
        details: {
          oldPrincipal: debt.principal,
          newPrincipal: numericPrincipal,
          oldInterestType: debt.interest_type,
          newInterestType: interestType,
          oldInterestRate: debt.interest_rate,
          newInterestRate: clampedRate,
          oldDueDate: debt.due_date,
          newDueDate: dueDate || null,
          notes: cleanNote || null,
          isSplit,
          splitTitle: isSplit ? splitTitle.trim() : null,
        },
      });

      invalidateLedgerCache();
      toast.success('Pending agreement updated.');
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      onDebtUpdated?.();
      onClose();
    } catch (err: unknown) {
      console.error('Failed to update pending transaction:', err);
      const msg = err instanceof Error ? err.message : 'Failed to update transaction agreement.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isSplit ? 'Edit Split Bill Share' : 'Edit Pending Request'}
      subtitle={`Update terms before ${otherName} accepts`}
      maxWidth="max-w-xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5 font-sans">
        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5">error</span>
            <span>{error}</span>
          </div>
        )}

        {/* Friend Info */}
        <div className="p-3.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex items-center justify-between gap-3">
          <Link
            href={`/directory/detail?id=${otherParty?.id || debt.id}`}
            onClick={onClose}
            className="flex items-center gap-2.5 min-w-0 hover:opacity-85 group cursor-pointer"
          >
            <Avatar src={otherParty?.avatar_url} name={otherName} size="sm" />
            <div className="min-w-0">
              <span className="text-xs font-semibold text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline transition-colors block truncate">
                {otherName}
              </span>
              <span className="text-[11px] text-[var(--on-surface-variant)] block truncate">
                {isLender ? 'They owe you' : 'You owe them'}
              </span>
            </div>
          </Link>
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/25 shrink-0">
            Pending Review
          </span>
        </div>

        {/* Split Bill Context */}
        {isSplit && (
          <div className="p-3.5 rounded-xl border border-[var(--primary)]/30 bg-[var(--primary)]/5 space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--primary)]">
              <span className="material-symbols-outlined text-[16px]">call_split</span>
              <span>Split Bill Group Expense</span>
            </div>
            <div>
              <label
                htmlFor={`${idPrefix}-split-title`}
                className="block text-xs font-medium text-[var(--on-surface-variant)] mb-1"
              >
                Expense Title
              </label>
              <input
                id={`${idPrefix}-split-title`}
                type="text"
                value={splitTitle}
                onChange={(e) => setSplitTitle(e.target.value)}
                placeholder="e.g. Dinner, Trip, Groceries"
                className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
          </div>
        )}

        {/* Amount & Currency */}
        <div className="grid grid-cols-3 gap-3">
          <div className="col-span-2">
            <label
              htmlFor={`${idPrefix}-principal`}
              className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
            >
              {isSplit ? 'Share Amount' : 'Principal Amount'}
            </label>
            <input
              id={`${idPrefix}-principal`}
              type="number"
              min="0.01"
              step="0.01"
              value={principalStr}
              placeholder="0.00"
              onChange={(e) => handlePrincipalChange(e.target.value)}
              onFocus={(e) => e.target.select()}
              required
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-lg font-bold outline-none focus:border-[var(--primary)]"
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-currency`}
              className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
            >
              Currency
            </label>
            <select
              id={`${idPrefix}-currency`}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              disabled={isSplit}
              className="w-full px-3 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono text-base md:text-sm uppercase outline-none focus:border-[var(--primary)] disabled:opacity-60"
            >
              {SUPPORTED_CURRENCIES.map((curr) => (
                <option key={curr.code} value={curr.code}>
                  {curr.code.toUpperCase()} ({curr.symbol})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Terms & Interest */}
        <div className="p-4 rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--on-surface-variant)] flex items-center gap-1.5">
              <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">percent</span>
              <span>Interest Terms</span>
            </span>
            <span className="text-xs font-mono tabular-nums text-[var(--on-surface-variant)]">
              {interestType === 'none'
                ? '0%'
                : `${interestRate}% ${interestType === 'simple' ? 'Simple' : 'Compound'} APR`}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => setInterestType('none')}
              className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                interestType === 'none'
                  ? 'border-[var(--primary)] bg-[var(--primary-container)]/15 ring-1 ring-[var(--primary)]'
                  : 'border-[var(--outline-variant)]/30 hover:border-[var(--outline-variant)] bg-[var(--surface)]'
              }`}
            >
              <div className="text-xs font-semibold text-[var(--on-surface)]">None</div>
              <div className="text-[11px] font-mono tabular-nums text-[var(--on-surface-variant)] mt-0.5">
                0% APR
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setInterestType('simple');
                if (interestRate === 0) {
                  setInterestRate(5);
                  setInterestRateStr('5.00');
                }
              }}
              className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                interestType === 'simple'
                  ? 'border-[var(--primary)] bg-[var(--primary-container)]/15 ring-1 ring-[var(--primary)]'
                  : 'border-[var(--outline-variant)]/30 hover:border-[var(--outline-variant)] bg-[var(--surface)]'
              }`}
            >
              <div className="text-xs font-semibold text-[var(--on-surface)]">Simple</div>
              <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">Linear APR</div>
            </button>

            <button
              type="button"
              onClick={() => {
                setInterestType('compound');
                if (interestRate === 0) {
                  setInterestRate(5);
                  setInterestRateStr('5.00');
                }
              }}
              className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                interestType === 'compound'
                  ? 'border-[var(--primary)] bg-[var(--primary-container)]/15 ring-1 ring-[var(--primary)]'
                  : 'border-[var(--outline-variant)]/30 hover:border-[var(--outline-variant)] bg-[var(--surface)]'
              }`}
            >
              <div className="text-xs font-semibold text-[var(--on-surface)]">Compound</div>
              <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">Exponential</div>
            </button>
          </div>

          {interestType !== 'none' && (
            <div className="pt-2 border-t border-[var(--outline-variant)]/20 space-y-3">
              <div className="flex justify-between items-center gap-3">
                <label
                  htmlFor={`${idPrefix}-apr`}
                  className="text-xs font-medium text-[var(--on-surface-variant)]"
                >
                  Annual Interest Rate (APR)
                </label>

                <div className="relative w-24">
                  <input
                    id={`${idPrefix}-apr`}
                    type="number"
                    min="0"
                    max="500"
                    step="0.01"
                    value={interestRateStr}
                    placeholder="0.00"
                    onChange={(e) => handleInterestRateChange(e.target.value)}
                    onFocus={(e) => e.target.select()}
                    className="w-full px-2.5 py-1.5 min-h-[40px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-sm font-bold text-right pr-6 outline-none focus:border-[var(--primary)]"
                  />
                  <span className="absolute right-2 top-1/2 -translate-y-1/2 font-mono text-xs font-bold text-[var(--primary)] pointer-events-none">
                    %
                  </span>
                </div>
              </div>

              <input
                type="range"
                aria-label="Annual Interest Rate slider"
                min="0"
                max="100"
                step="0.25"
                value={Math.min(100, Math.max(0, interestRate))}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setInterestRate(val);
                  setInterestRateStr(val.toFixed(2));
                }}
                className="w-full accent-[var(--primary)] cursor-pointer"
              />

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[var(--outline)] mr-1">Presets:</span>
                {[5, 10, 15, 24, 36].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => {
                      setInterestRate(preset);
                      setInterestRateStr(preset.toFixed(2));
                    }}
                    className={`px-2.5 py-1 rounded-md font-mono tabular-nums text-xs border transition-colors cursor-pointer ${
                      interestRate === preset
                        ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] font-bold'
                        : 'border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] text-[var(--on-surface-variant)]'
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
                    onChange={(e) =>
                      setCompoundFreq(e.target.value as 'daily' | 'weekly' | 'monthly' | 'yearly')
                    }
                    className="w-full px-3 py-2 min-h-[44px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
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

        {/* Due Date & Note */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor={`${idPrefix}-due-date`}
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1"
            >
              Due Date <span className="font-normal text-[var(--outline)]">(optional)</span>
            </label>
            <input
              id={`${idPrefix}-due-date`}
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm font-mono tabular-nums outline-none focus:border-[var(--primary)]"
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-notes`}
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1"
            >
              Notes
            </label>
            <input
              id={`${idPrefix}-notes`}
              type="text"
              placeholder="e.g. For dinner, concert tickets"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
            />
          </div>
        </div>

        {isSplit && (
          <label className="p-3 rounded-xl border border-[var(--outline-variant)]/20 bg-[var(--surface-container-low)] flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={applyToAllGroup}
              onChange={(e) => setApplyToAllGroup(e.target.checked)}
              className="mt-0.5 rounded accent-[var(--primary)]"
            />
            <div className="text-xs">
              <span className="font-semibold text-[var(--on-surface)] block">
                Apply interest terms &amp; due date to all pending friends in this split
              </span>
              <span className="text-[11px] text-[var(--on-surface-variant)] block mt-0.5">
                Updates other friends who haven&apos;t accepted yet.
              </span>
            </div>
          </label>
        )}

        <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--outline-variant)]/20">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface-variant)] hover:bg-[var(--surface-container)] transition-colors cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={loading || principal <= 0}
            className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 active:scale-[0.98] transition-all shadow-md disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1.5"
          >
            {loading ? (
              <>
                <span className="material-symbols-outlined text-[16px] animate-spin">
                  progress_activity
                </span>
                <span>Saving...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[16px]">save</span>
                <span>Update ({formatCurrency(principal, currency, { showDecimals: true })})</span>
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
