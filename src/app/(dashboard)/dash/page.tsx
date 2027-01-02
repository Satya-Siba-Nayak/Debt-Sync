'use client';

import React, { useEffect, useState, useCallback, useRef, useMemo, useSyncExternalStore } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Debt, Payment, DebtEditSuggestion, GroupCategory } from '@/lib/types/database';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  round2,
  sortDebtsActiveFirst,
  isDebtPurgedByAdmin,
  getEffectiveDebtStatus,
  SETTLEMENT_TOLERANCE,
  type DebtBalanceCalculation,
} from '@/lib/utils/interest';
import { autoSettleClearedDebts } from '@/lib/utils/auto-settle';
import { BalanceCards } from '@/components/dashboard/BalanceCards';
import { LiveTicker } from '@/components/dashboard/LiveTicker';
import { formatCurrency } from '@/lib/utils/currency';
import { Chip } from '@/components/ui/Chip';
import { Avatar } from '@/components/ui/Avatar';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { getDueDateInfo } from '@/lib/utils/due-date';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import {
  computeDashboardStats,
  ensureRealtimeManager,
  fetchLedgerShared,
  fetchUserSettingsShared,
  getMemoryLedgerCache,
  getPendingSuggestionsCache,
  hydrateLedgerFromSession,
  isPendingSuggestionsCacheFresh,
  setPendingSuggestionsCache,
} from '@/lib/stores/ledger-store';
import { SkeletonBalanceCards, SkeletonTableRows } from '@/components/ui/Skeleton';
import { parseSplitDetails, parseShareMetadata, getCleanDebtNotes } from '@/lib/utils/split-bills';
import { respondToDebtAgreement, cancelPendingDebt } from '@/lib/utils/debt-acceptance';
import {
  fetchPendingSuggestionsForDebts,
  getSuggestionDiffsFromRecord,
  isMissingMigrationError,
} from '@/lib/utils/debt-edit-suggestions';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { triggerHaptic } from '@/lib/utils/haptics';
import { useToast, useConfirm } from '@/components/ui/ToastProvider';

const CashflowChart = dynamic(
  () => import('@/components/dashboard/CashflowChart').then((m) => m.CashflowChart),
  {
    ssr: false,
    loading: () => (
      <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-6 border border-[var(--outline-variant)]/30 shadow-sm h-[340px] animate-pulse" />
    ),
  }
);
const EditPendingDebtModal = dynamic(
  () => import('@/components/debts/EditPendingDebtModal').then((m) => m.EditPendingDebtModal),
  { ssr: false }
);
const DebtDetailModal = dynamic(
  () => import('@/components/debts/DebtDetailModal').then((m) => m.DebtDetailModal),
  { ssr: false }
);
const PaymentModal = dynamic(
  () => import('@/components/debts/PaymentModal').then((m) => m.PaymentModal),
  { ssr: false }
);

interface DashboardGroupSummary {
  id: string;
  name: string;
  category: GroupCategory;
  currency: string;
  memberCount: number;
  pendingVotesCount: number;
}

const GROUP_CATEGORY_META: Record<GroupCategory, { icon: string; label: string }> = {
  project: { icon: 'work', label: 'Project' },
  trip: { icon: 'flight', label: 'Trip' },
  household: { icon: 'home', label: 'Household' },
  event: { icon: 'celebration', label: 'Event' },
  other: { icon: 'groups', label: 'Group' },
};

function handleRowKeyDown(e: React.KeyboardEvent, action: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    action();
  }
}

const FLOW_GUIDE_EVENT = 'debtsync:flow_guide_changed';

