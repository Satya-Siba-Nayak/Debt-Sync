'use client';

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import type { Debt, Payment, ActivityLogEntry, DebtEditSuggestion } from '@/lib/types/database';
import {
  calculateDebtBalance,
  isDebtPurgedByAdmin,
  round2,
  sortPaymentsPendingFirst,
  getEffectiveDebtStatus,
  SETTLEMENT_TOLERANCE,
} from '@/lib/utils/interest';
import { invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { formatCurrency } from '@/lib/utils/currency';
import { Chip } from '../ui/Chip';
import { Avatar } from '../ui/Avatar';
import { getDueDateInfo } from '@/lib/utils/due-date';
import {
  respondToDebtEditSuggestion,
  isMissingMigrationError,
  getSuggestionDiffsFromRecord,
} from '@/lib/utils/debt-edit-suggestions';
import { triggerHaptic } from '@/lib/utils/haptics';
import { formatPaymentMethodDisplay } from '@/lib/utils/upi-link';
import {
  parseSplitDetails,
  getCleanDebtNotes,
  parseShareMetadata,
  buildDebtNotesWithMetadata,
  generateShareToken,
  type TransactionShareMetadata,
} from '@/lib/utils/split-bills';
import { respondToDebtAgreement, cancelPendingDebt } from '@/lib/utils/debt-acceptance';
import { useToast, useConfirm } from '@/components/ui/ToastProvider';

const PaymentModal = dynamic(
  () => import('./PaymentModal').then((m) => m.PaymentModal),
  { ssr: false }
);
const CounterpartyNoteModal = dynamic(
  () => import('./CounterpartyNoteModal').then((m) => m.CounterpartyNoteModal),
  { ssr: false }
);
const EditPendingDebtModal = dynamic(
  () => import('./EditPendingDebtModal').then((m) => m.EditPendingDebtModal),
  { ssr: false }
);
const SuggestDebtEditModal = dynamic(
  () => import('./SuggestDebtEditModal').then((m) => m.SuggestDebtEditModal),
  { ssr: false }
);

export interface DebtDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  debt: Debt | null;
  currentUserId: string;
  currency?: string;
  onDebtUpdated?: () => void;
}

const SENSITIVE_SNAPSHOT_KEYS = new Set([
  'transaction_ref',
  'note',
  'content',
  'notes',
  'utr',
  'reference',
  'email',
  'phone',
  'target_email',
  'bank_account_number',
  'upi_id',
]);

function sanitizeDetailsForShare(
  details: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!details || typeof details !== 'object') return {};
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(details)) {
    if (SENSITIVE_SNAPSHOT_KEYS.has(key.toLowerCase())) continue;
    clean[key] = value;
  }
  return clean;
}

function buildPublicShareSnapshot(
  debt: Debt,
  payments: Payment[],
  logs: ActivityLogEntry[],
  nowIso: string
): TransactionShareMetadata['snapshot'] {
  return {
    counterpartyNotes: null,
    dueDate: debt.due_date || null,
    settledAt: debt.settled_at || null,
    payments: payments.slice(0, 10).map((p) => ({
      id: p.id,
      amount: Number(p.amount) || 0,
      currency: p.currency || debt.currency || 'inr',
      created_at: p.created_at,
      is_verified: p.is_verified,
      verified_at: p.verified_at || null,
      payment_method: p.payment_method || null,
      transaction_ref: null,
      note: null,
    })),
    auditLog: logs.slice(0, 12).map((l) => ({
      id: l.id,
      action: l.action,
      created_at: l.created_at,
      details: sanitizeDetailsForShare(l.details),
    })),
    updatedAt: nowIso,
  };
}

function isDisputedPaymentRecord(p: Payment): boolean {
  return (
    (p.is_verified === false && p.verified_at != null) ||
    (typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
  );
}

function formatDueDateDiffDays(dueDate?: string | null): number | null {
  if (!dueDate) return null;
  const clean = dueDate.trim().split('T')[0];
  const parts = clean.split('-').map(Number);
  let dueLocalMs: number;
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    dueLocalMs = new Date(parts[0], parts[1] - 1, parts[2]).getTime();
  } else {
    const parsed = new Date(dueDate);
    if (isNaN(parsed.getTime())) return null;
    dueLocalMs = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
  }
  const now = new Date();
  const todayLocalMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((dueLocalMs - todayLocalMs) / (1000 * 60 * 60 * 24));
}

export function DebtDetailModal(props: DebtDetailModalProps) {
  if (!props.isOpen || !props.debt) return null;
  return <DebtDetailModalInner {...props} debt={props.debt} />;
}

