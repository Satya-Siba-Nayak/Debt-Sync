'use client';

import React, { useState, useEffect, useMemo, useId } from 'react';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import type { Debt, PaymentMethod } from '@/lib/types/database';
import { formatCurrency, CURRENCY_SYMBOLS } from '@/lib/utils/currency';
import { round2, isDebtPurgedByAdmin, SETTLEMENT_TOLERANCE } from '@/lib/utils/interest';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { useToast } from '@/components/ui/ToastProvider';
import {
  generateUPILink,
  generateUPIQRCodeDataURL,
  PAYMENT_METHOD_LABELS,
  detectUPIApp,
  PRIMARY_PAYMENT_METHODS,
  UPI_SUB_APPS,
  isUPIMethod,
  getUPIAppLaunchUrl,
  getSortedUPIAppsForUser,
  maskBankAccount,
} from '@/lib/utils/upi-link';

interface PaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  debt: Debt;
  currentBalance: number;
  onPaymentRecorded?: () => void;
}

interface LenderPaymentProfile {
  id: string;
  full_name?: string | null;
  email?: string | null;
  upi_id?: string | null;
  preferred_repayment_method?: 'upi' | 'bank_transfer' | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  bank_ifsc?: string | null;
  bank_account_holder_name?: string | null;
}

const DB_UPI_SUB_METHODS = new Set<string>(['gpay', 'phonepe', 'paytm']);