function subscribeFlowGuide(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(FLOW_GUIDE_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(FLOW_GUIDE_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getFlowGuideDismissedSnapshot(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    return localStorage.getItem('debtsync_flow_guide_dismissed') === 'true';
  } catch {
    return true;
  }
}

export default function GlobalDashboardPage() {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const confirmDialog = useConfirm();
  const { inAdminMode } = useViewMode(undefined);

  const [initialCache] = useState(() => getMemoryLedgerCache());
  const [loading, setLoading] = useState(!initialCache);
  const [snapshotMs, setSnapshotMs] = useState<number>(initialCache?.timestamp || 0);
  const [currency, setCurrency] = useState(initialCache?.currency || 'inr');
  const [debts, setDebts] = useState<Debt[]>(initialCache?.debts || []);
  const [payments, setPayments] = useState<Payment[]>(initialCache?.payments || []);
  const [pendingSuggestionsByDebt, setPendingSuggestionsByDebt] = useState<Record<string, DebtEditSuggestion>>({});
  const [userGroups, setUserGroups] = useState<DashboardGroupSummary[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(initialCache?.userId || null);
  const [selectedDebtForEdit, setSelectedDebtForEdit] = useState<Debt | null>(null);
  const [selectedDebtForDetail, setSelectedDebtForDetail] = useState<Debt | null>(null);
  const [activeDebtForPayment, setActiveDebtForPayment] = useState<{ debt: Debt; balance: number } | null>(null);
  const [showFlowGuide, setShowFlowGuide] = useState(false);
  const [hasCompletedFetch, setHasCompletedFetch] = useState(Boolean(initialCache));
  const isFlowGuideDismissed = useSyncExternalStore(
    subscribeFlowGuide,
    getFlowGuideDismissedSnapshot,
    () => true
  );

  const toggleFlowGuide = (next: boolean) => {
    setShowFlowGuide(next);
    try {
      if (!next) localStorage.setItem('debtsync_flow_guide_dismissed', 'true');
      else localStorage.removeItem('debtsync_flow_guide_dismissed');
    } catch {}
    window.dispatchEvent(new CustomEvent(FLOW_GUIDE_EVENT));
  };

  const paymentsByDebt = useMemo(() => groupPaymentsByDebt(payments), [payments]);

  const dashboardStats = useMemo(() => {
    if (!currentUserId || debts.length === 0) {
      return {
        totalLent: 0,
        totalOwed: 0,
        netPosition: 0,
        activeLentCount: 0,
        activeOwedCount: 0,
        totalInterestAccrued: 0,
        borrowingInterestAccrued: 0,
        dailyAccrualRate: 0,
        borrowingDailyAccrualRate: 0,
      };
    }
    return computeDashboardStats(debts, paymentsByDebt, currentUserId);
  }, [debts, paymentsByDebt, currentUserId]);

  const {
    netPosition,
    totalLent,
    totalOwed,
    activeLentCount,
    activeOwedCount,
    totalInterestAccrued,
    borrowingInterestAccrued,
    dailyAccrualRate,
  } = dashboardStats;

  const isFetchingDashboardRef = useRef(false);
  const pendingRefetchRef = useRef(false);
  const pendingForceRef = useRef(false);
  const latestUserIdRef = useRef<string | null>(initialCache?.userId || null);
  const latestDebtsRef = useRef<Debt[]>(initialCache?.debts || []);
  const latestCurrencyRef = useRef<string>(initialCache?.currency || 'inr');

  const fetchGroupsSummary = useCallback(
    async (
      userId: string,
      activeCurrency: string,
      prefetchedMemberships?: { data: unknown[] | null; error: unknown }
    ) => {
      try {
        const groupMembershipsRes =
          prefetchedMemberships ??
          (await supabase
            .from('group_members')
            .select('group_id')
            .eq('user_id', userId)
            .then(
              (res: { data: unknown[] | null; error: unknown }) => res,
              (err: unknown) => ({ data: null, error: err })
            ));

        const membershipRows =
          groupMembershipsRes && !groupMembershipsRes.error
            ? ((groupMembershipsRes.data as Array<{ group_id: string }> | null) || [])
            : [];
        const myGroupIds = Array.from(new Set(membershipRows.map((m) => m.group_id).filter(Boolean)));
        if (
          myGroupIds.length === 0 ||
          (groupMembershipsRes?.error && isMissingMigrationError(groupMembershipsRes.error))
        ) {
          setUserGroups([]);
          return;
        }

        const [groupsRes, allMembersRes, pendingExpensesRes, myVotesRes] = await Promise.all([
          supabase
            .from('groups')
            .select('id, name, category, currency, updated_at')
            .in('id', myGroupIds)
            .eq('is_archived', false)
            .order('updated_at', { ascending: false })
            .limit(3),
          supabase.from('group_members').select('group_id').in('group_id', myGroupIds),
          supabase
            .from('group_expenses')
            .select('id, group_id, paid_by')
            .in('group_id', myGroupIds)
            .eq('status', 'pending')
            .neq('paid_by', userId),
          supabase
            .from('group_expense_votes')
            .select('expense_id')
            .in('group_id', myGroupIds)
            .eq('voter_id', userId),
        ]);

        if (isMissingMigrationError(groupsRes.error)) {
          setUserGroups([]);
          return;
        }

        const memberCounts = new Map<string, number>();
        for (const row of (allMembersRes.data as Array<{ group_id: string }> | null) || []) {
          memberCounts.set(row.group_id, (memberCounts.get(row.group_id) || 0) + 1);
        }
        const votedIds = new Set(
          ((myVotesRes.data as Array<{ expense_id: string }> | null) || []).map((v) => v.expense_id)
        );
        const voteCounts = new Map<string, number>();
        for (const exp of (pendingExpensesRes.data as Array<{ id: string; group_id: string }> | null) || []) {
          if (!votedIds.has(exp.id)) {
            voteCounts.set(exp.group_id, (voteCounts.get(exp.group_id) || 0) + 1);
          }
        }

        const formattedGroups: DashboardGroupSummary[] = (
          (groupsRes.data as Array<{
            id: string;
            name: string;
            category: GroupCategory;
            currency: string;
          }> | null) || []
        ).map((g) => ({
          id: g.id,
          name: g.name,
          category: g.category || 'other',
          currency: (g.currency || activeCurrency).toLowerCase(),
          memberCount: memberCounts.get(g.id) || 1,
          pendingVotesCount: voteCounts.get(g.id) || 0,
        }));
        setUserGroups(formattedGroups);
      } catch {
        setUserGroups([]);
      } finally {
        setGroupsLoaded(true);
      }
    },
    [supabase]
  );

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

      const suggestionsRes = await fetchPendingSuggestionsForDebts(pendingDebtIds, supabase);
      setPendingSuggestionsCache(userId, suggestionsRes.suggestionsByDebt);
      setPendingSuggestionsByDebt(suggestionsRes.suggestionsByDebt);
    },
    [supabase]
  );

  const fetchDashboardData = useCallback(
    async (options?: { maxAgeMs?: number; forceSuggestions?: boolean }) => {
      const maxAgeMs = options?.maxAgeMs;
      if (isFetchingDashboardRef.current) {
        pendingRefetchRef.current = true;
        if (maxAgeMs === 0) pendingForceRef.current = true;
        return;
      }
      isFetchingDashboardRef.current = true;
      try {
        let shouldRefetch = true;
        let nextMaxAgeMs = maxAgeMs;
        let nextForceSuggestions = Boolean(options?.forceSuggestions || maxAgeMs === 0);

        while (shouldRefetch) {
          shouldRefetch = false;
          const user = await getCurrentUserFast(supabase);
          if (!user) return;
          latestUserIdRef.current = user.id;
          setCurrentUserId(user.id);
          ensureRealtimeManager(supabase, user.id);

          const sharedOpts = nextMaxAgeMs !== undefined ? { maxAgeMs: nextMaxAgeMs } : undefined;

          // Step 1: parallel ledger, settings, profile claim, and user's group memberships
          const [, settingsData, ledgerData, groupMembershipsRes] = await Promise.all([
            claimUserProfile(user),
            fetchUserSettingsShared(supabase, user.id, sharedOpts).catch(() => ({
              default_currency: latestCurrencyRef.current || 'inr',
            })),
            fetchLedgerShared(supabase, user.id, sharedOpts),
            supabase
              .from('group_members')
              .select('group_id')
              .eq('user_id', user.id)
              .then(
                (res: { data: unknown[] | null; error: unknown }) => res,
                (err: unknown) => ({ data: null, error: err })
              ),
          ]);

          const activeCurrency = (settingsData?.default_currency || ledgerData.currency || 'inr').toLowerCase();
          latestCurrencyRef.current = activeCurrency;
          setCurrency(activeCurrency);

          const allDebts: Debt[] = ledgerData.debts;
          const allPayments: Payment[] = ledgerData.payments;
          latestDebtsRef.current = allDebts;

          setDebts(allDebts);
          setPayments(allPayments);
          setSnapshotMs(ledgerData.timestamp || Date.now());
          setHasCompletedFetch(true);

          // Step 2: pending edit suggestions + group details in parallel (non-blocking for core balances)
          await Promise.all([
            fetchSuggestionsForUserDebts(user.id, allDebts, nextForceSuggestions),
            fetchGroupsSummary(user.id, activeCurrency, groupMembershipsRes),
          ]);

          // Auto-heal: settle any active debts whose verified payments have cleared the balance (<= 0.01)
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

          if (pendingRefetchRef.current) {
            pendingRefetchRef.current = false;
            shouldRefetch = true;
            if (pendingForceRef.current) {
              nextMaxAgeMs = 0;
              nextForceSuggestions = true;
              pendingForceRef.current = false;
            } else {
              nextMaxAgeMs = undefined;
              nextForceSuggestions = false;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
      } catch (err) {
        console.error('Error fetching dashboard data:', err);
      } finally {
        setLoading(false);
        isFetchingDashboardRef.current = false;
        pendingRefetchRef.current = false;
        pendingForceRef.current = false;
      }
    },
    [supabase, fetchGroupsSummary, fetchSuggestionsForUserDebts]
  );

  const handleAcceptDebt = async (debtId: string, decision: 'active' | 'declined') => {
    try {
      await respondToDebtAgreement(supabase, debtId, decision);
      toast.success(
        decision === 'active' ? 'Agreement accepted and locked.' : 'Agreement declined.'
      );
      await fetchDashboardData({ maxAgeMs: 0, forceSuggestions: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update debt agreement';
      console.error('Error updating debt:', err);
      toast.error(msg);
    }
  };

  const handleTakeBackPendingDebt = async (debtId: string) => {
    const confirmed = await confirmDialog({
      title: 'Take Back Agreement?',
      message:
        'Cancel this pending transaction request before the counterparty accepts it? This cannot be undone.',
      confirmLabel: 'Take Back',
      cancelLabel: 'Keep Pending',
      variant: 'danger',
    });
    if (!confirmed) return;

    try {
      await cancelPendingDebt(supabase, debtId);
      toast.success('Pending agreement cancelled.');
      await fetchDashboardData({ maxAgeMs: 0, forceSuggestions: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to take back pending agreement';
      console.error('Error taking back pending debt:', err);
      toast.error(msg);
    }
  };

  useEffect(() => {
    const initTimer = setTimeout(() => {
      if (!initialCache) {
        const hydrated = hydrateLedgerFromSession();
        if (hydrated) {
          latestUserIdRef.current = hydrated.userId;
          latestDebtsRef.current = hydrated.debts;
          latestCurrencyRef.current = hydrated.currency;
          setCurrentUserId(hydrated.userId);
          setDebts(hydrated.debts);
          setPayments(hydrated.payments);
          setSnapshotMs(hydrated.timestamp || Date.now());
          setCurrency(hydrated.currency);
          setHasCompletedFetch(true);
          setLoading(false);
          const cachedSug = getPendingSuggestionsCache(hydrated.userId);
          if (cachedSug) setPendingSuggestionsByDebt(cachedSug.data);
        }
      } else {
        const cachedSug = getPendingSuggestionsCache(initialCache.userId);
        if (cachedSug) setPendingSuggestionsByDebt(cachedSug.data);
      }
      void fetchDashboardData();
    }, 0);

    const handleRefresh = () => {
      void fetchDashboardData({ maxAgeMs: 0, forceSuggestions: true });
    };
    const handleRtLedger = () => {
      void fetchDashboardData();
    };
    const handleRtSuggestions = () => {
      const uid = latestUserIdRef.current;
      if (uid) void fetchSuggestionsForUserDebts(uid, latestDebtsRef.current, true);
    };
    const handleRtGroups = () => {
      const uid = latestUserIdRef.current;
      if (uid) void fetchGroupsSummary(uid, latestCurrencyRef.current);
    };

    window.addEventListener('debtsync:refresh', handleRefresh);
    window.addEventListener('debtsync:rt_ledger', handleRtLedger);
    window.addEventListener('debtsync:rt_suggestions', handleRtSuggestions);
    window.addEventListener('debtsync:rt_groups', handleRtGroups);

    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('debtsync:refresh', handleRefresh);
      window.removeEventListener('debtsync:rt_ledger', handleRtLedger);
      window.removeEventListener('debtsync:rt_suggestions', handleRtSuggestions);
      window.removeEventListener('debtsync:rt_groups', handleRtGroups);
    };
  }, [fetchDashboardData, fetchGroupsSummary, fetchSuggestionsForUserDebts, initialCache]);

  const visibleDebts = useMemo(
    () => debts.filter((d) => !d.hidden_by?.includes(currentUserId || '')),
    [debts, currentUserId]
  );

  const hasActiveInterest = totalInterestAccrued > 0 || dailyAccrualRate > 0;

  // Precompute balance map ONCE for all debts using O(1) paymentsByDebt lookup
  const balanceByDebtId = useMemo(() => {
    const map = new Map<string, DebtBalanceCalculation>();
    if (!currentUserId || debts.length === 0) return map;
    const empty: Payment[] = [];
    for (let i = 0; i < debts.length; i++) {
      const d = debts[i];
      if (d.status === 'declined' || d.status === 'purged' || isDebtPurgedByAdmin(d)) {
        continue;
      }
      map.set(
        d.id,
        snapshotMs > 0
          ? calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? empty, snapshotMs)
          : calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? empty)
      );
    }
    return map;
  }, [debts, paymentsByDebt, currentUserId, snapshotMs]);

  // Per-currency active balance breakdown so INR + USD are never naively summed together
  const currencyBreakdown = useMemo(() => {
    const lentByCurrency: Record<string, number> = {};
    const owedByCurrency: Record<string, number> = {};
    const netByCurrency: Record<string, number> = {};
    const primaryCode = (currency || 'inr').toLowerCase();

    if (!currentUserId) {
      return {
        lentByCurrency: { [primaryCode]: totalLent },
        owedByCurrency: { [primaryCode]: totalOwed },
        netByCurrency: { [primaryCode]: netPosition },
      };
    }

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
      const calc = balanceByDebtId.get(d.id);
      if (!calc || calc.currentBalance <= SETTLEMENT_TOLERANCE) continue;

      const code = (d.currency || primaryCode).toLowerCase();
      if (d.lender_id === currentUserId) {
        lentByCurrency[code] = round2((lentByCurrency[code] || 0) + calc.currentBalance);
        netByCurrency[code] = round2((netByCurrency[code] || 0) + calc.currentBalance);
      } else {
        owedByCurrency[code] = round2((owedByCurrency[code] || 0) + calc.currentBalance);
        netByCurrency[code] = round2((netByCurrency[code] || 0) - calc.currentBalance);
      }
    }

    return { lentByCurrency, owedByCurrency, netByCurrency };
  }, [debts, balanceByDebtId, currentUserId, currency, totalLent, totalOwed, netPosition]);

  // Top active friends snapshot (only computed when portfolio has no active interest accrual)
  const activeFriendsSnapshot = useMemo(() => {
    if (!currentUserId || hasActiveInterest) return [];
    const friendMap = new Map<
      string,
      {
        id: string;
        name: string;
        avatarUrl: string | null;
        currency: string;
        net: number;
        count: number;
      }
    >();

    for (const d of visibleDebts) {
      if (d.status !== 'active' && d.status !== 'disputed') {
        continue;
      }
      if (isDebtPurgedByAdmin(d)) continue;
      const calc = balanceByDebtId.get(d.id);
      if (!calc || calc.currentBalance <= SETTLEMENT_TOLERANCE) continue;

      const isLender = d.lender_id === currentUserId;
      const other = isLender ? d.borrower : d.lender;
      const otherId = other?.id || (isLender ? d.borrower_id : d.lender_id);
      const code = (d.currency || currency || 'inr').toLowerCase();
      const key = `${otherId}::${code}`;

      const existing = friendMap.get(key) || {
        id: otherId,
        name: other?.full_name || other?.email || 'Contact',
        avatarUrl: other?.avatar_url || null,
        currency: code,
        net: 0,
        count: 0,
      };
      existing.net = round2(existing.net + (isLender ? calc.currentBalance : -calc.currentBalance));
      existing.count += 1;
      friendMap.set(key, existing);
    }

    return Array.from(friendMap.values())
      .filter((f) => Math.abs(f.net) > SETTLEMENT_TOLERANCE)
      .sort((a, b) => Math.abs(b.net) - Math.abs(a.net))
      .slice(0, 5);
  }, [visibleDebts, balanceByDebtId, currentUserId, currency, hasActiveInterest]);

  const incomingPendingDebts = useMemo(
    () =>
      visibleDebts.filter(
        (d) =>
          d.status === 'pending' &&
          Boolean(d.created_by) &&
          d.created_by !== currentUserId &&
          !isDebtPurgedByAdmin(d)
      ),
    [visibleDebts, currentUserId]
  );

  const incomingEditSuggestions = useMemo(() => {
    if (!currentUserId || inAdminMode) return [];
    return visibleDebts
      .filter(
        (d) =>
          d.status === 'pending' &&
          d.created_by === currentUserId &&
          !isDebtPurgedByAdmin(d) &&
          Boolean(pendingSuggestionsByDebt[d.id])
      )
      .map((d) => ({
        debt: d,
        suggestion: pendingSuggestionsByDebt[d.id],
      }))
      .sort(
        (a, b) =>
          new Date(b.suggestion.created_at).getTime() -
          new Date(a.suggestion.created_at).getTime()
      );
  }, [visibleDebts, currentUserId, pendingSuggestionsByDebt, inAdminMode]);

  const debtsWithUnverifiedRepayments = useMemo(() => {
    if (!currentUserId) return [];
    const empty: Payment[] = [];
    return visibleDebts
      .filter((d) => d.status === 'active' && d.lender_id === currentUserId && !isDebtPurgedByAdmin(d))
      .map((d) => {
        const unverified = (paymentsByDebt.get(d.id) ?? empty).filter(
          (p) => !p.is_verified && !(typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
        );
        return { debt: d, unverifiedPayments: unverified };
      })
      .filter((item) => item.unverifiedPayments.length > 0);
  }, [visibleDebts, paymentsByDebt, currentUserId]);

  const sortedDebts = useMemo(
    () => sortDebtsActiveFirst(visibleDebts, paymentsByDebt, balanceByDebtId),
    [visibleDebts, paymentsByDebt, balanceByDebtId]
  );

  // Precompute top 8 rows' view-models ONCE for both mobile cards and desktop table
  const displayedRowModels = useMemo(() => {
    const empty: Payment[] = [];
    return sortedDebts.slice(0, 8).map((d) => {
      const isLender = d.lender_id === currentUserId;
      const otherPerson = isLender ? d.borrower : d.lender;
      const isPurged = isDebtPurgedByAdmin(d);
      const name = otherPerson?.full_name || otherPerson?.email || (isPurged ? 'Purged Account' : 'Unknown');
      const debtPayments = paymentsByDebt.get(d.id) ?? empty;
      const unverifiedCount = debtPayments.filter(
        (p) => !p.is_verified && !(typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
      ).length;
      const calc = balanceByDebtId.get(d.id) ?? calculateDebtBalance(d, debtPayments);
      const effectiveStatus = getEffectiveDebtStatus(d, debtPayments, calc);
      const dueDateInfo = getDueDateInfo(d.due_date, effectiveStatus, calc.currentBalance);
      const split = parseSplitDetails(d);
      const shareMeta = parseShareMetadata(d.notes);
      const cleanNotes = getCleanDebtNotes(d.notes);
      const isIncoming = d.status === 'pending' && Boolean(d.created_by) && d.created_by !== currentUserId;
      const isOutgoing = d.status === 'pending' && d.created_by === currentUserId;
      return {
        debt: d,
        isLender,
        otherPerson,
        isPurged,
        name,
        debtPayments,
        unverifiedCount,
        calc,
        effectiveStatus,
        dueDateInfo,
        split,
        shareMeta,
        cleanNotes,
        isIncoming,
        isOutgoing,
      };
    });
  }, [sortedDebts, currentUserId, paymentsByDebt, balanceByDebtId]);

  const shouldDisplayFlowGuide =
    showFlowGuide ||
    (hasCompletedFetch && !loading && !isFlowGuideDismissed && visibleDebts.length === 0);

  return (
    <div className="page-enter flex flex-col gap-5 md:gap-6">
      {/* 1. Hero Balance Cards */}
      {loading && visibleDebts.length === 0 ? (
        <SkeletonBalanceCards />
      ) : (
        <BalanceCards
          netPosition={netPosition}
          totalLent={totalLent}
          totalOwed={totalOwed}
          activeLentCount={activeLentCount}
          activeOwedCount={activeOwedCount}
          currency={currency}
          monthlyGrowth={dailyAccrualRate * 30}
          totalInterestAccrued={totalInterestAccrued}
          borrowingInterestAccrued={borrowingInterestAccrued}
          netByCurrency={currencyBreakdown.netByCurrency}
          lentByCurrency={currencyBreakdown.lentByCurrency}
          owedByCurrency={currencyBreakdown.owedByCurrency}
        />
      )}

      {/* 2. Incoming Agreements Awaiting Approval */}
      {incomingPendingDebts.length > 0 && (
        <section className="bg-amber-500/10 border border-amber-500/30 dark:bg-amber-950/25 rounded-2xl p-4 sm:p-5 md:p-6 space-y-3.5 animate-in fade-in duration-300">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-bold text-sm">
              <span className="material-symbols-outlined text-[20px]">notifications_active</span>
              <span>Incoming Agreements Awaiting Approval</span>
            </div>
            <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-500/20 text-amber-900 dark:text-amber-200 shrink-0">
              <span className="font-mono tabular-nums">{incomingPendingDebts.length}</span> Pending
            </span>
          </div>

          <div className="space-y-3">
            {incomingPendingDebts.map((d) => {
              const isLender = d.lender_id === currentUserId;
              const counterparty = isLender ? d.borrower : d.lender;
              const name = counterparty?.full_name || counterparty?.email || 'Counterparty';
              const split = parseSplitDetails(d);
              const cleanNotes = getCleanDebtNotes(d.notes);
              const otherParticipants = split?.participants.filter((p) => p.userId !== currentUserId) || [];

              return (
                <div
                  key={d.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedDebtForDetail(d)}
                  onKeyDown={(e) => handleRowKeyDown(e, () => setSelectedDebtForDetail(d))}
                  className="bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container-low)] p-4 rounded-xl border border-[var(--outline-variant)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <Avatar src={counterparty?.avatar_url} name={name} size="md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-0.5">
                        <span className="font-heading font-bold text-sm text-[var(--on-surface)]">
                          {name}
                        </span>
                        {split ? (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25 flex items-center gap-1">
                            <span className="material-symbols-outlined text-[13px]">call_split</span>
                            <span>Split: {split.title}</span>
                          </span>
                        ) : (
                          <span className="text-xs text-[var(--on-surface-variant)]">recorded a transaction:</span>
                        )}
                      </div>

                      <div className="text-xs text-[var(--on-surface-variant)] mt-0.5 leading-relaxed">
                        {isLender ? 'You Lent' : 'You Borrowed'}:{' '}
                        <strong className="font-heading tabular-nums text-[var(--on-surface)] text-sm">
                          {formatCurrency(d.principal, d.currency || currency)}
                        </strong>
                        {split && (
                          <span className="text-[var(--primary)] font-semibold ml-1.5">
                            (Bill:{' '}
                            <span className="font-mono tabular-nums">
                              {formatCurrency(split.totalAmount, split.currency)}
                            </span>{' '}
                            among {split.participants.length})
                          </span>
                        )}
                        {d.interest_type && d.interest_type !== 'none' && d.interest_rate ? (
                          <>
                            {' • '}
                            <span className="text-amber-700 dark:text-amber-400 font-semibold">
                              <span className="font-mono tabular-nums">{d.interest_rate}%</span> {d.interest_type} APR
                            </span>
                          </>
                        ) : !split ? (
                          <>
                            {' • '}
                            {d.interest_type === 'none'
                              ? '0% Interest-Free'
                              : `${d.interest_rate}% ${d.interest_type}`}
                          </>
                        ) : null}
                        {cleanNotes ? ` • "${cleanNotes}"` : ''}
                      </div>

                      {split && otherParticipants.length > 0 && (
                        <div className="mt-2 flex items-center gap-1.5 flex-wrap text-[11px] text-[var(--on-surface-variant)]">
                          <span className="text-[var(--outline)]">Split with:</span>
                          {split.participants.map((pt) => (
                            <span
                              key={pt.userId}
                              className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${
                                pt.userId === currentUserId
                                  ? 'bg-[var(--primary)]/15 text-[var(--primary)] font-bold'
                                  : pt.isPayer
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                  : 'bg-[var(--surface-container-high)] text-[var(--on-surface)]'
                              }`}
                            >
                              {pt.name} {pt.userId === currentUserId ? '(You)' : pt.isPayer ? '(Paid)' : ''}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-2 self-end sm:self-auto flex-wrap shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => handleAcceptDebt(d.id, 'declined')}
                      className="min-h-[40px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl border border-[var(--error)]/30 text-[var(--error)] text-xs font-bold hover:bg-[var(--error)]/10 transition-colors cursor-pointer"
                    >
                      Decline
                    </button>
                    <button
                      type="button"
                      onClick={() => handleAcceptDebt(d.id, 'active')}
                      className="min-h-[40px] sm:min-h-[36px] px-4 py-1.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs flex items-center gap-1 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">check</span>
                      <span>Accept Agreement</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 2b. Incoming Edit Suggestions on Owner's Pending Agreements */}
      {!inAdminMode && incomingEditSuggestions.length > 0 && (
        <section className="bg-[var(--primary)]/8 border border-[var(--primary)]/30 rounded-2xl p-4 sm:p-5 md:p-6 space-y-3 animate-in fade-in duration-300">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[var(--primary)] font-bold text-sm">
              <span className="material-symbols-outlined text-[20px]">edit_note</span>
              <span>Suggested Edits to Review</span>
            </div>
            <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] shrink-0">
              <span className="font-mono tabular-nums">{incomingEditSuggestions.length}</span> Pending
            </span>
          </div>

          <div className="space-y-2.5">
            {incomingEditSuggestions.map(({ debt: d, suggestion }) => {
              const isLender = d.lender_id === currentUserId;
              const counterparty = isLender ? d.borrower : d.lender;
              const name = counterparty?.full_name || counterparty?.email || 'Counterparty';
              const diffs = getSuggestionDiffsFromRecord(d, suggestion);

              return (
                <div
                  key={`sug-${suggestion.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedDebtForDetail(d)}
                  onKeyDown={(e) => handleRowKeyDown(e, () => setSelectedDebtForDetail(d))}
                  className="bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container-low)] p-4 rounded-xl border border-[var(--primary)]/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <Avatar src={counterparty?.avatar_url} name={name} size="md" />
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[var(--on-surface)] truncate">
                        {name} proposed changes
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--on-surface-variant)] mt-1">
                        {diffs.slice(0, 3).map((diff) => (
                          <span key={diff.field} className="inline-flex items-baseline gap-1">
                            <span className="font-semibold">{diff.label}:</span>
                            <span className="line-through opacity-70 font-mono tabular-nums">
                              {diff.before}
                            </span>
                            <span className="text-[var(--primary)] font-bold font-mono tabular-nums">
                              → {diff.after}
                            </span>
                          </span>
                        ))}
                        {diffs.length > 3 && (
                          <span className="text-[11px] font-medium">
                            +{diffs.length - 3} more
                          </span>
                        )}
                      </div>
                      {suggestion.reason && (
                        <p className="text-xs text-[var(--on-surface-variant)] italic mt-1 line-clamp-1">
                          &ldquo;{suggestion.reason}&rdquo;
                        </p>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      triggerHaptic('light');
                      setSelectedDebtForDetail(d);
                    }}
                    className="min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs flex items-center justify-center gap-1.5 shrink-0 self-end sm:self-auto cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">rate_review</span>
                    <span>Review Update</span>
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 3. Repayments Awaiting Lender Verification */}
      {debtsWithUnverifiedRepayments.length > 0 && (
        <section className="bg-emerald-500/10 border border-emerald-500/30 dark:bg-emerald-950/25 rounded-2xl p-4 sm:p-5 md:p-6 space-y-3.5 animate-in fade-in duration-300">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-sm">
              <span className="material-symbols-outlined text-[20px]">verified</span>
              <span>Repayments Awaiting Your Verification</span>
            </div>
            <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-900 dark:text-emerald-200">
              <span className="font-mono tabular-nums">
                {debtsWithUnverifiedRepayments.reduce((acc, item) => acc + item.unverifiedPayments.length, 0)}
              </span>{' '}
              Logged
            </span>
          </div>
          <p className="text-xs text-[var(--on-surface-variant)]">
            A borrower logged a repayment toward your loan. Confirm receipt in your bank or UPI app and verify below to deduct the balance.
          </p>

          <div className="space-y-2.5">
            {debtsWithUnverifiedRepayments.map(({ debt: d, unverifiedPayments }) => {
              const borrower = d.borrower;
              const name = borrower?.full_name || borrower?.email || 'Borrower';
              const totalClaimed = unverifiedPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
              const latestPayment = unverifiedPayments[0];

              return (
                <div
                  key={d.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedDebtForDetail(d)}
                  onKeyDown={(e) => handleRowKeyDown(e, () => setSelectedDebtForDetail(d))}
                  className="bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container-low)] p-4 rounded-xl border border-emerald-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar src={borrower?.avatar_url} name={name} size="md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-heading font-bold text-sm text-[var(--on-surface)]">{name}</span>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                          Sent{' '}
                          <span className="font-mono tabular-nums">
                            {formatCurrency(totalClaimed, d.currency || currency)}
                          </span>
                        </span>
                      </div>
                      <p className="text-xs text-[var(--on-surface-variant)] mt-0.5 truncate">
                        Original loan:{' '}
                        <span className="font-mono tabular-nums">
                          {formatCurrency(d.principal, d.currency || currency)}
                        </span>
                        {latestPayment?.note ? ` • "${latestPayment.note}"` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 self-end sm:self-auto shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => setSelectedDebtForDetail(d)}
                      className="min-h-[40px] sm:min-h-[36px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[16px]">fact_check</span>
                      <span>Review &amp; Verify</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 3b. Groups & Projects Quick-Access Strip */}
      {!inAdminMode && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2 px-0.5 md:px-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">
                groups
              </span>
              <h3 className="font-heading text-base md:text-lg font-bold text-[var(--on-surface)] truncate">
                Groups &amp; Projects
              </h3>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Link
                href="/groups"
                className="min-h-[36px] px-2.5 py-1.5 rounded-xl text-xs font-bold text-[var(--primary)] hover:bg-[var(--primary)]/10 transition-colors flex items-center gap-0.5"
              >
                <span>View all</span>
                <span className="material-symbols-outlined text-[15px]">chevron_right</span>
              </Link>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  window.dispatchEvent(new CustomEvent('debtsync:open_create_group'));
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--primary)]/12 hover:bg-[var(--primary)]/20 text-[var(--primary)] border border-[var(--primary)]/25 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer active:scale-[0.98]"
              >
                <span className="material-symbols-outlined text-[16px]">add</span>
                <span>New Group</span>
              </button>
            </div>
          </div>

          {userGroups.length > 0 ? (
            <div className="flex overflow-x-auto snap-x snap-mandatory no-scrollbar gap-3 pb-1 -mx-4 px-4 sm:mx-0 sm:px-0 sm:pb-0 sm:grid sm:grid-cols-3">
              {userGroups.map((group) => {
                const meta = GROUP_CATEGORY_META[group.category] || GROUP_CATEGORY_META.other;
                return (
                  <Link
                    key={group.id}
                    href={`/groups/detail?id=${group.id}`}
                    className="w-[72vw] max-w-[260px] shrink-0 snap-start sm:w-auto sm:max-w-none p-4 rounded-2xl bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 shadow-xs transition-all flex items-center justify-between gap-3 active:scale-[0.985]"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                        <span className="material-symbols-outlined text-[20px]">{meta.icon}</span>
                      </div>
                      <div className="min-w-0">
                        <div className="font-heading font-bold text-sm text-[var(--on-surface)] truncate">
                          {group.name}
                        </div>
                        <div className="text-[11px] text-[var(--on-surface-variant)] truncate">
                          {meta.label} •{' '}
                          <span className="font-mono tabular-nums">{group.memberCount}</span>{' '}
                          {group.memberCount === 1 ? 'member' : 'members'}
                        </div>
                      </div>
                    </div>

                    {group.pendingVotesCount > 0 ? (
                      <span className="px-2 py-1 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30 text-[10px] font-bold font-mono tabular-nums shrink-0">
                        {group.pendingVotesCount} vote{group.pendingVotesCount === 1 ? '' : 's'}
                      </span>
                    ) : (
                      <span className="material-symbols-outlined text-[18px] text-[var(--on-surface-variant)] shrink-0">
                        chevron_right
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          ) : groupsLoaded ? (
            <div className="p-4 sm:p-5 rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[22px]">diversity_3</span>
                </div>
                <div className="min-w-0">
                  <p className="font-heading font-bold text-sm text-[var(--on-surface)]">
                    Split trips, roommates &amp; projects together
                  </p>
                  <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                    Create a shared group with receipt tracking, consensus approvals, and smart settle-ups.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  window.dispatchEvent(new CustomEvent('debtsync:open_create_group'));
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[17px]">group_add</span>
                <span>Create First Group</span>
              </button>
            </div>
          ) : null}
        </section>
      )}

      {/* 4. Interactive 4-Stage Bilateral Workflow Guide */}
      {shouldDisplayFlowGuide && (
        <section className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 md:p-6 border border-[var(--primary)]/25 shadow-xs relative overflow-hidden">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[18px]">route</span>
              </div>
              <div>
                <h3 className="font-heading text-sm md:text-base font-bold text-[var(--on-surface)]">
                  How DebtSync Bilateral Ledger Works
                </h3>
                <p className="text-xs text-[var(--on-surface-variant)]">
                  Zero-dispute peer-to-peer agreements in 4 transparent steps
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => toggleFlowGuide(false)}
              className="min-h-[36px] px-3 py-1 rounded-lg text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors flex items-center gap-1 cursor-pointer shrink-0"
              title="Dismiss workflow guide"
            >
              <span>Got it</span>
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          </div>

          <div className="flex overflow-x-auto snap-x snap-mandatory no-scrollbar gap-3 -mx-5 px-5 pb-1 sm:mx-0 sm:px-0 sm:pb-0 sm:grid sm:grid-cols-2 lg:grid-cols-4">
            <div className="w-[78vw] max-w-[260px] shrink-0 snap-start sm:w-auto sm:max-w-none p-3.5 rounded-xl bg-[var(--surface-container-low)]/70 border border-[var(--outline-variant)]/20 flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-400">
                  Step 1 • Propose
                </span>
                <span className="material-symbols-outlined text-[18px] text-amber-500">post_add</span>
              </div>
              <p className="font-heading font-bold text-xs text-[var(--on-surface)] mt-0.5">
                Log Loan or Split Bill
              </p>
              <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                Tap <strong>Record Debt / Loan</strong> to log a loan, borrowing, or split bill. It starts as <strong>Pending</strong>.
              </p>
            </div>

            <div className="w-[78vw] max-w-[260px] shrink-0 snap-start sm:w-auto sm:max-w-none p-3.5 rounded-xl bg-[var(--surface-container-low)]/70 border border-[var(--outline-variant)]/20 flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-500/15 text-blue-700 dark:text-blue-400">
                  Step 2 • Lock
                </span>
                <span className="material-symbols-outlined text-[18px] text-blue-500">handshake</span>
              </div>
              <p className="font-heading font-bold text-xs text-[var(--on-surface)] mt-0.5">
                Counterparty Accepts
              </p>
              <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                The other party reviews and clicks <strong>Accept</strong>. Once accepted, terms lock in as <strong>Active</strong>.
              </p>
            </div>

            <div className="w-[78vw] max-w-[260px] shrink-0 snap-start sm:w-auto sm:max-w-none p-3.5 rounded-xl bg-[var(--surface-container-low)]/70 border border-[var(--outline-variant)]/20 flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-500/15 text-purple-700 dark:text-purple-400">
                  Step 3 • Repay
                </span>
                <span className="material-symbols-outlined text-[18px] text-purple-500">qr_code_2</span>
              </div>
              <p className="font-heading font-bold text-xs text-[var(--on-surface)] mt-0.5">
                Pay via Direct UPI or Cash
              </p>
              <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                Borrower pays directly to the lender&apos;s UPI ID or bank account (0% fees) and logs the repayment.
              </p>
            </div>

            <div className="w-[78vw] max-w-[260px] shrink-0 snap-start sm:w-auto sm:max-w-none p-3.5 rounded-xl bg-[var(--surface-container-low)]/70 border border-[var(--outline-variant)]/20 flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                  Step 4 • Verify
                </span>
                <span className="material-symbols-outlined text-[18px] text-emerald-500">verified</span>
              </div>
              <p className="font-heading font-bold text-xs text-[var(--on-surface)] mt-0.5">
                Lender Verifies Receipt
              </p>
              <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                Lender confirms receipt in 1 tap. The balance updates automatically and marks the contract <strong>Settled</strong>.
              </p>
            </div>
          </div>
        </section>
      )}

      {/* 5. Active Transactions (unboxed on mobile to avoid double-nested cards) */}
      <section className="md:bg-[var(--surface-container-lowest)] md:rounded-2xl md:p-6 lg:p-7 md:border md:border-[var(--outline-variant)]/30 md:shadow-sm">
        <div className="flex justify-between items-center mb-3.5 md:mb-5 flex-wrap gap-2 px-0.5 md:px-0">
          <div>
            <h3 className="font-heading text-lg md:text-xl font-bold text-[var(--on-surface)]">
              Active Transactions
            </h3>
            <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
              Open any record for details, reminders &amp; history — or pay and verify right from the row
            </p>
          </div>

          <div className="flex items-center gap-2">
            {!shouldDisplayFlowGuide && (
              <button
                type="button"
                onClick={() => toggleFlowGuide(true)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--outline-variant)]/30 text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--primary)] hover:border-[var(--primary)]/40 transition-colors flex items-center gap-1 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[15px]">help</span>
                <span>How It Works</span>
              </button>
            )}
            <Link
              href="/transactions"
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-xs font-bold text-[var(--primary)] transition-colors flex items-center gap-1"
            >
              <span>
                All (<span className="font-mono tabular-nums">{visibleDebts.length}</span>)
              </span>
              <span className="material-symbols-outlined text-[15px]">chevron_right</span>
            </Link>
          </div>
        </div>

        {loading && visibleDebts.length === 0 ? (
          <SkeletonTableRows rows={5} />
        ) : visibleDebts.length === 0 ? (
          <div className="py-12 text-center">
            <div className="w-12 h-12 rounded-full bg-[var(--surface-container)] flex items-center justify-center mx-auto mb-3 text-[var(--on-surface-variant)]">
              <span className="material-symbols-outlined text-2xl">receipt_long</span>
            </div>
            <p className="font-heading font-semibold text-sm text-[var(--on-surface)]">
              No active debts recorded yet
            </p>
            <p className="text-xs text-[var(--on-surface-variant)] mt-1">
              Record a peer-to-peer loan or split a group expense to get started
            </p>
            <div className="mt-5 flex items-center justify-center gap-2.5 flex-wrap">
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_record_modal'))}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[17px]">add_circle</span>
                <span>Record Debt / Loan</span>
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_split_modal'))}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[17px] text-[var(--primary)]">call_split</span>
                <span>Split a Bill</span>
              </button>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_add_person'))}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[17px] text-[var(--secondary)]">person_add</span>
                <span>Add Person</span>
              </button>
            </div>
          </div>
        ) : (
          <div>
            {/* Mobile Card List (< md) */}
            <div className="md:hidden space-y-3">
              {displayedRowModels.map(({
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
                isIncoming,
                isOutgoing,
              }) => {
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
                            {isPurged && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30 flex items-center gap-0.5 shrink-0"
                                title="Transaction purged by administrator"
                              >
                                <span className="material-symbols-outlined text-[11px]">admin_panel_settings</span>
                                <span>Purged</span>
                              </span>
                            )}
                            {split && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/20 flex items-center gap-0.5 shrink-0">
                                <span className="material-symbols-outlined text-[11px]">call_split</span>
                                <span>{split.title}</span>
                              </span>
                            )}
                            {shareMeta?.globalEnabled && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[10px] text-[var(--on-surface-variant)] bg-[var(--surface-container-high)]/70 border border-[var(--outline-variant)]/25 flex items-center gap-0.5 shrink-0"
                                title="Global public link enabled"
                              >
                                <span className="material-symbols-outlined text-[11px]">public</span>
                                <span>Public</span>
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[var(--on-surface-variant)] truncate">
                            {otherPerson?.email}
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
                            <span>{isLender ? 'Verify Payment' : 'Pending Check'}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 pt-3 border-t border-[var(--outline-variant)]/15 flex items-center justify-between gap-2">
                      <div className="min-w-0">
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
                        <div className="text-xs text-[var(--on-surface-variant)] mt-0.5 truncate">
                          <span className={`font-mono tabular-nums ${d.status === 'declined' || isPurged ? 'line-through' : ''}`}>
                            {formatCurrency(d.principal, d.currency || currency)}
                          </span>
                          {' • '}
                          {d.interest_type === 'none' ? '0% Free' : `${d.interest_rate}% ${d.interest_type}`}
                          {cleanNotes ? ` • "${cleanNotes}"` : ''}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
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

                    {/* Mobile Action Footer: 1 contextual CTA + subtle trailing chevron */}
                    <div
                      className="mt-3 pt-2.5 border-t border-[var(--outline-variant)]/15 flex items-center justify-between gap-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isPurged && (
                          <a
                            href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${d.id}`}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-400 text-xs font-bold flex items-center gap-1 transition-colors active:scale-[0.98]"
                          >
                            <span className="material-symbols-outlined text-[14px]">mail</span>
                            <span>Support</span>
                          </a>
                        )}

                        {isIncoming && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleAcceptDebt(d.id, 'declined')}
                              className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--error)]/30 text-[var(--error)] text-xs font-bold hover:bg-[var(--error)]/10 cursor-pointer active:scale-[0.98]"
                            >
                              Decline
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAcceptDebt(d.id, 'active')}
                              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 shadow-xs cursor-pointer active:scale-[0.98]"
                            >
                              Accept
                            </button>
                          </>
                        )}

                        {isOutgoing && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleTakeBackPendingDebt(d.id)}
                              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/25 text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer active:scale-[0.98]"
                            >
                              <span className="material-symbols-outlined text-[14px]">undo</span>
                              <span>Take Back</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedDebtForEdit(d)}
                              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer active:scale-[0.98]"
                            >
                              <span className="material-symbols-outlined text-[14px]">edit</span>
                              <span>Edit</span>
                            </button>
                          </>
                        )}

                        {!isPurged && !isIncoming && !isOutgoing && effectiveStatus === 'active' && calc.currentBalance > 0 && (
                          isLender && unverifiedCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => setSelectedDebtForDetail(d)}
                              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 shadow-xs transition-colors cursor-pointer active:scale-[0.98]"
                            >
                              <span className="material-symbols-outlined text-[15px]">fact_check</span>
                              <span>Verify</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setActiveDebtForPayment({ debt: d, balance: calc.currentBalance })}
                              className={`min-h-[40px] px-3.5 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 shadow-xs transition-opacity hover:opacity-90 cursor-pointer active:scale-[0.98] ${
                                !isLender
                                  ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                                  : 'bg-[var(--secondary)] text-[var(--on-secondary)]'
                              }`}
                            >
                              <span className="material-symbols-outlined text-[15px]">payments</span>
                              <span>{!isLender ? 'Pay' : 'Record Pay'}</span>
                            </button>
                          )
                        )}

                        {!isPurged && !isIncoming && !isOutgoing && !(effectiveStatus === 'active' && calc.currentBalance > 0) && (
                          <span className="text-xs font-medium text-[var(--on-surface-variant)]">
                            Tap for details
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => setSelectedDebtForDetail(d)}
                        aria-label="Open transaction details"
                        className="w-9 h-9 rounded-xl flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--primary)] shrink-0 cursor-pointer active:scale-90 native-tap"
                      >
                        <span className="material-symbols-outlined text-[20px]">chevron_right</span>
                      </button>
                    </div>
                  </div>
                );
              })}

              {sortedDebts.length > 8 && (
                <Link
                  href="/transactions"
                  className="flex items-center justify-center min-h-[44px] w-full py-3 rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-xs font-bold text-[var(--primary)] transition-colors"
                >
                  View All <span className="font-mono tabular-nums mx-1">{sortedDebts.length}</span> Transactions →
                </Link>
              )}
            </div>

            {/* Desktop Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--outline-variant)]/20 text-xs text-[var(--on-surface-variant)] uppercase tracking-wider">
                    <th className="pb-3 font-semibold">Counterparty</th>
                    <th className="pb-3 font-semibold">Role</th>
                    <th className="pb-3 font-semibold">Terms</th>
                    <th className="pb-3 font-semibold">Balance</th>
                    <th className="pb-3 font-semibold">Status</th>
                    <th className="pb-3 font-semibold text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-variant)]/10">
                  {displayedRowModels.map(({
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
                    isIncoming,
                    isOutgoing,
                  }) => {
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
                            : 'hover:bg-[var(--surface-container-low)]/55'
                        }`}
                      >
                        <td className="py-4 pr-3">
                          <Link
                            href={`/directory/detail?id=${otherPerson?.id || d.id}`}
                            onClick={(e) => e.stopPropagation()}
                            className="flex items-center gap-3 hover:opacity-90 group cursor-pointer"
                            title={`View ${name}'s contact ledger`}
                          >
                            <Avatar src={otherPerson?.avatar_url} name={name} size="sm" />
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline transition-colors flex items-center gap-1.5 flex-wrap">
                                <span>{name}</span>
                                {isPurged && (
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30 flex items-center gap-0.5"
                                    title="Transaction purged by administrator"
                                  >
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
                                  <span
                                    className="px-1.5 py-0.5 rounded text-[10px] text-[var(--on-surface-variant)] bg-[var(--surface-container-high)]/70 border border-[var(--outline-variant)]/25 flex items-center gap-0.5"
                                    title="Global public link enabled"
                                  >
                                    <span className="material-symbols-outlined text-[11px]">public</span>
                                    <span>Public</span>
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-[var(--on-surface-variant)] truncate max-w-[260px]">
                                {otherPerson?.email} {cleanNotes ? `• "${cleanNotes}"` : ''}
                              </div>
                            </div>
                          </Link>
                        </td>

                        <td className="py-4 pr-3">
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

                        <td className="py-4 pr-3 text-xs text-[var(--on-surface-variant)]">
                          {isPurged || d.status === 'declined' ? (
                            <span className="line-through">
                              {d.interest_type === 'none' ? '0% Free' : `${d.interest_rate}% ${d.interest_type}`}
                            </span>
                          ) : d.interest_type === 'none' ? (
                            <span>0% Interest-Free</span>
                          ) : (
                            <span>
                              <span className="font-mono tabular-nums font-medium">{d.interest_rate}%</span> {d.interest_type} ({d.compound_freq || 'yr'})
                            </span>
                          )}
                        </td>

                        <td className="py-4 pr-3 font-heading tabular-nums font-bold text-sm text-[var(--on-surface)]">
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
                          <div className="flex items-center justify-end gap-1.5">
                            {isPurged && (
                              <a
                                href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${d.id}`}
                                className="min-h-[34px] px-2.5 py-1 rounded-lg border border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400 hover:bg-red-500/20 text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              >
                                <span className="material-symbols-outlined text-[14px]">mail</span>
                                <span>Support</span>
                              </a>
                            )}

                            {!isPurged && effectiveStatus === 'active' && calc.currentBalance > 0 && (
                              isLender && unverifiedCount > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => setSelectedDebtForDetail(d)}
                                  className="min-h-[34px] px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap shadow-xs"
                                >
                                  <span className="material-symbols-outlined text-[14px]">fact_check</span>
                                  <span>Verify</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setActiveDebtForPayment({ debt: d, balance: calc.currentBalance })}
                                  className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-bold transition-opacity hover:opacity-90 flex items-center gap-1 cursor-pointer whitespace-nowrap shadow-xs ${
                                    !isLender
                                      ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                                      : 'bg-[var(--secondary)] text-[var(--on-secondary)]'
                                  }`}
                                >
                                  <span className="material-symbols-outlined text-[14px]">payments</span>
                                  <span>{!isLender ? 'Pay' : 'Record Pay'}</span>
                                </button>
                              )
                            )}

                            {isIncoming ? (
                              <button
                                type="button"
                                onClick={() => handleAcceptDebt(d.id, 'active')}
                                className="min-h-[34px] px-3 py-1 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 shadow-xs cursor-pointer whitespace-nowrap"
                              >
                                Accept
                              </button>
                            ) : isOutgoing ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleTakeBackPendingDebt(d.id)}
                                  className="min-h-[34px] px-2.5 py-1 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/25 text-xs font-bold transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                                >
                                  <span className="material-symbols-outlined text-[14px]">undo</span>
                                  <span>Take Back</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setSelectedDebtForEdit(d)}
                                  className="min-h-[34px] px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-xs font-bold transition-colors cursor-pointer flex items-center gap-1 whitespace-nowrap"
                                >
                                  <span className="material-symbols-outlined text-[14px]">edit</span>
                                  <span>Edit</span>
                                </button>
                              </>
                            ) : null}

                            <button
                              type="button"
                              onClick={() => setSelectedDebtForDetail(d)}
                              className="min-h-[34px] px-3 py-1 rounded-lg bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-[var(--primary)] text-xs font-bold transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <span className="material-symbols-outlined text-[14px]">receipt_long</span>
                              <span>Details</span>
                            </button>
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
      </section>

      {/* 6. Cashflow Chart + Conditional Interest Engine or Active Friends Snapshot */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2">
          <CashflowChart
            debts={debts}
            payments={payments}
            currentUserId={currentUserId}
            currency={currency}
          />
        </div>

        <div className="lg:col-span-1">
          {hasActiveInterest ? (
            <LiveTicker
              totalInterestAccrued={totalInterestAccrued}
              dailyRate={dailyAccrualRate}
              currency={currency}
              lendingInterestTotal={totalInterestAccrued}
              borrowingInterestTotal={borrowingInterestAccrued}
            />
          ) : (
            <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-5 sm:p-6 border border-[var(--outline-variant)]/30 shadow-sm h-full flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2 mb-4">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                      <span className="material-symbols-outlined text-[18px]">group</span>
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-heading text-base font-bold text-[var(--on-surface)] truncate">
                        Active Balances by Friend
                      </h3>
                      <p className="text-xs text-[var(--on-surface-variant)] truncate">
                        Quick snapshot of open ledgers
                      </p>
                    </div>
                  </div>
                </div>

                {activeFriendsSnapshot.length === 0 ? (
                  <div className="py-10 text-center">
                    <div className="w-11 h-11 rounded-full bg-[var(--surface-container)] text-[var(--on-surface-variant)] flex items-center justify-center mx-auto mb-2.5">
                      <span className="material-symbols-outlined text-[22px]">check_circle</span>
                    </div>
                    <p className="text-sm font-semibold text-[var(--on-surface)]">All settled up</p>
                    <p className="text-xs text-[var(--on-surface-variant)] mt-1">
                      No open balances with friends right now.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {activeFriendsSnapshot.map((friend) => {
                      const owesYou = friend.net > 0;
                      return (
                        <Link
                          key={`${friend.id}-${friend.currency}`}
                          href={`/directory/detail?id=${friend.id}`}
                          className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--surface-container-low)]/70 hover:bg-[var(--surface-container)] border border-[var(--outline-variant)]/20 transition-colors min-h-[56px]"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <Avatar src={friend.avatarUrl} name={friend.name} size="sm" />
                            <div className="min-w-0">
                              <div className="font-semibold text-sm text-[var(--on-surface)] truncate">
                                {friend.name}
                              </div>
                              <div className="text-[11px] text-[var(--on-surface-variant)]">
                                {owesYou ? 'Owes you' : 'You owe'} •{' '}
                                <span className="font-mono tabular-nums">{friend.count}</span>{' '}
                                {friend.count === 1 ? 'entry' : 'entries'}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`font-heading tabular-nums text-sm font-bold shrink-0 ${
                              owesYou ? 'text-[var(--secondary)]' : 'text-[var(--error)]'
                            }`}
                          >
                            {owesYou ? '+' : ''}
                            {formatCurrency(friend.net, friend.currency)}
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="mt-5 pt-3.5 border-t border-[var(--outline-variant)]/20 flex items-center justify-between text-xs">
                <span className="text-[var(--on-surface-variant)]">0% interest portfolio</span>
                <Link
                  href="/directory"
                  className="font-bold text-[var(--primary)] hover:underline flex items-center gap-0.5 min-h-[36px]"
                >
                  <span>People Directory</span>
                  <span className="material-symbols-outlined text-[15px]">chevron_right</span>
                </Link>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Modals */}
      {activeDebtForPayment && (
        <PaymentModal
          isOpen={Boolean(activeDebtForPayment)}
          debt={activeDebtForPayment.debt}
          currentBalance={activeDebtForPayment.balance}
          onClose={() => setActiveDebtForPayment(null)}
          onPaymentRecorded={() => void fetchDashboardData({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}

      {selectedDebtForDetail && (
        <DebtDetailModal
          isOpen={Boolean(selectedDebtForDetail)}
          debt={selectedDebtForDetail}
          currentUserId={currentUserId || ''}
          currency={currency}
          onClose={() => setSelectedDebtForDetail(null)}
          onDebtUpdated={() => void fetchDashboardData({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}

      {selectedDebtForEdit && (
        <EditPendingDebtModal
          isOpen={Boolean(selectedDebtForEdit)}
          debt={selectedDebtForEdit}
          onClose={() => setSelectedDebtForEdit(null)}
          onDebtUpdated={() => void fetchDashboardData({ maxAgeMs: 0, forceSuggestions: true })}
        />
      )}
    </div>
  );
}