function DebtDetailModalInner({
  isOpen,
  onClose,
  debt: initialDebt,
  currentUserId,
  currency = 'inr',
  onDebtUpdated,
}: Omit<DebtDetailModalProps, 'debt'> & { debt: Debt }) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const confirmDialog = useConfirm();

  const [internalDebt, setInternalDebt] = useState<Debt>(initialDebt);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [verifyingPaymentId, setVerifyingPaymentId] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Share & Visibility states
  const [isShareDrawerOpen, setIsShareDrawerOpen] = useState(false);
  const [shareUpdating, setShareUpdating] = useState(false);
  const [copiedLinkType, setCopiedLinkType] = useState<'participant' | 'global' | null>(null);
  const [isCurrentUserIsolated, setIsCurrentUserIsolated] = useState(false);

  // Sub-modals
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [isNoteModalOpen, setIsNoteModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isSuggestEditModalOpen, setIsSuggestEditModalOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<DebtEditSuggestion[]>([]);
  const [suggestionActionLoading, setSuggestionActionLoading] = useState<string | null>(null);
  const [reminderLoading, setReminderLoading] = useState(false);
  const [reminderFeedback, setReminderFeedback] = useState<string | null>(null);

  const [activeDetailSection, setActiveDetailSection] = useState<
    'all' | 'overview' | 'repayments' | 'audit'
  >('all');

  const [paymentReminderLoading, setPaymentReminderLoading] = useState(false);
  const [paymentReminderFeedback, setPaymentReminderFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const prevDebtIdRef = useRef<string | null>(null);
  const initialDebtRef = useRef<Debt>(initialDebt);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const initialDebtId = initialDebt.id;

  const debt = internalDebt || initialDebt;

  // All derived values memoized unconditionally at the top (zero conditional hooks!)
  const calc = useMemo(
    () => calculateDebtBalance(debt, payments, nowMs),
    [debt, payments, nowMs]
  );
  const effectiveStatus = useMemo(
    () => getEffectiveDebtStatus(debt, payments, calc),
    [debt, payments, calc]
  );
  const dueDateInfo = useMemo(
    () => getDueDateInfo(debt.due_date, effectiveStatus, calc.currentBalance),
    [debt.due_date, effectiveStatus, calc.currentBalance]
  );
  const shareMeta = useMemo(() => parseShareMetadata(debt), [debt]);
  const splitInfo = useMemo(() => parseSplitDetails(debt), [debt]);
  const cleanNotes = useMemo(() => getCleanDebtNotes(debt.notes).trim(), [debt.notes]);
  const sortedPayments = useMemo(() => sortPaymentsPendingFirst(payments), [payments]);

  const { pendingPaymentsList, resolvedPaymentsList, totalPendingAmount } = useMemo(() => {
    const pendingList: Payment[] = [];
    const resolvedList: Payment[] = [];
    let pendingSum = 0;
    for (let i = 0; i < sortedPayments.length; i++) {
      const p = sortedPayments[i];
      if (p.is_verified === false && !isDisputedPaymentRecord(p)) {
        pendingList.push(p);
        pendingSum += Number(p.amount) || 0;
      } else {
        resolvedList.push(p);
      }
    }
    return {
      pendingPaymentsList: pendingList,
      resolvedPaymentsList: resolvedList,
      totalPendingAmount: round2(pendingSum),
    };
  }, [sortedPayments]);

  const latestPendingSuggestion = useMemo(
    () => (debt.status === 'pending' ? suggestions.find((s) => s.status === 'pending') || null : null),
    [debt.status, suggestions]
  );
  const latestMySuggestion = useMemo(
    () =>
      debt.status === 'pending' && currentUserId
        ? suggestions.find((s) => s.suggested_by === currentUserId) || null
        : null,
    [debt.status, currentUserId, suggestions]
  );
  const pendingSuggestionDiffs = useMemo(
    () => (latestPendingSuggestion ? getSuggestionDiffsFromRecord(debt, latestPendingSuggestion) : []),
    [debt, latestPendingSuggestion]
  );

  const {
    reminderLogs,
    emailReminderLogs,
    pushReminderLogs,
    isDueDateReminderSent,
    recentPaymentReminder,
  } = useMemo(() => {
    const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;
    const remLogs: ActivityLogEntry[] = [];
    const emailLogs: ActivityLogEntry[] = [];
    const pushLogs: ActivityLogEntry[] = [];
    let dueReminderSent = false;
    let latestPayRem: ActivityLogEntry | null = null;
    let latestPayRemMs = -Infinity;

    for (let i = 0; i < activityLogs.length; i++) {
      const l = activityLogs[i];
      if (l.action === 'debt_pending_reminder') {
        remLogs.push(l);
      } else if (l.action === 'due_date_reminder') {
        dueReminderSent = true;
      } else if (l.action === 'payment_reminder') {
        const ts = Date.parse(l.created_at);
        if (nowMs - ts <= SEVEN_DAYS) {
          const ch = l.details?.channel;
          if (ch === 'email' || ch === 'both') emailLogs.push(l);
          if (ch === 'push' || ch === 'both') pushLogs.push(l);
          if (ts > latestPayRemMs) {
            latestPayRemMs = ts;
            latestPayRem = l;
          }
        }
      }
    }
    return {
      reminderLogs: remLogs,
      emailReminderLogs: emailLogs,
      pushReminderLogs: pushLogs,
      isDueDateReminderSent: dueReminderSent,
      recentPaymentReminder: latestPayRem,
    };
  }, [activityLogs, nowMs]);

  const dueDateDiffDays = useMemo(() => formatDueDateDiffDays(debt.due_date), [debt.due_date]);

  useEffect(() => {
    initialDebtRef.current = initialDebt;
  }, [initialDebt]);

  useEffect(() => {
    if (initialDebt?.id && initialDebt.id !== prevDebtIdRef.current) {
      setInternalDebt(initialDebt);
      setIsShareDrawerOpen(false);
      setIsSuggestEditModalOpen(false);
      setSuggestions([]);
      setReminderFeedback(null);
      setPaymentReminderFeedback(null);
      prevDebtIdRef.current = initialDebt.id;
    }
  }, [initialDebt]);

  const fetchDebtDetails = useCallback(async () => {
    if (!initialDebtId) return;
    try {
      const [debtRes, paymentsRes, logsRes, myProfRes] = await Promise.all([
        supabase
          .from('debts')
          .select(`
            *,
            lender:profiles!debts_lender_id_fkey(id, full_name, email, avatar_url, is_purged),
            borrower:profiles!debts_borrower_id_fkey(id, full_name, email, avatar_url, is_purged)
          `)
          .eq('id', initialDebtId)
          .maybeSingle(),
        supabase
          .from('payments')
          .select(`
            *,
            payer:profiles!payments_paid_by_fkey(id, full_name, email, avatar_url)
          `)
          .eq('debt_id', initialDebtId)
          .order('created_at', { ascending: false }),
        supabase
          .from('activity_log')
          .select('*')
          .eq('debt_id', initialDebtId)
          .order('created_at', { ascending: false }),
        currentUserId
          ? supabase.from('profiles').select('is_isolated').eq('id', currentUserId).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);

      const fetchedDebt = (debtRes.data as Debt | null) || initialDebtRef.current;
      const fetchedPayments = (paymentsRes.data || []) as Payment[];
      const fetchedLogs = (logsRes.data || []) as ActivityLogEntry[];

      if (debtRes.data && fetchedDebt) {
        setInternalDebt(fetchedDebt);
      }

      // Auto-settle only if active balance cleared to <= 0.01
      if (fetchedDebt && fetchedDebt.status === 'active') {
        const debtBal = calculateDebtBalance(fetchedDebt, fetchedPayments);
        if (debtBal.currentBalance <= SETTLEMENT_TOLERANCE) {
          const nowIso = new Date().toISOString();
          await supabase
            .from('debts')
            .update({
              status: 'settled',
              settled_at: fetchedDebt.settled_at || nowIso,
              updated_at: nowIso,
            })
            .eq('id', fetchedDebt.id);
          setInternalDebt({
            ...fetchedDebt,
            status: 'settled',
            settled_at: fetchedDebt.settled_at || nowIso,
          });
        }
      }

      setPayments(fetchedPayments);
      setActivityLogs(fetchedLogs);
      setNowMs(Date.now());
      if (myProfRes?.data) {
        setIsCurrentUserIsolated(Boolean((myProfRes.data as { is_isolated?: boolean }).is_isolated));
      }

      if (fetchedDebt && fetchedDebt.status === 'pending') {
        try {
          const { data: suggestionRows, error: suggestionErr } = await supabase
            .from('debt_edit_suggestions')
            .select('*')
            .eq('debt_id', initialDebtId)
            .order('created_at', { ascending: false })
            .limit(5);
          if (suggestionErr) {
            if (isMissingMigrationError(suggestionErr)) {
              setSuggestions([]);
            }
          } else {
            setSuggestions((suggestionRows ?? []) as DebtEditSuggestion[]);
          }
        } catch (sErr) {
          if (isMissingMigrationError(sErr)) {
            setSuggestions([]);
          }
        }
      } else {
        setSuggestions([]);
      }
      // NOTE: Do NOT write to debts.notes on modal open; snapshots are only written when user toggles/refreshes sharing.
    } catch (err) {
      console.error('Error loading debt details modal data:', err);
    }
  }, [initialDebtId, currentUserId, supabase]);

  useEffect(() => {
    if (isOpen && initialDebtId) {
      fetchDebtDetails();
    }
  }, [isOpen, initialDebtId, fetchDebtDetails]);

  const isLender = debt.lender_id === currentUserId;
  const isOwner = Boolean(currentUserId && debt.created_by === currentUserId);
  const isReceiver = Boolean(
    currentUserId &&
      debt.created_by !== currentUserId &&
      (currentUserId === debt.lender_id || currentUserId === debt.borrower_id)
  );
  const myPerson = isLender ? debt.lender : debt.borrower;
  const myName = myPerson?.full_name || myPerson?.email || 'Participant';
  const otherPerson = isLender ? debt.borrower : debt.lender;
  const isPurged = isDebtPurgedByAdmin(debt) || Boolean(otherPerson?.is_purged);
  const otherName =
    otherPerson?.full_name || otherPerson?.email || (isPurged ? 'Purged Account' : 'Friend');
  const debtCurrency = (debt.currency || currency).toLowerCase();
  const isGlobalShared = Boolean(shareMeta?.globalEnabled && shareMeta?.globalToken);

  const getOrigin = () =>
    typeof window !== 'undefined' ? window.location.origin : 'https://debt-sync.satya-nayak.dev';

  const participantShareUrl = `${getOrigin()}/share?id=${debt.id}&mode=participants`;
  const globalShareUrl =
    isGlobalShared && shareMeta?.globalToken
      ? `${getOrigin()}/share?id=${debt.id}&token=${shareMeta.globalToken}`
      : '';

  const handleCopyShareLink = async (type: 'participant' | 'global', customUrl?: string) => {
    const targetUrl = customUrl || (type === 'participant' ? participantShareUrl : globalShareUrl);
    if (!targetUrl) return;
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(targetUrl);
        copied = true;
      }
    } catch {}

    if (!copied && typeof document !== 'undefined') {
      try {
        const textArea = document.createElement('textarea');
        textArea.value = targetUrl;
        textArea.style.position = 'fixed';
        textArea.style.left = '-999999px';
        textArea.style.top = '-999999px';
        textArea.setAttribute('readonly', '');
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();
        copied = document.execCommand('copy');
        textArea.remove();
      } catch (err) {
        console.error('Copy fallback failed:', err);
      }
    }

    if (copied) {
      setCopiedLinkType(type);
      toast.success(type === 'participant' ? 'Member link copied!' : 'Public share link copied!');
      setTimeout(() => setCopiedLinkType(null), 2500);
    } else {
      toast.error('Could not copy link.');
    }
  };

  const handleNativeShare = async (type: 'participant' | 'global') => {
    const targetUrl = type === 'participant' ? participantShareUrl : globalShareUrl;
    if (!targetUrl) return;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        const formattedPrincipal = formatCurrency(debt.principal, debtCurrency);
        const formattedBalance = formatCurrency(calc.currentBalance, debtCurrency);
        const statusLabel = isPurged
          ? 'Purged by Admin'
          : effectiveStatus === 'settled'
          ? 'Settled'
          : effectiveStatus === 'pending'
          ? 'Pending'
          : 'Active';

        const headline =
          Math.abs(calc.currentBalance - calc.principal) >= SETTLEMENT_TOLERANCE &&
          !isPurged &&
          effectiveStatus !== 'settled'
            ? `${formattedBalance} Due (${formattedPrincipal})`
            : formattedPrincipal;

        const shareTitle = splitInfo
          ? `DebtSync: ${splitInfo.title} (${headline})`
          : `DebtSync: ${headline} • ${statusLabel}`;

        const shareText =
          type === 'participant'
            ? `DebtSync Agreement (${formattedPrincipal} • ${statusLabel}) — Members only:\n${targetUrl}`
            : `DebtSync: ${headline} • ${statusLabel} (${myName} ↔ ${otherName}):\n${targetUrl}`;

        await navigator.share({
          title: shareTitle,
          text: shareText,
          url: targetUrl,
        });
        return;
      } catch {}
    }
    await handleCopyShareLink(type, targetUrl);
  };

  const handleToggleGlobalShare = async (
    action: 'enable' | 'disable' | 'regenerate' | 'refresh'
  ) => {
    if (!debt || shareUpdating) return;
    if (isCurrentUserIsolated && action !== 'disable') {
      toast.error('Your account is restricted. Public link creation is disabled.');
      return;
    }
    if (debt.status === 'declined' && action !== 'disable') {
      toast.error('Cannot enable global sharing on a declined agreement.');
      return;
    }

    setShareUpdating(true);
    try {
      const nowIso = new Date().toISOString();
      const newToken =
        action === 'disable'
          ? null
          : action === 'refresh' && shareMeta?.globalToken
          ? shareMeta.globalToken
          : generateShareToken('gsh');

      const logAction =
        action === 'enable'
          ? 'global_share_enabled'
          : action === 'regenerate'
          ? 'global_share_regenerated'
          : action === 'disable'
          ? 'global_share_disabled'
          : null;

      const updatedLogs = logAction
        ? [
            {
              id: `temp-${nowIso}`,
              user_id: currentUserId,
              debt_id: debt.id,
              action: logAction,
              details: {
                by_user_id: currentUserId,
                by_name: myName,
                timestamp: nowIso,
              },
              created_at: nowIso,
            },
            ...activityLogs,
          ]
        : activityLogs;

      const newShareMeta: TransactionShareMetadata =
        action === 'disable'
          ? {
              globalEnabled: false,
              globalToken: null,
              enabledBy: shareMeta?.enabledBy || null,
              enabledByName: shareMeta?.enabledByName || null,
              enabledAt: shareMeta?.enabledAt || null,
              disabledBy: currentUserId,
              disabledByName: myName,
              disabledAt: nowIso,
              dismissedAlertBy: [],
            }
          : {
              globalEnabled: true,
              globalToken: newToken,
              enabledBy: action === 'refresh' ? shareMeta?.enabledBy || currentUserId : currentUserId,
              enabledByName: action === 'refresh' ? shareMeta?.enabledByName || myName : myName,
              enabledAt: action === 'refresh' ? shareMeta?.enabledAt || nowIso : nowIso,
              disabledBy: null,
              disabledByName: null,
              disabledAt: null,
              dismissedAlertBy: [currentUserId],
              snapshot: buildPublicShareSnapshot(debt, payments, updatedLogs, nowIso),
            };

      const encodedNotes = buildDebtNotesWithMetadata(debt, {
        shareMetadata: newShareMeta,
      });

      const { error: updErr } = await supabase
        .from('debts')
        .update({ notes: encodedNotes })
        .eq('id', debt.id);

      if (updErr) throw updErr;

      if (logAction) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          debt_id: debt.id,
          action: logAction,
          details: {
            by_user_id: currentUserId,
            by_name: myName,
            counterparty_id: otherPerson?.id || null,
            principal: debt.principal,
            currency: debtCurrency,
            timestamp: nowIso,
          },
        });
      }

      setInternalDebt({ ...debt, notes: encodedNotes });
      if (action === 'refresh') {
        toast.success('Public link snapshot refreshed.');
      } else if (action === 'disable') {
        toast.success('Public link disabled.');
      } else if (newToken) {
        const freshUrl = `${getOrigin()}/share?id=${debt.id}&token=${newToken}`;
        await handleCopyShareLink('global', freshUrl);
      }

      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchDebtDetails();
      onDebtUpdated?.();
    } catch (err: unknown) {
      console.error('Failed to update share settings:', err);
      toast.error(err instanceof Error ? err.message : 'Could not update sharing permissions.');
    } finally {
      setShareUpdating(false);
    }
  };

  const handleVerifyPendingRepayments = async (
    pendingList: Payment[],
    decision: 'verified' | 'disputed'
  ) => {
    if (!pendingList.length) return;
    const pids = pendingList.map((p) => p.id);
    setVerifyingPaymentId(pids[0]);
    try {
      const rpcDecision = decision === 'verified' ? 'accepted' : 'declined';
      const nowIso = new Date().toISOString();
      const updatedPaymentsSim = payments.map((p) =>
        pids.includes(p.id) ? { ...p, is_verified: decision === 'verified' } : p
      );
      const simCalc = calculateDebtBalance(debt, updatedPaymentsSim);
      const shouldSettle = simCalc.currentBalance <= SETTLEMENT_TOLERANCE;
      const totalAmount = round2(
        pendingList.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
      );

      setPayments((prev) =>
        prev.map((p) =>
          pids.includes(p.id)
            ? {
                ...p,
                is_verified: decision === 'verified',
                verified_at: nowIso,
                verified_by: currentUserId || p.verified_by,
                note:
                  decision === 'disputed'
                    ? p.note?.includes('[DISPUTED]')
                      ? p.note
                      : p.note
                      ? `${p.note} [DISPUTED]`
                      : 'Disputed by lender [DISPUTED]'
                    : p.note,
              }
            : p
        )
      );

      let handled = false;
      if (pids.length === 1) {
        try {
          const { data, error } = await supabase.rpc('verify_repayment', {
            p_payment_id: pids[0],
            p_decision: rpcDecision,
            p_should_settle: shouldSettle,
          });
          if (!error && data?.success) handled = true;
        } catch {}
      } else {
        try {
          const { data, error } = await supabase.rpc('verify_all_repayments', {
            p_payment_ids: pids,
            p_decision: rpcDecision,
          });
          if (!error && data?.success) handled = true;
        } catch {}
      }

      if (!handled) {
        if (decision === 'verified') {
          const { error: updateErr } = await supabase
            .from('payments')
            .update({
              is_verified: true,
              verified_at: nowIso,
              verified_by: currentUserId,
            })
            .in('id', pids);

          if (updateErr) throw updateErr;

          if (currentUserId) {
            for (let i = 0; i < pendingList.length; i++) {
              const pItem = pendingList[i];
              await supabase.from('activity_log').insert({
                user_id: currentUserId,
                debt_id: debt.id,
                action: 'payment_verified',
                details: {
                  payment_id: pItem.id,
                  amount: pItem.amount,
                  total_bulk_amount: totalAmount,
                  is_bulk: pendingList.length > 1,
                  allocations_count: pendingList.length,
                  debt_settled: shouldSettle,
                  verified_by: currentUserId,
                  suppress_notification: i !== 0,
                },
              });
            }
          }

          if (shouldSettle && debt.status !== 'settled') {
            await supabase
              .from('debts')
              .update({
                status: 'settled',
                settled_at: nowIso,
                updated_at: nowIso,
              })
              .eq('id', debt.id);
          }
        } else {
          for (let i = 0; i < pendingList.length; i++) {
            const pItem = pendingList[i];
            const existingNote = pItem.note || '';
            const disputedNote = existingNote.includes('[DISPUTED]')
              ? existingNote
              : existingNote
              ? `${existingNote} [DISPUTED]`
              : 'Disputed by lender [DISPUTED]';

            const { error: disputeErr } = await supabase
              .from('payments')
              .update({
                is_verified: false,
                verified_at: nowIso,
                verified_by: currentUserId,
                note: disputedNote,
              })
              .eq('id', pItem.id);

            if (disputeErr) throw disputeErr;

            if (currentUserId) {
              await supabase.from('activity_log').insert({
                user_id: currentUserId,
                debt_id: debt.id,
                action: 'payment_disputed',
                details: {
                  payment_id: pItem.id,
                  amount: pItem.amount,
                  total_bulk_amount: totalAmount,
                  is_bulk: pendingList.length > 1,
                  allocations_count: pendingList.length,
                  note: disputedNote,
                  disputed_by: currentUserId,
                  suppress_notification: i !== 0,
                },
              });
            }
          }
        }
      }

      toast.success(
        decision === 'verified' ? 'Repayment receipt verified!' : 'Repayment receipt marked disputed.'
      );
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchDebtDetails();
      onDebtUpdated?.();
    } catch (err: unknown) {
      console.error('Error verifying repayment:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to process repayment verification.');
      await fetchDebtDetails();
    } finally {
      setVerifyingPaymentId(null);
    }
  };

  const handleAcceptDebt = async (decision: 'active' | 'declined') => {
    if (!debt) return;
    if (decision === 'declined') {
      const ok = await confirmDialog({
        title: 'Decline Agreement',
        message: `Are you sure you want to decline this request from ${otherName}?`,
        confirmLabel: 'Decline',
        variant: 'danger',
      });
      if (!ok) return;
    }
    setActionLoading(true);
    try {
      await respondToDebtAgreement(supabase, debt.id, decision);
      toast.success(decision === 'active' ? 'Agreement accepted!' : 'Agreement declined.');
      await fetchDebtDetails();
      onDebtUpdated?.();
    } catch (e: unknown) {
      console.error('Failed to update debt status:', e);
      toast.error(e instanceof Error ? e.message : 'Failed to update agreement status.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleTakeBackDebt = async () => {
    if (!debt) return;
    const ok = await confirmDialog({
      title: 'Cancel Pending Request',
      message:
        'Are you sure you want to take back this pending request before your friend accepts it?',
      confirmLabel: 'Take Back',
      variant: 'danger',
    });
    if (!ok) return;

    setActionLoading(true);
    try {
      await cancelPendingDebt(supabase, debt.id);
      toast.success('Pending request cancelled.');
      onClose();
      onDebtUpdated?.();
    } catch (e: unknown) {
      console.error('Failed to take back pending agreement:', e);
      toast.error(e instanceof Error ? e.message : 'Failed to cancel pending request.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleRespondSuggestion = async (
    suggestionId: string,
    decision: 'accepted' | 'rejected'
  ) => {
    if (suggestionActionLoading) return;
    setSuggestionActionLoading(suggestionId);
    try {
      const result = await respondToDebtEditSuggestion(suggestionId, decision);
      if (!result.success) {
        triggerHaptic('error');
        toast.error(result.error || 'Could not process edit suggestion.');
        return;
      }

      triggerHaptic(decision === 'accepted' ? 'success' : 'light');
      toast.success(
        decision === 'accepted'
          ? 'Updated terms applied to this pending request.'
          : 'Suggested edit declined.'
      );
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchDebtDetails();
      onDebtUpdated?.();
    } catch (err) {
      triggerHaptic('error');
      toast.error(err instanceof Error ? err.message : 'Failed to respond to edit suggestion.');
    } finally {
      setSuggestionActionLoading(null);
    }
  };

  // Pending Debt Reminder Logic — guard against backdated created_at by using max(created_at, updated_at)
  const reminderCount = Math.max(debt.reminder_count || 0, reminderLogs.length);
  const lastReminderAt = debt.last_reminder_at || (reminderLogs[0]?.created_at ?? null);
  const createdMs = new Date(debt.created_at).getTime();
  const updatedMs = debt.updated_at ? new Date(debt.updated_at).getTime() : 0;
  const effectiveOriginMs = Math.max(createdMs, updatedMs);
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const timeSinceOrigin = nowMs - effectiveOriginMs;
  const isOldEnoughForFirstReminder = timeSinceOrigin >= ONE_DAY_MS;
  const timeSinceLastReminder = lastReminderAt ? nowMs - new Date(lastReminderAt).getTime() : Infinity;
  const isLastReminderAtLeast1Day = timeSinceLastReminder >= ONE_DAY_MS;

  let canSendReminder = false;
  let reminderLabel = 'Send Reminder (0/2 sent)';
  let reminderTooltip = 'Send a reminder (1/day, max 2)';

  if (reminderCount >= 2) {
    reminderLabel = 'Max Reminders Sent (2/2)';
    reminderTooltip = 'Maximum of 2 reminders reached.';
  } else if (reminderCount === 0) {
    if (!isOldEnoughForFirstReminder) {
      const hoursRemaining = Math.max(1, Math.ceil((ONE_DAY_MS - timeSinceOrigin) / (3600 * 1000)));
      reminderLabel = `Reminder in ${hoursRemaining}h`;
      reminderTooltip = `First reminder available 24h after posting (${hoursRemaining}h left).`;
    } else {
      canSendReminder = true;
      reminderLabel = 'Send Reminder (0/2 sent)';
      reminderTooltip = `Send a reminder to ${otherName}.`;
    }
  } else if (reminderCount === 1) {
    if (!isLastReminderAtLeast1Day) {
      const hoursRemaining = Math.max(1, Math.ceil((ONE_DAY_MS - timeSinceLastReminder) / (3600 * 1000)));
      reminderLabel = `Reminder in ${hoursRemaining}h (1/2 sent)`;
      reminderTooltip = `Second reminder available in ${hoursRemaining}h.`;
    } else {
      canSendReminder = true;
      reminderLabel = 'Send Reminder (1/2 sent)';
      reminderTooltip = `Send final reminder to ${otherName}.`;
    }
  }

  const handleSendReminder = async () => {
    if (!debt || !canSendReminder || reminderLoading) return;
    setReminderLoading(true);
    setReminderFeedback(null);
    try {
      const { data, error } = await supabase.rpc('send_debt_pending_reminder', {
        p_debt_id: debt.id,
      });
      if (error) {
        throw new Error(error.message || 'Could not send reminder.');
      }
      if (data && data.success === false) {
        const errMsg = data.error || 'Could not send reminder right now.';
        toast.error(errMsg);
        return;
      }

      if (data?.success) {
        setInternalDebt((prev) => ({
          ...prev,
          reminder_count: data.reminder_count,
          last_reminder_at: data.last_reminder_at,
        }));
      }

      const okMsg = `Reminder sent to ${otherName}.`;
      setReminderFeedback(okMsg);
      toast.success(okMsg);
      setTimeout(() => setReminderFeedback(null), 5000);
      await fetchDebtDetails();
      onDebtUpdated?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to send reminder.';
      toast.error(msg);
    } finally {
      setReminderLoading(false);
    }
  };

  // Active Debt Payment Reminders (Email max 2/wk, Push max 3/wk)
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const emailRemindersSentThisWeek = emailReminderLogs.length;
  const pushRemindersSentThisWeek = pushReminderLogs.length;

  const maxEmailReminders = 2;
  const maxPushReminders = 3;
  const emailQuotaRemaining = Math.max(0, maxEmailReminders - emailRemindersSentThisWeek);
  const pushQuotaRemaining = Math.max(0, maxPushReminders - pushRemindersSentThisWeek);
  const borrowerHasEmail = Boolean(
    otherPerson?.email && !otherPerson.email.endsWith('@phone.debtsync.local')
  );
  const canSendEmailReminder = emailQuotaRemaining > 0 && borrowerHasEmail;
  const canSendPushReminder = pushQuotaRemaining > 0;
  const canSendBothReminder = canSendEmailReminder && canSendPushReminder;

  const oldestEmailLog = emailReminderLogs.length > 0
    ? [...emailReminderLogs].sort(
        (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)
      )[0]
    : undefined;
  const emailResetDays = oldestEmailLog
    ? Math.max(
        1,
        Math.ceil(
          (Date.parse(oldestEmailLog.created_at) + SEVEN_DAYS_MS - nowMs) /
            (24 * 3600 * 1000)
        )
      )
    : 7;

  const oldestPushLog = pushReminderLogs.length > 0
    ? [...pushReminderLogs].sort(
        (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)
      )[0]
    : undefined;
  const pushResetDays = oldestPushLog
    ? Math.max(
        1,
        Math.ceil(
          (Date.parse(oldestPushLog.created_at) + SEVEN_DAYS_MS - nowMs) /
            (24 * 3600 * 1000)
        )
      )
    : 7;

  const handleSendPaymentReminder = async (channel: 'both' | 'email' | 'push') => {
    if (!debt || paymentReminderLoading || !isLender) return;
    if (channel === 'email' && !canSendEmailReminder) return;
    if (channel === 'push' && !canSendPushReminder) return;
    if (channel === 'both' && !canSendEmailReminder && !canSendPushReminder) return;

    const actualChannel =
      channel === 'both'
        ? canSendEmailReminder && canSendPushReminder
          ? 'both'
          : canSendEmailReminder
          ? 'email'
          : canSendPushReminder
          ? 'push'
          : null
        : channel;

    if (!actualChannel) return;

    setPaymentReminderLoading(true);
    setPaymentReminderFeedback(null);

    try {
      const { data, error } = await supabase.rpc('send_payment_reminder', {
        p_debt_id: debt.id,
        p_channel: actualChannel,
      });

      if (error) {
        const isMissing =
          error.code === '42883' ||
          error.message?.includes('Could not find the function') ||
          error.message?.includes('does not exist');
        if (isMissing) {
          await supabase.from('activity_log').insert({
            user_id: currentUserId,
            debt_id: debt.id,
            action: 'payment_reminder',
            details: {
              channel: actualChannel,
              amount: calc.currentBalance,
              currency: debtCurrency,
              borrower_id: debt.borrower_id,
              lender_id: debt.lender_id,
              borrower_name: otherName,
              lender_name: myName,
              timestamp: new Date().toISOString(),
            },
          });
        } else {
          throw new Error(error.message || 'Could not send payment reminder.');
        }
      } else if (data && data.success === false) {
        const errMsg = data.error || 'Could not send payment reminder right now.';
        setPaymentReminderFeedback({ type: 'error', message: errMsg });
        toast.error(errMsg);
        return;
      }

      const channelLabel =
        actualChannel === 'both'
          ? 'Email & Push'
          : actualChannel === 'email'
          ? 'Email'
          : 'Push Notification';

      const okMsg = `Reminder sent to ${otherName} via ${channelLabel}.`;
      setPaymentReminderFeedback({ type: 'success', message: okMsg });
      toast.success(okMsg);
      setTimeout(() => setPaymentReminderFeedback(null), 5000);

      await fetchDebtDetails();
      onDebtUpdated?.();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to send payment reminder.';
      setPaymentReminderFeedback({ type: 'error', message: msg });
      toast.error(msg);
    } finally {
      setPaymentReminderLoading(false);
    }
  };

  const totalObligation = round2(calc.principal + calc.totalAccruedInterest);
  const paidPct =
    totalObligation > 0
      ? calc.currentBalance > SETTLEMENT_TOLERANCE
        ? Math.min(99, Math.floor((calc.totalPaid / totalObligation) * 100))
        : 100
      : 0;

  return (
    <>
      <Modal
        isOpen={isOpen}
        onClose={onClose}
        title="Agreement Details"
        subtitle={`Ref ${debt.id.substring(0, 8)} • ${new Date(debt.created_at).toLocaleDateString()}`}
        maxWidth="max-w-2xl"
      >
        <div className="space-y-5 font-sans">
          {/* Active Public Share Banner */}
          {isGlobalShared && (
            <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <span className="material-symbols-outlined text-[var(--primary)] text-[18px] shrink-0 mt-0.5">
                  public
                </span>
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[var(--on-surface)] flex items-center gap-1.5 flex-wrap">
                    <span>Public Link Active</span>
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 text-[var(--on-surface-variant)]">
                      Read-Only
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--on-surface-variant)] mt-0.5 leading-relaxed">
                    Enabled by{' '}
                    <strong>
                      {shareMeta?.enabledBy === currentUserId
                        ? 'You'
                        : shareMeta?.enabledByName || otherName}
                    </strong>
                    . Notes, emails, and bank references are hidden from public viewers.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
                <button
                  type="button"
                  onClick={() => handleCopyShareLink('global')}
                  className="min-h-[38px] py-1.5 px-2.5 rounded-lg bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/40 text-[var(--on-surface)] text-xs font-semibold hover:bg-[var(--surface-container-highest)] transition-colors flex items-center gap-1 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[14px]">
                    {copiedLinkType === 'global' ? 'check' : 'content_copy'}
                  </span>
                  <span>{copiedLinkType === 'global' ? 'Copied' : 'Copy'}</span>
                </button>
                <button
                  type="button"
                  disabled={shareUpdating}
                  onClick={() => handleToggleGlobalShare('disable')}
                  className="min-h-[38px] py-1.5 px-2.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-500/20 transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[14px]">link_off</span>
                  <span>Turn Off</span>
                </button>
              </div>
            </div>
          )}

          {/* Header Card */}
          <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <Link
              href={`/directory/detail?id=${otherPerson?.id || debt.id}`}
              onClick={onClose}
              className="flex items-center gap-3 hover:opacity-90 group cursor-pointer min-w-0"
            >
              <Avatar src={otherPerson?.avatar_url} name={otherName} size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-base text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline transition-colors truncate">
                    {otherName}
                  </span>
                  <Chip
                    label={isPurged ? 'purged' : effectiveStatus}
                    variant={
                      isPurged
                        ? 'purged'
                        : effectiveStatus === 'active'
                        ? 'active'
                        : effectiveStatus === 'settled'
                        ? 'settled'
                        : effectiveStatus === 'pending'
                        ? 'pending'
                        : effectiveStatus === 'declined'
                        ? 'declined'
                        : 'default'
                    }
                    icon={isPurged ? 'admin_panel_settings' : undefined}
                  />
                  {dueDateInfo && effectiveStatus !== 'declined' && !isPurged && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${dueDateInfo.className} flex items-center gap-1`}
                    >
                      <span className="material-symbols-outlined text-[12px]">
                        {dueDateInfo.isOverdue ? 'warning' : 'event'}
                      </span>
                      {dueDateInfo.text}
                    </span>
                  )}
                </div>
                {otherPerson?.email && !otherPerson.email.endsWith('@phone.debtsync.local') && (
                  <div className="text-xs text-[var(--on-surface-variant)] mt-0.5 truncate">
                    {otherPerson.email}
                  </div>
                )}
              </div>
            </Link>

            <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
              <div className="sm:text-right">
                <span
                  className={`text-xs font-semibold inline-flex items-center gap-1 ${
                    isLender ? 'text-emerald-700 dark:text-emerald-400' : 'text-[var(--error)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">
                    {isLender ? 'arrow_upward' : 'arrow_downward'}
                  </span>
                  {isLender ? 'You Lent' : 'You Borrowed'}
                </span>
                <div className="font-heading tabular-nums text-xl font-bold text-[var(--on-surface)] mt-0.5">
                  {isPurged ? (
                    <span className="text-red-500 line-through text-sm font-sans">Purged</span>
                  ) : debt.status === 'declined' ? (
                    <span className="text-red-500 line-through text-sm font-sans">Declined</span>
                  ) : (
                    formatCurrency(calc.currentBalance, debtCurrency, { showDecimals: true })
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => setIsShareDrawerOpen(!isShareDrawerOpen)}
                className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer shrink-0 ${
                  isShareDrawerOpen || isGlobalShared
                    ? 'border-[var(--primary)] bg-[var(--primary)]/10 text-[var(--primary)]'
                    : 'border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] hover:border-[var(--primary)]/50'
                }`}
                title="Share transaction link"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {isGlobalShared ? 'public' : 'share'}
                </span>
                <span>Share</span>
              </button>
            </div>
          </div>

          {/* Share & Privacy Drawer */}
          {isShareDrawerOpen && (
            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--primary)]/30 space-y-4">
              <div className="flex items-center justify-between border-b border-[var(--outline-variant)]/20 pb-2.5">
                <div className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    shield_lock
                  </span>
                  <div>
                    <h4 className="font-bold text-sm text-[var(--on-surface)]">Share &amp; Privacy</h4>
                    <p className="text-xs text-[var(--on-surface-variant)]">
                      Choose a members-only link or a read-only public link
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsShareDrawerOpen(false)}
                  aria-label="Close share options"
                  className="w-9 h-9 rounded-lg flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">close</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* 1. Participants-Only Link */}
                <div className="p-3.5 rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex flex-col justify-between gap-3">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--on-surface)] flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                          lock
                        </span>
                        <span>Participants Only</span>
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--primary)]/10 text-[var(--primary)]">
                        Private
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--on-surface-variant)] mt-1.5 leading-relaxed">
                      {splitInfo
                        ? `Only signed-in members of "${splitInfo.title}" can open this link.`
                        : `Only you and ${otherName} can open this link when signed in.`}
                    </p>
                  </div>

                  <input
                    type="text"
                    readOnly
                    value={participantShareUrl}
                    onClick={(e) => (e.target as HTMLInputElement).select()}
                    className="w-full bg-[var(--surface-container)] rounded-lg border border-[var(--outline-variant)]/30 px-2.5 py-2 text-base md:text-[11px] font-mono text-[var(--on-surface)] truncate"
                  />

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyShareLink('participant')}
                      className="flex-1 min-h-[42px] py-2 px-3 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-95 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">
                        {copiedLinkType === 'participant' ? 'check' : 'content_copy'}
                      </span>
                      <span>
                        {copiedLinkType === 'participant' ? 'Copied' : 'Copy Member Link'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleNativeShare('participant')}
                      aria-label="Share members-only link"
                      className="w-11 h-11 rounded-lg border border-[var(--outline-variant)]/40 text-[var(--on-surface)] hover:bg-[var(--surface-container)] flex items-center justify-center cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[18px]">ios_share</span>
                    </button>
                  </div>
                </div>

                {/* 2. Global Public Link */}
                <div
                  className={`p-3.5 rounded-xl border flex flex-col justify-between gap-3 ${
                    isGlobalShared
                      ? 'bg-emerald-500/5 border-emerald-500/30'
                      : 'bg-[var(--surface-container-lowest)] border-[var(--outline-variant)]/30'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[var(--on-surface)] flex items-center gap-1.5">
                        <span
                          className={`material-symbols-outlined text-[16px] ${
                            isGlobalShared ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--on-surface-variant)]'
                          }`}
                        >
                          public
                        </span>
                        <span>Public Read-Only Link</span>
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          isGlobalShared
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
                            : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/30'
                        }`}
                      >
                        {isGlobalShared ? 'Active' : 'Off'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--on-surface-variant)] mt-1.5 leading-relaxed">
                      Anyone with this link sees a masked summary (emails, notes, and bank references are hidden).
                    </p>
                  </div>

                  {isGlobalShared ? (
                    <div className="space-y-2">
                      <input
                        type="text"
                        readOnly
                        value={globalShareUrl}
                        onClick={(e) => (e.target as HTMLInputElement).select()}
                        className="w-full bg-[var(--surface-container)] rounded-lg border border-emerald-500/30 px-2.5 py-2 text-base md:text-[11px] font-mono text-[var(--on-surface)] truncate"
                      />
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => handleCopyShareLink('global')}
                          className="flex-1 min-h-[40px] py-2 px-2.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 flex items-center justify-center gap-1 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[14px]">
                            {copiedLinkType === 'global' ? 'check' : 'link'}
                          </span>
                          <span>{copiedLinkType === 'global' ? 'Copied' : 'Copy'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleNativeShare('global')}
                          aria-label="Share public link"
                          className="w-10 h-10 rounded-lg border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] text-[var(--on-surface)] flex items-center justify-center cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[17px]">ios_share</span>
                        </button>
                        <button
                          type="button"
                          disabled={shareUpdating}
                          onClick={() => handleToggleGlobalShare('refresh')}
                          title="Refresh public snapshot"
                          aria-label="Refresh public snapshot"
                          className="w-10 h-10 rounded-lg border border-[var(--outline-variant)]/40 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] flex items-center justify-center cursor-pointer disabled:opacity-50"
                        >
                          <span className="material-symbols-outlined text-[17px]">sync</span>
                        </button>
                        <button
                          type="button"
                          disabled={shareUpdating}
                          onClick={() => handleToggleGlobalShare('regenerate')}
                          title="Rotate link token"
                          aria-label="Rotate link token"
                          className="w-10 h-10 rounded-lg border border-[var(--outline-variant)]/40 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] flex items-center justify-center cursor-pointer disabled:opacity-50"
                        >
                          <span className="material-symbols-outlined text-[17px]">refresh</span>
                        </button>
                        <button
                          type="button"
                          disabled={shareUpdating}
                          onClick={() => handleToggleGlobalShare('disable')}
                          className="min-h-[40px] px-2.5 rounded-lg border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-500/20 cursor-pointer disabled:opacity-50"
                        >
                          Off
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={shareUpdating || debt.status === 'declined' || isCurrentUserIsolated}
                      onClick={() => handleToggleGlobalShare('enable')}
                      className="w-full min-h-[42px] py-2 px-3 rounded-lg border border-[var(--outline-variant)]/50 bg-[var(--surface-container)] hover:border-[var(--primary)]/50 hover:text-[var(--primary)] text-[var(--on-surface)] text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <span className="material-symbols-outlined text-[16px]">
                        {shareUpdating ? 'sync' : 'add_link'}
                      </span>
                      <span>{shareUpdating ? 'Enabling...' : 'Enable Public Link'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Quick Actions & Section Tabs */}
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {effectiveStatus === 'active' && !isPurged && calc.currentBalance > 0 && (
                  <button
                    type="button"
                    onClick={() => setIsPaymentModalOpen(true)}
                    className="min-h-[40px] py-1.5 px-3 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-90 flex items-center gap-1.5 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">
                      {isLender ? 'add' : 'payments'}
                    </span>
                    <span>{isLender ? 'Record Payment' : 'Report Repayment'}</span>
                  </button>
                )}

                {isLender && (calc.pendingVerificationPaid || 0) > 0 && !isPurged && (
                  <button
                    type="button"
                    onClick={() => setActiveDetailSection('repayments')}
                    className="min-h-[40px] py-1.5 px-3 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">fact_check</span>
                    <span>Verify Receipts</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setIsNoteModalOpen(true)}
                  className="min-h-[40px] py-1.5 px-3 rounded-lg border border-[var(--outline-variant)]/30 bg-[var(--surface)] text-[var(--on-surface)] text-xs font-semibold hover:border-[var(--primary)]/50 flex items-center gap-1.5 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">edit_note</span>
                  <span>Notes</span>
                </button>

                <Link
                  href={`/directory/detail?id=${otherPerson?.id || debt.id}`}
                  onClick={onClose}
                  className="min-h-[40px] py-1.5 px-3 rounded-lg border border-[var(--outline-variant)]/30 bg-[var(--surface)] text-[var(--on-surface-variant)] hover:text-[var(--primary)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">menu_book</span>
                  <span>Ledger</span>
                </Link>
              </div>
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[var(--outline-variant)]/20 text-xs no-scrollbar">
              {(
                [
                  { id: 'all', label: 'All Details', count: 0 },
                  { id: 'overview', label: 'Overview', count: 0 },
                  { id: 'repayments', label: 'Repayments', count: payments.length },
                  { id: 'audit', label: 'History', count: activityLogs.length },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveDetailSection(t.id)}
                  className={`min-h-[38px] py-1.5 px-3 rounded-lg font-semibold transition-all whitespace-nowrap cursor-pointer flex items-center gap-1.5 ${
                    activeDetailSection === t.id
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-xs'
                      : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span>{t.label}</span>
                  {t.count > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full font-mono tabular-nums text-[10px] ${
                        activeDetailSection === t.id
                          ? 'bg-[var(--on-primary)]/15 text-[var(--on-primary)]'
                          : 'bg-[var(--surface-container-lowest)] text-[var(--on-surface-variant)]'
                      }`}
                    >
                      {t.count}
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* Financial Metrics Grid */}
          {(activeDetailSection === 'all' || activeDetailSection === 'overview') && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/30">
                  <div className="text-[11px] font-medium text-[var(--on-surface-variant)]">
                    Principal
                  </div>
                  <div className="font-heading tabular-nums text-sm font-bold text-[var(--on-surface)] mt-1">
                    {formatCurrency(calc.principal, debtCurrency, { showDecimals: true })}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/30">
                  <div className="text-[11px] font-medium text-[var(--on-surface-variant)]">
                    Interest Terms
                  </div>
                  <div className="font-mono tabular-nums text-sm font-bold text-[var(--on-surface)] mt-1">
                    {debt.interest_type === 'none'
                      ? '0%'
                      : `${debt.interest_rate}% ${debt.interest_type}`}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/30">
                  <div className="text-[11px] font-medium text-[var(--on-surface-variant)]">
                    Accrued Interest
                  </div>
                  <div className="font-heading tabular-nums text-sm font-bold text-[var(--on-surface)] mt-1">
                    {formatCurrency(calc.totalAccruedInterest, debtCurrency, { showDecimals: true })}
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/30">
                  <div className="text-[11px] font-medium text-[var(--on-surface-variant)]">
                    Verified Paid
                  </div>
                  <div className="font-heading tabular-nums text-sm font-bold text-emerald-700 dark:text-emerald-400 mt-1">
                    {formatCurrency(calc.totalPaid, debtCurrency, { showDecimals: true })}
                  </div>
                </div>
              </div>

              {debt.status !== 'declined' && totalObligation > 0 && (
                <div className="px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
                    <span>
                      Progress (<span className="font-mono tabular-nums font-semibold">{paidPct}%</span> Paid)
                    </span>
                    <span>
                      Remaining:{' '}
                      <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                        {formatCurrency(calc.currentBalance, debtCurrency, { showDecimals: true })}
                      </strong>
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-[var(--surface-container-high)] overflow-hidden">
                    <div
                      className="bg-emerald-500 h-full transition-all duration-300"
                      style={{ width: `${paidPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Purged Notice */}
          {isPurged && (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-red-500 text-[22px] shrink-0">
                  admin_panel_settings
                </span>
                <div>
                  <div className="font-bold text-sm text-red-700 dark:text-red-400">
                    Transaction purged by admin
                  </div>
                  <p className="text-xs text-red-700/90 dark:text-red-300/90 mt-1 leading-relaxed">
                    This record was preserved after counterparty account termination. Contact{' '}
                    <a href="mailto:support@satya-nayak.dev" className="font-bold underline">
                      support@satya-nayak.dev
                    </a>{' '}
                    with any disputes.
                  </p>
                </div>
              </div>
            </div>
          )}

          {(calc.pendingVerificationPaid || 0) > 0 && !isPurged && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-amber-500">pending_actions</span>
              <span>
                <strong>Pending Review:</strong>{' '}
                <span className="font-mono tabular-nums font-bold">
                  {formatCurrency(calc.pendingVerificationPaid || 0, debtCurrency, { showDecimals: true })}
                </span>{' '}
                awaiting lender confirmation.
              </span>
            </div>
          )}

          {(calc.disputedPaid || 0) > 0 && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-red-500">error_outline</span>
              <span>
                <strong>Disputed:</strong>{' '}
                <span className="font-mono tabular-nums font-bold">
                  {formatCurrency(calc.disputedPaid || 0, debtCurrency, { showDecimals: true })}
                </span>{' '}
                marked as disputed.
              </span>
            </div>
          )}

          {/* Pending Creator Banner */}
          {debt.status === 'pending' && debt.created_by === currentUserId && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-amber-500 text-[20px] shrink-0">
                  pending_actions
                </span>
                <div>
                  <div className="font-bold text-xs text-amber-900 dark:text-amber-200">
                    Waiting for {otherName} to accept
                  </div>
                  {reminderFeedback && (
                    <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 mt-1">
                      {reminderFeedback}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={!canSendReminder || reminderLoading}
                  onClick={handleSendReminder}
                  title={reminderTooltip}
                  className={`min-h-[40px] py-1.5 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                    canSendReminder
                      ? 'bg-blue-600 hover:bg-blue-700 text-white cursor-pointer'
                      : 'bg-[var(--surface-container-high)] text-[var(--outline)] cursor-not-allowed opacity-75'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">
                    {reminderLoading ? 'sync' : 'forward_to_inbox'}
                  </span>
                  <span>{reminderLoading ? 'Sending...' : reminderLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(true)}
                  className="min-h-[40px] py-1.5 px-3 rounded-lg bg-amber-500 hover:bg-amber-600 text-stone-950 text-xs font-semibold cursor-pointer"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={handleTakeBackDebt}
                  disabled={actionLoading}
                  className="min-h-[40px] py-1.5 px-3 rounded-lg border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  Take Back
                </button>
              </div>
            </div>
          )}

          {/* Pending Owner: Suggested Edit Diff Card */}
          {debt.status === 'pending' && isOwner && latestPendingSuggestion && (
            <div className="p-4 rounded-2xl bg-[var(--primary)]/8 border border-[var(--primary)]/30 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="material-symbols-outlined text-[var(--primary)] text-[20px] shrink-0 mt-0.5">
                    edit_note
                  </span>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-[var(--on-surface)]">
                      {otherName} suggested an edit
                    </div>
                    <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                      Review the proposed changes before accepting. Accepting updates this pending agreement.
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30 shrink-0">
                  Review
                </span>
              </div>

              <div className="rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/25 divide-y divide-[var(--outline-variant)]/15 overflow-hidden">
                <div className="px-3 py-1.5 bg-[var(--surface-container-low)] grid grid-cols-12 text-[10px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
                  <span className="col-span-3">Field</span>
                  <span className="col-span-4">Current</span>
                  <span className="col-span-5 text-[var(--primary)]">Proposed</span>
                </div>
                {pendingSuggestionDiffs.length > 0 ? (
                  pendingSuggestionDiffs.map((diff) => (
                    <div
                      key={diff.field}
                      className="px-3 py-2 grid grid-cols-12 items-baseline gap-2 text-xs"
                    >
                      <span className="col-span-3 font-semibold text-[var(--on-surface-variant)]">
                        {diff.label}
                      </span>
                      <span className="col-span-4 text-[var(--on-surface-variant)] line-through font-mono tabular-nums break-words">
                        {diff.before}
                      </span>
                      <span className="col-span-5 font-bold text-[var(--primary)] font-mono tabular-nums break-words">
                        {diff.after}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="px-3 py-2.5 text-xs text-[var(--on-surface-variant)]">
                    Proposed terms match the current agreement.
                  </div>
                )}
              </div>

              {latestPendingSuggestion.reason && (
                <div className="p-2.5 rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 text-xs text-[var(--on-surface)]">
                  <span className="font-semibold text-[var(--on-surface-variant)] mr-1">
                    Reason:
                  </span>
                  <span className="italic">&ldquo;{latestPendingSuggestion.reason}&rdquo;</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={suggestionActionLoading === latestPendingSuggestion.id}
                  onClick={() => handleRespondSuggestion(latestPendingSuggestion.id, 'rejected')}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-red-500/35 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
                >
                  Reject
                </button>
                <button
                  type="button"
                  disabled={suggestionActionLoading === latestPendingSuggestion.id}
                  onClick={() => handleRespondSuggestion(latestPendingSuggestion.id, 'accepted')}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <span className="material-symbols-outlined text-[16px]">check_circle</span>
                  <span>
                    {suggestionActionLoading === latestPendingSuggestion.id
                      ? 'Updating...'
                      : 'Accept Update'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Pending Recipient Banner */}
          {debt.status === 'pending' && isReceiver && (
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  <div className="font-bold text-xs text-amber-900 dark:text-amber-200">
                    Review Request from {otherName}
                  </div>
                  <p className="text-xs text-amber-800/90 dark:text-amber-300/90">
                    Confirm the amount and terms, or suggest changes before accepting.
                  </p>
                  {latestMySuggestion?.status === 'pending' && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-900 dark:text-amber-200 border border-amber-500/35">
                      <span className="material-symbols-outlined text-[14px]">schedule</span>
                      <span>Edit suggestion sent — awaiting owner</span>
                    </span>
                  )}
                  {latestMySuggestion?.status === 'accepted' && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30">
                      <span className="material-symbols-outlined text-[14px]">check_circle</span>
                      <span>Your suggested edit was accepted — review and accept below</span>
                    </span>
                  )}
                  {latestMySuggestion?.status === 'rejected' && (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                      <span className="material-symbols-outlined text-[14px]">cancel</span>
                      <span>Your suggested edit was declined</span>
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsSuggestEditModalOpen(true)}
                    disabled={actionLoading}
                    className="min-h-[44px] py-2 px-3.5 rounded-xl border border-[var(--primary)]/40 bg-[var(--surface-container-lowest)] text-[var(--primary)] hover:bg-[var(--primary)]/10 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <span className="material-symbols-outlined text-[16px]">edit_note</span>
                    <span>
                      {latestMySuggestion?.status === 'pending' ? 'Revise Edit' : 'Suggest Edit'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAcceptDebt('declined')}
                    disabled={actionLoading}
                    className="min-h-[44px] py-2 px-3.5 rounded-xl border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Decline
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAcceptDebt('active')}
                    disabled={actionLoading}
                    className="min-h-[44px] py-2 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    Accept
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Payment Reminders */}
          {(activeDetailSection === 'all' || activeDetailSection === 'repayments') &&
            effectiveStatus === 'active' &&
            calc.currentBalance > 0 && (
              <div className="p-4 rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <span className="text-sm font-bold text-[var(--on-surface)] block">
                      {isLender ? 'Payment Reminders' : 'Payment Schedule'}
                    </span>
                    <span className="text-xs text-[var(--on-surface-variant)]">
                      Remaining:{' '}
                      <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                        {formatCurrency(calc.currentBalance, debtCurrency, { showDecimals: true })}
                      </strong>
                    </span>
                  </div>

                  {debt.due_date && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          dueDateDiffDays !== null && dueDateDiffDays <= 0
                            ? 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30'
                            : 'bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/30'
                        }`}
                      >
                        {dueDateDiffDays !== null && dueDateDiffDays < 0
                          ? `Overdue ${Math.abs(dueDateDiffDays)}d`
                          : dueDateDiffDays === 0
                          ? 'Due Today'
                          : dueDateDiffDays === 1
                          ? 'Due Tomorrow'
                          : `Due in ${dueDateDiffDays}d`}
                      </span>
                      {isDueDateReminderSent && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                          1-Day Alert Sent
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {paymentReminderFeedback && (
                  <div
                    className={`p-2.5 rounded-lg text-xs font-medium border ${
                      paymentReminderFeedback.type === 'success'
                        ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                        : 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30'
                    }`}
                  >
                    {paymentReminderFeedback.message}
                  </div>
                )}

                {isLender ? (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      <div className="p-2.5 rounded-lg bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 flex items-center justify-between">
                        <span className="font-medium text-[var(--on-surface)]">Email Reminders</span>
                        <span className="font-mono tabular-nums text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                          {emailRemindersSentThisWeek}/{maxEmailReminders}/wk
                        </span>
                      </div>
                      <div className="p-2.5 rounded-lg bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 flex items-center justify-between">
                        <span className="font-medium text-[var(--on-surface)]">Push Reminders</span>
                        <span className="font-mono tabular-nums text-[11px] font-semibold text-purple-700 dark:text-purple-400">
                          {pushRemindersSentThisWeek}/{maxPushReminders}/wk
                        </span>
                      </div>
                    </div>

                    {(emailQuotaRemaining === 0 || pushQuotaRemaining === 0) && (
                      <p className="text-[11px] text-[var(--on-surface-variant)]">
                        {emailQuotaRemaining === 0 && pushQuotaRemaining === 0
                          ? `Weekly limit reached. Resets in ${Math.min(emailResetDays, pushResetDays)}d.`
                          : emailQuotaRemaining === 0
                          ? `Email limit reached. Resets in ${emailResetDays}d.`
                          : `Push limit reached. Resets in ${pushResetDays}d.`}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={
                          paymentReminderLoading || (!canSendEmailReminder && !canSendPushReminder)
                        }
                        onClick={() =>
                          handleSendPaymentReminder(
                            canSendBothReminder ? 'both' : canSendEmailReminder ? 'email' : 'push'
                          )
                        }
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[16px]">
                          {paymentReminderLoading ? 'sync' : 'send_time_extension'}
                        </span>
                        <span>
                          {paymentReminderLoading
                            ? 'Sending...'
                            : canSendBothReminder
                            ? 'Send Reminder (Email + Push)'
                            : canSendEmailReminder
                            ? 'Send Email Reminder'
                            : canSendPushReminder
                            ? 'Send Push Reminder'
                            : 'Weekly Limit Reached'}
                        </span>
                      </button>

                      {canSendBothReminder && (
                        <>
                          <button
                            type="button"
                            disabled={paymentReminderLoading}
                            onClick={() => handleSendPaymentReminder('email')}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-[var(--surface-container-high)] text-[var(--on-surface)] border border-[var(--outline-variant)]/30 text-xs font-semibold cursor-pointer"
                          >
                            Email Only
                          </button>
                          <button
                            type="button"
                            disabled={paymentReminderLoading}
                            onClick={() => handleSendPaymentReminder('push')}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-[var(--surface-container-high)] text-[var(--on-surface)] border border-[var(--outline-variant)]/30 text-xs font-semibold cursor-pointer"
                          >
                            Push Only
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--on-surface-variant)]">
                    {recentPaymentReminder
                      ? `${otherName} sent a payment reminder on ${new Date(
                          recentPaymentReminder.created_at
                        ).toLocaleDateString()}.`
                      : debt.due_date
                      ? `Due on ${new Date(debt.due_date).toLocaleDateString()}.`
                      : 'No due date set for this agreement.'}
                  </p>
                )}
              </div>
            )}

          {/* Split Bill Breakdown */}
          {(activeDetailSection === 'all' || activeDetailSection === 'overview') && splitInfo && (
            <div className="p-4 rounded-xl border border-[var(--primary)]/30 bg-[var(--primary)]/5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-bold text-[var(--on-surface)] block">
                    Split Bill: {splitInfo.title}
                  </span>
                  <span className="text-xs text-[var(--on-surface-variant)]">
                    Total{' '}
                    <span className="font-mono tabular-nums">
                      {formatCurrency(splitInfo.totalAmount, splitInfo.currency, {
                        showDecimals: true,
                      })}
                    </span>{' '}
                    • Paid by {splitInfo.payerName}
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[var(--primary)]/15 text-[var(--primary)]">
                  {splitInfo.participants.length}{' '}
                  {splitInfo.participants.length === 1 ? 'person' : 'people'}
                </span>
              </div>

              <div className="max-h-40 overflow-y-auto overscroll-contain space-y-1.5">
                {splitInfo.participants.map((pt) => {
                  const isMe = pt.userId === currentUserId;
                  return (
                    <div
                      key={pt.userId}
                      className={`p-2 rounded-lg flex items-center justify-between text-xs border ${
                        isMe
                          ? 'bg-[var(--primary)]/15 border-[var(--primary)]/30 font-semibold'
                          : 'bg-[var(--surface-container-lowest)] border-[var(--outline-variant)]/20'
                      }`}
                    >
                      <span className="truncate text-[var(--on-surface)]">
                        {pt.name} {isMe ? '(You)' : ''}
                        {pt.isPayer ? ' • Paid bill' : ''}
                      </span>
                      <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] shrink-0 ml-2">
                        {formatCurrency(pt.shareAmount, splitInfo.currency, { showDecimals: true })}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Notes */}
          {(activeDetailSection === 'all' || activeDetailSection === 'overview') && (
            <div className="p-4 rounded-xl bg-[var(--surface)] border border-[var(--outline-variant)]/30 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[var(--on-surface-variant)]">Notes</span>
                <button
                  type="button"
                  onClick={() => setIsNoteModalOpen(true)}
                  className="text-xs text-[var(--primary)] font-semibold hover:underline cursor-pointer"
                >
                  Edit Notes
                </button>
              </div>
              {cleanNotes || debt.counterparty_notes?.trim() ? (
                <div className="space-y-2 text-xs">
                  {cleanNotes && (
                    <div className="p-2.5 rounded-lg bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 text-[var(--on-surface)]">
                      <strong className="block mb-0.5 text-[var(--on-surface-variant)]">
                        Creator Note
                      </strong>
                      {cleanNotes}
                    </div>
                  )}
                  {debt.counterparty_notes?.trim() && (
                    <div className="p-2.5 rounded-lg bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 text-[var(--on-surface)]">
                      <strong className="block mb-0.5 text-[var(--on-surface-variant)]">
                        Friend&apos;s Note
                      </strong>
                      {debt.counterparty_notes.trim()}
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-[var(--on-surface-variant)] italic">No notes added yet.</p>
              )}
            </div>
          )}

          {/* Repayments List */}
          {(activeDetailSection === 'all' || activeDetailSection === 'repayments') && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="font-bold text-sm text-[var(--on-surface)]">
                  Repayments ({payments.length})
                </h4>
                {effectiveStatus === 'active' && calc.currentBalance > 0 && !isPurged && (
                  <button
                    type="button"
                    onClick={() => setIsPaymentModalOpen(true)}
                    className="text-xs text-[var(--primary)] font-semibold hover:underline cursor-pointer"
                  >
                    {isLender ? '+ Record Payment' : '+ Report Repayment'}
                  </button>
                )}
              </div>

              {sortedPayments.length === 0 ? (
                <div className="p-4 rounded-xl border border-[var(--outline-variant)]/20 text-center text-xs text-[var(--on-surface-variant)]">
                  No repayments recorded yet.
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto overscroll-contain space-y-2.5">
                  {pendingPaymentsList.length > 0 && (
                    <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono tabular-nums text-sm font-bold text-[var(--on-surface)]">
                              {formatCurrency(
                                totalPendingAmount,
                                pendingPaymentsList[0].currency || debtCurrency,
                                { showDecimals: true }
                              )}
                            </span>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/20 text-amber-700 dark:text-amber-400">
                              Pending Review
                            </span>
                          </div>
                        </div>

                        {isLender && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                handleVerifyPendingRepayments(pendingPaymentsList, 'verified')
                              }
                              disabled={verifyingPaymentId != null}
                              className="min-h-[40px] py-1.5 px-3 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 cursor-pointer disabled:opacity-50"
                            >
                              Verify Receipt
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const ok = await confirmDialog({
                                  title: 'Dispute Repayment',
                                  message:
                                    pendingPaymentsList.length > 1
                                      ? `Dispute all ${pendingPaymentsList.length} pending repayment receipts?`
                                      : 'Dispute this unverified repayment receipt?',
                                  confirmLabel: 'Dispute',
                                  variant: 'danger',
                                });
                                if (ok) {
                                  handleVerifyPendingRepayments(pendingPaymentsList, 'disputed');
                                }
                              }}
                              disabled={verifyingPaymentId != null}
                              className="min-h-[40px] py-1.5 px-2.5 rounded-lg border border-red-500/30 text-red-600 dark:text-red-400 text-xs font-semibold hover:bg-red-500/10 cursor-pointer disabled:opacity-50"
                            >
                              Dispute
                            </button>
                          </div>
                        )}
                      </div>

                      {pendingPaymentsList.map((p) => (
                        <div
                          key={p.id}
                          className="px-2.5 py-1.5 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 flex items-center justify-between gap-2 text-xs"
                        >
                          <span className="font-mono tabular-nums text-[var(--on-surface-variant)] truncate">
                            {new Date(p.created_at).toLocaleDateString()}
                            {p.transaction_ref ? ` • Ref ${p.transaction_ref}` : ''}
                          </span>
                          <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] shrink-0">
                            {formatCurrency(Number(p.amount), p.currency || debtCurrency, {
                              showDecimals: true,
                            })}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {resolvedPaymentsList.map((p) => {
                          const isDisputed = isDisputedPaymentRecord(p);
                          const disp = p.payment_method
                            ? formatPaymentMethodDisplay(p.payment_method, p.transaction_ref)
                            : null;
                          return (
                            <div
                              key={p.id}
                              className={`p-3 rounded-xl border ${
                                isDisputed
                                  ? 'border-red-500/20 bg-red-500/5'
                                  : 'border-[var(--outline-variant)]/20 bg-[var(--surface-container-low)]'
                              } space-y-1`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-mono tabular-nums text-sm font-bold text-[var(--on-surface)]">
                                  {formatCurrency(Number(p.amount), p.currency || debtCurrency, {
                                    showDecimals: true,
                                  })}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                                    isDisputed
                                      ? 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30'
                                      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
                                  }`}
                                >
                                  {isDisputed ? 'Disputed' : 'Verified'}
                                </span>
                              </div>
                              <div className="text-[11px] text-[var(--on-surface-variant)] flex items-center gap-2.5 flex-wrap">
                                <span className="font-mono tabular-nums">
                                  {new Date(p.created_at).toLocaleString()}
                                </span>
                                {disp && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${disp.badgeClass}`}
                                  >
                                    {disp.fullLabel}
                                  </span>
                                )}
                                {p.transaction_ref && (
                                  <span className="font-mono text-[var(--primary)]">
                                    UTR: {p.transaction_ref}
                                  </span>
                                )}
                              </div>
                              {p.note && (
                                <p className="text-xs text-[var(--on-surface-variant)] italic">
                                  &ldquo;{p.note}&rdquo;
                                </p>
                              )}
                            </div>
                          );
                        })}
                </div>
              )}
            </div>
          )}

          {/* History / Audit Trail */}
          {(activeDetailSection === 'all' || activeDetailSection === 'audit') && (
            <div className="space-y-3">
              <h4 className="font-bold text-sm text-[var(--on-surface)]">History</h4>
              {activityLogs.length === 0 ? (
                <div className="p-4 rounded-xl border border-[var(--outline-variant)]/20 text-center text-xs text-[var(--on-surface-variant)]">
                  No activity logged yet.
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto overscroll-contain pr-2">
                  <div className="relative pl-6 space-y-4 before:content-[''] before:absolute before:left-2 before:top-2 before:bottom-2 before:w-0.5 before:bg-[var(--outline-variant)]/30">
                    {activityLogs.map((log) => {
                      const d = (log.details || {}) as Record<string, unknown>;
                      let dotColor = 'bg-[var(--outline)]';
                      let label = log.action.replace(/_/g, ' ');

                      if (log.action === 'payment_made') {
                        dotColor = 'bg-[var(--secondary)]';
                        label = `Payment Received (${formatCurrency(Number(d.amount || 0), debtCurrency, { showDecimals: true })})`;
                      } else if (log.action === 'repayment_reported') {
                        dotColor = 'bg-amber-500';
                        label = `Repayment Reported (${formatCurrency(Number(d.amount || 0), debtCurrency, { showDecimals: true })})`;
                      } else if (log.action === 'payment_verified') {
                        dotColor = 'bg-emerald-500';
                        label = 'Repayment Verified';
                      } else if (log.action === 'payment_disputed') {
                        dotColor = 'bg-red-500';
                        label = 'Repayment Disputed';
                      } else if (log.action === 'debt_created') {
                        dotColor = 'bg-[var(--primary)]';
                        label = `Agreement Created (${formatCurrency(Number(d.principal || debt.principal), debtCurrency, { showDecimals: true })})`;
                      } else if (log.action === 'debt_pending_edited') {
                        dotColor = 'bg-amber-500';
                        label = 'Pending Agreement Edited';
                      } else if (log.action === 'debt_edit_suggested') {
                        dotColor = 'bg-[var(--primary)]';
                        label = 'Edit Suggestion Sent';
                      } else if (log.action === 'debt_edit_accepted') {
                        dotColor = 'bg-emerald-500';
                        label = 'Suggested Edit Accepted';
                      } else if (log.action === 'debt_edit_rejected') {
                        dotColor = 'bg-rose-500';
                        label = 'Suggested Edit Declined';
                      } else if (log.action === 'debt_accepted') {
                        dotColor = 'bg-emerald-500';
                        label = 'Agreement Accepted';
                      } else if (log.action === 'debt_declined') {
                        dotColor = 'bg-red-500';
                        label = 'Agreement Declined';
                      } else if (log.action === 'debt_settled') {
                        dotColor = 'bg-emerald-500';
                        label = 'Agreement Settled';
                      } else if (log.action === 'global_share_enabled') {
                        dotColor = 'bg-amber-500';
                        label = `Public Link Enabled by ${String(d.by_name || d.actorName || 'Participant')}`;
                      } else if (log.action === 'global_share_disabled') {
                        dotColor = 'bg-[var(--outline)]';
                        label = `Public Link Disabled by ${String(d.by_name || d.actorName || 'Participant')}`;
                      } else if (log.action === 'global_share_regenerated') {
                        dotColor = 'bg-amber-500';
                        label = `Public Link Rotated by ${String(d.by_name || d.actorName || 'Participant')}`;
                      }

                      return (
                        <div key={log.id} className="relative">
                          <div
                            className={`absolute -left-[23px] top-1 w-2.5 h-2.5 rounded-full ${dotColor} ring-4 ring-[var(--surface-container-lowest)]`}
                          />
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                            <span className="font-semibold text-xs text-[var(--on-surface)]">
                              {label}
                            </span>
                            <span className="font-mono tabular-nums text-[10px] text-[var(--on-surface-variant)]">
                              {new Date(log.created_at).toLocaleString()}
                            </span>
                          </div>
                          {typeof d.note === 'string' && d.note && (
                            <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                              {d.note}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="pt-4 border-t border-[var(--outline-variant)]/20 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              {!isPurged && effectiveStatus === 'active' && calc.currentBalance > 0 && (
                <button
                  type="button"
                  onClick={() => setIsPaymentModalOpen(true)}
                  className="min-h-[44px] py-2 px-4 rounded-xl bg-[var(--secondary)] text-[var(--on-secondary)] text-xs font-bold hover:opacity-95 cursor-pointer"
                >
                  {isLender ? 'Record Payment' : 'Report Repayment'}
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] py-2 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>

      {isPaymentModalOpen && (
        <PaymentModal
          isOpen={isPaymentModalOpen}
          debt={debt}
          currentBalance={calc.currentBalance}
          onClose={() => setIsPaymentModalOpen(false)}
          onPaymentRecorded={() => {
            fetchDebtDetails();
            onDebtUpdated?.();
          }}
        />
      )}

      {isNoteModalOpen && (
        <CounterpartyNoteModal
          isOpen={isNoteModalOpen}
          debt={debt}
          currentUserId={currentUserId}
          onClose={() => setIsNoteModalOpen(false)}
          onNoteUpdated={() => {
            fetchDebtDetails();
            onDebtUpdated?.();
          }}
        />
      )}

      {isEditModalOpen && (
        <EditPendingDebtModal
          isOpen={isEditModalOpen}
          debt={debt}
          onClose={() => setIsEditModalOpen(false)}
          onDebtUpdated={() => {
            fetchDebtDetails();
            onDebtUpdated?.();
          }}
        />
      )}

      {isSuggestEditModalOpen && (
        <SuggestDebtEditModal
          isOpen={isSuggestEditModalOpen}
          debt={debt}
          onClose={() => setIsSuggestEditModalOpen(false)}
          onSubmitted={() => {
            fetchDebtDetails();
            onDebtUpdated?.();
          }}
        />
      )}
    </>
  );
}
