'use client';

import React, { useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Debt, Payment, ActivityLogEntry, Profile } from '@/lib/types/database';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  round2,
  sortDebtsActiveFirst,
  sortPaymentsPendingFirst,
  getEffectiveDebtStatus,
  isVerifiedEffectivePayment,
  SETTLEMENT_TOLERANCE,
  type DebtBalanceCalculation,
} from '@/lib/utils/interest';
import { autoSettleClearedDebts } from '@/lib/utils/auto-settle';
import { formatCurrency, formatMultiCurrencySummary } from '@/lib/utils/currency';
import { Chip } from '@/components/ui/Chip';
import { Avatar } from '@/components/ui/Avatar';
import { getDueDateInfo } from '@/lib/utils/due-date';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { SkeletonBalanceCards, SkeletonTableRows } from '@/components/ui/Skeleton';
import {
  calculateTrustScore,
  fetchServerTrustScore,
  getCachedServerTrustScore,
  TrustScoreBreakdown,
} from '@/lib/utils/trust-score';
import { detectUPIApp, formatPaymentMethodDisplay } from '@/lib/utils/upi-link';
import {
  UNIFIED_DEBT_SELECT,
  ensureRealtimeManager,
  fetchLedgerShared,
  fetchUserSettingsShared,
  getMemoryLedgerCache,
  hydrateLedgerFromSession,
  invalidateLedgerCache,
} from '@/lib/stores/ledger-store';
import { parseSplitDetails, parseShareMetadata, getCleanDebtNotes } from '@/lib/utils/split-bills';
import { respondToDebtAgreement, cancelPendingDebt } from '@/lib/utils/debt-acceptance';
import { useToast, useConfirm } from '@/components/ui/ToastProvider';

const PaymentModal = dynamic(
  () => import('@/components/debts/PaymentModal').then((m) => m.PaymentModal),
  { ssr: false }
);
const RecordDebtModal = dynamic(
  () => import('@/components/debts/RecordDebtModal').then((m) => m.RecordDebtModal),
  { ssr: false }
);
const PersonRepaymentModal = dynamic(
  () => import('@/components/debts/PersonRepaymentModal').then((m) => m.PersonRepaymentModal),
  { ssr: false }
);
const CounterpartyNoteModal = dynamic(
  () => import('@/components/debts/CounterpartyNoteModal').then((m) => m.CounterpartyNoteModal),
  { ssr: false }
);
const DebtDetailModal = dynamic(
  () => import('@/components/debts/DebtDetailModal').then((m) => m.DebtDetailModal),
  { ssr: false }
);
const EditPendingDebtModal = dynamic(
  () => import('@/components/debts/EditPendingDebtModal').then((m) => m.EditPendingDebtModal),
  { ssr: false }
);
const PersonAnalyticsChart = dynamic(
  () => import('@/components/directory/PersonAnalyticsChart').then((m) => m.PersonAnalyticsChart),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 border border-[var(--outline-variant)]/30 shadow-sm h-[300px] animate-pulse" />
    ),
  }
);

const PERSON_PROFILE_SELECT =
  'id, full_name, email, phone, avatar_url, upi_id, is_shadow, is_verified, is_isolated, is_purged, secondary_emails, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name';

