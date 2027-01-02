'use client';

import React, { useState, useEffect, useCallback, useRef, useMemo, useDeferredValue, Suspense } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Debt, Payment, DebtEditSuggestion } from '@/lib/types/database';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  sortDebtsActiveFirst,
  isDebtPurgedByAdmin,
  round2,
  getEffectiveDebtStatus,
  type DebtBalanceCalculation,
} from '@/lib/utils/interest';
import { autoSettleClearedDebts } from '@/lib/utils/auto-settle';
import { formatCurrency, formatMultiCurrencySummary } from '@/lib/utils/currency';
import { Chip } from '@/components/ui/Chip';
import { Avatar } from '@/components/ui/Avatar';
import { fetchPendingSuggestionsForDebts } from '@/lib/utils/debt-edit-suggestions';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { getDueDateInfo } from '@/lib/utils/due-date';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import {
  UNIFIED_DEBT_SELECT,
  ensureRealtimeManager,
  fetchLedgerShared,
  fetchUserSettingsShared,
  getMemoryLedgerCache,
  getPendingSuggestionsCache,
  hydrateLedgerFromSession,
  isPendingSuggestionsCacheFresh,
  setPendingSuggestionsCache,
} from '@/lib/stores/ledger-store';
import { SkeletonTableRows } from '@/components/ui/Skeleton';
import { parseSplitDetails, parseShareMetadata, getCleanDebtNotes } from '@/lib/utils/split-bills';
import { respondToDebtAgreement, cancelPendingDebt } from '@/lib/utils/debt-acceptance';
import { exportUserDataToCSV } from '@/lib/utils/export-csv';
import { useToast, useConfirm } from '@/components/ui/ToastProvider';
import { triggerHaptic } from '@/lib/utils/haptics';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';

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
const SuggestDebtEditModal = dynamic(
  () => import('@/components/debts/SuggestDebtEditModal').then((m) => m.SuggestDebtEditModal),
  { ssr: false }
);
const PaymentModal = dynamic(
  () => import('@/components/debts/PaymentModal').then((m) => m.PaymentModal),
  { ssr: false }
);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractDeepLinkedDebtId(searchParams: URLSearchParams | null): string | null {
  let raw: string | null = null;
  if (searchParams) {
    raw =
      searchParams.get('debt') ||
      searchParams.get('id') ||
      searchParams.get('debt_id') ||
      searchParams.get('debtId') ||
      null;
  }
  if (!raw && typeof window !== 'undefined') {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      raw =
        urlParams.get('debt') ||
        urlParams.get('id') ||
        urlParams.get('debt_id') ||
        urlParams.get('debtId') ||
        null;
    } catch {}

    if (!raw && window.location.hash) {
      try {
        const hashParams = new URLSearchParams(window.location.hash.replace(/^[#?]+/, ''));
        raw =
          hashParams.get('debt') ||
          hashParams.get('id') ||
          hashParams.get('debt_id') ||
          hashParams.get('debtId') ||
          null;
      } catch {}
    }
  }
  const candidate = raw ? raw.trim() : '';
  if (!candidate || candidate.startsWith('gsh_') || !UUID_REGEX.test(candidate)) {
    return null;
  }
  return candidate;
}

function handleRowKeyDown(e: React.KeyboardEvent, action: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    action();
  }
}

type FilterTab = 'all' | 'pending' | 'lent' | 'borrowed' | 'settled' | 'declined' | 'purged';
const VALID_FILTERS: FilterTab[] = ['all', 'pending', 'lent', 'borrowed', 'settled', 'declined', 'purged'];

function matchesFilterTab(
  d: Debt,
  tab: FilterTab,
  effectiveStatus: ReturnType<typeof getEffectiveDebtStatus>,
  isPurged: boolean,
  currentUserId: string | null
): boolean {
  if (tab === 'all') return true;
  if (tab === 'purged') return isPurged;
  if (isPurged) return false;
  if (tab === 'pending') return effectiveStatus === 'pending';
  if (tab === 'settled') return effectiveStatus === 'settled';
  if (tab === 'declined') return effectiveStatus === 'declined';
  const isLender = d.lender_id === currentUserId;
  const isOpen = effectiveStatus === 'active' || effectiveStatus === 'disputed' || effectiveStatus === 'pending';
  if (tab === 'lent') return isLender && isOpen;
  if (tab === 'borrowed') return !isLender && isOpen;
  return true;
}

function TransactionsPageContent() {
  const supabase = useMemo(() => createClient(), []);
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const confirmDialog = useConfirm();

  const [initialCache] = useState(() => getMemoryLedgerCache());
  const [loading, setLoading] = useState(!initialCache);
  const [snapshotMs, setSnapshotMs] = useState<number>(initialCache?.timestamp || 0);
  const [debts, setDebts] = useState<Debt[]>(initialCache?.debts || []);
  const [payments, setPayments] = useState<Payment[]>(initialCache?.payments || []);
  const [currentUserId, setCurrentUserId] = useState<string | null>(initialCache?.userId || null);
  const [currency, setCurrency] = useState(initialCache?.currency || 'inr');
  const urlDeepLinkedDebtId = useMemo(
    () => extractDeepLinkedDebtId(searchParams),
    [searchParams]
  );
  const [dismissedDeepLinkId, setDismissedDeepLinkId] = useState<string | null>(null);
  const deepLinkedDebtId =
    urlDeepLinkedDebtId && urlDeepLinkedDebtId !== dismissedDeepLinkId
      ? urlDeepLinkedDebtId
      : null;

  const urlFilterParam = (searchParams?.get('filter')?.toLowerCase() ?? '') as FilterTab | '';
  const [userFilterChoice, setUserFilterChoice] = useState<{
    forUrlParam: string;
    value: FilterTab;
  } | null>(null);
  const filter = useMemo<FilterTab>(() => {
    if (userFilterChoice && userFilterChoice.forUrlParam === urlFilterParam) {
      return userFilterChoice.value;
    }
    return urlFilterParam && VALID_FILTERS.includes(urlFilterParam as FilterTab)
      ? (urlFilterParam as FilterTab)
      : 'all';
  }, [userFilterChoice, urlFilterParam]);
  const setFilter = (next: FilterTab) => {
    setUserFilterChoice({ forUrlParam: urlFilterParam, value: next });
  };

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedDebtForNote, setSelectedDebtForNote] = useState<Debt | null>(null);
  const [selectedDebtForDetail, setSelectedDebtForDetail] = useState<Debt | null>(null);
  const [selectedDebtForEdit, setSelectedDebtForEdit] = useState<Debt | null>(null);
  const [selectedDebtForSuggestEdit, setSelectedDebtForSuggestEdit] = useState<Debt | null>(null);
  const [pendingSuggestionsByDebt, setPendingSuggestionsByDebt] = useState<Record<string, DebtEditSuggestion>>({});
  const [activeDebtForPayment, setActiveDebtForPayment] = useState<{ debt: Debt; balance: number } | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const latestUserIdRef = useRef<string | null>(initialCache?.userId || null);
  const latestDebtsRef = useRef<Debt[]>(initialCache?.debts || []);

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

  const [deepLinkFetchedDebt, setDeepLinkFetchedDebt] = useState<Debt | null>(null);
  const handledDeepLinkRef = useRef<string | null>(null);
  const dismissedDeepLinkRef = useRef<string | null>(null);

  const matchedDeepLinkedDebt = useMemo(() => {
    if (!deepLinkedDebtId) return null;
    const fromList = debts.find((d) => d.id === deepLinkedDebtId);
    if (fromList) return fromList;
    if (deepLinkFetchedDebt && deepLinkFetchedDebt.id === deepLinkedDebtId) {
      return deepLinkFetchedDebt;
    }
    return null;
  }, [deepLinkedDebtId, debts, deepLinkFetchedDebt]);

  const effectiveSelectedDebtForDetail = selectedDebtForDetail || matchedDeepLinkedDebt;

  useEffect(() => {
    if (!deepLinkedDebtId) return;
    if (handledDeepLinkRef.current === deepLinkedDebtId || dismissedDeepLinkRef.current === deepLinkedDebtId) return;

    if (debts.length > 0 && debts.some((d) => d.id === deepLinkedDebtId)) {
      handledDeepLinkRef.current = deepLinkedDebtId;
      return;
    }

    if (!loading && handledDeepLinkRef.current !== deepLinkedDebtId) {
      handledDeepLinkRef.current = deepLinkedDebtId;
      void (async () => {
        try {
          const { data } = await supabase
            .from('debts')
            .select(UNIFIED_DEBT_SELECT)
            .eq('id', deepLinkedDebtId)
            .maybeSingle();
          if (data && dismissedDeepLinkRef.current !== deepLinkedDebtId) {
            setDeepLinkFetchedDebt(data as Debt);
          }
        } catch {}
      })();
    }
  }, [deepLinkedDebtId, debts, loading, supabase]);

  const handleCloseDetailModal = () => {
    if (deepLinkedDebtId) {
      dismissedDeepLinkRef.current = deepLinkedDebtId;
      setDismissedDeepLinkId(deepLinkedDebtId);
      setDeepLinkFetchedDebt(null);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('debt');
        url.searchParams.delete('id');
        url.searchParams.delete('debt_id');
        url.searchParams.delete('debtId');
        window.history.replaceState({}, '', url.pathname + (url.search || ''));
      }
    }
    setSelectedDebtForDetail(null);
  };

  const fetchSuggestionsForUserDebts = useCallback(
    async (userId: string, allDebts: Debt[], forceRefresh = false) => {
      const pendingDebtIds = allDebts
        .filter((d) => d.status === 'pending' && !isDebtPurgedByAdmin(d))
        .map((d) => d.id);

      if (pendingDebtIds.length === 0) {
        setPendingSuggestionsCache(userId, {});
        setPendingSuggestionsByDebt({});
        return;
      }

      if (!forceRefresh && isPendingSuggestionsCacheFresh(userId)) {
        const cached = getPendingSuggestionsCache(userId);
        if (cached) {
          setPendingSuggestionsByDebt(cached.data);
          return;
        }
      }

      const sugRes = await fetchPendingSuggestionsForDebts(pendingDebtIds, supabase);
      setPendingSuggestionsCache(userId, sugRes.suggestionsByDebt);
      setPendingSuggestionsByDebt(sugRes.suggestionsByDebt);
    },
    [supabase]
  );

  const fetchTransactions = useCallback(
    async (options?: { maxAgeMs?: number; forceSuggestions?: boolean }) => {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user) return;
        latestUserIdRef.current = user.id;
        setCurrentUserId(user.id);
        ensureRealtimeManager(supabase, user.id);

        const sharedOpts = options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : undefined;
        const [, settingsData, ledgerData] = await Promise.all([
          claimUserProfile(user),
          fetchUserSettingsShared(supabase, user.id, sharedOpts).catch(() => ({
            default_currency: 'inr',
          })),
          fetchLedgerShared(supabase, user.id, sharedOpts),
        ]);

        const activeCurrency = (settingsData?.default_currency || ledgerData.currency || 'inr').toLowerCase();
        setCurrency(activeCurrency);

        const allDebts: Debt[] = ledgerData.debts;
        const allPayments: Payment[] = ledgerData.payments;
        latestDebtsRef.current = allDebts;

        setDebts(allDebts);
        setPayments(allPayments);
        setSnapshotMs(ledgerData.timestamp || Date.now());

        await fetchSuggestionsForUserDebts(
          user.id,
          allDebts,
          Boolean(options?.forceSuggestions || options?.maxAgeMs === 0)
        );

        autoSettleClearedDebts(supabase, allDebts, allPayments).then(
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
      } catch (err) {
        console.error('Error fetching transactions:', err);
      } finally {
        setLoading(false);
      }
    },
    [supabase, fetchSuggestionsForUserDebts]
  );

  useEffect(() => {
    const initTimer = setTimeout(() => {
      if (!initialCache) {
        const hydrated = hydrateLedgerFromSession();
        if (hydrated) {
          latestUserIdRef.current = hydrated.userId;
          latestDebtsRef.current = hydrated.debts;
          setCurrentUserId(hydrated.userId);
          setDebts(hydrated.debts);
          setPayments(hydrated.payments);
          setSnapshotMs(hydrated.timestamp || Date.now());
          setCurrency(hydrated.currency);
          setLoading(false);
          const cachedSug = getPendingSuggestionsCache(hydrated.userId);
          if (cachedSug) setPendingSuggestionsByDebt(cachedSug.data);
        }
      } else {
        const cachedSug = getPendingSuggestionsCache(initialCache.userId);
        if (cachedSug) setPendingSuggestionsByDebt(cachedSug.data);
      }
      void fetchTransactions();
    }, 0);

    const handleRefresh = () => {
      void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true });
    };
    const handleRtLedger = () => {
      void fetchTransactions();
    };
    const handleRtSuggestions = () => {
      const uid = latestUserIdRef.current;
      if (uid) void fetchSuggestionsForUserDebts(uid, latestDebtsRef.current, true);
    };

    window.addEventListener('debtsync:refresh', handleRefresh);
    window.addEventListener('debtsync:rt_ledger', handleRtLedger);
    window.addEventListener('debtsync:rt_suggestions', handleRtSuggestions);

    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('debtsync:refresh', handleRefresh);
      window.removeEventListener('debtsync:rt_ledger', handleRtLedger);
      window.removeEventListener('debtsync:rt_suggestions', handleRtSuggestions);
    };
  }, [fetchTransactions, fetchSuggestionsForUserDebts, initialCache]);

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
      await fetchTransactions({ maxAgeMs: 0, forceSuggestions: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update debt agreement';
      console.error('Error updating debt:', err);
      toast.error(msg);
    }
  };

  const handleTakeBackDebt = async (debtId: string) => {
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
      await fetchTransactions({ maxAgeMs: 0, forceSuggestions: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to take back pending agreement';
      console.error('Error taking back debt:', err);
      toast.error(msg);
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
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchTransactions({ maxAgeMs: 0, forceSuggestions: true });
    } catch (err) {
      console.error('Failed to dismiss declined request:', err);
      toast.error('Could not hide request from view.');
    }
  };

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

  const visibleDebts = useMemo(
    () => debts.filter((d) => !d.hidden_by?.includes(currentUserId || '')),
    [debts, currentUserId]
  );

  const paymentsByDebt = useMemo(() => groupPaymentsByDebt(payments), [payments]);

  // Precompute complete view-model ONCE per debt so filtering, summaries, mobile cards & desktop table do zero redundant work
  const { enrichedDebts, balanceByDebtId, enrichedById } = useMemo(() => {
    const empty: Payment[] = [];
    const balances = new Map<string, DebtBalanceCalculation>();
    const byId = new Map<
      string,
      {
        debt: Debt;
        payments: Payment[];
        isPurged: boolean;
        isLender: boolean;
        otherPerson: Debt['borrower'] | Debt['lender'];
        name: string;
        unverifiedCount: number;
        calc: DebtBalanceCalculation;
        effectiveStatus: ReturnType<typeof getEffectiveDebtStatus>;
        dueDateInfo: ReturnType<typeof getDueDateInfo>;
        split: ReturnType<typeof parseSplitDetails>;
        shareMeta: ReturnType<typeof parseShareMetadata>;
        cleanNotes: string;
        createdAtFormatted: string;
        isIncoming: boolean;
        isOutgoing: boolean;
        searchHaystack: string;
      }
    >();

    const rows = visibleDebts.map((d) => {
      const dPayments = paymentsByDebt.get(d.id) ?? empty;
      const isPurged = isDebtPurgedByAdmin(d);
      const isLender = d.lender_id === currentUserId;
      const otherPerson = isLender ? d.borrower : d.lender;
      const name = otherPerson?.full_name || otherPerson?.email || (isPurged ? 'Purged Account' : 'Unknown');
      const unverifiedCount = dPayments.filter(
        (p) => !p.is_verified && !(typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
      ).length;
      const calc =
        snapshotMs > 0
          ? calculateDebtBalance(d, dPayments, snapshotMs)
          : calculateDebtBalance(d, dPayments);
      balances.set(d.id, calc);
      const effectiveStatus = getEffectiveDebtStatus(d, dPayments, calc);
      const dueDateInfo = getDueDateInfo(d.due_date, effectiveStatus, calc.currentBalance);
      const split = parseSplitDetails(d);
      const shareMeta = parseShareMetadata(d.notes);
      const cleanNotes = getCleanDebtNotes(d.notes);
      const createdAtFormatted = new Date(d.created_at).toLocaleDateString();
      const isIncoming = d.status === 'pending' && Boolean(d.created_by) && d.created_by !== currentUserId;
      const isOutgoing = d.status === 'pending' && d.created_by === currentUserId;
      const searchHaystack = [
        otherPerson?.full_name || '',
        otherPerson?.email || '',
        split?.title || '',
        cleanNotes,
        d.counterparty_notes || '',
        String(d.principal),
        d.status || '',
        d.interest_type || '',
      ]
        .join('\n')
        .toLowerCase();

      const item = {
        debt: d,
        payments: dPayments,
        isPurged,
        isLender,
        otherPerson,
        name,
        unverifiedCount,
        calc,
        effectiveStatus,
        dueDateInfo,
        split,
        shareMeta,
        cleanNotes,
        createdAtFormatted,
        isIncoming,
        isOutgoing,
        searchHaystack,
      };
      byId.set(d.id, item);
      return item;
    });

    return { enrichedDebts: rows, balanceByDebtId: balances, enrichedById: byId };
  }, [visibleDebts, paymentsByDebt, currentUserId, snapshotMs]);

  const filterCounts = useMemo(() => {
    const counts: Record<FilterTab, number> = {
      all: 0,
      lent: 0,
      borrowed: 0,
      pending: 0,
      settled: 0,
      declined: 0,
      purged: 0,
    };
    for (const tab of VALID_FILTERS) {
      counts[tab] = enrichedDebts.filter((e) =>
        matchesFilterTab(e.debt, tab, e.effectiveStatus, e.isPurged, currentUserId)
      ).length;
    }
    return counts;
  }, [enrichedDebts, currentUserId]);

  const filteredDebts = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase().trim();
    const matchedDebts = enrichedDebts
      .filter((e) => matchesFilterTab(e.debt, filter, e.effectiveStatus, e.isPurged, currentUserId))
      .filter((e) => !q || e.searchHaystack.includes(q))
      .map((e) => e.debt);

    const sorted = sortDebtsActiveFirst(matchedDebts, paymentsByDebt, balanceByDebtId);
    return sorted
      .map((d) => enrichedById.get(d.id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
  }, [enrichedDebts, enrichedById, balanceByDebtId, paymentsByDebt, filter, currentUserId, deferredSearchQuery]);

  // Multi-currency summary for currently displayed rows (reuses precomputed calc/effectiveStatus/isPurged)
  const filteredSummary = useMemo(() => {
    const recByCurr: Record<string, number> = {};
    const payByCurr: Record<string, number> = {};
    const repaidByCurr: Record<string, number> = {};
    const primaryCode = (currency || 'inr').toLowerCase();

    for (const row of filteredDebts) {
      const { debt: d, calc, effectiveStatus, isPurged } = row;
      if (d.status === 'declined' || isPurged) continue;
      const code = (d.currency || primaryCode).toLowerCase();

      if (calc.totalPaid > 0) {
        repaidByCurr[code] = round2((repaidByCurr[code] || 0) + calc.totalPaid);
      }
      if (effectiveStatus === 'active' || effectiveStatus === 'disputed') {
        if (d.lender_id === currentUserId) {
          recByCurr[code] = round2((recByCurr[code] || 0) + calc.currentBalance);
        } else {
          payByCurr[code] = round2((payByCurr[code] || 0) + calc.currentBalance);
        }
      }
    }

    return {
      receivable: formatMultiCurrencySummary(recByCurr, primaryCode),
      payable: formatMultiCurrencySummary(payByCurr, primaryCode),
      repaid: formatMultiCurrencySummary(repaidByCurr, primaryCode),
      hasRepaid: Object.values(repaidByCurr).some((v) => v > 0.01),
    };
  }, [filteredDebts, currentUserId, currency]);

  const filterLabels: Record<FilterTab, string> = {
    all: 'All',
    lent: 'Lent',
    borrowed: 'Borrowed',
    pending: 'Pending',
    settled: 'Settled',
    declined: 'Declined',
    purged: 'Purged',
  };

  return (
    <div className="page-enter space-y-5 md:space-y-6">
      {/* Compact Controls Header (TopBar already renders desktop H1) */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <p className="text-xs sm:text-sm text-[var(--on-surface-variant)]">
          Full audit trail of peer-to-peer loans, group splits, and verified repayments
        </p>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 sm:flex-none">
            <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)] pointer-events-none">
              search
            </span>
            <input
              type="text"
              placeholder="Search notes, names, amounts..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Search transactions"
              className="w-full sm:w-64 pl-9 pr-9 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-base md:text-sm text-[var(--on-surface)] outline-none focus:border-[var(--primary)] min-h-[44px] md:min-h-[40px]"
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

          {/* Overflow More Menu (Export CSV Archive + Refresh History) */}
          <div className="relative shrink-0">
            <button
              ref={moreTriggerRef}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsMoreMenuOpen((prev) => !prev);
              }}
              aria-label="More history actions"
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
                    History Actions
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
                      void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true });
                      toast.info('History refreshed.');
                    }}
                    className="w-full min-h-[44px] md:min-h-[38px] px-3 rounded-xl hover:bg-[var(--surface-container)] text-xs font-semibold text-[var(--on-surface)] flex items-center gap-2.5 transition-colors cursor-pointer active:scale-[0.98] native-tap"
                  >
                    <span className="material-symbols-outlined text-[18px] text-[var(--secondary)]">
                      refresh
                    </span>
                    <span>Refresh History</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Filter Tabs & Multi-Currency Summary Bar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 md:bg-[var(--surface-container-lowest)] md:p-3 md:rounded-2xl md:border md:border-[var(--outline-variant)]/30 md:shadow-2xs">
        <div className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/20 overflow-x-auto no-scrollbar items-center gap-1">
          {VALID_FILTERS.filter(
            (tab) => (tab !== 'declined' && tab !== 'purged') || filterCounts[tab] > 0 || filter === tab
          ).map((tab) => {
            const count = filterCounts[tab];
            return (
              <button
                key={tab}
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setFilter(tab);
                }}
                className={`shrink-0 whitespace-nowrap min-h-[40px] sm:min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-all flex items-center gap-1.5 cursor-pointer active:scale-[0.98] native-tap ${
                  filter === tab
                    ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                <span>{filterLabels[tab]}</span>
                <span
                  className={`font-mono tabular-nums px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none shrink-0 ${
                    tab === 'pending' && count > 0
                      ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                      : tab === 'purged' && count > 0
                      ? 'bg-red-500/20 text-red-700 dark:text-red-300'
                      : 'bg-[var(--surface-container-high)]/70 text-[var(--on-surface-variant)]'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-x-3 gap-y-1.5 flex-wrap text-xs text-[var(--on-surface-variant)] px-1">
          <span className="whitespace-nowrap">
            Showing <strong className="font-mono tabular-nums text-[var(--on-surface)]">{filteredDebts.length}</strong>{' '}
            {filteredDebts.length === 1 ? 'entry' : 'entries'}
          </span>
          <span className="text-[var(--outline-variant)]">•</span>
          <span className="whitespace-nowrap">
            Receivable:{' '}
            <strong className="font-mono tabular-nums text-[var(--secondary)]">
              {filteredSummary.receivable.primary}
            </strong>
            {filteredSummary.receivable.secondary.length > 0 && (
              <span className="font-mono tabular-nums text-[11px] ml-1">
                (+{filteredSummary.receivable.secondary.join(', ')})
              </span>
            )}
          </span>
          <span className="text-[var(--outline-variant)]">•</span>
          <span className="whitespace-nowrap">
            Payable:{' '}
            <strong className="font-mono tabular-nums text-[var(--error)]">
              {filteredSummary.payable.primary}
            </strong>
            {filteredSummary.payable.secondary.length > 0 && (
              <span className="font-mono tabular-nums text-[11px] ml-1">
                (+{filteredSummary.payable.secondary.join(', ')})
              </span>
            )}
          </span>
          {filteredSummary.hasRepaid && (
            <>
              <span className="text-[var(--outline-variant)]">•</span>
              <span className="whitespace-nowrap">
                Repaid:{' '}
                <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                  {filteredSummary.repaid.primary}
                </strong>
                {filteredSummary.repaid.secondary.length > 0 && (
                  <span className="font-mono tabular-nums text-[11px] ml-1">
                    (+{filteredSummary.repaid.secondary.join(', ')})
                  </span>
                )}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Main Content Container (unboxed on mobile to prevent double-nested cards) */}
      <div className="md:bg-[var(--surface-container-lowest)] md:rounded-2xl md:p-6 md:border md:border-[var(--outline-variant)]/30 md:shadow-sm md:overflow-x-auto">
        {loading && debts.length === 0 ? (
          <SkeletonTableRows rows={8} />
        ) : filteredDebts.length === 0 ? (
          <div className="py-12 text-center text-sm text-[var(--on-surface-variant)] rounded-2xl bg-[var(--surface-container-lowest)] md:bg-transparent border md:border-0 border-[var(--outline-variant)]/25">
            No transactions found for this filter.
          </div>
        ) : (
          <div>
            {/* Mobile Card List (< md) */}
            <div className="md:hidden space-y-3">
              {filteredDebts.map(({
                debt: d,
                isLender,
                otherPerson,
                isPurged,
                name,
                unverifiedCount,
                calc,
                effectiveStatus,
                dueDateInfo,
                split,
                shareMeta,
                cleanNotes,
                createdAtFormatted,
                isIncoming,
                isOutgoing,
              }) => {
                const pendingSuggestion = d.status === 'pending' ? pendingSuggestionsByDebt[d.id] : undefined;

                return (
                  <div
                    key={d.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedDebtForDetail(d)}
                    onKeyDown={(e) => handleRowKeyDown(e, () => setSelectedDebtForDetail(d))}
                    className={`block p-4 rounded-2xl border transition-all shadow-xs cursor-pointer active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-[var(--primary)] native-tap ${
                      isPurged
                        ? 'bg-red-500/5 border-red-500/30 hover:bg-red-500/10'
                        : effectiveStatus === 'declined'
                        ? 'bg-[var(--surface-container-lowest)]/70 border-red-500/20 opacity-85'
                        : 'bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container-low)] border-[var(--outline-variant)]/25'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <Link
                        href={`/directory/detail?id=${otherPerson?.id || d.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="flex items-center gap-3 min-w-0 hover:opacity-90 group"
                      >
                        <Avatar src={otherPerson?.avatar_url} name={name} size="md" />
                        <div className="min-w-0">
                          <div className="font-semibold text-sm text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline truncate flex items-center gap-1.5 flex-wrap">
                            <span className="truncate">{name}</span>
                            {split && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/20 flex items-center gap-0.5 shrink-0">
                                <span className="material-symbols-outlined text-[11px]">call_split</span>
                                <span>{split.title}</span>
                              </span>
                            )}
                            {shareMeta?.globalEnabled && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] text-[var(--on-surface-variant)] bg-[var(--surface-container-high)]/70 border border-[var(--outline-variant)]/25 flex items-center gap-0.5 shrink-0">
                                <span className="material-symbols-outlined text-[11px]">public</span>
                                <span>Public</span>
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[var(--on-surface-variant)] truncate">
                            <span className="font-mono tabular-nums">{createdAtFormatted}</span> • {otherPerson?.email}
                          </p>
                        </div>
                      </Link>
                      <div className="flex flex-col items-end gap-1 shrink-0">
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
                        {pendingSuggestion && !isPurged && (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 ${
                              isOutgoing
                                ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35'
                                : 'bg-teal-500/12 text-teal-800 dark:text-teal-300 border-teal-500/30'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[11px]">edit_note</span>
                            <span>Edit Suggested</span>
                          </span>
                        )}
                        {dueDateInfo && effectiveStatus !== 'declined' && !isPurged && (
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${dueDateInfo.className} flex items-center gap-1`}>
                            <span className="material-symbols-outlined text-[11px]">
                              {dueDateInfo.isOverdue ? 'warning' : 'event'}
                            </span>
                            {dueDateInfo.text}
                          </span>
                        )}
                        {unverifiedCount > 0 && effectiveStatus === 'active' && !isPurged && (
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 ${
                              isLender
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 animate-pulse'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[11px]">
                              {isLender ? 'fact_check' : 'hourglass_top'}
                            </span>
                            <span>{isLender ? 'Verify' : 'Pending Check'}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 pt-3 border-t border-[var(--outline-variant)]/15 flex items-center justify-between gap-2">
                      <div>
                        {isPurged ? (
                          <span className="text-xs font-bold inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                            <span className="material-symbols-outlined text-[14px]">admin_panel_settings</span>
                            Purged by admin
                          </span>
                        ) : d.status === 'declined' ? (
                          <span className="text-xs font-bold inline-flex items-center gap-1 text-[var(--error)]">
                            <span className="material-symbols-outlined text-[14px]">block</span>
                            Declined
                          </span>
                        ) : (
                          <span
                            className={`text-xs font-bold inline-flex items-center gap-1 ${
                              isLender ? 'text-[var(--secondary)]' : 'text-[var(--error)]'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[14px]">
                              {isLender ? 'arrow_upward' : 'arrow_downward'}
                            </span>
                            {isLender ? 'You Lent' : 'You Borrowed'}
                          </span>
                        )}
                        <div className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                          Principal:{' '}
                          <span className={`font-mono tabular-nums ${d.status === 'declined' || isPurged ? 'line-through' : ''}`}>
                            {formatCurrency(d.principal, d.currency || currency)}
                          </span>{' '}
                          • {d.interest_type === 'none' ? '0%' : `${d.interest_rate}% ${d.interest_type}`}
                        </div>
                      </div>

                      <div className="text-right">
                        <span className="text-[11px] text-[var(--on-surface-variant)] block">
                          Remaining
                        </span>
                        <span className="font-heading tabular-nums font-bold text-base text-[var(--on-surface)]">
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
                      </div>
                    </div>

                    {(cleanNotes || d.counterparty_notes) && (
                      <div className="mt-2.5 pt-2 border-t border-[var(--outline-variant)]/10 text-xs space-y-1">
                        {cleanNotes && (
                          <div className="flex items-center gap-1.5 text-[var(--on-surface-variant)]">
                            <span className="material-symbols-outlined text-[14px] text-[var(--primary)]">edit_note</span>
                            <span className="truncate"><strong>Creator:</strong> {cleanNotes}</span>
                          </div>
                        )}
                        {d.counterparty_notes && (
                          <div className="flex items-center gap-1.5 text-[var(--on-surface-variant)]">
                            <span className="material-symbols-outlined text-[14px] text-[var(--secondary)]">quick_reference_all</span>
                            <span className="truncate"><strong>Counterparty:</strong> {d.counterparty_notes}</span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Simplified mobile footer: 1 contextual CTA + subtle details cue */}
                    {!isIncoming && !isOutgoing && (
                      <div
                        className="mt-3 pt-2.5 border-t border-[var(--outline-variant)]/15 flex items-center justify-between gap-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center gap-2">
                          {effectiveStatus === 'active' && !isPurged && unverifiedCount > 0 && isLender ? (
                            <button
                              type="button"
                              onClick={() => setSelectedDebtForDetail(d)}
                              className="min-h-[40px] py-1.5 px-3.5 rounded-xl bg-emerald-600 text-white text-xs font-bold flex items-center gap-1 hover:bg-emerald-500 shadow-xs cursor-pointer active:scale-[0.98] native-tap"
                            >
                              <span className="material-symbols-outlined text-[15px]">fact_check</span>
                              <span>Verify Receipt</span>
                            </button>
                          ) : effectiveStatus === 'active' && !isPurged && calc.currentBalance > 0 ? (
                            <button
                              type="button"
                              onClick={() => setActiveDebtForPayment({ debt: d, balance: calc.currentBalance })}
                              className="min-h-[40px] py-1.5 px-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold flex items-center gap-1 hover:opacity-90 shadow-xs cursor-pointer active:scale-[0.98] native-tap"
                            >
                              <span className="material-symbols-outlined text-[15px]">{isLender ? 'add' : 'payments'}</span>
                              <span>{isLender ? 'Record Pay' : 'Pay Now'}</span>
                            </button>
                          ) : isPurged ? (
                            <a
                              href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${d.id}`}
                              className="min-h-[40px] py-1.5 px-3.5 rounded-xl border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400 text-xs font-bold flex items-center gap-1 active:scale-[0.98]"
                            >
                              <span className="material-symbols-outlined text-[14px]">mail</span>
                              <span>Support</span>
                            </a>
                          ) : d.status === 'declined' ? (
                            <button
                              type="button"
                              onClick={() => void handleDismissDeclinedDebt(d.id, d.hidden_by || [])}
                              className="min-h-[40px] py-1.5 px-3 rounded-xl border border-[var(--outline-variant)]/35 text-[var(--on-surface-variant)] hover:text-red-600 text-xs font-semibold flex items-center gap-1 cursor-pointer active:scale-[0.98]"
                            >
                              <span className="material-symbols-outlined text-[15px]">visibility_off</span>
                              <span>Hide</span>
                            </button>
                          ) : (
                            <span className="text-xs font-medium text-[var(--on-surface-variant)]">
                              Tap for audit log
                            </span>
                          )}
                        </div>

                        <button
                          type="button"
                          onClick={() => setSelectedDebtForDetail(d)}
                          className="min-h-[40px] px-2 rounded-xl text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--primary)] flex items-center gap-0.5 cursor-pointer active:scale-95 native-tap"
                          aria-label="Open transaction details"
                        >
                          <span>Details</span>
                          <span className="material-symbols-outlined text-[16px]">chevron_right</span>
                        </button>
                      </div>
                    )}

                    {isIncoming && (
                      <div
                        className="mt-3 pt-3 border-t border-amber-500/20 flex items-center justify-between gap-2 flex-wrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-xs text-amber-700 dark:text-amber-400 font-medium">
                          {pendingSuggestion ? 'Suggestion sent' : 'Awaiting your approval'}
                        </span>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setSelectedDebtForSuggestEdit(d)}
                            className="min-h-[40px] px-3 py-1.5 border border-[var(--primary)]/35 bg-[var(--primary)]/8 text-[var(--primary)] rounded-xl text-xs font-bold hover:bg-[var(--primary)]/15 flex items-center gap-1 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[15px]">edit_note</span>
                            <span>{pendingSuggestion ? 'Revise' : 'Suggest Edit'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAcceptDebt(d.id, 'declined')}
                            className="min-h-[40px] px-3 py-1.5 border border-[var(--error)]/30 text-[var(--error)] rounded-xl text-xs font-bold hover:bg-[var(--error)]/10 cursor-pointer"
                          >
                            Decline
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAcceptDebt(d.id, 'active')}
                            className="min-h-[40px] px-3.5 py-1.5 bg-[var(--primary)] text-[var(--on-primary)] rounded-xl text-xs font-bold hover:opacity-90 shadow-sm cursor-pointer"
                          >
                            Accept
                          </button>
                        </div>
                      </div>
                    )}

                    {isOutgoing && (
                      <div
                        className="mt-3 pt-3 border-t border-amber-500/20 flex items-center justify-between gap-2 flex-wrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1">
                          <span className="material-symbols-outlined text-[14px]">schedule</span>
                          <span>Awaiting acceptance</span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedDebtForEdit(d)}
                            className="min-h-[40px] px-3 py-1.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[15px]">edit</span>
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTakeBackDebt(d.id)}
                            className="min-h-[40px] px-3 py-1.5 border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-400 rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[15px]">undo</span>
                            <span>Take Back</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--outline-variant)]/20 text-xs text-[var(--on-surface-variant)] uppercase tracking-wider">
                    <th className="pb-3 font-semibold pr-3">Date</th>
                    <th className="pb-3 font-semibold pr-3">Counterparty</th>
                    <th className="pb-3 font-semibold pr-3">Type</th>
                    <th className="pb-3 font-semibold pr-3">Principal</th>
                    <th className="pb-3 font-semibold pr-3">Rate</th>
                    <th className="pb-3 font-semibold pr-3">Remaining</th>
                    <th className="pb-3 font-semibold pr-3">Status</th>
                    <th className="pb-3 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-variant)]/10">
                  {filteredDebts.map(({
                    debt: d,
                    isLender,
                    otherPerson,
                    isPurged,
                    name,
                    unverifiedCount,
                    calc,
                    effectiveStatus,
                    dueDateInfo,
                    split,
                    shareMeta,
                    cleanNotes,
                    createdAtFormatted,
                    isIncoming,
                    isOutgoing,
                  }) => {
                    const pendingSuggestion = d.status === 'pending' ? pendingSuggestionsByDebt[d.id] : undefined;

                    return (
                      <tr
                        key={d.id}
                        tabIndex={0}
                        onClick={() => setSelectedDebtForDetail(d)}
                        onKeyDown={(e) => handleRowKeyDown(e, () => setSelectedDebtForDetail(d))}
                        className={`transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--primary)] ${
                          isPurged
                            ? 'bg-red-500/5 hover:bg-red-500/10'
                            : effectiveStatus === 'declined'
                            ? 'bg-red-500/5 hover:bg-red-500/10 opacity-80'
                            : 'hover:bg-[var(--surface-container-low)]/80'
                        }`}
                      >
                        <td className="py-4 pr-3 font-mono tabular-nums text-xs text-[var(--on-surface-variant)] whitespace-nowrap">
                          {createdAtFormatted}
                        </td>

                        <td className="py-4 pr-3">
                          <Link
                            href={`/directory/detail?id=${otherPerson?.id || d.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center gap-3 hover:opacity-90 group cursor-pointer"
                          >
                            <Avatar src={otherPerson?.avatar_url} name={name} size="sm" />
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline transition-colors flex items-center gap-1.5 flex-wrap">
                                <span>{name}</span>
                                {isPurged && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30 flex items-center gap-0.5">
                                    <span className="material-symbols-outlined text-[11px]">admin_panel_settings</span>
                                    <span>Purged</span>
                                  </span>
                                )}
                                {split && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/20 flex items-center gap-1">
                                    <span className="material-symbols-outlined text-[11px]">call_split</span>
                                    <span>{split.title}</span>
                                  </span>
                                )}
                                {shareMeta?.globalEnabled && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] text-[var(--on-surface-variant)] bg-[var(--surface-container-high)]/70 border border-[var(--outline-variant)]/25 flex items-center gap-0.5">
                                    <span className="material-symbols-outlined text-[11px]">public</span>
                                    <span>Public</span>
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--on-surface-variant)] truncate max-w-[260px]">
                                {otherPerson?.email}
                              </div>
                              {(cleanNotes || d.counterparty_notes) && (
                                <div className="mt-1 space-y-0.5 max-w-xs">
                                  {cleanNotes && (
                                    <div className="text-[11px] text-[var(--on-surface-variant)] truncate flex items-center gap-1">
                                      <span className="material-symbols-outlined text-[12px] text-[var(--primary)] shrink-0">edit_note</span>
                                      <span className="truncate italic">&quot;{cleanNotes}&quot;</span>
                                    </div>
                                  )}
                                  {d.counterparty_notes && (
                                    <div className="text-[11px] text-[var(--on-surface-variant)] truncate flex items-center gap-1">
                                      <span className="material-symbols-outlined text-[12px] text-[var(--secondary)] shrink-0">quick_reference_all</span>
                                      <span className="truncate italic">&quot;{d.counterparty_notes}&quot;</span>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </Link>
                        </td>

                        <td className="py-4 pr-3 whitespace-nowrap">
                          {isPurged ? (
                            <span className="text-xs font-bold inline-flex items-center gap-1 text-red-700 dark:text-red-400">
                              <span className="material-symbols-outlined text-[14px]">admin_panel_settings</span>
                              Purged
                            </span>
                          ) : d.status === 'declined' ? (
                            <span className="text-xs font-bold inline-flex items-center gap-1 text-[var(--error)]">
                              <span className="material-symbols-outlined text-[14px]">block</span>
                              Declined
                            </span>
                          ) : (
                            <span
                              className={`text-xs font-bold inline-flex items-center gap-1 ${
                                isLender ? 'text-[var(--secondary)]' : 'text-[var(--error)]'
                              }`}
                            >
                              <span className="material-symbols-outlined text-[14px]">
                                {isLender ? 'arrow_upward' : 'arrow_downward'}
                              </span>
                              {isLender ? 'Lent' : 'Borrowed'}
                            </span>
                          )}
                        </td>

                        <td className="py-4 pr-3 font-mono tabular-nums font-medium text-xs text-[var(--on-surface)] whitespace-nowrap">
                          <span className={d.status === 'declined' || isPurged ? 'line-through text-[var(--on-surface-variant)]' : ''}>
                            {formatCurrency(d.principal, d.currency || currency)}
                          </span>
                        </td>

                        <td className="py-4 pr-3 text-xs text-[var(--on-surface-variant)] whitespace-nowrap">
                          {d.interest_type === 'none' ? (
                            '0%'
                          ) : (
                            <span>
                              <span className="font-mono tabular-nums">{d.interest_rate}%</span> {d.interest_type}
                            </span>
                          )}
                        </td>

                        <td className="py-4 pr-3 font-heading tabular-nums font-bold text-sm text-[var(--on-surface)] whitespace-nowrap">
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
                        </td>

                        <td className="py-4 pr-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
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
                            {pendingSuggestion && !isPurged && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 ${
                                  isOutgoing
                                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35'
                                    : 'bg-teal-500/12 text-teal-800 dark:text-teal-300 border-teal-500/30'
                                }`}
                              >
                                <span className="material-symbols-outlined text-[11px]">edit_note</span>
                                <span>Edit Suggested</span>
                              </span>
                            )}
                            {dueDateInfo && effectiveStatus !== 'declined' && !isPurged && (
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${dueDateInfo.className} flex items-center gap-1`}>
                                <span className="material-symbols-outlined text-[11px]">
                                  {dueDateInfo.isOverdue ? 'warning' : 'event'}
                                </span>
                                {dueDateInfo.text}
                              </span>
                            )}
                            {unverifiedCount > 0 && effectiveStatus === 'active' && !isPurged && (
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border flex items-center gap-1 ${
                                  isLender
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 animate-pulse'
                                    : 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30'
                                }`}
                              >
                                <span className="material-symbols-outlined text-[11px]">
                                  {isLender ? 'fact_check' : 'hourglass_top'}
                                </span>
                                <span>{isLender ? 'Verify' : 'Pending Check'}</span>
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="py-4 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1.5 flex-wrap">
                            {effectiveStatus === 'active' && !isPurged && unverifiedCount > 0 && isLender && (
                              <button
                                type="button"
                                onClick={() => setSelectedDebtForDetail(d)}
                                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <span className="material-symbols-outlined text-[14px]">fact_check</span>
                                <span>Verify</span>
                              </button>
                            )}

                            {effectiveStatus === 'active' && !isPurged && calc.currentBalance > 0 && (
                              <button
                                type="button"
                                onClick={() => setActiveDebtForPayment({ debt: d, balance: calc.currentBalance })}
                                className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] hover:opacity-90 text-xs font-bold transition-opacity flex items-center gap-1 cursor-pointer whitespace-nowrap shadow-xs"
                              >
                                <span className="material-symbols-outlined text-[14px]">{isLender ? 'add' : 'payments'}</span>
                                <span>{isLender ? 'Record Pay' : 'Pay'}</span>
                              </button>
                            )}

                            {isPurged && (
                              <a
                                href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${d.id}`}
                                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-500/20 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <span className="material-symbols-outlined text-[14px]">mail</span>
                                <span>Support</span>
                              </a>
                            )}

                            <button
                              type="button"
                              onClick={() => setSelectedDebtForDetail(d)}
                              className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-[var(--primary)] text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <span className="material-symbols-outlined text-[14px]">receipt_long</span>
                              <span>Details</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => setSelectedDebtForNote(d)}
                              className="w-[34px] h-[34px] rounded-lg border border-[var(--outline-variant)]/30 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] flex items-center justify-center transition-colors cursor-pointer"
                              title="View or edit 2-sided notes"
                              aria-label="Edit notes"
                            >
                              <span className="material-symbols-outlined text-[16px]">
                                {d.notes || d.counterparty_notes ? 'note' : 'add_comment'}
                              </span>
                            </button>

                            {d.status === 'declined' && (
                              <button
                                type="button"
                                onClick={() => void handleDismissDeclinedDebt(d.id, d.hidden_by || [])}
                                className="w-[34px] h-[34px] rounded-lg border border-[var(--outline-variant)]/30 text-[var(--on-surface-variant)] hover:text-red-600 hover:bg-red-500/10 flex items-center justify-center transition-colors cursor-pointer"
                                title="Hide from your view"
                                aria-label="Hide declined entry"
                              >
                                <span className="material-symbols-outlined text-[16px]">visibility_off</span>
                              </button>
                            )}

                            {isIncoming ? (
                              <div className="flex items-center justify-end gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => setSelectedDebtForSuggestEdit(d)}
                                  className="min-h-[34px] px-2.5 py-1 border border-[var(--primary)]/35 bg-[var(--primary)]/8 text-[var(--primary)] rounded-lg text-xs font-bold hover:bg-[var(--primary)]/15 transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                                >
                                  <span className="material-symbols-outlined text-[13px]">edit_note</span>
                                  <span>{pendingSuggestion ? 'Revise' : 'Suggest Edit'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleAcceptDebt(d.id, 'active')}
                                  className="min-h-[34px] px-2.5 py-1 bg-[var(--primary)] text-[var(--on-primary)] rounded-lg text-xs font-bold hover:opacity-90 transition-opacity shadow-xs cursor-pointer"
                                >
                                  Accept
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleAcceptDebt(d.id, 'declined')}
                                  className="min-h-[34px] px-2.5 py-1 border border-[var(--error)]/30 text-[var(--error)] rounded-lg text-xs font-bold hover:bg-[var(--error)]/10 cursor-pointer"
                                >
                                  Decline
                                </button>
                              </div>
                            ) : isOutgoing ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleTakeBackDebt(d.id)}
                                  className="min-h-[34px] px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-400 border border-red-500/30 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                  title="Take back and cancel this pending transaction"
                                >
                                  <span className="material-symbols-outlined text-[13px]">undo</span>
                                  <span>Take Back</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSelectedDebtForEdit(d)}
                                  className="min-h-[34px] px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                >
                                  <span className="material-symbols-outlined text-[13px]">edit</span>
                                  <span>Edit</span>
                                </button>
                              </div>
                            ) : (
                              <Link
                                href={`/directory/detail?id=${otherPerson?.id || d.id}`}
                                className="text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--primary)] hover:underline ml-1 whitespace-nowrap"
                              >
                                Ledger
                              </Link>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {/* Modals */}
      {selectedDebtForNote && (
        <CounterpartyNoteModal
          isOpen={Boolean(selectedDebtForNote)}
          debt={selectedDebtForNote}
          currentUserId={currentUserId || ''}
          onClose={() => setSelectedDebtForNote(null)}
          onNoteUpdated={() => void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}

      {effectiveSelectedDebtForDetail && (
        <DebtDetailModal
          isOpen={Boolean(effectiveSelectedDebtForDetail)}
          debt={effectiveSelectedDebtForDetail}
          currentUserId={currentUserId || ''}
          currency={currency}
          onClose={handleCloseDetailModal}
          onDebtUpdated={() => void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}

      {selectedDebtForEdit && (
        <EditPendingDebtModal
          isOpen={Boolean(selectedDebtForEdit)}
          debt={selectedDebtForEdit}
          onClose={() => setSelectedDebtForEdit(null)}
          onDebtUpdated={() => void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}

      {selectedDebtForSuggestEdit && (
        <SuggestDebtEditModal
          isOpen={Boolean(selectedDebtForSuggestEdit)}
          debt={selectedDebtForSuggestEdit}
          onClose={() => setSelectedDebtForSuggestEdit(null)}
          onSubmitted={() => void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}

      {activeDebtForPayment && (
        <PaymentModal
          isOpen={Boolean(activeDebtForPayment)}
          debt={activeDebtForPayment.debt}
          currentBalance={activeDebtForPayment.balance}
          onClose={() => setActiveDebtForPayment(null)}
          onPaymentRecorded={() => {
            setActiveDebtForPayment(null);
            void fetchTransactions({ maxAgeMs: 0, forceSuggestions: true });
          }}
        />
      )}
    </div>
  );
}

export default function TransactionsPage() {
  return (
    <Suspense fallback={<SkeletonTableRows rows={8} />}>
      <TransactionsPageContent />
    </Suspense>
  );
}