export function PaymentModal({
  isOpen,
  onClose,
  debt,
  currentBalance,
  onPaymentRecorded,
}: PaymentModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const idPrefix = useId();

  const debtCurrency = (debt.currency || 'inr').toLowerCase();
  const isINR = debtCurrency === 'inr';
  const currencySymbol = CURRENCY_SYMBOLS[debtCurrency] || debtCurrency.toUpperCase();

  const initialFull = round2(Math.max(0, currentBalance));
  const [amountStr, setAmountStr] = useState<string>(() => (initialFull > 0 ? initialFull.toFixed(2) : ''));
  const [amount, setAmount] = useState<number>(initialFull);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(() => (isINR ? 'upi' : 'bank_transfer'));
  const [transactionRef, setTransactionRef] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingLimits, setCheckingLimits] = useState(false);
  const [error, setError] = useState('');
  const [isLender, setIsLender] = useState(false);
  const [pendingAmount, setPendingAmount] = useState(0);
  const [lenderProfile, setLenderProfile] = useState<LenderPaymentProfile | null>(null);
  const [repaymentChannel, setRepaymentChannel] = useState<'upi' | 'bank'>(() => (isINR ? 'upi' : 'bank'));
  const [showMaskedAccount, setShowMaskedAccount] = useState(false);
  const [currentUserUpiId, setCurrentUserUpiId] = useState<string | null>(null);
  const [qrState, setQrState] = useState<{ forLink: string; dataUrl: string } | null>(null);
  const [upiPayTab, setUpiPayTab] = useState<'qr' | 'app'>('qr');
  const [prefillAmount, setPrefillAmount] = useState(true);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [launchStatus, setLaunchStatus] = useState<string | null>(null);
  const [showBankExplainer, setShowBankExplainer] = useState(false);
  const [selectedUpiApp, setSelectedUpiApp] = useState<string>('auto');
  const [isCurrentUserIsolated, setIsCurrentUserIsolated] = useState(false);

  const detectedLenderApp = useMemo(() => detectUPIApp(lenderProfile?.upi_id), [lenderProfile?.upi_id]);

  const { sortedApps, userPreferredApp } = useMemo(
    () => getSortedUPIAppsForUser(currentUserUpiId),
    [currentUserUpiId]
  );

  const hasUpi = isINR && Boolean(lenderProfile?.upi_id?.trim());
  const hasBank = Boolean(
    lenderProfile?.bank_account_number?.trim() || lenderProfile?.bank_ifsc?.trim()
  );
  const hasBothMethods = hasUpi && hasBank;

  const paymentMethodsList: readonly PaymentMethod[] = useMemo(
    () => (isINR ? PRIMARY_PAYMENT_METHODS : PRIMARY_PAYMENT_METHODS.filter((m) => m !== 'upi')),
    [isINR]
  );

  const handleAmountChange = (val: string) => {
    const cleaned = val.replace(/[^\d.]/g, '');
    const parts = cleaned.split('.');
    let sanitized = parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    if (parts.length === 2 && parts[1].length > 2) {
      sanitized = `${parts[0]}.${parts[1].slice(0, 2)}`;
    }
    sanitized = sanitized.replace(/^0+(?=\d)/, '');
    setAmountStr(sanitized);
    setAmount(Math.max(0, parseFloat(sanitized) || 0));
  };

  const handleAmountBlur = () => {
    const parsed = parseFloat(amountStr);
    if (!isNaN(parsed) && parsed > 0) {
      const formatted = round2(parsed);
      setAmount(formatted);
      setAmountStr(formatted.toFixed(2));
    }
  };

  const setAmountUnified = (val: number) => {
    const formatted = round2(Math.max(0, val));
    setAmount(formatted);
    setAmountStr(formatted > 0 ? formatted.toFixed(2) : '');
  };

  const copyToClipboard = async (text: string, fieldId: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(fieldId);
      setTimeout(() => setCopiedField(null), 2500);
    } catch {
      toast.error('Could not copy to clipboard.');
    }
  };

  const handleLaunchApp = (
    e: React.MouseEvent<HTMLAnchorElement>,
    appName: string
  ) => {
    if (!lenderProfile?.upi_id) return;
    copyToClipboard(lenderProfile.upi_id, 'vpa');

    const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '').toLowerCase() : '';
    const isMobile = /android|iphone|ipad|ipod/i.test(ua);

    if (!isMobile) {
      e.preventDefault();
      setLaunchStatus(
        `Copied UPI ID (${lenderProfile.upi_id}). On desktop, scan the QR code or paste it into your mobile UPI app.`
      );
      setTimeout(() => setLaunchStatus(null), 6000);
      return;
    }

    setLaunchStatus(`Copied UPI ID (${lenderProfile.upi_id}). Opening ${appName}...`);
    setTimeout(() => setLaunchStatus(null), 6000);
  };

  const handleDownloadQR = () => {
    if (!qrCodeDataUrl) return;
    const cleanPayee = (lenderProfile?.full_name || 'debtsync-payee')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-');
    const a = document.createElement('a');
    a.href = qrCodeDataUrl;
    a.download = `debtsync-upi-qr-${cleanPayee}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setCopiedField('qr-download');
    setTimeout(() => setCopiedField(null), 2500);
  };

  const handleShareOrSaveQR = async () => {
    if (!qrCodeDataUrl) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.share && navigator.canShare) {
        const res = await fetch(qrCodeDataUrl);
        const blob = await res.blob();
        const file = new File([blob], 'debtsync-upi-qr.png', { type: 'image/png' });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({
            title: `Pay ${lenderProfile?.full_name || 'Friend'}`,
            text: `DebtSync UPI payment of ${formatCurrency(amount || currentBalance, debtCurrency, { showDecimals: true })} to ${lenderProfile?.upi_id}`,
            files: [file],
          });
          return;
        }
      }
    } catch {}
    handleDownloadQR();
  };

  // Standard NPCI UPI deeplink (returns '' for non-INR currencies)
  const activeUpiLink = useMemo(() => {
    if (!isINR || !lenderProfile?.upi_id) return '';
    return generateUPILink(
      lenderProfile.upi_id,
      lenderProfile.full_name || 'Friend',
      prefillAmount && amount > 0 ? amount : undefined,
      'INR',
      `DebtSync Repayment ${debt.id.slice(0, 6)}`
    );
  }, [isINR, lenderProfile, prefillAmount, amount, debt.id]);

  const shouldShowQr = Boolean(activeUpiLink && isINR && repaymentChannel === 'upi');
  const qrCodeDataUrl =
    shouldShowQr && qrState?.forLink === activeUpiLink ? qrState.dataUrl : '';
  const generatingQr = shouldShowQr && qrState?.forLink !== activeUpiLink;

  // Debounced QR code generation (200ms), respecting prefillAmount toggle
  useEffect(() => {
    if (!shouldShowQr) return;
    let isMounted = true;
    const timer = setTimeout(() => {
      generateUPIQRCodeDataURL(activeUpiLink, 240).then(
        (url) => {
          if (isMounted) setQrState({ forLink: activeUpiLink, dataUrl: url || '' });
        },
        () => {
          if (isMounted) setQrState({ forLink: activeUpiLink, dataUrl: '' });
        }
      );
    }, 200);

    return () => {
      isMounted = false;
      clearTimeout(timer);
    };
  }, [activeUpiLink, shouldShowQr]);

  const prevIsOpenRef = React.useRef(false);
  const prevDebtIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      prevIsOpenRef.current = false;
      return;
    }

    const isJustOpening = !prevIsOpenRef.current;
    const isDifferentDebt = prevDebtIdRef.current !== debt.id;

    async function loadRoleAndLimits() {
      setCheckingLimits(true);
      setError('');
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user) return;

        const { data: myProf } = await supabase
          .from('profiles')
          .select('is_isolated, upi_id')
          .eq('id', user.id)
          .maybeSingle();
        setIsCurrentUserIsolated(Boolean(myProf?.is_isolated));
        if (myProf?.upi_id) setCurrentUserUpiId(myProf.upi_id);

        const userIsLender = user.id === debt.lender_id;
        setIsLender(userIsLender);

        if (!userIsLender) {
          let lender: LenderPaymentProfile | null = null;
          const { data: lenderData, error: lErr } = await supabase
            .from('profiles')
            .select(
              'id, full_name, email, upi_id, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name'
            )
            .eq('id', debt.lender_id)
            .maybeSingle();

          if (!lErr && lenderData) {
            lender = lenderData as LenderPaymentProfile;
          } else {
            const { data: fallbackLender } = await supabase
              .from('profiles')
              .select('id, full_name, email, upi_id')
              .eq('id', debt.lender_id)
              .maybeSingle();
            lender = fallbackLender as LenderPaymentProfile | null;
          }

          if (lender) {
            setLenderProfile(lender);

            const hasLenderUpi = isINR && Boolean(lender.upi_id?.trim());
            const hasLenderBank = Boolean(
              lender.bank_account_number?.trim() || lender.bank_ifsc?.trim()
            );
            const prefMethod = lender.preferred_repayment_method || (isINR ? 'upi' : 'bank_transfer');

            if (prefMethod === 'bank_transfer' && hasLenderBank) {
              setRepaymentChannel('bank');
              setPaymentMethod('bank_transfer');
            } else if (hasLenderUpi) {
              setRepaymentChannel('upi');
              setPaymentMethod('upi');
            } else if (hasLenderBank) {
              setRepaymentChannel('bank');
              setPaymentMethod('bank_transfer');
            } else {
              setRepaymentChannel(isINR ? 'upi' : 'bank');
              setPaymentMethod(isINR ? 'cash' : 'bank_transfer');
            }
          }

          const { data: debtPayments } = await supabase
            .from('payments')
            .select('amount, is_verified, verified_at, note')
            .eq('debt_id', debt.id)
            .eq('is_verified', false);

          const isDisputed = (p: { is_verified?: boolean; verified_at?: string | null; note?: string | null }) =>
            (p.is_verified === false && p.verified_at != null) ||
            (typeof p.note === 'string' && p.note.includes('[DISPUTED]'));

          const pendingRows = (debtPayments || []) as Array<{
            amount?: number | string | null;
            is_verified?: boolean;
            verified_at?: string | null;
            note?: string | null;
          }>;
          const activePending = pendingRows.filter((p) => !isDisputed(p));
          const totalPending = round2(
            activePending.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
          );
          setPendingAmount(totalPending);

          if (isJustOpening || isDifferentDebt) {
            const allowable = Math.max(0, round2(currentBalance - totalPending));
            setAmountUnified(allowable);
          }
        } else {
          setPendingAmount(0);
          if (!isINR) {
            setRepaymentChannel('bank');
            setPaymentMethod('bank_transfer');
          }
          if (isJustOpening || isDifferentDebt) {
            setAmountUnified(round2(Math.max(0, currentBalance)));
          }
        }
      } catch (err) {
        console.error('Error loading payment limits:', err);
      } finally {
        setCheckingLimits(false);
      }
    }

    if (isJustOpening || isDifferentDebt) {
      setTransactionRef('');
      setNote('');
      setSelectedUpiApp('auto');
      loadRoleAndLimits();
      prevDebtIdRef.current = debt.id;
    }

    prevIsOpenRef.current = true;
  }, [isOpen, debt.id, debt.lender_id, currentBalance, isINR, supabase]);

  const maxAllowable = isLender
    ? round2(Math.max(0, currentBalance))
    : Math.max(0, round2(currentBalance - pendingAmount));
  const isBlockedByPending = !isLender && maxAllowable <= 0.009;
  const isDebtPurged = isDebtPurgedByAdmin(debt);

  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) throw new Error('You must be signed in to record a payment.');

      if (isCurrentUserIsolated) {
        throw new Error('Your account is currently restricted. Submitting payments is disabled.');
      }

      if (isDebtPurged) {
        throw new Error('This transaction was purged by an administrator. Repayments cannot be submitted.');
      }

      const rawNum = Number(amount);
      if (!Number.isFinite(rawNum) || rawNum <= 0) {
        throw new Error('Payment amount must be greater than zero.');
      }
      const paymentAmount = round2(rawNum);

      const userIsLender = user.id === debt.lender_id;
      const isVerified = userIsLender;
      const currentMax = userIsLender
        ? round2(Math.max(0, currentBalance))
        : Math.max(0, round2(currentBalance - pendingAmount));

      // Cap both lender and borrower payments at remaining balance to prevent fake accrued interest
      if (paymentAmount > currentMax + 0.005) {
        throw new Error(
          userIsLender
            ? `Payment amount cannot exceed the remaining balance of ${formatCurrency(currentMax, debtCurrency, { showDecimals: true })}.`
            : `Payment request exceeds your remaining allowable balance of ${formatCurrency(currentMax, debtCurrency, { showDecimals: true })}.`
        );
      }

      const cleanRef = transactionRef.trim().replace(/[^\w\s-]/g, '').slice(0, 64);
      const rawNote = note.trim().slice(0, 200);

      if (paymentMethod !== 'cash' && !cleanRef) {
        throw new Error(
          paymentMethod === 'bank_transfer'
            ? 'Please enter the bank transfer reference / UTR number.'
            : 'Please enter the transaction reference / UTR ID.'
        );
      }

      const effectiveUpiApp =
        isINR && isUPIMethod(paymentMethod)
          ? selectedUpiApp !== 'auto'
            ? selectedUpiApp
            : detectedLenderApp.isKnownApp
            ? detectedLenderApp.appId
            : null
          : null;

      // Persist selected UPI app cleanly into payment_method (when supported) AND note tag for analytics tracking
      const storedMethod: PaymentMethod =
        effectiveUpiApp && DB_UPI_SUB_METHODS.has(effectiveUpiApp)
          ? (effectiveUpiApp as PaymentMethod)
          : paymentMethod;

      const upiTag =
        effectiveUpiApp && effectiveUpiApp !== 'other'
          ? `[UPI: ${effectiveUpiApp.toUpperCase()}]`
          : '';
      const baseNote = rawNote || (isVerified ? 'Settlement payment' : 'Repayment reported');
      const finalNote = upiTag && !baseNote.includes(upiTag) ? `${baseNote} ${upiTag}` : baseNote;

      const paymentPayload: Record<string, unknown> = {
        debt_id: debt.id,
        paid_by: user.id,
        amount: paymentAmount,
        currency: debtCurrency,
        note: finalNote,
        payment_method: storedMethod,
        transaction_ref: paymentMethod === 'cash' ? null : cleanRef,
        is_verified: isVerified,
        verified_at: isVerified ? new Date().toISOString() : null,
        verified_by: isVerified ? user.id : null,
      };

      let { error: paymentError } = await supabase.from('payments').insert(paymentPayload);
      if (
        paymentError &&
        (paymentError.message?.includes('payment_method') || paymentError.message?.includes('transaction_ref'))
      ) {
        delete paymentPayload.payment_method;
        delete paymentPayload.transaction_ref;
        const retryRes = await supabase.from('payments').insert(paymentPayload);
        paymentError = retryRes.error;
      }

      if (paymentError) throw paymentError;

      if (isVerified && currentBalance - paymentAmount <= SETTLEMENT_TOLERANCE) {
        await supabase
          .from('debts')
          .update({
            status: 'settled',
            settled_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', debt.id);
      }

      await supabase.from('activity_log').insert({
        user_id: user.id,
        debt_id: debt.id,
        action: isVerified ? 'payment_made' : 'repayment_reported',
        details: {
          amount: paymentAmount,
          currency: debtCurrency,
          note: rawNote || null,
          payment_method: storedMethod,
          upi_app: effectiveUpiApp,
          transaction_ref: paymentMethod === 'cash' ? null : cleanRef,
          is_verified: isVerified,
          remaining: isVerified
            ? Math.max(0, round2(currentBalance - paymentAmount))
            : round2(currentBalance),
        },
      });

      invalidateLedgerCache();
      toast.success(isVerified ? 'Payment recorded!' : 'Repayment submitted for verification.');
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      onPaymentRecorded?.();
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to record payment.';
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
      title={isLender ? 'Record Received Payment' : 'Report Repayment'}
      subtitle={`Remaining balance: ${formatCurrency(round2(currentBalance), debtCurrency, { showDecimals: true })}`}
      maxWidth="max-w-md"
    >
      <form onSubmit={handlePayment} className="space-y-5 font-sans">
        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-[var(--error)]/25 text-[var(--error)] text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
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
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--error)] hover:underline cursor-pointer shrink-0 self-end sm:self-auto bg-red-500/10 px-2.5 py-1.5 rounded-lg"
            >
              <span className="material-symbols-outlined text-[14px]">warning</span>
              <span>Report Issue</span>
            </button>
          </div>
        )}

        {isCurrentUserIsolated && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">security</span>
            <span>Your account is restricted. Submitting payments is disabled.</span>
          </div>
        )}

        {isDebtPurged && (
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-xs space-y-2">
            <div className="flex items-center gap-2 text-red-700 dark:text-red-400 font-bold text-sm">
              <span className="material-symbols-outlined text-[18px]">admin_panel_settings</span>
              <span>Transaction Purged by Admin</span>
            </div>
            <p className="text-red-700/90 dark:text-red-300/90 leading-relaxed">
              This agreement was purged due to counterparty account termination. Repayments cannot be submitted here.
            </p>
            <a
              href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${debt.id}`}
              className="inline-flex items-center gap-1.5 py-1.5 px-3 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold transition-colors"
            >
              <span className="material-symbols-outlined text-[14px]">mail</span>
              <span>Contact Support</span>
            </a>
          </div>
        )}

        {/* STEP 1: Pay via Quick UPI/QR or Bank (Borrower View) */}
        {!isLender && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] text-[11px] font-bold flex items-center justify-center shrink-0">
                1
              </span>
              <span className="text-xs font-bold text-[var(--on-surface)]">
                Send Payment
              </span>
            </div>

            {hasBothMethods && (
              <div className="grid grid-cols-2 p-1 rounded-xl bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/20 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setRepaymentChannel('upi');
                    setPaymentMethod('upi');
                  }}
                  className={`min-h-[38px] py-1.5 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    repaymentChannel === 'upi'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">qr_code_2</span>
                  <span>UPI &amp; QR</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRepaymentChannel('bank');
                    setPaymentMethod('bank_transfer');
                  }}
                  className={`min-h-[38px] py-1.5 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    repaymentChannel === 'bank'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">account_balance</span>
                  <span>Bank Transfer</span>
                </button>
              </div>
            )}

            {/* UPI & QR Card (INR only) */}
            {isINR && repaymentChannel === 'upi' && lenderProfile?.upi_id && (
              <div className="p-3.5 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--primary)]/25 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs text-[var(--on-surface-variant)]">Pay to:</span>
                    <span className="font-mono text-xs font-bold text-[var(--on-surface)] truncate">
                      {lenderProfile.upi_id}
                    </span>
                    {detectedLenderApp.isKnownApp && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${detectedLenderApp.badgeClass}`}
                      >
                        {detectedLenderApp.shortName}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyToClipboard(lenderProfile.upi_id!, 'vpa')}
                    className="text-[var(--primary)] hover:underline shrink-0 font-semibold flex items-center gap-1 cursor-pointer text-xs"
                  >
                    <span className="material-symbols-outlined text-[15px]">
                      {copiedField === 'vpa' ? 'check' : 'content_copy'}
                    </span>
                    <span>{copiedField === 'vpa' ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>

                {/* Amount Pre-fill Switch */}
                <div className="flex items-center justify-between text-xs p-2.5 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/20">
                  <span className="font-medium text-[var(--on-surface)]">Include amount in QR / link</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefillAmount}
                    onClick={() => setPrefillAmount(!prefillAmount)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-all cursor-pointer ${
                      prefillAmount
                        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30'
                        : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] border border-[var(--outline-variant)]/30'
                    }`}
                  >
                    {prefillAmount ? 'On' : 'Off (Manual)'}
                  </button>
                </div>

                <div className="grid grid-cols-2 p-1 rounded-xl bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/20 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setUpiPayTab('qr')}
                    className={`min-h-[36px] py-1.5 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      upiPayTab === 'qr'
                        ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                        : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[16px]">qr_code_2</span>
                    <span>Scan QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpiPayTab('app')}
                    className={`min-h-[36px] py-1.5 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      upiPayTab === 'app'
                        ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                        : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[16px]">open_in_new</span>
                    <span>Open App</span>
                  </button>
                </div>

                {upiPayTab === 'qr' && (
                  <div className="space-y-2.5">
                    <div className="p-3 bg-white rounded-2xl text-center shadow-sm border border-neutral-200">
                      {generatingQr ? (
                        <div className="w-44 h-44 flex items-center justify-center mx-auto text-neutral-500 text-xs">
                          Updating QR...
                        </div>
                      ) : qrCodeDataUrl ? (
                        <div className="space-y-2">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={qrCodeDataUrl}
                            alt="UPI Payment QR Code"
                            className="w-44 h-44 mx-auto rounded-xl"
                          />
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-100 text-neutral-800 text-[11px] font-medium">
                            <span>{prefillAmount ? 'Amount:' : 'Manual amount'}</span>
                            {prefillAmount && (
                              <span className="font-mono tabular-nums font-bold text-emerald-700">
                                {formatCurrency(amount > 0 ? amount : currentBalance, 'inr', {
                                  showDecimals: true,
                                })}
                              </span>
                            )}
                          </div>
                        </div>
                      ) : null}
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleShareOrSaveQR}
                        className="flex-1 min-h-[44px] py-2 px-3 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/40 text-[var(--on-surface)] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[var(--surface-container)] cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                          {copiedField === 'qr-download' ? 'check' : 'file_download'}
                        </span>
                        <span>{copiedField === 'qr-download' ? 'Saved' : 'Save QR'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => copyToClipboard(lenderProfile.upi_id!, 'vpa')}
                        className="min-h-[44px] py-2 px-3.5 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/40 text-[var(--on-surface)] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[var(--surface-container)] cursor-pointer shrink-0"
                      >
                        <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                          {copiedField === 'vpa' ? 'check' : 'content_copy'}
                        </span>
                        <span>{copiedField === 'vpa' ? 'Copied' : 'Copy ID'}</span>
                      </button>
                    </div>
                  </div>
                )}

                {upiPayTab === 'app' && (
                  <div className="space-y-2.5">
                    {launchStatus && (
                      <div className="p-2.5 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs flex items-center gap-2">
                        <span className="material-symbols-outlined text-[16px]">check_circle</span>
                        <span>{launchStatus}</span>
                      </div>
                    )}

                    {userPreferredApp && (
                      <a
                        href={activeUpiLink ? getUPIAppLaunchUrl(userPreferredApp.id, activeUpiLink) : '#'}
                        onClick={(e) => handleLaunchApp(e, userPreferredApp.name)}
                        target="_top"
                        rel="noopener noreferrer"
                        className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold flex items-center justify-between transition-all cursor-pointer shadow-xs"
                      >
                        <div className="flex items-center gap-2">
                          <span className="material-symbols-outlined text-[18px]">
                            {userPreferredApp.icon}
                          </span>
                          <span>Open {userPreferredApp.shortName}</span>
                        </div>
                        <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                      </a>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                      {sortedApps.map((app) => (
                        <a
                          key={app.id}
                          href={activeUpiLink ? getUPIAppLaunchUrl(app.id, activeUpiLink) : '#'}
                          onClick={(e) => handleLaunchApp(e, app.name)}
                          target="_top"
                          rel="noopener noreferrer"
                          className={`min-h-[44px] py-2 px-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-1 transition-all cursor-pointer ${
                            app.isUserPreferred
                              ? 'border-[var(--primary)]/60 bg-[var(--primary)]/10 text-[var(--primary)]'
                              : 'border-[var(--outline-variant)]/30 bg-[var(--surface)] text-[var(--on-surface)] hover:bg-[var(--surface-container)]'
                          }`}
                        >
                          <span className="truncate">{app.shortName}</span>
                          <span className="material-symbols-outlined text-[14px] text-[var(--outline)] shrink-0">
                            open_in_new
                          </span>
                        </a>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowBankExplainer(!showBankExplainer)}
                  className="w-full text-left flex items-center justify-between text-[11px] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] py-1 cursor-pointer"
                >
                  <span>Why might a direct app link be declined by my bank?</span>
                  <span className="material-symbols-outlined text-[15px]">
                    {showBankExplainer ? 'expand_less' : 'expand_more'}
                  </span>
                </button>

                {showBankExplainer && (
                  <p className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                    Some banks block browser-initiated UPI links to personal accounts. Scanning the QR code or pasting the UPI ID inside your app works reliably.
                  </p>
                )}
              </div>
            )}

            {/* Bank Account Transfer Card */}
            {repaymentChannel === 'bank' && hasBank && lenderProfile && (
              <div className="p-3.5 rounded-2xl bg-[var(--surface-container-low)] border border-teal-500/30 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 font-semibold text-[var(--on-surface)]">
                  <span className="material-symbols-outlined text-[18px] text-teal-600 dark:text-teal-400">
                    account_balance
                  </span>
                  <span>Bank Transfer Details</span>
                </div>

                <div className="p-3 rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--on-surface-variant)]">Account Holder</span>
                    <div className="flex items-center gap-1.5 font-semibold text-[var(--on-surface)]">
                      <span>{lenderProfile.bank_account_holder_name || lenderProfile.full_name || 'Friend'}</span>
                      <button
                        type="button"
                        onClick={() =>
                          copyToClipboard(
                            lenderProfile.bank_account_holder_name || lenderProfile.full_name || '',
                            'name'
                          )
                        }
                        className="text-[var(--primary)] cursor-pointer"
                        aria-label="Copy beneficiary name"
                      >
                        <span className="material-symbols-outlined text-[14px]">
                          {copiedField === 'name' ? 'check' : 'content_copy'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {lenderProfile.bank_name && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--on-surface-variant)]">Bank</span>
                      <span className="font-semibold text-[var(--on-surface)]">{lenderProfile.bank_name}</span>
                    </div>
                  )}

                  {lenderProfile.bank_account_number && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--on-surface-variant)]">Account No.</span>
                      <div className="flex items-center gap-1.5 font-mono tabular-nums font-bold text-[var(--on-surface)]">
                        <span>
                          {showMaskedAccount
                            ? lenderProfile.bank_account_number
                            : maskBankAccount(lenderProfile.bank_account_number)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setShowMaskedAccount(!showMaskedAccount)}
                          className="text-[var(--outline)] hover:text-[var(--on-surface)] cursor-pointer"
                          aria-label={showMaskedAccount ? 'Hide account number' : 'Reveal account number'}
                        >
                          <span className="material-symbols-outlined text-[15px]">
                            {showMaskedAccount ? 'visibility_off' : 'visibility'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(lenderProfile.bank_account_number || '', 'acc')}
                          className="text-[var(--primary)] cursor-pointer"
                          aria-label="Copy account number"
                        >
                          <span className="material-symbols-outlined text-[14px]">
                            {copiedField === 'acc' ? 'check' : 'content_copy'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}

                  {lenderProfile.bank_ifsc && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[var(--on-surface-variant)]">IFSC</span>
                      <div className="flex items-center gap-1.5 font-mono font-bold text-[var(--on-surface)]">
                        <span className="uppercase">{lenderProfile.bank_ifsc}</span>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(lenderProfile.bank_ifsc || '', 'ifsc')}
                          className="text-[var(--primary)] cursor-pointer"
                          aria-label="Copy IFSC"
                        >
                          <span className="material-symbols-outlined text-[14px]">
                            {copiedField === 'ifsc' ? 'check' : 'content_copy'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {!hasUpi && !hasBank && (
              <div className="p-3 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 text-xs text-[var(--on-surface-variant)] flex items-start gap-2">
                <span className="material-symbols-outlined text-[18px] text-amber-500 shrink-0">info</span>
                <span>
                  {isINR
                    ? 'Your friend hasn’t added a UPI ID or bank account yet. You can settle in cash or ask them to add payment details in Settings.'
                    : 'No bank transfer details saved yet. Pay via bank transfer, cash, or another method and enter the reference below.'}
                </span>
              </div>
            )}
          </div>
        )}

        {!isLender && pendingAmount > 0 && isBlockedByPending && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] text-amber-500 shrink-0 mt-0.5">
              pending_actions
            </span>
            <span>
              <strong className="font-mono tabular-nums">
                {formatCurrency(pendingAmount, debtCurrency, { showDecimals: true })}
              </strong>{' '}
              is awaiting confirmation. You cannot submit another payment until it is reviewed.
            </span>
          </div>
        )}

        {!isLender && pendingAmount > 0 && !isBlockedByPending && (
          <div className="p-3 rounded-xl bg-[var(--primary)]/10 border border-[var(--primary)]/20 text-xs text-[var(--on-surface)]">
            <span className="font-mono tabular-nums font-semibold">
              {formatCurrency(pendingAmount, debtCurrency, { showDecimals: true })}
            </span>{' '}
            is pending review. Max additional payment:{' '}
            <span className="font-mono tabular-nums font-bold text-[var(--primary)]">
              {formatCurrency(maxAllowable, debtCurrency, { showDecimals: true })}
            </span>
            .
          </div>
        )}

        {/* STEP 2: Confirm Amount & Reference */}
        <div className="space-y-4 pt-2 border-t border-[var(--outline-variant)]/20">
          {!isLender && (
            <div className="flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-[var(--primary)] text-[var(--on-primary)] text-[11px] font-bold flex items-center justify-center shrink-0">
                2
              </span>
              <span className="text-xs font-bold text-[var(--on-surface)]">
                Confirm Amount &amp; Reference
              </span>
            </div>
          )}

          {/* Hero Amount Input */}
          <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2">
            <div className="flex justify-between items-center gap-2">
              <label
                htmlFor={`${idPrefix}-amount`}
                className="text-xs font-semibold text-[var(--on-surface-variant)]"
              >
                Payment Amount
              </label>
              {maxAllowable > 0 && (
                <button
                  type="button"
                  onClick={() => setAmountUnified(maxAllowable)}
                  className="text-xs text-[var(--primary)] font-semibold hover:underline cursor-pointer"
                >
                  Pay Full (
                  <span className="font-mono tabular-nums">
                    {formatCurrency(maxAllowable, debtCurrency, { showDecimals: true })}
                  </span>
                  )
                </button>
              )}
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
                disabled={isBlockedByPending || loading || checkingLimits}
                value={amountStr}
                placeholder="0.00"
                onChange={(e) => handleAmountChange(e.target.value)}
                onBlur={handleAmountBlur}
                className="amount-hero-input w-full bg-transparent text-[var(--on-surface)] font-mono tabular-nums text-3xl sm:text-4xl font-bold outline-none disabled:opacity-50"
              />
            </div>

            {maxAllowable > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap pt-1">
                <button
                  type="button"
                  onClick={() => setAmountUnified(maxAllowable)}
                  className="px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--primary)]/35 text-[var(--primary)] font-mono tabular-nums text-xs font-semibold hover:bg-[var(--primary)]/10 cursor-pointer"
                >
                  Full
                </button>
                {maxAllowable >= 10 && (
                  <button
                    type="button"
                    onClick={() => setAmountUnified(maxAllowable / 2)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--outline-variant)]/35 text-[var(--on-surface)] font-mono tabular-nums text-xs font-medium hover:bg-[var(--surface-container)] cursor-pointer"
                  >
                    50%
                  </button>
                )}
                {maxAllowable > 500 && (
                  <button
                    type="button"
                    onClick={() => setAmountUnified(500)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--surface)] border border-[var(--outline-variant)]/35 text-[var(--on-surface)] font-mono tabular-nums text-xs font-medium hover:bg-[var(--surface-container)] cursor-pointer"
                  >
                    {formatCurrency(500, debtCurrency)}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Payment Method Selector */}
          <div>
            <span className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5">
              Payment Method
            </span>
            <div className={`grid gap-1.5 ${isINR ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
              {paymentMethodsList.map((m) => {
                const meta = PAYMENT_METHOD_LABELS[m];
                const isSelected = paymentMethod === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPaymentMethod(m)}
                    className={`min-h-[42px] px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                        : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                    }`}
                  >
                    <span className="material-symbols-outlined text-[16px]">{meta?.icon || 'payment'}</span>
                    <span>{meta?.label || m}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* UPI App Picker (INR + UPI only) */}
          {isINR && paymentMethod === 'upi' && (
            <div className="p-3 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--on-surface-variant)]">Which UPI app did you use?</span>
                {detectedLenderApp.isKnownApp && selectedUpiApp === 'auto' && (
                  <span className="text-[11px] text-[var(--primary)] font-semibold">
                    Auto: {detectedLenderApp.shortName}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedUpiApp('auto')}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                    selectedUpiApp === 'auto'
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] font-semibold'
                      : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                  }`}
                >
                  Auto
                </button>
                {UPI_SUB_APPS.map((app) => (
                  <button
                    key={app.id}
                    type="button"
                    onClick={() => setSelectedUpiApp(app.id)}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer ${
                      selectedUpiApp === app.id
                        ? 'bg-[var(--primary)] text-[var(--on-primary)] font-semibold'
                        : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                    }`}
                  >
                    {app.shortName}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Reference / UTR */}
          {paymentMethod !== 'cash' ? (
            <div>
              <label
                htmlFor={`${idPrefix}-ref`}
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                {paymentMethod === 'upi' ? 'UPI Ref / UTR Number' : 'Transaction Reference'}{' '}
                <span className="text-[var(--error)]">*</span>
              </label>
              <input
                id={`${idPrefix}-ref`}
                type="text"
                required
                disabled={isBlockedByPending || loading || checkingLimits}
                value={transactionRef}
                onChange={(e) => setTransactionRef(e.target.value)}
                placeholder={
                  paymentMethod === 'upi'
                    ? '12-digit UTR number'
                    : PAYMENT_METHOD_LABELS[paymentMethod]?.placeholder || 'Receipt / reference ID'
                }
                className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono text-base md:text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>
          ) : (
            <div className="p-2.5 rounded-xl bg-[var(--surface-container)] text-xs text-[var(--on-surface-variant)] flex items-center gap-2">
              <span className="material-symbols-outlined text-[16px] text-amber-500">payments</span>
              <span>No reference ID required for cash payments.</span>
            </div>
          )}

          {/* Note */}
          <div>
            <label
              htmlFor={`${idPrefix}-note`}
              className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
            >
              Note <span className="font-normal text-[var(--outline)]">(optional)</span>
            </label>
            <input
              id={`${idPrefix}-note`}
              type="text"
              disabled={isBlockedByPending || loading || checkingLimits}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Final settlement"
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] disabled:opacity-50"
            />
          </div>
        </div>

        <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loading || checkingLimits || isBlockedByPending || isCurrentUserIsolated || isDebtPurged}
            className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--secondary)] text-[var(--on-secondary)] text-xs font-bold hover:opacity-95 disabled:opacity-50 cursor-pointer"
          >
            {loading
              ? 'Submitting...'
              : checkingLimits
              ? 'Checking...'
              : isDebtPurged
              ? 'Purged'
              : isCurrentUserIsolated
              ? 'Restricted'
              : isLender
              ? 'Record Payment'
              : isBlockedByPending
              ? 'Pending Review'
              : 'Submit Repayment'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