function slicePersonDebts(allDebts: Debt[], userId: string, targetPersonId: string): Debt[] {
  return allDebts
    .filter(
      (d) =>
        (d.lender_id === userId && d.borrower_id === targetPersonId) ||
        (d.borrower_id === userId && d.lender_id === targetPersonId)
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function slicePaymentsForDebts(
  paymentsByDebt: Map<string, Payment[]>,
  debts: Debt[]
): Payment[] {
  const result: Payment[] = [];
  for (let i = 0; i < debts.length; i++) {
    const bucket = paymentsByDebt.get(debts[i].id);
    if (bucket && bucket.length > 0) {
      for (let j = 0; j < bucket.length; j++) result.push(bucket[j]);
    }
  }
  result.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return result;
}

function handleCardKeyDown(e: React.KeyboardEvent, action: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    action();
  }
}

function isDisputedPaymentRecord(p: Payment & { status?: string }): boolean {
  return (
    p.status === 'disputed' ||
    (p.is_verified === false && p.verified_at != null) ||
    (typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
  );
}

interface ActivityDetailShape {
  suppress_notification?: boolean;
  is_bulk?: boolean;
  total_bulk_amount?: number;
  amount?: number;
  principal?: number;
  note?: string;
  actorName?: string;
  breakdown?: Array<{
    label?: string;
    debt_id?: string;
    allocated?: number;
    amount?: number;
  }>;
}

function PersonDebtDetailContent() {
  const searchParams = useSearchParams();
  const personId = searchParams.get('id') || '';
  const actionParam = searchParams.get('action') || '';

  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const confirmDialog = useConfirm();

  const [initialSnapshot] = useState(() => {
    const cache = getMemoryLedgerCache();
    if (!cache) {
      return {
        hasData: false,
        timestamp: 0,
        userId: null as string | null,
        currency: 'inr',
        person: null as Profile | null,
        debts: [] as Debt[],
        payments: [] as Payment[],
      };
    }
    const cachedPerson = cache.people?.find((p: { id: string }) => p.id === personId);
    const cachedDebts = slicePersonDebts(cache.debts, cache.userId, personId);
    const map = cache.paymentsByDebt ?? groupPaymentsByDebt(cache.payments);
    const cachedPayments = slicePaymentsForDebts(map, cachedDebts);
    const personObj = cachedPerson
      ? ({
          id: cachedPerson.id,
          email: cachedPerson.email || '',
          full_name: cachedPerson.name || '',
          phone: cachedPerson.phone || null,
          avatar_url: cachedPerson.avatarUrl || cachedPerson.avatar_url || null,
          upi_id: cachedPerson.upiId || null,
          is_shadow: cachedPerson.isShadow || false,
        } as Profile)
      : null;

    return {
      hasData: Boolean(cachedPerson) || cachedDebts.length > 0,
      timestamp: cache.timestamp || 0,
      userId: cache.userId || null,
      currency: cache.currency || 'inr',
      person: personObj,
      debts: cachedDebts,
      payments: cachedPayments,
    };
  });

  const [loading, setLoading] = useState(!initialSnapshot.hasData);
  const [snapshotMs, setSnapshotMs] = useState<number>(initialSnapshot.timestamp);
  const [currentUserId, setCurrentUserId] = useState<string | null>(initialSnapshot.userId);
  const [person, setPerson] = useState<Profile | null>(initialSnapshot.person);
  const [debts, setDebts] = useState<Debt[]>(initialSnapshot.debts);
  const [payments, setPayments] = useState<Payment[]>(initialSnapshot.payments);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [currency, setCurrency] = useState(initialSnapshot.currency);
  const [serverTrustBreakdown, setServerTrustBreakdown] = useState<TrustScoreBreakdown | null>(null);

  // Search, Directional filter & Modals
  const [searchQuery, setSearchQuery] = useState('');
  const [filterDirection, setFilterDirection] = useState<'all' | 'they_owe' | 'you_owe'>('all');
  const [activeDebtForPayment, setActiveDebtForPayment] = useState<{ debt: Debt; balance: number } | null>(null);
  const [selectedDebtForNote, setSelectedDebtForNote] = useState<Debt | null>(null);
  const [selectedDebtForDetail, setSelectedDebtForDetail] = useState<Debt | null>(null);
  const [isRecordDebtOpen, setIsRecordDebtOpen] = useState(false);
  const [isPayModalOpen, setIsPayModalOpen] = useState(false);
  const [selectedDebtIdForPay, setSelectedDebtIdForPay] = useState<string | null>(null);
  const [selectedDebtForEdit, setSelectedDebtForEdit] = useState<Debt | null>(null);
  const [verifyingAll, setVerifyingAll] = useState(false);
  const [payParamDismissedFor, setPayParamDismissedFor] = useState<string | null>(null);

  const effectivePayModalOpen =
    isPayModalOpen ||
    (actionParam === 'pay' &&
      Boolean(person) &&
      debts.length > 0 &&
      payParamDismissedFor !== personId);

  const fetchDetails = useCallback(
    async (options?: { maxAgeMs?: number }) => {
      if (!personId) {
        setLoading(false);
        return;
      }

      try {
        const user = await getCurrentUserFast(supabase);
        if (!user) return;
        setCurrentUserId(user.id);
        ensureRealtimeManager(supabase, user.id);

        const sharedOpts = options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : undefined;
        let resolvedPersonId = personId;

        // Run trust score RPC in parallel with settings, profile, and shared ledger fetch
        const [, settingsData, profileRes, ledgerData, initialTrustPromise] = await Promise.all([
          claimUserProfile(user),
          fetchUserSettingsShared(supabase, user.id, sharedOpts).catch(() => ({
            default_currency: 'inr',
          })),
          supabase.from('profiles').select(PERSON_PROFILE_SELECT).eq('id', personId).maybeSingle(),
          fetchLedgerShared(supabase, user.id, sharedOpts),
          fetchServerTrustScore(supabase, personId).catch(() => null),
        ]);

        if (settingsData?.default_currency) {
          setCurrency(settingsData.default_currency);
        }

        let targetProfile = (profileRes.data as Profile | null) || null;
        let debtRows = slicePersonDebts(ledgerData.debts, user.id, personId);
        let usedFallbackLookup = false;
        let loadedPayments: Payment[] = [];

        if (!targetProfile && debtRows.length === 0) {
          // Fallback: check if personId is actually a debt ID accessible to this user
          const { data: debtRec } = await supabase
            .from('debts')
            .select(`
              id, lender_id, borrower_id,
              lender:profiles!debts_lender_id_fkey(${PERSON_PROFILE_SELECT}),
              borrower:profiles!debts_borrower_id_fkey(${PERSON_PROFILE_SELECT})
            `)
            .eq('id', personId)
            .maybeSingle();

          if (debtRec) {
            usedFallbackLookup = true;
            const isLender = debtRec.lender_id === user.id;
            const rawProfile = isLender ? debtRec.borrower : debtRec.lender;
            targetProfile = (Array.isArray(rawProfile) ? rawProfile[0] : rawProfile) as Profile | null;
            resolvedPersonId = targetProfile?.id || (isLender ? debtRec.borrower_id : debtRec.lender_id);
            debtRows = slicePersonDebts(ledgerData.debts, user.id, resolvedPersonId);

            if (debtRows.length === 0) {
              const { data: fallbackDebtRows } = await supabase
                .from('debts')
                .select(UNIFIED_DEBT_SELECT)
                .or(
                  `and(lender_id.eq.${user.id},borrower_id.eq.${resolvedPersonId}),and(lender_id.eq.${resolvedPersonId},borrower_id.eq.${user.id})`
                )
                .order('created_at', { ascending: false });
              debtRows = (fallbackDebtRows as Debt[] | null) || [];
            }
          }
        }

        setPerson(targetProfile);
        setDebts(debtRows);
        setSnapshotMs(ledgerData.timestamp || Date.now());

        const debtIds = debtRows.map((d) => d.id);

        if (debtIds.length > 0) {
          const mapFromStore = ledgerData.paymentsByDebt ?? groupPaymentsByDebt(ledgerData.payments);
          if (!usedFallbackLookup) {
            loadedPayments = slicePaymentsForDebts(mapFromStore, debtRows);
            setPayments(loadedPayments);
            const { data: logRows } = await supabase
              .from('activity_log')
              .select('*')
              .in('debt_id', debtIds)
              .order('created_at', { ascending: false })
              .limit(100);
            setActivityLogs((logRows as ActivityLogEntry[] | null) || []);
          } else {
            const [paymentRes, logRes] = await Promise.all([
              supabase
                .from('payments')
                .select('*')
                .in('debt_id', debtIds)
                .order('created_at', { ascending: false }),
              supabase
                .from('activity_log')
                .select('*')
                .in('debt_id', debtIds)
                .order('created_at', { ascending: false })
                .limit(100),
            ]);
            loadedPayments = (paymentRes.data as Payment[] | null) || [];
            setPayments(loadedPayments);
            setActivityLogs((logRes.data as ActivityLogEntry[] | null) || []);
          }

          autoSettleClearedDebts(supabase, debtRows, loadedPayments).then(
            (settledIds) => {
              if (settledIds && settledIds.length > 0) {
                setDebts((prev) =>
                  prev.map((d) =>
                    settledIds.includes(d.id)
                      ? { ...d, status: 'settled', settled_at: new Date().toISOString() }
                      : d
                  )
                );
              }
            },
            () => {}
          );
        } else {
          setPayments([]);
          setActivityLogs([]);
        }

        if (resolvedPersonId && targetProfile) {
          const hasConfirmedDebt = debtRows.some(
            (d) => d.status === 'active' || d.status === 'settled' || d.status === 'disputed'
          );
          if (!usedFallbackLookup && initialTrustPromise) {
            if (initialTrustPromise.isCalibrated || initialTrustPromise.score !== -1 || !hasConfirmedDebt) {
              setServerTrustBreakdown(initialTrustPromise);
            } else {
              setServerTrustBreakdown(
                calculateTrustScore(debtRows, loadedPayments, resolvedPersonId, {
                  isIsolated: Boolean(targetProfile.is_isolated),
                  isVerified: Boolean(targetProfile.is_verified),
                })
              );
            }
          } else {
            const srvTrust = await fetchServerTrustScore(
              supabase,
              resolvedPersonId,
              debtRows,
              loadedPayments,
              {
                isIsolated: Boolean(targetProfile.is_isolated),
                isVerified: Boolean(targetProfile.is_verified),
              }
            );
            setServerTrustBreakdown(srvTrust);
          }
        }
      } catch (err) {
        console.error('Error fetching debt details:', err);
      } finally {
        setLoading(false);
      }
    },
    [personId, supabase]
  );

  useEffect(() => {
    const initTimer = setTimeout(() => {
      if (!initialSnapshot.hasData && personId) {
        const hydrated = hydrateLedgerFromSession();
        if (hydrated) {
          const cachedPerson = hydrated.people?.find((p: { id: string }) => p.id === personId);
          const cachedDebts = slicePersonDebts(hydrated.debts, hydrated.userId, personId);
          if (cachedPerson || cachedDebts.length > 0) {
            const map = hydrated.paymentsByDebt ?? groupPaymentsByDebt(hydrated.payments);
            setCurrentUserId(hydrated.userId);
            setCurrency(hydrated.currency);
            setDebts(cachedDebts);
            setPayments(slicePaymentsForDebts(map, cachedDebts));
            setSnapshotMs(hydrated.timestamp || Date.now());
            if (cachedPerson) {
              setPerson({
                id: cachedPerson.id,
                email: cachedPerson.email || '',
                full_name: cachedPerson.name || '',
                phone: cachedPerson.phone || null,
                avatar_url: cachedPerson.avatarUrl || cachedPerson.avatar_url || null,
                upi_id: cachedPerson.upiId || null,
                is_shadow: cachedPerson.isShadow || false,
              } as Profile);
            }
            setLoading(false);
          }
        }
      }
      if (personId) {
        const cachedTrust = getCachedServerTrustScore(personId);
        if (cachedTrust) setServerTrustBreakdown(cachedTrust);
      }
      void fetchDetails();
    }, 0);

    const handleRefresh = () => {
      void fetchDetails({ maxAgeMs: 0 });
    };
    const handleRtLedger = () => {
      void fetchDetails();
    };

    window.addEventListener('debtsync:refresh', handleRefresh);
    window.addEventListener('debtsync:rt_ledger', handleRtLedger);

    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('debtsync:refresh', handleRefresh);
      window.removeEventListener('debtsync:rt_ledger', handleRtLedger);
    };
  }, [fetchDetails, initialSnapshot.hasData, personId]);

  const handleAcceptDebt = async (debtId: string, decision: 'active' | 'declined') => {
    if (decision === 'declined') {
      const ok = await confirmDialog({
        title: 'Decline Agreement?',
        message: 'Are you sure you want to decline this pending agreement?',
        confirmLabel: 'Decline',
        cancelLabel: 'Cancel',
        variant: 'danger',
      });
      if (!ok) return;
    }

    try {
      await respondToDebtAgreement(supabase, debtId, decision);
      toast.success(decision === 'active' ? 'Agreement accepted.' : 'Agreement declined.');
      await fetchDetails({ maxAgeMs: 0 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update debt agreement';
      console.error('Error updating debt:', err);
      toast.error(msg);
    }
  };

  const handleTakeBackPendingDebt = async (debtId: string) => {
    const ok = await confirmDialog({
      title: 'Take Back Agreement?',
      message: 'Cancel this pending transaction request before counterparty acceptance?',
      confirmLabel: 'Take Back',
      cancelLabel: 'Keep Pending',
      variant: 'danger',
    });
    if (!ok) return;

    try {
      await cancelPendingDebt(supabase, debtId);
      toast.success('Pending agreement cancelled.');
      await fetchDetails({ maxAgeMs: 0 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to take back pending agreement';
      console.error('Error taking back pending debt:', err);
      toast.error(msg);
    }
  };

  const paymentsByDebt = useMemo(() => groupPaymentsByDebt(payments), [payments]);

  const debtMap = useMemo(() => {
    const map = new Map<string, Debt>();
    for (let i = 0; i < debts.length; i++) {
      map.set(debts[i].id, debts[i]);
    }
    return map;
  }, [debts]);

  const getLoanLabel = useCallback(
    (debtId: string) => {
      const d = debtMap.get(debtId);
      if (!d) return `Loan #${String(debtId || '').slice(0, 6)}`;
      const splitMeta = parseSplitDetails(d);
      const cleanNotes = getCleanDebtNotes(d.notes);
      return splitMeta?.title || cleanNotes || `Loan #${d.id.slice(0, 6)}`;
    },
    [debtMap]
  );

  const handleVerifyAllRepayments = async (
    pendingPaymentList: Payment[],
    decision: 'verified' | 'disputed' = 'verified'
  ) => {
    if (!pendingPaymentList.length) return;
    if (decision === 'disputed') {
      const ok = await confirmDialog({
        title:
          pendingPaymentList.length > 1
            ? `Dispute ${pendingPaymentList.length} Receipts?`
            : 'Dispute Repayment Receipt?',
        message: 'Disputed receipts will NOT reduce the loan balance and will remain in the audit trail.',
        confirmLabel: 'Dispute',
        cancelLabel: 'Cancel',
        variant: 'danger',
      });
      if (!ok) return;
    }

    setVerifyingAll(true);
    try {
      const pids = pendingPaymentList.map((p) => p.id);
      const nowIso = new Date().toISOString();
      const totalBulkAmount = round2(
        pendingPaymentList.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
      );
      const breakdown = pendingPaymentList.map((p) => {
        const d = debts.find((item) => item.id === p.debt_id);
        const splitMeta = d ? parseSplitDetails(d) : null;
        const cleanNotes = d ? getCleanDebtNotes(d.notes) : '';
        const label = splitMeta?.title || cleanNotes || `Loan #${String(p.debt_id || '').slice(0, 6)}`;
        return {
          debt_id: p.debt_id,
          label,
          amount: round2(Number(p.amount) || 0),
          allocated: round2(Number(p.amount) || 0),
          principal: Number(d?.principal || 0),
          interest_rate: Number(d?.interest_rate || 0),
        };
      });

      // Optimistic local state update
      setPayments((prev) =>
        prev.map((p) => {
          if (!pids.includes(p.id)) return p;
          if (decision === 'verified') {
            return {
              ...p,
              is_verified: true,
              verified_at: nowIso,
              verified_by: currentUserId || p.verified_by,
            };
          }
          const existingNote = p.note || '';
          const disputedNote = existingNote.includes('[DISPUTED]')
            ? existingNote
            : existingNote
            ? `${existingNote} [DISPUTED]`
            : 'Disputed by lender [DISPUTED]';
          return {
            ...p,
            is_verified: false,
            verified_at: nowIso,
            verified_by: currentUserId || p.verified_by,
            note: disputedNote,
          };
        })
      );

      let handled = false;
      const rpcDecision = decision === 'verified' ? 'accepted' : 'declined';
      if (pids.length === 1) {
        try {
          const { data, error } = await supabase.rpc('verify_repayment', {
            p_payment_id: pids[0],
            p_decision: rpcDecision,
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
          const { error: updErr } = await supabase
            .from('payments')
            .update({
              is_verified: true,
              verified_at: nowIso,
              verified_by: currentUserId,
            })
            .in('id', pids);
          if (updErr) throw updErr;

          if (currentUserId) {
            const logPayloads = pendingPaymentList
              .map((p, i) => {
                const targetDebt = debtMap.get(p.debt_id);
                if (!targetDebt) return null;
                const isFirst = i === 0;
                return {
                  user_id: currentUserId,
                  debt_id: targetDebt.id,
                  action: 'payment_verified',
                  details: {
                    payment_id: p.id,
                    amount: p.amount,
                    total_bulk_amount: totalBulkAmount,
                    is_bulk: pendingPaymentList.length > 1,
                    allocations_count: pendingPaymentList.length,
                    verified_by: currentUserId,
                    suppress_notification: !isFirst,
                    ...(isFirst ? { breakdown } : {}),
                  },
                };
              })
              .filter((row): row is NonNullable<typeof row> => row !== null);
            if (logPayloads.length > 0) {
              await supabase.from('activity_log').insert(logPayloads);
            }
          }
        } else {
          // Group disputed payment IDs by resulting note so we can batch updates with `.in('id', ...)`
          const idsByDisputedNote = new Map<string, string[]>();
          const logPayloads = [];

          for (let i = 0; i < pendingPaymentList.length; i++) {
            const p = pendingPaymentList[i];
            const isFirst = i === 0;
            const existingNote = p.note || '';
            const disputedNote = existingNote.includes('[DISPUTED]')
              ? existingNote
              : existingNote
              ? `${existingNote} [DISPUTED]`
              : 'Disputed by lender [DISPUTED]';

            let idsBucket = idsByDisputedNote.get(disputedNote);
            if (!idsBucket) {
              idsBucket = [];
              idsByDisputedNote.set(disputedNote, idsBucket);
            }
            idsBucket.push(p.id);

            if (currentUserId) {
              logPayloads.push({
                user_id: currentUserId,
                debt_id: p.debt_id,
                action: 'payment_disputed',
                details: {
                  payment_id: p.id,
                  amount: p.amount,
                  total_bulk_amount: totalBulkAmount,
                  is_bulk: pendingPaymentList.length > 1,
                  allocations_count: pendingPaymentList.length,
                  note: disputedNote,
                  disputed_by: currentUserId,
                  suppress_notification: !isFirst,
                  ...(isFirst ? { breakdown } : {}),
                },
              });
            }
          }

          const updateResults = await Promise.all(
            Array.from(idsByDisputedNote.entries()).map(([noteText, ids]) =>
              supabase
                .from('payments')
                .update({
                  is_verified: false,
                  verified_at: nowIso,
                  verified_by: currentUserId,
                  note: noteText,
                })
                .in('id', ids)
            )
          );
          const firstDispErr = updateResults.find((r) => r.error)?.error;
          if (firstDispErr) throw firstDispErr;

          if (logPayloads.length > 0) {
            await supabase.from('activity_log').insert(logPayloads);
          }
        }
      }

      // Fetch fresh payments for affected debts to avoid stale closure during auto-settlement
      if (decision === 'verified') {
        const affectedDebtIds = Array.from(new Set(pendingPaymentList.map((p) => p.debt_id)));
        if (affectedDebtIds.length > 0) {
          const { data: freshPaymentRows } = await supabase
            .from('payments')
            .select('*')
            .in('debt_id', affectedDebtIds);
          const freshPayments: Payment[] = (freshPaymentRows as Payment[] | null) || [];
          const freshByDebt = groupPaymentsByDebt(freshPayments);

          const newlySettledIds: string[] = [];
          for (const dId of affectedDebtIds) {
            const targetDebt = debtMap.get(dId);
            if (!targetDebt || targetDebt.status === 'settled') continue;
            const debtPaymentsFresh = freshByDebt.get(dId) ?? [];
            const calc = calculateDebtBalance(targetDebt, debtPaymentsFresh);
            if (calc.currentBalance <= SETTLEMENT_TOLERANCE) {
              newlySettledIds.push(dId);
            }
          }
          if (newlySettledIds.length > 0) {
            await supabase
              .from('debts')
              .update({
                status: 'settled',
                settled_at: nowIso,
                updated_at: nowIso,
              })
              .in('id', newlySettledIds);

            setDebts((prev) =>
              prev.map((d) =>
                newlySettledIds.includes(d.id) ? { ...d, status: 'settled', settled_at: nowIso } : d
              )
            );
          }
        }
      }

      toast.success(
        decision === 'verified'
          ? pendingPaymentList.length > 1
            ? `Verified ${pendingPaymentList.length} repayment receipts.`
            : 'Repayment receipt verified.'
          : 'Repayment receipt marked as disputed.'
      );
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchDetails({ maxAgeMs: 0 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process repayment verification';
      console.error('Error verifying repayments:', err);
      toast.error(msg);
      await fetchDetails({ maxAgeMs: 0 });
    } finally {
      setVerifyingAll(false);
    }
  };

  const handleDismissDeclinedDebt = async (debtId: string, currentHidden: string[] = []) => {
    if (!currentUserId) return;
    try {
      const updatedHidden = Array.from(new Set([...currentHidden, currentUserId]));
      const { error } = await supabase
        .from('debts')
        .update({ hidden_by: updatedHidden })
        .eq('id', debtId);
      if (error) throw error;

      toast.info('Declined entry hidden from your view.');
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchDetails({ maxAgeMs: 0 });
    } catch (err) {
      console.error('Failed to dismiss declined request:', err);
      toast.error('Could not hide request from view.');
    }
  };

  // Precompute debt balances once using O(1) paymentsByDebt lookup
  const balanceByDebtId = useMemo(() => {
    const map = new Map<string, DebtBalanceCalculation>();
    if (debts.length === 0) return map;
    const empty: Payment[] = [];
    for (let i = 0; i < debts.length; i++) {
      const d = debts[i];
      if (d.status === 'declined' || d.status === 'purged' || isDebtPurgedByAdmin(d)) continue;
      map.set(
        d.id,
        snapshotMs > 0
          ? calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? empty, snapshotMs)
          : calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? empty)
      );
    }
    return map;
  }, [debts, paymentsByDebt, snapshotMs]);

  // Accurate per-direction and per-currency balance calculations
  const financialSummary = useMemo(() => {
    const netByCurrency: Record<string, number> = {};
    const lentByCurrency: Record<string, number> = {};
    const borrowedByCurrency: Record<string, number> = {};

    let totalOutstandingLent = 0;
    let totalOutstandingBorrowed = 0;

    // Separate directional principal, accrued interest & paid so bilateral debts never corrupt 3-way math
    let lentRemainingPrincipal = 0;
    let lentRemainingInterest = 0;
    let borrowedRemainingPrincipal = 0;
    let borrowedRemainingInterest = 0;
    let lentVerifiedPaid = 0;
    let borrowedVerifiedPaid = 0;

    const primaryCode = (currency || 'inr').toLowerCase();

    for (const d of debts) {
      if (
        d.status === 'settled' ||
        d.status === 'declined' ||
        d.status === 'pending' ||
        d.status === 'purged' ||
        isDebtPurgedByAdmin(d)
      ) {
        continue;
      }
      const calc = balanceByDebtId.get(d.id) ?? calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? []);
      const code = (d.currency || primaryCode).toLowerCase();

      const remPrincipal = Math.max(0, Math.min(calc.principal, calc.currentBalance));
      const remInterest = Math.max(0, round2(calc.currentBalance - remPrincipal));

      if (d.lender_id === currentUserId) {
        lentByCurrency[code] = round2((lentByCurrency[code] || 0) + calc.currentBalance);
        netByCurrency[code] = round2((netByCurrency[code] || 0) + calc.currentBalance);
        if (code === primaryCode) {
          totalOutstandingLent = round2(totalOutstandingLent + calc.currentBalance);
          lentRemainingPrincipal = round2(lentRemainingPrincipal + remPrincipal);
          lentRemainingInterest = round2(lentRemainingInterest + remInterest);
          lentVerifiedPaid = round2(lentVerifiedPaid + calc.totalPaid);
        }
      } else {
        borrowedByCurrency[code] = round2((borrowedByCurrency[code] || 0) + calc.currentBalance);
        netByCurrency[code] = round2((netByCurrency[code] || 0) - calc.currentBalance);
        if (code === primaryCode) {
          totalOutstandingBorrowed = round2(totalOutstandingBorrowed + calc.currentBalance);
          borrowedRemainingPrincipal = round2(borrowedRemainingPrincipal + remPrincipal);
          borrowedRemainingInterest = round2(borrowedRemainingInterest + remInterest);
          borrowedVerifiedPaid = round2(borrowedVerifiedPaid + calc.totalPaid);
        }
      }
    }

    // Total verified repaid across all non-declined/non-purged agreements in primary currency
    const totalAllVerifiedPaid = round2(
      payments
        .filter((p) => {
          if (!isVerifiedEffectivePayment(p)) return false;
          const d = debtMap.get(p.debt_id);
          if (!d || d.status === 'declined' || isDebtPurgedByAdmin(d)) return false;
          return (d.currency || primaryCode).toLowerCase() === primaryCode;
        })
        .reduce((s, p) => s + (Number(p.amount) || 0), 0)
    );

    const netBalance = round2(totalOutstandingLent - totalOutstandingBorrowed);
    const hasBilateral = totalOutstandingLent > SETTLEMENT_TOLERANCE && totalOutstandingBorrowed > SETTLEMENT_TOLERANCE;

    // For bilateral ledgers, align 3-way breakdown to dominant side so amounts match direction accurately
    const isLentDominant = totalOutstandingLent >= totalOutstandingBorrowed;
    const displayPrincipal = hasBilateral
      ? (isLentDominant ? lentRemainingPrincipal : borrowedRemainingPrincipal)
      : round2(lentRemainingPrincipal + borrowedRemainingPrincipal);
    const displayInterest = hasBilateral
      ? (isLentDominant ? lentRemainingInterest : borrowedRemainingInterest)
      : round2(lentRemainingInterest + borrowedRemainingInterest);
    const displayPaid = hasBilateral
      ? (isLentDominant ? lentVerifiedPaid : borrowedVerifiedPaid)
      : totalAllVerifiedPaid;

    const grandTotal = Math.max(1, displayPrincipal + displayInterest + displayPaid);
    const principalPct = Math.round((displayPrincipal / grandTotal) * 100);
    const interestPct = Math.round((displayInterest / grandTotal) * 100);
    const paidPct = Math.max(0, 100 - principalPct - interestPct);

    return {
      netBalance,
      totalOutstandingLent,
      totalOutstandingBorrowed,
      netSummary: formatMultiCurrencySummary(netByCurrency, primaryCode, true),
      lentSummary: formatMultiCurrencySummary(lentByCurrency, primaryCode),
      borrowedSummary: formatMultiCurrencySummary(borrowedByCurrency, primaryCode),
      hasBilateral,
      isLentDominant,
      displayPrincipal,
      displayInterest,
      displayPaid,
      principalPct,
      interestPct,
      paidPct,
      lentRemainingPrincipal,
      lentRemainingInterest,
      borrowedRemainingPrincipal,
      borrowedRemainingInterest,
    };
  }, [debts, debtMap, payments, paymentsByDebt, balanceByDebtId, currentUserId, currency]);

  const contactTrust = useMemo(
    () =>
      serverTrustBreakdown ||
      calculateTrustScore(debts, payments, person?.id, {
        isIsolated: Boolean(person?.is_isolated),
        isVerified: Boolean(person?.is_verified),
      }),
    [serverTrustBreakdown, debts, payments, person]
  );

  const visibleDebts = useMemo(
    () => debts.filter((d) => !d.hidden_by?.includes(currentUserId || '')),
    [debts, currentUserId]
  );

  const theyOweDebts = useMemo(
    () => visibleDebts.filter((d) => d.lender_id === currentUserId && d.status !== 'declined'),
    [visibleDebts, currentUserId]
  );

  const youOweDebts = useMemo(
    () => visibleDebts.filter((d) => d.borrower_id === currentUserId && d.status !== 'declined'),
    [visibleDebts, currentUserId]
  );

  const displayDebts = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return sortDebtsActiveFirst(
      visibleDebts
        .filter((d) => {
          if (filterDirection === 'they_owe') return d.lender_id === currentUserId && d.status !== 'declined';
          if (filterDirection === 'you_owe') return d.borrower_id === currentUserId && d.status !== 'declined';
          return true;
        })
        .filter((d) => {
          if (!q) return true;
          return (
            (d.notes && d.notes.toLowerCase().includes(q)) ||
            (d.counterparty_notes && d.counterparty_notes.toLowerCase().includes(q)) ||
            String(d.principal).includes(q) ||
            (d.interest_type ? d.interest_type.toLowerCase().includes(q) : false) ||
            (d.status ? d.status.toLowerCase().includes(q) : false)
          );
        }),
      paymentsByDebt,
      balanceByDebtId
    );
  }, [visibleDebts, filterDirection, currentUserId, searchQuery, paymentsByDebt, balanceByDebtId]);

  const sortedPayments = useMemo(() => sortPaymentsPendingFirst(payments), [payments]);

  const pendingLenderPayments = useMemo(
    () =>
      sortedPayments.filter((p) => {
        const matchedDebt = debtMap.get(p.debt_id);
        const isLenderOfDebt = matchedDebt?.lender_id === currentUserId;
        return p.is_verified === false && !isDisputedPaymentRecord(p) && isLenderOfDebt;
      }),
    [sortedPayments, debtMap, currentUserId]
  );

  const pendingBorrowerPayments = useMemo(
    () =>
      sortedPayments.filter((p) => {
        const matchedDebt = debtMap.get(p.debt_id);
        const isLenderOfDebt = matchedDebt?.lender_id === currentUserId;
        return p.is_verified === false && !isDisputedPaymentRecord(p) && !isLenderOfDebt;
      }),
    [sortedPayments, debtMap, currentUserId]
  );

  const resolvedPayments = useMemo(
    () =>
      sortedPayments.filter((p) => p.is_verified === true || isDisputedPaymentRecord(p)),
    [sortedPayments]
  );

  // Group resolved bulk payments (fixed: never merge cash payments with null === null transaction_ref!)
  const groupedResolvedPayments = useMemo(() => {
    const groups: {
      id: string;
      isDisputed: boolean;
      isVerified: boolean;
      totalAmount: number;
      currency: string;
      createdAt: string;
      paymentMethod: string | null;
      transactionRef: string | null;
      note: string | null;
      items: Payment[];
    }[] = [];

    for (const p of resolvedPayments) {
      const isDisputed = isDisputedPaymentRecord(p);
      const isVerified = p.is_verified === true;
      const pTime = new Date(p.created_at).getTime();
      const isBulkNote =
        typeof p.note === 'string' &&
        (p.note.includes('Bulk Repayment') || p.note.includes('Smart Bulk'));

      const prevGroup = groups[groups.length - 1];
      const prevTime = prevGroup ? new Date(prevGroup.createdAt).getTime() : 0;
      const prevIsBulkNote =
        prevGroup &&
        typeof prevGroup.note === 'string' &&
        (prevGroup.note.includes('Bulk Repayment') || prevGroup.note.includes('Smart Bulk'));

      const sameNonEmptyRef =
        Boolean(p.transaction_ref) && prevGroup?.items[0]?.transaction_ref === p.transaction_ref;

      if (
        prevGroup &&
        prevGroup.isDisputed === isDisputed &&
        prevGroup.isVerified === isVerified &&
        Math.abs(prevTime - pTime) <= 90_000 &&
        (isBulkNote || prevIsBulkNote || sameNonEmptyRef)
      ) {
        prevGroup.items.push(p);
        prevGroup.totalAmount = round2(prevGroup.totalAmount + (Number(p.amount) || 0));
        if (!prevGroup.paymentMethod && p.payment_method) prevGroup.paymentMethod = p.payment_method;
        if (!prevGroup.transactionRef && p.transaction_ref) prevGroup.transactionRef = p.transaction_ref;
      } else {
        groups.push({
          id: p.id,
          isDisputed,
          isVerified,
          totalAmount: round2(Number(p.amount) || 0),
          currency: p.currency || currency,
          createdAt: p.created_at,
          paymentMethod: p.payment_method || null,
          transactionRef: p.transaction_ref || null,
          note: p.note || null,
          items: [p],
        });
      }
    }
    return groups;
  }, [resolvedPayments, currency]);

  // Consolidate activity logs with nullable user_id and b.allocated ?? b.amount ?? 0
  const consolidatedActivityLogs = useMemo(() => {
    const items: {
      id: string;
      action: string;
      created_at: string;
      user_id: string | null;
      debt_id: string | null;
      totalAmount: number;
      details: ActivityDetailShape;
      breakdown: { label: string; amount: number; debt_id?: string }[];
    }[] = [];

    for (const log of activityLogs) {
      const det = (log.details as ActivityDetailShape | null) || {};
      if (det.suppress_notification === true) continue;

      const isPaymentEvent =
        log.action === 'repayment_reported' ||
        log.action === 'payment_made' ||
        log.action === 'payment_verified' ||
        log.action === 'payment_disputed';

      const logTime = new Date(log.created_at).getTime();
      const prev = items[items.length - 1];
      const prevTime = prev ? new Date(prev.created_at).getTime() : 0;

      if (isPaymentEvent && det.is_bulk && Array.isArray(det.breakdown) && det.breakdown.length > 0) {
        items.push({
          id: log.id,
          action: log.action,
          created_at: log.created_at,
          user_id: log.user_id,
          debt_id: log.debt_id,
          totalAmount: round2(Number(det.total_bulk_amount ?? det.amount ?? 0)),
          details: det,
          breakdown: det.breakdown.map((b) => ({
            label: b.label || getLoanLabel(b.debt_id || ''),
            amount: round2(Number(b.allocated ?? b.amount ?? 0)),
            debt_id: b.debt_id,
          })),
        });
        continue;
      }

      if (
        isPaymentEvent &&
        prev &&
        prev.action === log.action &&
        prev.user_id === log.user_id &&
        !prev.details?.is_bulk &&
        Math.abs(prevTime - logTime) <= 60_000
      ) {
        const amt = round2(Number(det.amount ?? 0));
        prev.totalAmount = round2(prev.totalAmount + amt);
        prev.breakdown.push({
          label: getLoanLabel(log.debt_id || ''),
          amount: amt,
          debt_id: log.debt_id || undefined,
        });
      } else {
        const amt = round2(Number(det.total_bulk_amount ?? det.amount ?? 0));
        items.push({
          id: log.id,
          action: log.action,
          created_at: log.created_at,
          user_id: log.user_id,
          debt_id: log.debt_id,
          totalAmount: amt,
          details: det,
          breakdown: isPaymentEvent
            ? [
                {
                  label: getLoanLabel(log.debt_id || ''),
                  amount: round2(Number(det.amount ?? 0)),
                  debt_id: log.debt_id || undefined,
                },
              ]
            : [],
        });
      }
    }
    return items;
  }, [activityLogs, getLoanLabel]);

  const filteredBalance = useMemo(() => {
    let total = 0;
    for (const d of displayDebts) {
      if (
        d.status === 'settled' ||
        d.status === 'declined' ||
        d.status === 'pending' ||
        d.status === 'purged' ||
        isDebtPurgedByAdmin(d)
      ) {
        continue;
      }
      const calc = balanceByDebtId.get(d.id) ?? calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? []);
      if (filterDirection === 'they_owe' || filterDirection === 'you_owe') {
        total = round2(total + calc.currentBalance);
      } else if (d.lender_id === currentUserId) {
        total = round2(total + calc.currentBalance);
      } else {
        total = round2(total - calc.currentBalance);
      }
    }
    return total;
  }, [displayDebts, balanceByDebtId, paymentsByDebt, filterDirection, currentUserId]);

  if (loading) {
    return (
      <div className="page-enter space-y-6 md:space-y-8">
        <div className="h-4 w-32 rounded-lg bg-[var(--surface-container-high)]/60 animate-pulse" />
        <div className="h-24 rounded-2xl bg-[var(--surface-container-high)]/40 animate-pulse" />
        <SkeletonBalanceCards />
        <SkeletonTableRows rows={6} />
      </div>
    );
  }

  // Friendly unauthorized / unlinked / missing profile empty state
  if (!personId || (!person && debts.length === 0)) {
    return (
      <div className="page-enter py-16 px-4 text-center max-w-md mx-auto space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-[var(--surface-container)] text-[var(--on-surface-variant)] flex items-center justify-center mx-auto">
          <span className="material-symbols-outlined text-3xl">person_off</span>
        </div>
        <h2 className="font-heading text-xl font-bold text-[var(--on-surface)]">
          Contact not found or access restricted
        </h2>
        <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
          {!personId
            ? 'No contact identifier was provided.'
            : 'This contact isn’t linked to your directory or you don’t have permission to view their ledger.'}
        </p>
        <Link
          href="/directory"
          className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 transition-opacity"
        >
          <span className="material-symbols-outlined text-[17px]">arrow_back</span>
          <span>Back to Directory</span>
        </Link>
      </div>
    );
  }

  const isNetPositive = financialSummary.netBalance > 0;
  const isNewScore = contactTrust.score === -1;

  return (
    <div className="page-enter space-y-5 md:space-y-6">
      {/* Back Link */}
      <Link
        href="/directory"
        className="inline-flex items-center gap-1.5 min-h-[36px] text-xs text-[var(--on-surface-variant)] hover:text-[var(--primary)] font-semibold transition-colors"
      >
        <span className="material-symbols-outlined text-[17px]">arrow_back</span>
        <span>Back to Directory</span>
      </Link>

      {/* Contact Header Card (uses h2 since TopBar renders desktop h1) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[var(--surface-container-lowest)] p-4 sm:p-6 rounded-2xl border border-[var(--outline-variant)]/30 shadow-sm overflow-hidden">
        <div className="flex items-center gap-3.5 sm:gap-4 min-w-0 flex-1">
          <Avatar
            src={person?.avatar_url}
            name={person?.full_name || person?.email || 'User'}
            size="lg"
            className="rounded-2xl shadow-inner border border-[var(--outline-variant)]/20 shrink-0"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="font-heading text-lg sm:text-2xl font-bold text-[var(--on-surface)] truncate max-w-[240px] sm:max-w-none">
                {person?.full_name || person?.email || 'Contact Ledger'}
              </h2>
              <Chip
                label={financialSummary.netBalance !== 0 ? 'Active' : 'Settled'}
                variant={financialSummary.netBalance !== 0 ? 'active' : 'settled'}
              />
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 text-xs font-semibold shrink-0 ${
                  isNewScore ? 'text-[var(--on-surface-variant)]' : 'text-[var(--on-surface)]'
                }`}
                title={
                  isNewScore
                    ? 'New contact — trust score builds after confirmed agreements'
                    : `Network Trust Score: ${contactTrust.score} (${contactTrust.rating})`
                }
              >
                <span
                  className={`material-symbols-outlined text-[14px] ${
                    isNewScore ? 'text-[var(--outline)]' : 'text-[var(--primary)]'
                  }`}
                >
                  {isNewScore ? 'auto_awesome' : 'verified_user'}
                </span>
                {isNewScore ? (
                  <span>New</span>
                ) : (
                  <>
                    <span className="font-mono tabular-nums font-bold">{contactTrust.score}</span>
                    <span className={`text-[10px] font-semibold ${contactTrust.ratingColor}`}>
                      • {contactTrust.rating}
                    </span>
                  </>
                )}
              </span>
              {person?.upi_id && (() => {
                const detected = detectUPIApp(person.upi_id);
                return (
                  <div
                    className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--primary)]/10 border border-[var(--primary)]/20 text-xs text-[var(--primary)] shrink-0 max-w-full"
                    title={`UPI ID: ${person.upi_id} (${detected.name})`}
                  >
                    <span className="material-symbols-outlined text-[14px] shrink-0">{detected.icon}</span>
                    <span className="font-mono text-[11px] font-semibold truncate max-w-[140px]">
                      {person.upi_id}
                    </span>
                    {detected.isKnownApp && (
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border shrink-0 ${detected.badgeClass}`}>
                        {detected.shortName}
                      </span>
                    )}
                  </div>
                );
              })()}
            </div>
            <p className="text-xs text-[var(--on-surface-variant)] mt-1 truncate">
              {person?.email} {person?.phone ? `• ${person.phone}` : ''}
            </p>
            {person?.secondary_emails && person.secondary_emails.length > 0 && (
              <p className="text-[11px] text-[var(--outline)] mt-0.5 flex items-center gap-1 truncate">
                <span className="material-symbols-outlined text-[13px] shrink-0">school</span>
                <span className="truncate">Secondary: {person.secondary_emails.join(', ')}</span>
              </p>
            )}
          </div>
        </div>

        <div className="flex gap-2.5 flex-wrap items-center shrink-0">
          {financialSummary.totalOutstandingBorrowed > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedDebtIdForPay(null);
                setIsPayModalOpen(true);
              }}
              className="min-h-[44px] sm:min-h-[40px] py-2 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm active:scale-[0.98] transition-all flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">payments</span>
              <span>Pay</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsRecordDebtOpen(true)}
            className="min-h-[44px] sm:min-h-[40px] py-2 px-4 rounded-xl border border-[var(--outline-variant)]/35 bg-[var(--surface-container-low)] text-[var(--on-surface)] text-xs font-bold hover:bg-[var(--surface-container)] shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
            <span>Record Debt</span>
          </button>
        </div>
      </div>

      {/* Purged Account Alert Banner */}
      {(person?.is_purged ||
        person?.email?.includes('@purged.debtsync') ||
        person?.id === '00000000-0000-0000-0000-000000000001') && (
        <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <span className="material-symbols-outlined text-red-500 text-[24px] mt-0.5 shrink-0">
              admin_panel_settings
            </span>
            <div>
              <div className="font-heading font-bold text-sm text-red-700 dark:text-red-400">
                Account Purged by Administrator
              </div>
              <p className="text-xs text-red-700/90 dark:text-red-300/90 mt-1 leading-relaxed">
                This account was purged by an administrator. Live transactions have been halted for audit integrity. Contact{' '}
                <a
                  href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Account%20${person?.id}`}
                  className="font-bold underline"
                >
                  support@satya-nayak.dev
                </a>{' '}
                for assistance.
              </p>
            </div>
          </div>
          <a
            href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Account%20${person?.id}`}
            className="min-h-[40px] py-2 px-3.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-xs transition-colors shrink-0 self-end sm:self-center"
          >
            <span className="material-symbols-outlined text-[15px]">mail</span>
            <span>Contact Support</span>
          </a>
        </div>
      )}

      {/* Main Details Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm flex flex-col justify-between">
          <div>
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-3">
              <div>
                <span className="text-xs text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
                  Net Outstanding Balance
                </span>
                <div className="flex items-baseline gap-2 flex-wrap mt-1.5">
                  <div
                    className={`font-mono tabular-nums text-3xl md:text-4xl font-bold ${
                      isNetPositive
                        ? 'text-[var(--secondary)]'
                        : financialSummary.netBalance < 0
                        ? 'text-[var(--error)]'
                        : 'text-[var(--on-surface)]'
                    }`}
                  >
                    {isNetPositive ? '+' : ''}
                    {financialSummary.netSummary.primary}
                  </div>
                  {financialSummary.netSummary.secondary.map((sec, idx) => (
                    <span
                      key={idx}
                      className="font-mono tabular-nums text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[var(--surface-container)] text-[var(--on-surface)]"
                    >
                      {sec}
                    </span>
                  ))}
                </div>
              </div>

              <div className="sm:text-right text-xs space-y-1">
                <span className="text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold block">
                  Direction Breakdown
                </span>
                <div className="text-[var(--on-surface)]">
                  They owe you:{' '}
                  <span className="font-mono tabular-nums font-bold text-[var(--secondary)]">
                    {financialSummary.lentSummary.primary}
                  </span>
                  {financialSummary.lentSummary.secondary.length > 0 && (
                    <span className="font-mono tabular-nums text-[var(--on-surface-variant)] ml-1">
                      (+{financialSummary.lentSummary.secondary.join(', ')})
                    </span>
                  )}
                </div>
                <div className="text-[var(--on-surface)]">
                  You owe them:{' '}
                  <span className="font-mono tabular-nums font-bold text-[var(--error)]">
                    {financialSummary.borrowedSummary.primary}
                  </span>
                  {financialSummary.borrowedSummary.secondary.length > 0 && (
                    <span className="font-mono tabular-nums text-[var(--on-surface-variant)] ml-1">
                      (+{financialSummary.borrowedSummary.secondary.join(', ')})
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* 3-Way Financial Breakdown */}
            <div className="mt-7">
              {financialSummary.hasBilateral && (
                <p className="text-[11px] text-[var(--on-surface-variant)] mb-2">
                  Showing dominant side ({financialSummary.isLentDominant ? 'They owe you' : 'You owe them'})
                </p>
              )}
              <div className="flex flex-wrap justify-between gap-2 text-xs text-[var(--on-surface-variant)] mb-2">
                <span>
                  Principal:{' '}
                  <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                    {formatCurrency(financialSummary.displayPrincipal, currency)}
                  </strong>
                </span>
                <span>
                  Interest:{' '}
                  <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                    +{formatCurrency(financialSummary.displayInterest, currency, { showDecimals: true })}
                  </strong>
                </span>
                <span>
                  Repaid:{' '}
                  <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                    {formatCurrency(financialSummary.displayPaid, currency)}
                  </strong>
                </span>
              </div>
              <div className="w-full h-3 bg-[var(--surface-container)] rounded-full overflow-hidden flex">
                <div
                  className="bg-[var(--primary)] h-full transition-all"
                  style={{ width: `${financialSummary.principalPct}%` }}
                />
                <div
                  className="bg-[var(--secondary)] h-full transition-all"
                  style={{ width: `${financialSummary.interestPct}%` }}
                />
                <div
                  className="bg-emerald-400 h-full transition-all"
                  style={{ width: `${financialSummary.paidPct}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--on-surface-variant)] mt-2">
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[var(--primary)]" />
                  Principal (<span className="font-mono tabular-nums">{financialSummary.principalPct}%</span>)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[var(--secondary)]" />
                  Interest (<span className="font-mono tabular-nums">{financialSummary.interestPct}%</span>)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  Repaid (<span className="font-mono tabular-nums">{financialSummary.paidPct}%</span>)
                </span>
              </div>
            </div>
          </div>

          <div className="mt-7 pt-4 border-t border-[var(--outline-variant)]/20 flex items-center justify-between text-xs text-[var(--on-surface-variant)]">
            <span>
              <strong className="font-mono tabular-nums text-[var(--on-surface)]">{debts.length}</strong> agreements recorded
            </span>
            <span>
              <strong className="font-mono tabular-nums text-[var(--on-surface)]">{payments.length}</strong> repayments logged
            </span>
          </div>
        </div>

        {/* Agreement Terms Summary */}
        <div className="lg:col-span-4 bg-[var(--surface-container-low)] rounded-2xl p-5 sm:p-6 border border-[var(--outline-variant)]/20 shadow-sm flex flex-col justify-between">
          <div>
            <h3 className="text-xs uppercase tracking-wider font-semibold text-[var(--on-surface-variant)] mb-4">
              Latest Agreement Terms
            </h3>

            {debts.length > 0 ? (() => {
              const primaryAgreement = debts.find((d) => d.status !== 'declined') || debts[0];
              const primaryPayments = paymentsByDebt.get(primaryAgreement.id) ?? [];
              const primaryEffectiveStatus = getEffectiveDebtStatus(
                primaryAgreement,
                primaryPayments,
                balanceByDebtId.get(primaryAgreement.id)
              );
              return (
                <div className="space-y-3 text-xs">
                  <div className="flex justify-between pb-2 border-b border-[var(--outline-variant)]/15">
                    <span className="text-[var(--on-surface-variant)]">Interest Type</span>
                    <span className="font-bold uppercase text-[var(--on-surface)]">
                      {primaryAgreement.interest_type}
                    </span>
                  </div>
                  {primaryAgreement.interest_type !== 'none' && (
                    <>
                      <div className="flex justify-between pb-2 border-b border-[var(--outline-variant)]/15">
                        <span className="text-[var(--on-surface-variant)]">Rate (APR)</span>
                        <span className="font-mono tabular-nums font-bold text-[var(--primary)]">
                          {primaryAgreement.interest_rate}%
                        </span>
                      </div>
                      <div className="flex justify-between pb-2 border-b border-[var(--outline-variant)]/15">
                        <span className="text-[var(--on-surface-variant)]">Compounding</span>
                        <span className="font-bold uppercase text-[var(--on-surface)]">
                          {primaryAgreement.compound_freq || 'Monthly'}
                        </span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between pb-2 border-b border-[var(--outline-variant)]/15">
                    <span className="text-[var(--on-surface-variant)]">Origination</span>
                    <span className="font-mono tabular-nums font-semibold text-[var(--on-surface)]">
                      {new Date(primaryAgreement.created_at).toLocaleDateString()}
                    </span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-[var(--on-surface-variant)]">Status</span>
                    <Chip
                      label={primaryEffectiveStatus}
                      variant={
                        primaryEffectiveStatus === 'active'
                          ? 'active'
                          : primaryEffectiveStatus === 'settled'
                          ? 'settled'
                          : primaryEffectiveStatus === 'pending'
                          ? 'pending'
                          : primaryEffectiveStatus === 'declined'
                          ? 'declined'
                          : 'default'
                      }
                    />
                  </div>
                </div>
              );
            })() : (
              <p className="text-xs text-[var(--on-surface-variant)]">No agreements recorded yet.</p>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-[var(--outline-variant)]/20">
            <button
              type="button"
              onClick={() => setIsRecordDebtOpen(true)}
              className="w-full min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/35 bg-[var(--surface-container-lowest)] text-xs font-bold text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[17px]">add</span>
              <span>Record New Loan</span>
            </button>
          </div>
        </div>
      </section>

      {/* Ledger Growth & Interest Trajectory Chart */}
      <PersonAnalyticsChart
        debts={debts}
        payments={payments}
        currentUserId={currentUserId || ''}
        currency={currency}
        personName={person?.full_name || person?.email || 'Counterparty'}
      />

      {/* Individual Debts Listing */}
      <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
          <div>
            <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
              Individual Agreements
            </h3>
            <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
              Filter by direction or open any row to view receipts and audit trail
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="relative flex-1 sm:flex-none">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)] pointer-events-none">
                search
              </span>
              <input
                type="text"
                placeholder="Search notes, terms, amounts..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Search agreements"
                className="pl-9 pr-9 py-2 rounded-xl border border-[var(--outline-variant)]/35 bg-[var(--surface-container-low)] text-base md:text-sm text-[var(--on-surface)] outline-none focus:border-[var(--primary)] w-full sm:w-64 min-h-[44px] md:min-h-[38px]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[16px]">close</span>
                </button>
              )}
            </div>
            {financialSummary.totalOutstandingBorrowed > 0 && (
              <button
                type="button"
                onClick={() => {
                  setSelectedDebtIdForPay(null);
                  setIsPayModalOpen(true);
                }}
                className="min-h-[44px] md:min-h-[38px] py-2 px-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[17px]">payments</span>
                <span>Pay</span>
              </button>
            )}
          </div>
        </div>

        {/* Directional Tabs and Dynamic Sum Pill */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-[var(--outline-variant)]/20">
          <div className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/20 self-start overflow-x-auto max-w-full">
            <button
              type="button"
              onClick={() => setFilterDirection('all')}
              className={`min-h-[38px] sm:min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer whitespace-nowrap ${
                filterDirection === 'all'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              All (<span className="font-mono tabular-nums">{visibleDebts.length}</span>)
            </button>
            <button
              type="button"
              onClick={() => setFilterDirection('they_owe')}
              className={`min-h-[38px] sm:min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer whitespace-nowrap ${
                filterDirection === 'they_owe'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--secondary)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              They Owe (<span className="font-mono tabular-nums">{theyOweDebts.length}</span>)
            </button>
            <button
              type="button"
              onClick={() => setFilterDirection('you_owe')}
              className={`min-h-[38px] sm:min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer whitespace-nowrap ${
                filterDirection === 'you_owe'
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--error)] shadow-xs'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              You Owe (<span className="font-mono tabular-nums">{youOweDebts.length}</span>)
            </button>
          </div>

          <div className="flex items-center gap-2 text-xs px-3 py-2 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 self-start sm:self-auto">
            <span className="text-[var(--on-surface-variant)]">Filtered Balance:</span>
            <span
              className={`font-mono tabular-nums font-bold ${
                filterDirection === 'they_owe'
                  ? 'text-[var(--secondary)]'
                  : filterDirection === 'you_owe'
                  ? 'text-[var(--error)]'
                  : filteredBalance > 0
                  ? 'text-[var(--secondary)]'
                  : filteredBalance < 0
                  ? 'text-[var(--error)]'
                  : 'text-[var(--on-surface)]'
              }`}
            >
              {filterDirection === 'all' && filteredBalance > 0 ? '+' : ''}
              {formatCurrency(filteredBalance, currency, { showDecimals: true })}
            </span>
          </div>
        </div>

        {displayDebts.length === 0 ? (
          <p className="text-xs text-[var(--on-surface-variant)] py-6 text-center">
            No agreements found for this filter.
          </p>
        ) : (
          <div className="space-y-3 sm:space-y-4">
            {displayDebts.map((d) => {
              const isLender = d.lender_id === currentUserId;
              const debtPayments = paymentsByDebt.get(d.id) ?? [];
              const calc = balanceByDebtId.get(d.id) ?? calculateDebtBalance(d, debtPayments);
              const effectiveStatus = getEffectiveDebtStatus(d, debtPayments, calc);
              const isIncomingPending =
                effectiveStatus === 'pending' && Boolean(d.created_by) && d.created_by !== currentUserId;
              const isOutgoingPending = effectiveStatus === 'pending' && d.created_by === currentUserId;
              const dueDateInfo = getDueDateInfo(d.due_date, effectiveStatus, calc.currentBalance);
              const split = parseSplitDetails(d);
              const shareMeta = parseShareMetadata(d.notes);
              const cleanNotes = getCleanDebtNotes(d.notes);
              const isPurged =
                d.status === 'purged' ||
                effectiveStatus === 'purged' ||
                isDebtPurgedByAdmin(d) ||
                Boolean(person?.is_purged);

              return (
                <div
                  key={d.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedDebtForDetail(d)}
                  onKeyDown={(e) => handleCardKeyDown(e, () => setSelectedDebtForDetail(d))}
                  className={`p-4 rounded-xl border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--primary)] ${
                    isPurged
                      ? 'border-red-500/30 bg-red-500/5 hover:bg-red-500/10'
                      : isIncomingPending
                      ? 'border-amber-500/40 bg-amber-500/5 hover:bg-amber-500/10'
                      : effectiveStatus === 'declined'
                      ? 'border-red-500/20 bg-[var(--surface-container-low)]/40 opacity-85'
                      : 'border-[var(--outline-variant)]/20 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)]/60'
                  } flex flex-col sm:flex-row sm:items-center justify-between gap-4`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {isPurged ? (
                        <span className="text-xs font-bold inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                          <span className="material-symbols-outlined text-[14px]">admin_panel_settings</span>
                          Purged by admin
                        </span>
                      ) : effectiveStatus === 'declined' ? (
                        <span className="text-xs font-bold inline-flex items-center gap-1 text-[var(--error)]">
                          <span className="material-symbols-outlined text-[14px]">block</span>
                          Declined
                        </span>
                      ) : (
                        <span className={`text-xs font-bold ${isLender ? 'text-[var(--secondary)]' : 'text-[var(--error)]'}`}>
                          {isLender ? 'You Lent' : 'You Borrowed'}
                        </span>
                      )}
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
                      {split && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25 flex items-center gap-1">
                          <span className="material-symbols-outlined text-[12px]">call_split</span>
                          <span>Split: {split.title}</span>
                        </span>
                      )}
                      {shareMeta?.globalEnabled && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] text-[var(--on-surface-variant)] bg-[var(--surface-container-high)]/70 border border-[var(--outline-variant)]/25 flex items-center gap-0.5"
                          title="Global public link enabled"
                        >
                          <span className="material-symbols-outlined text-[11px]">public</span>
                          <span>Public</span>
                        </span>
                      )}
                      {dueDateInfo && d.status !== 'declined' && !isPurged && (
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${dueDateInfo.className} flex items-center gap-1`}>
                          <span className="material-symbols-outlined text-[12px]">
                            {dueDateInfo.isOverdue ? 'warning' : 'event'}
                          </span>
                          {dueDateInfo.text}
                        </span>
                      )}
                      {isIncomingPending && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 font-bold uppercase">
                          Action Required
                        </span>
                      )}
                    </div>

                    <div className="mt-1.5 flex items-baseline gap-2 flex-wrap">
                      <span className="font-mono tabular-nums text-base font-bold text-[var(--on-surface)]">
                        {isPurged ? (
                          <span className="text-red-500/80 dark:text-red-400/80 line-through text-xs">
                            Purged
                          </span>
                        ) : d.status === 'declined' ? (
                          <span className="text-red-500/80 dark:text-red-400/80 line-through text-xs">
                            Void
                          </span>
                        ) : (
                          formatCurrency(calc.currentBalance, d.currency || currency, { showDecimals: true })
                        )}
                      </span>
                      <span className="text-xs text-[var(--on-surface-variant)]">
                        (Original:{' '}
                        <span className={`font-mono tabular-nums ${d.status === 'declined' || isPurged ? 'line-through' : ''}`}>
                          {formatCurrency(d.principal, d.currency || currency)}
                        </span>
                        )
                      </span>
                    </div>

                    {(cleanNotes.trim() || d.counterparty_notes) && (
                      <div className="space-y-1 mt-2 pt-2 border-t border-[var(--outline-variant)]/15 text-xs">
                        {cleanNotes.trim() && (
                          <div className="flex items-start gap-1.5 text-[var(--on-surface-variant)]">
                            <span className="material-symbols-outlined text-[15px] text-[var(--primary)] shrink-0 mt-0.5">
                              edit_note
                            </span>
                            <span>
                              <strong className="text-[var(--on-surface)]">Creator:</strong> {cleanNotes.trim()}
                            </span>
                          </div>
                        )}
                        {d.counterparty_notes && (
                          <div className="flex items-start gap-1.5 text-[var(--on-surface-variant)]">
                            <span className="material-symbols-outlined text-[15px] text-[var(--secondary)] shrink-0 mt-0.5">
                              quick_reference_all
                            </span>
                            <span>
                              <strong className="text-[var(--on-surface)]">Counterparty:</strong> {d.counterparty_notes}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {isOutgoingPending && (
                      <p className="text-[11px] text-[var(--on-surface-variant)] mt-2 flex items-center gap-1.5">
                        <span className="material-symbols-outlined text-[14px] text-amber-500">schedule</span>
                        Waiting for {person?.full_name || 'counterparty'} to review &amp; accept
                      </p>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-2 self-end sm:self-auto flex-wrap shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {isPurged && (
                      <a
                        href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${d.id}`}
                        className="min-h-[40px] sm:min-h-[34px] py-1.5 px-2.5 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-500/20 text-xs font-bold transition-colors flex items-center gap-1 whitespace-nowrap"
                      >
                        <span className="material-symbols-outlined text-[14px]">mail</span>
                        <span>Support</span>
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={() => setSelectedDebtForDetail(d)}
                      className="min-h-[40px] sm:min-h-[34px] py-1.5 px-3 rounded-xl bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-[var(--primary)] text-xs font-bold flex items-center gap-1 whitespace-nowrap transition-colors cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">receipt_long</span>
                      <span>Details</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedDebtForNote(d)}
                      className="min-h-[40px] sm:min-h-[34px] py-1.5 px-3 rounded-xl border border-[var(--outline-variant)]/35 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] text-xs font-semibold flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[15px]">
                        {cleanNotes || d.counterparty_notes ? 'note' : 'add_comment'}
                      </span>
                      <span>{cleanNotes || d.counterparty_notes ? 'Notes' : 'Note'}</span>
                    </button>

                    {d.status === 'declined' && (
                      <button
                        type="button"
                        onClick={() => void handleDismissDeclinedDebt(d.id, d.hidden_by || [])}
                        className="min-h-[40px] sm:min-h-[34px] py-1.5 px-2.5 rounded-xl border border-[var(--outline-variant)]/35 text-[var(--on-surface-variant)] hover:text-[var(--error)] hover:border-[var(--error)]/30 text-xs font-semibold transition-colors flex items-center gap-1 cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[15px]">visibility_off</span>
                        <span>Hide</span>
                      </button>
                    )}

                    {isOutgoingPending && (
                      <>
                        <button
                          type="button"
                          onClick={() => setSelectedDebtForEdit(d)}
                          className="min-h-[40px] sm:min-h-[34px] py-1.5 px-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[14px]">edit</span>
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTakeBackPendingDebt(d.id)}
                          className="min-h-[40px] sm:min-h-[34px] py-1.5 px-2.5 rounded-xl border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-400 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[14px]">undo</span>
                          <span>Take Back</span>
                        </button>
                      </>
                    )}

                    {isIncomingPending && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleAcceptDebt(d.id, 'active')}
                          className="min-h-[40px] sm:min-h-[34px] py-1.5 px-3 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer shadow-sm flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[15px]">check_circle</span>
                          Accept
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleAcceptDebt(d.id, 'declined')}
                          className="min-h-[40px] sm:min-h-[34px] py-1.5 px-3 rounded-xl border border-[var(--error)]/30 text-[var(--error)] text-xs font-bold hover:bg-[var(--error)]/10 transition-colors cursor-pointer"
                        >
                          Decline
                        </button>
                      </>
                    )}

                    {effectiveStatus === 'active' && !isPurged && calc.currentBalance > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          if (d.borrower_id === currentUserId && person) {
                            setSelectedDebtIdForPay(d.id);
                            setIsPayModalOpen(true);
                          } else {
                            setActiveDebtForPayment({ debt: d, balance: calc.currentBalance });
                          }
                        }}
                        className={`min-h-[40px] sm:min-h-[34px] py-1.5 px-3.5 rounded-xl text-xs font-bold hover:opacity-90 transition-opacity cursor-pointer shadow-sm ${
                          d.borrower_id === currentUserId
                            ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                            : 'bg-[var(--secondary)] text-[var(--on-secondary)]'
                        }`}
                      >
                        {d.borrower_id === currentUserId ? 'Pay' : 'Record Pay'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Repayments & Verification Section (natural page scroll, no nested scroll trap) */}
      {payments.length > 0 && (
        <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <div>
              <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
                Repayment Receipts &amp; Verifications
              </h3>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                Two-way receipt verification log for all payments on these agreements
              </p>
            </div>
            <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--surface-container)] text-[var(--on-surface-variant)] font-semibold">
              <span className="font-mono tabular-nums">{payments.length}</span>{' '}
              {payments.length === 1 ? 'payment' : 'payments'}
            </span>
          </div>

          <div className="space-y-3.5">
            {/* 1. Consolidated Pending Lender Verification */}
            {pendingLenderPayments.length > 0 && (() => {
              const totalPendingAmount = round2(
                pendingLenderPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
              );
              const firstPayment = pendingLenderPayments[0];
              const commonMethod = pendingLenderPayments.find((p) => p.payment_method)?.payment_method || null;
              const commonRef = pendingLenderPayments.find((p) => p.transaction_ref)?.transaction_ref || null;
              const commonNote = pendingLenderPayments.find((p) => p.note)?.note || null;

              return (
                <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/5 space-y-3.5 shadow-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono tabular-nums text-base sm:text-lg font-bold text-[var(--on-surface)]">
                          {formatCurrency(totalPendingAmount, firstPayment.currency || currency, { showDecimals: true })}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30 flex items-center gap-1">
                          <span className="material-symbols-outlined text-[13px]">schedule</span>
                          Pending Verification
                        </span>
                        {pendingLenderPayments.length > 1 && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)]/15 text-[var(--primary)] border border-[var(--primary)]/25">
                            <span className="font-mono tabular-nums">{pendingLenderPayments.length}</span> Loans
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-[var(--on-surface-variant)] mt-1 flex items-center gap-3 flex-wrap">
                        <span className="font-mono tabular-nums">{new Date(firstPayment.created_at).toLocaleString()}</span>
                        {commonMethod && (() => {
                          const disp = formatPaymentMethodDisplay(commonMethod, commonRef);
                          return (
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${disp.badgeClass} flex items-center gap-1`}>
                              <span className="material-symbols-outlined text-[12px]">{disp.icon}</span>
                              <span>{disp.fullLabel}</span>
                            </span>
                          );
                        })()}
                        {commonRef && (
                          <span className="font-mono tabular-nums text-[11px] text-[var(--primary)]">
                            UTR: {commonRef}
                          </span>
                        )}
                        {commonNote && <span className="text-[11px] italic">&quot;{commonNote}&quot;</span>}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleVerifyAllRepayments(pendingLenderPayments, 'verified')}
                        disabled={verifyingAll}
                        className="min-h-[44px] sm:min-h-[38px] py-2 px-3.5 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-sm"
                      >
                        <span className="material-symbols-outlined text-[16px]">
                          {verifyingAll ? 'hourglass_top' : 'done_all'}
                        </span>
                        <span>
                          {verifyingAll
                            ? 'Verifying...'
                            : pendingLenderPayments.length > 1
                            ? `Verify (${pendingLenderPayments.length})`
                            : 'Verify Receipt'}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleVerifyAllRepayments(pendingLenderPayments, 'disputed')}
                        disabled={verifyingAll}
                        className="min-h-[44px] sm:min-h-[38px] py-2 px-3 rounded-xl border border-red-500/35 text-red-700 dark:text-red-400 text-xs font-semibold hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        Dispute
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/25 divide-y divide-[var(--outline-variant)]/15 overflow-hidden">
                    <div className="px-3 py-1.5 bg-[var(--surface-container-low)] flex items-center justify-between text-[11px] font-bold text-[var(--on-surface-variant)]">
                      <span>Payment Breakdown ({pendingLenderPayments.length})</span>
                      <span>Allocated</span>
                    </div>
                    {pendingLenderPayments.map((p) => {
                      const d = debtMap.get(p.debt_id);
                      const loanLabel = getLoanLabel(p.debt_id);
                      return (
                        <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-[var(--on-surface)] truncate">{loanLabel}</span>
                              {d && d.interest_type !== 'none' && d.interest_rate ? (
                                <span className="font-mono tabular-nums text-[10px] px-1.5 py-0.5 rounded bg-[var(--primary)]/10 text-[var(--primary)] font-semibold">
                                  {d.interest_rate}% APR
                                </span>
                              ) : null}
                            </div>
                            <div className="text-[11px] text-[var(--on-surface-variant)] flex items-center gap-2 flex-wrap mt-0.5">
                              <span className="font-mono tabular-nums">{new Date(p.created_at).toLocaleTimeString()}</span>
                              {p.note && pendingLenderPayments.length > 1 && (
                                <span className="italic truncate max-w-[240px]">&quot;{p.note}&quot;</span>
                              )}
                            </div>
                          </div>
                          <span className="font-mono tabular-nums font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                            {formatCurrency(Number(p.amount), p.currency || currency, { showDecimals: true })}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* 2. Consolidated Pending Borrower Repayments */}
            {pendingBorrowerPayments.length > 0 && (() => {
              const totalBorrowerPending = round2(
                pendingBorrowerPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
              );
              const firstPayment = pendingBorrowerPayments[0];
              const commonMethod = pendingBorrowerPayments.find((p) => p.payment_method)?.payment_method || null;
              const commonRef = pendingBorrowerPayments.find((p) => p.transaction_ref)?.transaction_ref || null;
              const commonNote = pendingBorrowerPayments.find((p) => p.note)?.note || null;

              return (
                <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono tabular-nums text-base font-bold text-[var(--on-surface)]">
                        {formatCurrency(totalBorrowerPending, firstPayment.currency || currency, { showDecimals: true })}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30 flex items-center gap-1">
                        <span className="material-symbols-outlined text-[13px]">schedule</span>
                        Awaiting Lender Verification
                      </span>
                    </div>
                    <div className="text-xs text-[var(--on-surface-variant)] mt-1 flex items-center gap-3 flex-wrap">
                      <span className="font-mono tabular-nums">{new Date(firstPayment.created_at).toLocaleString()}</span>
                      {commonMethod && (() => {
                        const disp = formatPaymentMethodDisplay(commonMethod, commonRef);
                        return (
                          <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${disp.badgeClass} flex items-center gap-1`}>
                            <span className="material-symbols-outlined text-[12px]">{disp.icon}</span>
                            <span>{disp.fullLabel}</span>
                          </span>
                        );
                      })()}
                      {commonRef && (
                        <span className="font-mono tabular-nums text-[11px] text-[var(--primary)]">
                          UTR: {commonRef}
                        </span>
                      )}
                      {commonNote && <span className="text-[11px] italic">&quot;{commonNote}&quot;</span>}
                    </div>
                  </div>

                  {pendingBorrowerPayments.length > 1 && (
                    <div className="rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/25 divide-y divide-[var(--outline-variant)]/15 overflow-hidden">
                      {pendingBorrowerPayments.map((p) => (
                        <div key={p.id} className="px-3 py-1.5 flex items-center justify-between gap-3 text-xs">
                          <span className="text-[var(--on-surface)] font-medium truncate">
                            {getLoanLabel(p.debt_id)}
                          </span>
                          <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] shrink-0">
                            {formatCurrency(Number(p.amount), p.currency || currency, { showDecimals: true })}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 3. Resolved Receipts */}
            {groupedResolvedPayments.map((grp) => (
              <div
                key={grp.id}
                className={`p-3.5 rounded-xl border ${
                  grp.isDisputed
                    ? 'border-red-500/25 bg-red-500/5'
                    : 'border-[var(--outline-variant)]/20 bg-[var(--surface-container-low)]'
                } space-y-2.5`}
              >
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono tabular-nums text-sm font-bold text-[var(--on-surface)]">
                      {formatCurrency(grp.totalAmount, grp.currency, { showDecimals: true })}
                    </span>
                    {grp.isDisputed && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30 flex items-center gap-1">
                        <span className="material-symbols-outlined text-[13px]">error</span>
                        {grp.items.length > 1 ? 'Bulk Receipt Disputed' : 'Disputed by Lender'}
                      </span>
                    )}
                    {grp.isVerified && (
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 flex items-center gap-1">
                        <span className="material-symbols-outlined text-[13px]">verified</span>
                        {grp.items.length > 1
                          ? `Verified Bulk (${grp.items.length} Loans)`
                          : 'Verified Receipt'}
                      </span>
                    )}
                    {grp.items.length === 1 && (
                      <span className="text-xs text-[var(--on-surface-variant)]">
                        • {getLoanLabel(grp.items[0].debt_id)}
                      </span>
                    )}
                  </div>

                  <div className="text-xs text-[var(--on-surface-variant)] mt-1 flex items-center gap-3 flex-wrap">
                    <span className="font-mono tabular-nums">{new Date(grp.createdAt).toLocaleString()}</span>
                    {grp.paymentMethod && (() => {
                      const disp = formatPaymentMethodDisplay(grp.paymentMethod, grp.transactionRef);
                      return (
                        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${disp.badgeClass} flex items-center gap-1`}>
                          <span className="material-symbols-outlined text-[12px]">{disp.icon}</span>
                          <span>{disp.fullLabel}</span>
                        </span>
                      );
                    })()}
                    {grp.transactionRef && (
                      <span className="font-mono tabular-nums text-[11px] text-[var(--primary)]">
                        UTR: {grp.transactionRef}
                      </span>
                    )}
                    {grp.note && <span className="text-[11px] italic">&quot;{grp.note}&quot;</span>}
                  </div>
                </div>

                {grp.items.length > 1 && (
                  <div className="rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 divide-y divide-[var(--outline-variant)]/10 overflow-hidden">
                    {grp.items.map((item) => (
                      <div key={item.id} className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs">
                        <span className="text-[var(--on-surface-variant)] truncate">
                          {getLoanLabel(item.debt_id)}
                        </span>
                        <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] shrink-0">
                          {formatCurrency(Number(item.amount), item.currency || currency, { showDecimals: true })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Activity Log Stepper (natural page scroll, no nested scroll trap) */}
      <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-6 md:p-7 border border-[var(--outline-variant)]/30 shadow-sm">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-heading text-lg font-bold text-[var(--on-surface)]">
            Activity Log &amp; Audit Trail
          </h3>
          {consolidatedActivityLogs.length > 0 && (
            <span className="text-xs text-[var(--on-surface-variant)] bg-[var(--surface-container)] px-2.5 py-0.5 rounded-full font-semibold">
              <span className="font-mono tabular-nums">{consolidatedActivityLogs.length}</span> events
            </span>
          )}
        </div>

        {consolidatedActivityLogs.length === 0 ? (
          <p className="text-xs text-[var(--on-surface-variant)] py-4">No activity logged yet.</p>
        ) : (
          <div className="relative pl-6 space-y-5 before:content-[''] before:absolute before:left-2 before:top-2 before:bottom-2 before:w-0.5 before:bg-[var(--outline-variant)]/30">
            {consolidatedActivityLogs.map((log) => {
              let dotColor = 'bg-[var(--outline)]';
              let title = log.action;
              const isMultiLoan = log.breakdown.length > 1;
              const fmtAmt = formatCurrency(log.totalAmount, currency, { showDecimals: true });

              if (log.action === 'payment_made') {
                dotColor = 'bg-[var(--secondary)]';
                title = isMultiLoan
                  ? `Bulk Payment Received (${fmtAmt} across ${log.breakdown.length} loans)`
                  : `Payment Received (${fmtAmt})`;
              } else if (log.action === 'repayment_reported') {
                dotColor = 'bg-amber-500';
                title = isMultiLoan
                  ? `Bulk Repayment Reported (${fmtAmt} across ${log.breakdown.length} loans)`
                  : `Repayment Reported (${fmtAmt})`;
              } else if (log.action === 'payment_verified') {
                dotColor = 'bg-emerald-500';
                title = isMultiLoan
                  ? `Bulk Repayment Verified (${fmtAmt} across ${log.breakdown.length} loans)`
                  : `Repayment Verified${log.totalAmount > 0 ? ` (${fmtAmt})` : ''}`;
              } else if (log.action === 'creator_note_updated') {
                dotColor = 'bg-[var(--primary)]';
                title = 'Creator Note Updated';
              } else if (log.action === 'counterparty_note_updated') {
                dotColor = 'bg-[var(--secondary)]';
                title = 'Counterparty Note Updated';
              } else if (log.action === 'debt_created') {
                dotColor = 'bg-[var(--primary)]';
                title = `Agreement Created (${formatCurrency(Number(log.details?.principal || 0), currency)})`;
              } else if (log.action === 'debt_accepted') {
                dotColor = 'bg-[var(--success)]';
                title = 'Agreement Accepted';
              } else if (log.action === 'payment_disputed') {
                dotColor = 'bg-red-500';
                title = isMultiLoan
                  ? `Bulk Repayment Disputed (${fmtAmt} across ${log.breakdown.length} loans)`
                  : `Repayment Disputed (${fmtAmt})`;
              } else if (log.action === 'debt_settled') {
                dotColor = 'bg-emerald-500';
                title = 'Agreement Fully Settled';
              } else if (log.action === 'global_share_enabled') {
                dotColor = 'bg-amber-500';
                title = `Public Link Enabled by ${log.details?.actorName || 'Participant'}`;
              } else if (log.action === 'global_share_disabled') {
                dotColor = 'bg-[var(--outline)]';
                title = `Public Link Disabled by ${log.details?.actorName || 'Participant'}`;
              } else if (log.action === 'global_share_regenerated') {
                dotColor = 'bg-amber-500';
                title = `Public Link Rotated by ${log.details?.actorName || 'Participant'}`;
              }

              return (
                <div key={log.id} className="relative">
                  <div
                    className={`absolute -left-[23px] top-1 w-3 h-3 rounded-full ${dotColor} ring-4 ring-[var(--surface-container-lowest)]`}
                  />
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <div className="font-heading font-semibold text-sm text-[var(--on-surface)]">
                      {title}
                    </div>
                    <div className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)] shrink-0">
                      {new Date(log.created_at).toLocaleString()}
                    </div>
                  </div>
                  {isMultiLoan && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {log.breakdown.map((b, idx) => (
                        <span
                          key={`${log.id}-b-${idx}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--surface-container)] text-[11px] text-[var(--on-surface-variant)] border border-[var(--outline-variant)]/20"
                        >
                          <span className="truncate max-w-[140px]">{b.label}:</span>
                          <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                            {formatCurrency(b.amount, currency, { showDecimals: true })}
                          </strong>
                        </span>
                      ))}
                    </div>
                  )}
                  {log.details?.note && (
                    <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                      {log.details.note}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Modals */}
      {activeDebtForPayment && (
        <PaymentModal
          isOpen={Boolean(activeDebtForPayment)}
          debt={activeDebtForPayment.debt}
          currentBalance={activeDebtForPayment.balance}
          onClose={() => setActiveDebtForPayment(null)}
          onPaymentRecorded={() => void fetchDetails({ maxAgeMs: 0 })}
        />
      )}

      {selectedDebtForNote && (
        <CounterpartyNoteModal
          isOpen={Boolean(selectedDebtForNote)}
          debt={selectedDebtForNote}
          currentUserId={currentUserId || ''}
          onClose={() => setSelectedDebtForNote(null)}
          onNoteUpdated={() => void fetchDetails({ maxAgeMs: 0 })}
        />
      )}

      {selectedDebtForDetail && (
        <DebtDetailModal
          isOpen={Boolean(selectedDebtForDetail)}
          debt={selectedDebtForDetail}
          currentUserId={currentUserId || ''}
          currency={currency}
          onClose={() => setSelectedDebtForDetail(null)}
          onDebtUpdated={() => void fetchDetails({ maxAgeMs: 0 })}
        />
      )}

      {isRecordDebtOpen && (
        <RecordDebtModal
          isOpen={isRecordDebtOpen}
          preselectedContactId={personId}
          preselectedPerson={
            person
              ? {
                  id: person.id,
                  name: person.full_name || person.email || 'Contact',
                  email: person.email || '',
                  phone: person.phone,
                  avatar_url: person.avatar_url,
                  isShadow: person.is_shadow,
                }
              : null
          }
          onClose={() => setIsRecordDebtOpen(false)}
          onDebtCreated={() => void fetchDetails({ maxAgeMs: 0 })}
        />
      )}

      {effectivePayModalOpen && person && (
        <PersonRepaymentModal
          isOpen={effectivePayModalOpen}
          onClose={() => {
            setIsPayModalOpen(false);
            setPayParamDismissedFor(personId);
            setSelectedDebtIdForPay(null);
          }}
          person={person}
          debts={debts}
          payments={payments}
          currentUserId={currentUserId || ''}
          currency={currency}
          initialSelectedDebtId={selectedDebtIdForPay}
          onPaymentRecorded={() => void fetchDetails({ maxAgeMs: 0 })}
        />
      )}

      {selectedDebtForEdit && (
        <EditPendingDebtModal
          isOpen={Boolean(selectedDebtForEdit)}
          debt={selectedDebtForEdit}
          onClose={() => setSelectedDebtForEdit(null)}
          onDebtUpdated={() => void fetchDetails({ maxAgeMs: 0 })}
        />
      )}
    </div>
  );
}

export default function PersonDebtDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="page-enter space-y-6">
          <SkeletonBalanceCards />
          <SkeletonTableRows rows={6} />
        </div>
      }
    >
      <PersonDebtDetailContent />
    </Suspense>
  );
}
