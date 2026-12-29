'use client';

import React, { useState, useEffect, useMemo, useId } from 'react';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import type { Debt, Payment, Profile, PaymentMethod } from '@/lib/types/database';
import { calculateDebtBalance, round2, SETTLEMENT_TOLERANCE } from '@/lib/utils/interest';
import { formatCurrency, CURRENCY_SYMBOLS } from '@/lib/utils/currency';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { parseSplitDetails, getCleanDebtNotes, getDebtDisplayLabel } from '@/lib/utils/split-bills';
import { useToast } from '@/components/ui/ToastProvider';
import {
  generateUPILink,
  generateUPIQRCodeDataURL,
  getSortedUPIAppsForUser,
  getUPIAppLaunchUrl,
  maskBankAccount,
} from '@/lib/utils/upi-link';

export type RepayAllocationStrategy = 'avalanche' | 'due_date' | 'fifo';

interface PersonRepaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  person: Profile;
  debts: Debt[];
  payments: Payment[];
  currentUserId: string;
  currency?: string;
  initialSelectedDebtId?: string | null;
  onPaymentRecorded?: () => void;
}

function formatDueDateSafe(dueDate?: string | null): string | null {
  if (!dueDate) return null;
  const clean = dueDate.trim().split('T')[0];
  const parts = clean.split('-').map(Number);
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    const dt = new Date(parts[0], parts[1] - 1, parts[2]);
    return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  const parsed = new Date(dueDate);
  if (isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function PersonRepaymentModal({
  isOpen,
  onClose,
  person,
  debts,
  payments,
  currentUserId,
  currency = 'inr',
  initialSelectedDebtId,
  onPaymentRecorded,
}: PersonRepaymentModalProps) {
  if (!isOpen) return null;

  return (
    <PersonRepaymentModalContent
      key={`${person.id}:${initialSelectedDebtId || 'ALL'}`}
      onClose={onClose}
      person={person}
      debts={debts}
      payments={payments}
      currentUserId={currentUserId}
      currency={currency}
      initialSelectedDebtId={initialSelectedDebtId}
      onPaymentRecorded={onPaymentRecorded}
    />
  );
}

function PersonRepaymentModalContent({
  onClose,
  person,
  debts,
  payments,
  currentUserId,
  currency = 'inr',
  initialSelectedDebtId,
  onPaymentRecorded,
}: Omit<PersonRepaymentModalProps, 'isOpen'>) {
  const isOpen = true;
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const idPrefix = useId();

  const eligibleDebts = useMemo(() => {
    return debts
      .filter((d) => d.status === 'active' && d.borrower_id === currentUserId)
      .map((d) => {
        const debtPayments = payments.filter((p) => p.debt_id === d.id);
        const calc = calculateDebtBalance(d, debtPayments);
        const pendingAmount = calc.pendingVerificationPaid || 0;
        const allowableBalance = Math.max(0, round2(calc.currentBalance - pendingAmount));
        return {
          debt: d,
          currency: (d.currency || currency).toLowerCase(),
          currentBalance: calc.currentBalance,
          allowableBalance,
          pendingAmount,
          accruedInterest: calc.totalAccruedInterest,
          rate: Number(d.interest_rate) || 0,
        };
      })
      .filter((item) => item.allowableBalance > SETTLEMENT_TOLERANCE);
  }, [debts, payments, currentUserId, currency]);

  const distinctCurrencies = useMemo(() => {
    return Array.from(new Set(eligibleDebts.map((item) => item.currency)));
  }, [eligibleDebts]);

  const hasMixedCurrencies = distinctCurrencies.length > 1;
  const bulkCurrency = useMemo(() => {
    const preferred = currency.toLowerCase();
    if (distinctCurrencies.includes(preferred)) return preferred;
    return distinctCurrencies[0] || preferred;
  }, [currency, distinctCurrencies]);

  const bulkEligibleDebts = useMemo(
    () => eligibleDebts.filter((item) => item.currency === bulkCurrency),
    [eligibleDebts, bulkCurrency]
  );

  const totalBulkAllowable = useMemo(
    () => round2(bulkEligibleDebts.reduce((sum, item) => sum + item.allowableBalance, 0)),
    [bulkEligibleDebts]
  );

  const hasMultipleDebts = eligibleDebts.length > 1;
  const [userRepayMode, setUserRepayMode] = useState<'single' | 'bulk' | null>(null);
  const [userSelectedDebtId, setUserSelectedDebtId] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<RepayAllocationStrategy>('avalanche');

  const [userAmountStr, setUserAmountStr] = useState<string | null>(null);
  const [userAmount, setUserAmount] = useState<number | null>(null);

  const [userChannel, setUserChannel] = useState<'upi' | 'bank' | 'cash' | null>(null);
  const [upiViewTab, setUpiViewTab] = useState<'qr' | 'app'>('qr');
  const [qrState, setQrState] = useState<{ forLink: string; dataUrl: string } | null>(null);
  const [showMaskedAccount, setShowMaskedAccount] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [launchStatus, setLaunchStatus] = useState<string | null>(null);

  const [userPaymentMethod, setUserPaymentMethod] = useState<PaymentMethod | null>(null);
  const [transactionRef, setTransactionRef] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [currentUserUpiId, setCurrentUserUpiId] = useState<string | null>(null);
  const [isCurrentUserIsolated, setIsCurrentUserIsolated] = useState<boolean>(false);

  const defaultRepayMode: 'single' | 'bulk' =
    initialSelectedDebtId && eligibleDebts.some((d) => d.debt.id === initialSelectedDebtId)
      ? 'single'
      : bulkEligibleDebts.length > 1
        ? 'bulk'
        : 'single';
  const repayMode = userRepayMode ?? defaultRepayMode;

  const defaultSelectedDebtId =
    initialSelectedDebtId && eligibleDebts.some((d) => d.debt.id === initialSelectedDebtId)
      ? initialSelectedDebtId
      : eligibleDebts[0]?.debt.id || '';
  const selectedDebtId =
    userSelectedDebtId && eligibleDebts.some((d) => d.debt.id === userSelectedDebtId)
      ? userSelectedDebtId
      : defaultSelectedDebtId;

  const selectedDebtItem = useMemo(() => {
    return eligibleDebts.find((d) => d.debt.id === selectedDebtId) || eligibleDebts[0];
  }, [eligibleDebts, selectedDebtId]);

  const defaultAmount =
    repayMode === 'bulk' ? totalBulkAllowable : selectedDebtItem?.allowableBalance || 0;
  const amount = userAmount ?? defaultAmount;
  const amountStr = userAmountStr ?? (defaultAmount > 0 ? defaultAmount.toFixed(2) : '');

  const activeCurrency =
    repayMode === 'single'
      ? (selectedDebtItem?.debt.currency || currency).toLowerCase()
      : bulkCurrency;
  const isINR = activeCurrency === 'inr';
  const currencySymbol = CURRENCY_SYMBOLS[activeCurrency] || activeCurrency.toUpperCase();

  const hasUpi = isINR && Boolean(person?.upi_id?.trim());
  const hasBank = Boolean(person?.bank_account_number?.trim() || person?.bank_ifsc?.trim());

  const initialChannel: 'upi' | 'bank' | 'cash' =
    person?.preferred_repayment_method === 'bank_transfer' && hasBank
      ? 'bank'
      : hasUpi
        ? 'upi'
        : hasBank
          ? 'bank'
          : 'cash';
  const rawChannel = userChannel ?? initialChannel;
  const repaymentChannel: 'upi' | 'bank' | 'cash' =
    rawChannel === 'upi' && !hasUpi
      ? hasBank
        ? 'bank'
        : 'cash'
      : rawChannel === 'bank' && !hasBank
        ? hasUpi
          ? 'upi'
          : 'cash'
        : rawChannel;
  const setRepaymentChannel = setUserChannel;

  const defaultMethod: PaymentMethod =
    repaymentChannel === 'bank' ? 'bank_transfer' : repaymentChannel === 'cash' ? 'cash' : 'upi';
  const paymentMethod: PaymentMethod =
    userPaymentMethod && (isINR || userPaymentMethod !== 'upi')
      ? userPaymentMethod
      : defaultMethod;
  const setPaymentMethod = setUserPaymentMethod;

  const { sortedApps, userPreferredApp } = useMemo(
    () => getSortedUPIAppsForUser(currentUserUpiId),
    [currentUserUpiId]
  );

  // Fetch current user details
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    async function loadCurrentUser() {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user || cancelled) return;
        const { data: myProf } = await supabase
          .from('profiles')
          .select('is_isolated, upi_id')
          .eq('id', user.id)
          .maybeSingle();
        if (!cancelled && myProf) {
          setIsCurrentUserIsolated(Boolean(myProf.is_isolated));
          if (myProf.upi_id) setCurrentUserUpiId(myProf.upi_id);
        }
      } catch {}
    }
    loadCurrentUser();
    return () => {
      cancelled = true;
    };
  }, [isOpen, supabase]);

  const handleSwitchMode = (mode: 'single' | 'bulk') => {
    setUserRepayMode(mode);
    if (mode === 'bulk') {
      setUserAmount(totalBulkAllowable);
      setUserAmountStr(totalBulkAllowable > 0 ? totalBulkAllowable.toFixed(2) : '');
    } else {
      const currentItem =
        eligibleDebts.find((d) => d.debt.id === selectedDebtId) || eligibleDebts[0];
      if (currentItem) {
        setUserSelectedDebtId(currentItem.debt.id);
        setUserAmount(currentItem.allowableBalance);
        setUserAmountStr(currentItem.allowableBalance.toFixed(2));
      }
    }
  };

  const handleSelectDebt = (debtId: string) => {
    setUserSelectedDebtId(debtId);
    const item = eligibleDebts.find((d) => d.debt.id === debtId);
    if (item) {
      setUserAmount(item.allowableBalance);
      setUserAmountStr(item.allowableBalance.toFixed(2));
    }
  };

  const maxPayable =
    repayMode === 'single' ? selectedDebtItem?.allowableBalance || 0 : totalBulkAllowable;

  const handleAmountChange = (val: string) => {
    const cleaned = val.replace(/[^\d.]/g, '');
    const parts = cleaned.split('.');
    let sanitized = parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    if (parts.length === 2 && parts[1].length > 2) {
      sanitized = `${parts[0]}.${parts[1].slice(0, 2)}`;
    }
    sanitized = sanitized.replace(/^0+(?=\d)/, '');
    setUserAmountStr(sanitized);
    setUserAmount(Math.max(0, parseFloat(sanitized) || 0));
  };

  const handleAmountBlur = () => {
    const parsed = parseFloat(amountStr);
    if (!isNaN(parsed) && parsed > 0) {
      const formatted = round2(parsed);
      setUserAmount(formatted);
      setUserAmountStr(formatted.toFixed(2));
    }
  };

  const setAmountPreset = (val: number) => {
    const formatted = round2(Math.max(0, val));
    setUserAmount(formatted);
    setUserAmountStr(formatted > 0 ? formatted.toFixed(2) : '');
  };

  // Bulk allocations strictly within bulkCurrency, using round2() on every step
  const bulkAllocations = useMemo(() => {
    if (repayMode !== 'bulk') return [];
    const paymentSum = round2(amount);
    if (paymentSum <= 0 || bulkEligibleDebts.length === 0) return [];

    const sorted = [...bulkEligibleDebts].sort((a, b) => {
      if (strategy === 'avalanche') return b.rate - a.rate;
      if (strategy === 'due_date') {
        const dateA = a.debt.due_date ? new Date(a.debt.due_date).getTime() : Infinity;
        const dateB = b.debt.due_date ? new Date(b.debt.due_date).getTime() : Infinity;
        return dateA - dateB;
      }
      return new Date(a.debt.created_at).getTime() - new Date(b.debt.created_at).getTime();
    });

    let remainingFund = paymentSum;
    return sorted.map((item) => {
      if (remainingFund <= SETTLEMENT_TOLERANCE / 2) {
        return {
          debt: item.debt,
          currency: item.currency,
          currentBalance: round2(item.currentBalance),
          allowableBalance: round2(item.allowableBalance),
          allocated: 0,
          newBalance: round2(item.currentBalance),
          rate: item.rate,
        };
      }
      const allocated = round2(Math.min(remainingFund, item.allowableBalance));
      remainingFund = Math.max(0, round2(remainingFund - allocated));
      const newBalance = Math.max(0, round2(item.currentBalance - allocated));
      return {
        debt: item.debt,
        currency: item.currency,
        currentBalance: round2(item.currentBalance),
        allowableBalance: round2(item.allowableBalance),
        allocated,
        newBalance,
        rate: item.rate,
      };
    });
  }, [repayMode, amount, bulkEligibleDebts, strategy]);

  const activeDebtRef =
    repayMode === 'single' && selectedDebtItem ? selectedDebtItem.debt.id.slice(0, 6) : 'BULK';
  const upiLink =
    isINR && person?.upi_id
      ? generateUPILink(
          person.upi_id,
          person.full_name || 'Friend',
          amount > 0 ? amount : undefined,
          'INR',
          `DebtSync Repayment ${activeDebtRef}`
        )
      : '';

  const shouldShowQr = Boolean(upiLink && isINR && repaymentChannel === 'upi');
  const qrCodeDataUrl = shouldShowQr && qrState?.forLink === upiLink ? qrState.dataUrl : '';
  const generatingQr = shouldShowQr && qrState?.forLink !== upiLink;

  useEffect(() => {
    if (!shouldShowQr) return;
    let isMounted = true;
    const timer = setTimeout(() => {
      generateUPIQRCodeDataURL(upiLink, 240).then(
        (url) => {
          if (isMounted) setQrState({ forLink: upiLink, dataUrl: url || '' });
        },
        () => {
          if (isMounted) setQrState({ forLink: upiLink, dataUrl: '' });
        }
      );
    }, 200);
    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [upiLink, shouldShowQr]);

  const copyToClipboard = async (text: string, fieldId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldId);
      setTimeout(() => setCopiedField(null), 2500);
    } catch {
      toast.error('Could not copy to clipboard.');
    }
  };

  const handleLaunchApp = (e: React.MouseEvent<HTMLAnchorElement>, appName: string) => {
    if (!person?.upi_id) return;
    copyToClipboard(person.upi_id, 'vpa');

    const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '').toLowerCase() : '';
    const isMobile = /android|iphone|ipad|ipod/i.test(ua);

    if (!isMobile) {
      e.preventDefault();
      setLaunchStatus(
        `Copied UPI ID (${person.upi_id}). On desktop, scan the QR code or paste it into your mobile app.`
      );
      setTimeout(() => setLaunchStatus(null), 6000);
      return;
    }

    setLaunchStatus(`Copied UPI ID (${person.upi_id}). Opening ${appName}...`);
    setTimeout(() => setLaunchStatus(null), 6000);
  };

  const handleSubmitRepayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = round2(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError('Please enter a valid repayment amount greater than zero.');
      return;
    }
    if (numericAmount > maxPayable + 0.01) {
      setError(
        `Amount cannot exceed the allowable balance of ${formatCurrency(maxPayable, activeCurrency, {
          showDecimals: true,
        })}.`
      );
      return;
    }
    if (isCurrentUserIsolated) {
      setError('Your account is currently restricted. Repayments cannot be logged.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) throw new Error('You must be signed in to log a repayment.');

      if (repayMode === 'single') {
        if (!selectedDebtItem) throw new Error('Please select a loan to repay.');
        const itemCurrency = (selectedDebtItem.debt.currency || currency).toLowerCase();

        const { error: pErr } = await supabase.from('payments').insert({
          debt_id: selectedDebtItem.debt.id,
          paid_by: user.id,
          amount: numericAmount,
          currency: itemCurrency,
          payment_method: paymentMethod,
          transaction_ref: transactionRef.trim() || null,
          note: note.trim() || null,
          is_verified: false,
        });

        if (pErr) throw pErr;

        await supabase.from('activity_log').insert({
          user_id: user.id,
          debt_id: selectedDebtItem.debt.id,
          action: 'repayment_reported',
          details: {
            amount: numericAmount,
            currency: itemCurrency,
            payment_method: paymentMethod,
            transaction_ref: transactionRef.trim() || null,
            note: note.trim() || null,
          },
        });
      } else {
        const validAllocations = bulkAllocations.filter((a) => a.allocated > 0);
        if (validAllocations.length === 0) {
          throw new Error('No matching-currency loans available for bulk allocation.');
        }

        const batchId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
        const totalBulkAmount = round2(
          validAllocations.reduce((sum, a) => sum + a.allocated, 0)
        );
        const breakdown = validAllocations.map((item) => {
          const split = parseSplitDetails(item.debt);
          const cleanNote = getCleanDebtNotes(item.debt.notes);
          const label = split?.title || cleanNote || `Loan #${item.debt.id.slice(0, 6)}`;
          return {
            debt_id: item.debt.id,
            label,
            principal: Number(item.debt.principal) || 0,
            allocated: round2(item.allocated),
            remaining: round2(item.newBalance),
            cleared: item.newBalance <= SETTLEMENT_TOLERANCE,
            rate: item.rate,
          };
        });

        for (let idx = 0; idx < validAllocations.length; idx++) {
          const item = validAllocations[idx];
          const isPrimaryNotification = idx === 0;

          const { error: pErr } = await supabase.from('payments').insert({
            debt_id: item.debt.id,
            paid_by: user.id,
            amount: round2(item.allocated),
            currency: item.currency,
            payment_method: paymentMethod,
            transaction_ref: transactionRef.trim() || null,
            note: note.trim()
              ? `Bulk Repayment (${strategy.toUpperCase()}): ${note.trim()}`
              : `Bulk Repayment (${strategy.toUpperCase()})`,
            is_verified: false,
          });

          if (pErr) throw pErr;

          await supabase.from('activity_log').insert({
            user_id: user.id,
            debt_id: item.debt.id,
            action: 'repayment_reported',
            details: isPrimaryNotification
              ? {
                  amount: round2(item.allocated),
                  total_bulk_amount: totalBulkAmount,
                  currency: item.currency,
                  is_bulk: validAllocations.length > 1,
                  batch_id: batchId,
                  allocations_count: validAllocations.length,
                  strategy: strategy.toUpperCase(),
                  payment_method: paymentMethod,
                  transaction_ref: transactionRef.trim() || null,
                  note: note.trim() || null,
                  breakdown,
                  suppress_notification: false,
                }
              : {
                  amount: round2(item.allocated),
                  currency: item.currency,
                  batch_id: batchId,
                  strategy: strategy.toUpperCase(),
                  payment_method: paymentMethod,
                  transaction_ref: transactionRef.trim() || null,
                  suppress_notification: true,
                },
          });
        }
      }

      invalidateLedgerCache();
      toast.success('Repayment submitted for verification.');
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      onPaymentRecorded?.();
      onClose();
    } catch (err: unknown) {
      console.error('Repayment error:', err);
      const msg = err instanceof Error ? err.message : 'Failed to record repayment.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Repay ${person?.full_name || person?.email || 'Friend'}`}
      subtitle={`Allowable balance: ${formatCurrency(maxPayable, activeCurrency, { showDecimals: true })}`}
      maxWidth="max-w-2xl"
    >
      <form onSubmit={handleSubmitRepayment} className="space-y-5 font-sans">
        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-start gap-2">
              <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5">error</span>
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent('debtsync:open_bug_report', {
                    detail: { error, category: 'bug' },
                  })
                );
              }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-red-600 dark:text-red-400 hover:underline cursor-pointer shrink-0 self-end sm:self-auto bg-red-500/10 px-2.5 py-1.5 rounded-lg"
            >
              <span className="material-symbols-outlined text-[14px]">warning</span>
              <span>Report Issue</span>
            </button>
          </div>
        )}

        {isCurrentUserIsolated && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">security</span>
            <span>Your account is restricted. Repayments cannot be logged.</span>
          </div>
        )}

        {launchStatus && (
          <div className="p-3 rounded-xl bg-[var(--primary)]/10 border border-[var(--primary)]/30 text-[var(--primary)] text-xs flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">launch</span>
            <span>{launchStatus}</span>
          </div>
        )}

        {/* Mixed currency warning */}
        {hasMixedCurrencies && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] text-amber-500 shrink-0 mt-0.5">
              currency_exchange
            </span>
            <span>
              You have loans in multiple currencies ({distinctCurrencies.map((c) => c.toUpperCase()).join(', ')}).
              Bulk repayment only allocates across{' '}
              <strong className="font-mono">{bulkCurrency.toUpperCase()}</strong> loans. Use{' '}
              <strong>Specific Loan</strong> to repay other currencies individually.
            </span>
          </div>
        )}

        {/* Mode Switcher */}
        {hasMultipleDebts && (
          <div className="bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/30 flex">
            <button
              type="button"
              onClick={() => handleSwitchMode('single')}
              className={`flex-1 min-h-[40px] py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                repayMode === 'single'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">receipt_long</span>
              <span>Specific Loan</span>
            </button>
            <button
              type="button"
              onClick={() => handleSwitchMode('bulk')}
              disabled={bulkEligibleDebts.length < 2}
              className={`flex-1 min-h-[40px] py-2 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                repayMode === 'bulk'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">bolt</span>
              <span>
                Bulk Repay ({bulkEligibleDebts.length}{' '}
                {hasMixedCurrencies ? bulkCurrency.toUpperCase() : 'loans'})
              </span>
            </button>
          </div>
        )}

        {/* Single Loan Picker */}
        {repayMode === 'single' && hasMultipleDebts && (
          <div className="space-y-2">
            <span className="text-xs font-semibold text-[var(--on-surface-variant)] block">
              Select Loan to Repay
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-48 overflow-y-auto overscroll-contain pr-1">
              {eligibleDebts.map((item) => {
                const isSelected = item.debt.id === selectedDebtId;
                const d = item.debt;
                const split = parseSplitDetails(d);
                const cleanNote = getCleanDebtNotes(d.notes);
                const displayTitle = split?.title
                  ? split.title
                  : cleanNote || `Loan #${d.id.slice(0, 6)}`;
                const dueLabel = formatDueDateSafe(d.due_date);

                return (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => handleSelectDebt(d.id)}
                    className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-1 ${
                      isSelected
                        ? 'border-[var(--primary)] bg-[var(--primary)]/5 shadow-xs'
                        : 'border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] hover:border-[var(--outline-variant)]/60'
                    }`}
                  >
                    <div className="flex justify-between items-start gap-2">
                      <div className="min-w-0 flex-1 flex items-center gap-1.5">
                        {split && (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-semibold shrink-0">
                            Split
                          </span>
                        )}
                        <span
                          className="text-xs font-semibold text-[var(--on-surface)] truncate"
                          title={getDebtDisplayLabel(d)}
                        >
                          {displayTitle}
                        </span>
                      </div>
                      <span
                        className={`font-mono tabular-nums text-xs font-bold shrink-0 ${
                          isSelected ? 'text-[var(--primary)]' : 'text-[var(--on-surface)]'
                        }`}
                      >
                        {formatCurrency(item.allowableBalance, item.currency, { showDecimals: true })}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-[var(--on-surface-variant)]">
                      <span>{d.interest_rate ? `${d.interest_rate}% APR` : '0%'}</span>
                      {dueLabel && <span>• Due {dueLabel}</span>}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Bulk Strategy & Preview */}
        {repayMode === 'bulk' && (
          <div className="space-y-2.5">
            <div className="flex justify-between items-center">
              <span className="text-xs font-semibold text-[var(--on-surface-variant)]">
                Allocation Strategy
              </span>
              <span className="text-xs text-[var(--primary)] font-semibold">
                {bulkCurrency.toUpperCase()} loans
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: 'avalanche', label: 'Avalanche', desc: 'Highest APR first' },
                { id: 'due_date', label: 'Due Date', desc: 'Earliest deadline' },
                { id: 'fifo', label: 'Oldest First', desc: 'By loan date' },
              ].map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStrategy(s.id as RepayAllocationStrategy)}
                  className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    strategy === s.id
                      ? 'border-[var(--primary)] bg-[var(--primary)]/5 shadow-xs'
                      : 'border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] hover:border-[var(--outline-variant)]/60'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--on-surface)]">{s.label}</div>
                  <div className="text-[11px] text-[var(--on-surface-variant)] truncate">{s.desc}</div>
                </button>
              ))}
            </div>

            {bulkAllocations.length > 0 && (
              <div className="rounded-xl border border-[var(--outline-variant)]/25 bg-[var(--surface-container-low)] p-2.5 space-y-1.5 max-h-36 overflow-y-auto overscroll-contain">
                <div className="text-[11px] font-semibold text-[var(--on-surface-variant)] px-1">
                  Preview ({bulkAllocations.filter((a) => a.allocated > 0).length} of{' '}
                  {bulkAllocations.length} loans)
                </div>
                {bulkAllocations.map((alloc) => {
                  const split = parseSplitDetails(alloc.debt);
                  const cleanNote = getCleanDebtNotes(alloc.debt.notes);
                  const title = split?.title
                    ? split.title
                    : cleanNote || `Loan #${alloc.debt.id.slice(0, 6)}`;
                  return (
                    <div
                      key={alloc.debt.id}
                      className={`flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs ${
                        alloc.allocated > 0
                          ? 'bg-[var(--surface-container)] text-[var(--on-surface)]'
                          : 'opacity-50 text-[var(--on-surface-variant)]'
                      }`}
                    >
                      <span className="truncate font-medium min-w-0 flex-1">{title}</span>
                      <div className="shrink-0 flex items-center gap-2 font-mono tabular-nums">
                        <span className="text-[11px] text-[var(--on-surface-variant)]">
                          of {formatCurrency(alloc.allowableBalance, alloc.currency, { showDecimals: true })}
                        </span>
                        <span
                          className={`font-bold ${
                            alloc.allocated > 0 ? 'text-[var(--primary)]' : 'text-[var(--on-surface-variant)]'
                          }`}
                        >
                          {formatCurrency(alloc.allocated, alloc.currency, { showDecimals: true })}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Hero Amount Input */}
        <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2">
          <div className="flex justify-between items-center gap-2">
            <label
              htmlFor={`${idPrefix}-amount`}
              className="text-xs font-semibold text-[var(--on-surface-variant)]"
            >
              Repayment Amount ({activeCurrency.toUpperCase()})
            </label>
            <span className="text-xs text-[var(--on-surface-variant)]">
              Max:{' '}
              <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                {formatCurrency(maxPayable, activeCurrency, { showDecimals: true })}
              </span>
            </span>
          </div>

          <div className="flex items-baseline gap-2">
            <span className="font-mono text-2xl font-bold text-[var(--on-surface-variant)] select-none">
              {currencySymbol.trim()}
            </span>
            <input
              id={`${idPrefix}-amount`}
              type="text"
              inputMode="decimal"
              required
              placeholder="0.00"
              value={amountStr}
              onChange={(e) => handleAmountChange(e.target.value)}
              onBlur={handleAmountBlur}
              className="amount-hero-input w-full bg-transparent text-[var(--on-surface)] font-mono tabular-nums text-3xl sm:text-4xl font-bold outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5 flex-wrap pt-1">
            <button
              type="button"
              onClick={() => setAmountPreset(maxPayable)}
              className="px-2.5 py-1 rounded-lg text-xs font-semibold border border-[var(--primary)]/40 bg-[var(--primary)]/10 text-[var(--primary)] hover:bg-[var(--primary)]/20 cursor-pointer"
            >
              Full Balance
            </button>
            <button
              type="button"
              onClick={() => setAmountPreset(maxPayable * 0.5)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium border border-[var(--outline-variant)]/30 bg-[var(--surface)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer"
            >
              50%
            </button>
            <button
              type="button"
              onClick={() => setAmountPreset(maxPayable * 0.25)}
              className="px-2.5 py-1 rounded-lg text-xs font-medium border border-[var(--outline-variant)]/30 bg-[var(--surface)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer"
            >
              25%
            </button>
          </div>
        </div>

        {/* Payment Method & Channel */}
        <div className="space-y-3 pt-1 border-t border-[var(--outline-variant)]/20">
          <div className="flex justify-between items-center gap-2">
            <span className="text-xs font-semibold text-[var(--on-surface-variant)]">
              Payment Method
            </span>
            {hasUpi && (
              <span className="font-mono text-[11px] text-[var(--primary)] truncate">
                {person.upi_id}
              </span>
            )}
          </div>

          <div className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/30">
            {hasUpi && (
              <button
                type="button"
                onClick={() => {
                  setRepaymentChannel('upi');
                  setPaymentMethod('upi');
                }}
                className={`flex-1 min-h-[38px] py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  repaymentChannel === 'upi'
                    ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">qr_code_2</span>
                <span>UPI</span>
              </button>
            )}
            {hasBank && (
              <button
                type="button"
                onClick={() => {
                  setRepaymentChannel('bank');
                  setPaymentMethod('bank_transfer');
                }}
                className={`flex-1 min-h-[38px] py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                  repaymentChannel === 'bank'
                    ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                <span className="material-symbols-outlined text-[16px]">account_balance</span>
                <span>Bank</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setRepaymentChannel('cash');
                setPaymentMethod('cash');
              }}
              className={`flex-1 min-h-[38px] py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                repaymentChannel === 'cash'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              <span className="material-symbols-outlined text-[16px]">payments</span>
              <span>Cash / Other</span>
            </button>
          </div>

          {repaymentChannel === 'upi' && hasUpi && (
            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
              <div className="flex justify-between items-center gap-2">
                <div className="flex bg-[var(--surface-container)] p-0.5 rounded-lg border border-[var(--outline-variant)]/20">
                  <button
                    type="button"
                    onClick={() => setUpiViewTab('qr')}
                    className={`py-1 px-2.5 rounded-md text-xs font-semibold cursor-pointer ${
                      upiViewTab === 'qr'
                        ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                        : 'text-[var(--on-surface-variant)]'
                    }`}
                  >
                    Scan QR
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpiViewTab('app')}
                    className={`py-1 px-2.5 rounded-md text-xs font-semibold cursor-pointer ${
                      upiViewTab === 'app'
                        ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                        : 'text-[var(--on-surface-variant)]'
                    }`}
                  >
                    Open App
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => copyToClipboard(person.upi_id || '', 'vpa')}
                  className="text-xs font-semibold text-[var(--primary)] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    {copiedField === 'vpa' ? 'check' : 'content_copy'}
                  </span>
                  <span>{copiedField === 'vpa' ? 'Copied' : 'Copy ID'}</span>
                </button>
              </div>

              {upiViewTab === 'qr' && (
                <div className="flex flex-col items-center justify-center py-2 space-y-2">
                  <div className="p-3 bg-white rounded-2xl shadow-sm border border-neutral-200">
                    {generatingQr || !qrCodeDataUrl ? (
                      <div className="w-[180px] h-[180px] flex items-center justify-center text-xs text-neutral-500">
                        Generating QR...
                      </div>
                    ) : (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={qrCodeDataUrl}
                        alt="UPI Payment QR Code"
                        className="w-[180px] h-[180px] block"
                      />
                    )}
                  </div>
                  <p className="text-xs text-[var(--on-surface-variant)] text-center">
                    Scan with any UPI app to pay{' '}
                    <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                      {formatCurrency(amount > 0 ? amount : maxPayable, activeCurrency, {
                        showDecimals: true,
                      })}
                    </span>
                  </p>
                </div>
              )}

              {upiViewTab === 'app' && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {sortedApps.map((app) => {
                    const isUserPreferred = userPreferredApp?.id === app.id;
                    const launchUrl = getUPIAppLaunchUrl(app.id, upiLink);
                    return (
                      <a
                        key={app.id}
                        href={launchUrl || '#'}
                        onClick={(e) => handleLaunchApp(e, app.name)}
                        className={`min-h-[44px] p-2.5 rounded-xl border flex items-center gap-2 transition-all cursor-pointer ${
                          isUserPreferred
                            ? 'border-[var(--primary)]/60 bg-[var(--primary)]/10 text-[var(--primary)]'
                            : 'border-[var(--outline-variant)]/30 bg-[var(--surface-container)] text-[var(--on-surface)]'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[18px]">{app.icon}</span>
                        <span className="text-xs font-semibold truncate">{app.shortName}</span>
                      </a>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {repaymentChannel === 'bank' && hasBank && (
            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2.5 text-xs">
              <div className="flex justify-between items-center pb-2 border-b border-[var(--outline-variant)]/20">
                <span className="font-semibold text-[var(--on-surface-variant)]">Bank Details</span>
                {person?.bank_ifsc && (
                  <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-mono text-[11px] font-semibold">
                    {person.bank_ifsc}
                  </span>
                )}
              </div>

              {person?.bank_account_holder_name && (
                <div className="flex justify-between items-center gap-2">
                  <span className="text-[var(--on-surface-variant)]">Account Holder</span>
                  <span className="font-semibold text-[var(--on-surface)]">
                    {person.bank_account_holder_name}
                  </span>
                </div>
              )}

              {person?.bank_name && (
                <div className="flex justify-between items-center gap-2">
                  <span className="text-[var(--on-surface-variant)]">Bank</span>
                  <span className="font-semibold text-[var(--on-surface)]">{person.bank_name}</span>
                </div>
              )}

              {person?.bank_account_number && (
                <div className="flex justify-between items-center gap-2">
                  <span className="text-[var(--on-surface-variant)]">Account No.</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                      {showMaskedAccount
                        ? person.bank_account_number
                        : maskBankAccount(person.bank_account_number)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMaskedAccount(!showMaskedAccount)}
                      className="text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer"
                      aria-label={showMaskedAccount ? 'Hide account number' : 'Reveal account number'}
                    >
                      <span className="material-symbols-outlined text-[15px]">
                        {showMaskedAccount ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(person.bank_account_number || '', 'acc')}
                      className="text-[var(--primary)] hover:underline text-xs font-semibold cursor-pointer"
                    >
                      {copiedField === 'acc' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Reference & Note */}
        <div className="space-y-3 pt-1 border-t border-[var(--outline-variant)]/20">
          <div>
            <label
              htmlFor={`${idPrefix}-ref`}
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
            >
              Reference / UTR <span className="font-normal text-[var(--outline)]">(optional)</span>
            </label>
            <input
              id={`${idPrefix}-ref`}
              type="text"
              placeholder="e.g. 12-digit UPI ref or bank UTR"
              value={transactionRef}
              onChange={(e) => setTransactionRef(e.target.value)}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono text-base md:text-sm outline-none focus:border-[var(--primary)]"
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-note`}
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
            >
              Note <span className="font-normal text-[var(--outline)]">(optional)</span>
            </label>
            <input
              id={`${idPrefix}-note`}
              type="text"
              placeholder="e.g. Settled balance"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
            />
          </div>
        </div>

        <div className="pt-2 border-t border-[var(--outline-variant)]/20 flex flex-col sm:flex-row gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loading || amount <= 0 || isCurrentUserIsolated}
            className="flex-[2] min-h-[48px] py-3 px-5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-md active:scale-[0.98] transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-[18px]">
              {loading ? 'sync' : 'check_circle'}
            </span>
            <span>
              {loading
                ? 'Recording...'
                : `Confirm Repayment (${formatCurrency(amount || 0, activeCurrency, { showDecimals: true })})`}
            </span>
          </button>
        </div>

        <p className="text-xs text-[var(--on-surface-variant)] text-center">
          Your friend will be notified to verify this repayment.
        </p>
      </form>
    </Modal>
  );
}
