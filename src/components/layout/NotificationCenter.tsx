'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import { Avatar } from '../ui/Avatar';
import { useToast } from '../ui/ToastProvider';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';
import { triggerHaptic } from '@/lib/utils/haptics';
import { formatCurrency } from '@/lib/utils/currency';
import { calculateDebtBalance } from '@/lib/utils/interest';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import {
  getNotificationPermission,
  requestNotificationPermission,
  sendWebNotification,
} from '@/lib/utils/web-notifications';
import { subscribeToPush, syncPushSubscription } from '@/lib/utils/push-notifications';
import { formatPaymentMethodDisplay } from '@/lib/utils/upi-link';
import { respondToDebtAgreement } from '@/lib/utils/debt-acceptance';
import { invalidateCooldownCache } from '@/lib/utils/debt-cooldown';
import { invalidateLedgerCache, fetchLedgerShared } from '@/lib/stores/ledger-store';
import {
  parseSplitDetails,
  parseShareMetadata,
  getCleanDebtNotes,
  buildDebtNotesWithMetadata,
} from '@/lib/utils/split-bills';
import {
  fetchPendingSuggestionsForDebts,
  respondToDebtEditSuggestion,
  isMissingMigrationError,
  getSuggestionDiffsFromRecord,
} from '@/lib/utils/debt-edit-suggestions';
import { useViewMode } from '@/lib/hooks/useViewMode';
import type { Debt, DebtEditSuggestion, GroupCategory, Payment } from '@/lib/types/database';

interface IncomingDebtRequest {
  id: string;
  principal: number;
  currency: string;
  interest_type: string;
  interest_rate: number | null;
  notes: string | null;
  created_at: string;
  lender_id: string;
  borrower_id: string;
  counterparty: {
    id: string;
    full_name: string;
    email: string;
    avatar_url: string | null;
  };
  /** User's role on the debt: 'lent' means user is lender (counterparty wants to borrow); 'borrowed' means user is borrower (counterparty sent a loan) */
  direction: 'lent' | 'borrowed';
}

interface IncomingContactRequest {
  id: string;
  created_at: string;
  sender: {
    id: string;
    full_name: string;
    email: string;
    avatar_url: string | null;
  };
}

interface PendingRepayment {
  id: string;
  debt_id: string;
  debtLabel: string;
  debtPrincipal: number;
  debtInterestRate: number;
  amount: number;
  currency: string;
  note: string | null;
  payment_method?: string | null;
  transaction_ref?: string | null;
  created_at: string;
  payer: {
    id: string;
    full_name: string;
    email: string;
    avatar_url: string | null;
  };
}

interface GlobalShareAlert {
  debtId: string;
  principal: number;
  currency: string;
  notes: string | null;
  enabledBy: string;
  enabledByName: string;
  enabledAt: string;
  counterparty: {
    id: string;
    full_name: string;
    email: string;
    avatar_url: string | null;
  };
}

interface IncomingEditSuggestion {
  suggestion: DebtEditSuggestion;
  debt: Debt;
  suggester: {
    id: string;
    full_name: string;
    email: string;
    avatar_url: string | null;
  };
}

interface PendingGroupVote {
  expenseId: string;
  groupId: string;
  groupName: string;
  groupCategory: GroupCategory;
  title: string;
  amount: number;
  currency: string;
  createdAt: string;
}

interface RawProfileJoin {
  id?: string | null;
  full_name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
}

interface RawContactRequestRow {
  id: string;
  created_at: string;
  sender?: RawProfileJoin | RawProfileJoin[] | null;
}

interface RawGroupMembershipRow {
  group_id: string;
}

interface RawGroupMetaRow {
  id: string;
  name: string;
  category: GroupCategory;
}

interface RawPendingGroupExpenseRow {
  id: string;
  group_id: string;
  paid_by: string;
  title: string;
  amount: number | string;
  currency: string;
  created_at: string;
}

interface RawGroupVoteRow {
  expense_id: string;
}

function unwrapProfile(p: RawProfileJoin | RawProfileJoin[] | null | undefined): RawProfileJoin | null {
  if (!p) return null;
  return Array.isArray(p) ? p[0] || null : p;
}

const NOTIF_PERMISSION_EVENT = 'debtsync:notification_permission_change';

function subscribeNotificationPermission(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(NOTIF_PERMISSION_EVENT, callback);
  return () => window.removeEventListener(NOTIF_PERMISSION_EVENT, callback);
}

interface SharedNotificationState {
  debtRequests: IncomingDebtRequest[];
  contactRequests: IncomingContactRequest[];
  pendingRepayments: PendingRepayment[];
  globalShareAlerts: GlobalShareAlert[];
  editSuggestions: IncomingEditSuggestion[];
  pendingGroupVotes: PendingGroupVote[];
  lastFetchedAt: number;
}

const EMPTY_NOTIFICATION_STATE: SharedNotificationState = {
  debtRequests: [],
  contactRequests: [],
  pendingRepayments: [],
  globalShareAlerts: [],
  editSuggestions: [],
  pendingGroupVotes: [],
  lastFetchedAt: 0,
};

// Module-level singleton controller so simultaneously mounted mobile + desktop
// <NotificationCenter /> instances share 1 fetch, 1 push sync, and 1 event listener set.
let sharedState: SharedNotificationState = EMPTY_NOTIFICATION_STATE;
let inFlightPromise: Promise<SharedNotificationState | null> | null = null;
let notifGeneration = 0;
let activeMountCount = 0;
let pushSyncedForUserId: string | null = null;
let singletonListenersAttached = false;
let singletonClearAttached = false;
let singletonFetchRef: ((force?: boolean) => Promise<void>) | null = null;
const stateSubscribers = new Set<(state: SharedNotificationState) => void>();

function broadcastSharedState(next: SharedNotificationState) {
  sharedState = next;
  stateSubscribers.forEach((cb) => cb(next));
}

function resetNotificationCenterState() {
  notifGeneration += 1;
  inFlightPromise = null;
  pushSyncedForUserId = null;
  broadcastSharedState(EMPTY_NOTIFICATION_STATE);
}

function ensureNotificationClearListener() {
  if (typeof window === 'undefined' || singletonClearAttached) return;
  singletonClearAttached = true;
  window.addEventListener('debtsync:clear_memory_caches', resetNotificationCenterState);
}

function handleSingletonRefreshEvent() {
  void singletonFetchRef?.(true);
}

function attachSingletonEventListeners() {
  if (typeof window === 'undefined' || singletonListenersAttached) return;
  singletonListenersAttached = true;
  window.addEventListener('debtsync:refresh', handleSingletonRefreshEvent);
  window.addEventListener('debtsync:rt_ledger', handleSingletonRefreshEvent);
  window.addEventListener('debtsync:rt_groups', handleSingletonRefreshEvent);
  window.addEventListener('debtsync:rt_contacts', handleSingletonRefreshEvent);
  window.addEventListener('debtsync:rt_suggestions', handleSingletonRefreshEvent);
}

function detachSingletonEventListeners() {
  if (typeof window === 'undefined' || !singletonListenersAttached) return;
  singletonListenersAttached = false;
  window.removeEventListener('debtsync:refresh', handleSingletonRefreshEvent);
  window.removeEventListener('debtsync:rt_ledger', handleSingletonRefreshEvent);
  window.removeEventListener('debtsync:rt_groups', handleSingletonRefreshEvent);
  window.removeEventListener('debtsync:rt_contacts', handleSingletonRefreshEvent);
  window.removeEventListener('debtsync:rt_suggestions', handleSingletonRefreshEvent);
}

export function NotificationCenter() {
  const { toast } = useToast();
  const { inAdminMode } = useViewMode(undefined);
  const [isOpen, setIsOpen] = useState(false);
  const [openAsSheet, setOpenAsSheet] = useState(false);
  const [activeTab, setActiveTab] = useState<'all' | 'debts' | 'contacts' | 'repayments' | 'groups'>('all');
  const [debtRequests, setDebtRequests] = useState<IncomingDebtRequest[]>(() => sharedState.debtRequests);
  const [contactRequests, setContactRequests] = useState<IncomingContactRequest[]>(() => sharedState.contactRequests);
  const [pendingRepayments, setPendingRepayments] = useState<PendingRepayment[]>(() => sharedState.pendingRepayments);
  const [globalShareAlerts, setGlobalShareAlerts] = useState<GlobalShareAlert[]>(() => sharedState.globalShareAlerts);
  const [editSuggestions, setEditSuggestions] = useState<IncomingEditSuggestion[]>(() => sharedState.editSuggestions);
  const [pendingGroupVotes, setPendingGroupVotes] = useState<PendingGroupVote[]>(() => sharedState.pendingGroupVotes);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const webPermission = useSyncExternalStore<'default' | 'granted' | 'denied' | 'unsupported'>(
    subscribeNotificationPermission,
    getNotificationPermission,
    () => 'default'
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const supabase = useMemo(() => createClient(), []);

  const handleEnableWebNotifications = async () => {
    const perm = await requestNotificationPermission();
    const granted = perm === 'granted';
    window.dispatchEvent(new CustomEvent(NOTIF_PERMISSION_EVENT));
    if (granted) {
      sendWebNotification('Notifications Enabled!', {
        body: 'You will now receive instant alerts for repayment requests and debt syncs, even when the browser is closed.',
      });
      toast.success('Browser notifications enabled!');
      try {
        const u = await getCurrentUserFast(supabase);
        if (u) {
          pushSyncedForUserId = u.id;
          await subscribeToPush();
        }
      } catch (pushErr) {
        console.warn('Failed to subscribe to background push:', pushErr);
      }
    } else if (perm === 'denied') {
      toast.warning('Notifications were blocked in your browser settings.');
    }
  };

  const fetchNotifications = useCallback(async (force = false) => {
    if (!force && Date.now() - sharedState.lastFetchedAt < 1500) {
      return;
    }

    if (inFlightPromise) {
      await inFlightPromise;
      return;
    }

    const genAtStart = notifGeneration;

    inFlightPromise = (async () => {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user || notifGeneration !== genAtStart) return null;

        // Guard push subscription sync to run once per user across mobile + desktop mounts
        if (
          typeof window !== 'undefined' &&
          'Notification' in window &&
          Notification.permission === 'granted' &&
          pushSyncedForUserId !== user.id
        ) {
          pushSyncedForUserId = user.id;
          syncPushSubscription(user.id).catch(() => {});
        }

        // Collapse 5-step waterfall into 3 parallel branches sharing fetchLedgerShared with active page
        const ledgerBranch = (async () => {
          const ledger = await fetchLedgerShared(supabase, user.id, {
            maxAgeMs: force ? 1_500 : 15_000,
          });
          const ownerPendingRows = ledger.debts
            .filter((d) => d.status === 'pending' && d.created_by === user.id)
            .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

          let suggestionsResult: Awaited<ReturnType<typeof fetchPendingSuggestionsForDebts>> = {
            suggestionsByDebt: {},
            migrationMissing: false,
          };
          if (ownerPendingRows.length > 0) {
            suggestionsResult = await fetchPendingSuggestionsForDebts(
              ownerPendingRows.map((r) => r.id),
              supabase
            );
          }
          return { ledger, ownerPendingRows, suggestionsResult };
        })();

        const contactReqsBranch = supabase
          .from('contact_requests')
          .select(`
            id, created_at,
            sender:profiles!contact_requests_sender_id_fkey(id, full_name, email, avatar_url)
          `)
          .eq('receiver_id', user.id)
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .then((res: { data: unknown[] | null }) => res, () => ({ data: null }));

        const groupVotesBranch = (async (): Promise<PendingGroupVote[]> => {
          const membershipsRes = await supabase
            .from('group_members')
            .select('group_id')
            .eq('user_id', user.id)
            .then(
              (res: { data: unknown[] | null; error: unknown }) => res,
              (err: unknown) => ({ data: null, error: err })
            );

          if (!membershipsRes || membershipsRes.error) {
            return [];
          }
          const membershipRows = (membershipsRes.data as RawGroupMembershipRow[] | null) || [];
          const myGroupIds = Array.from(new Set(membershipRows.map((m) => m.group_id).filter(Boolean)));
          if (myGroupIds.length === 0) return [];

          try {
            const [groupsRes, expensesRes, myVotesRes] = await Promise.all([
              supabase
                .from('groups')
                .select('id, name, category')
                .in('id', myGroupIds)
                .eq('is_archived', false),
              supabase
                .from('group_expenses')
                .select('id, group_id, paid_by, title, amount, currency, created_at')
                .in('group_id', myGroupIds)
                .eq('status', 'pending')
                .neq('paid_by', user.id)
                .order('created_at', { ascending: false }),
              supabase
                .from('group_expense_votes')
                .select('expense_id')
                .in('group_id', myGroupIds)
                .eq('voter_id', user.id),
            ]);

            if (
              isMissingMigrationError(groupsRes.error) ||
              isMissingMigrationError(expensesRes.error) ||
              isMissingMigrationError(myVotesRes.error)
            ) {
              return [];
            }

            const groupMap = new Map<string, RawGroupMetaRow>();
            for (const g of (groupsRes.data as RawGroupMetaRow[] | null) || []) {
              groupMap.set(g.id, g);
            }
            const votedExpenseIds = new Set(
              ((myVotesRes.data as RawGroupVoteRow[] | null) || []).map((v) => v.expense_id)
            );
            return ((expensesRes.data as RawPendingGroupExpenseRow[] | null) || [])
              .filter((exp) => groupMap.has(exp.group_id) && !votedExpenseIds.has(exp.id))
              .map((exp) => {
                const groupMeta = groupMap.get(exp.group_id);
                return {
                  expenseId: exp.id,
                  groupId: exp.group_id,
                  groupName: groupMeta?.name || 'Group',
                  groupCategory: groupMeta?.category || 'other',
                  title: exp.title,
                  amount: Number(exp.amount) || 0,
                  currency: (exp.currency || 'inr').toLowerCase(),
                  createdAt: exp.created_at,
                };
              });
          } catch {
            return [];
          }
        })();

        const [{ ledger, ownerPendingRows, suggestionsResult }, contactReqsRes, formattedGroupVotes] =
          await Promise.all([ledgerBranch, contactReqsBranch, groupVotesBranch]);

        if (notifGeneration !== genAtStart) return null;

        // 1. Incoming debt requests (derived from shared ledger cache)
        const formattedDebts: IncomingDebtRequest[] = ledger.debts
          .filter(
            (d) =>
              d.status === 'pending' &&
              d.created_by !== user.id &&
              (d.lender_id === user.id || d.borrower_id === user.id)
          )
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
          .map((d) => {
            const isLender = d.lender_id === user.id;
            const other = isLender ? d.borrower : d.lender;
            return {
              id: d.id,
              principal: Number(d.principal) || 0,
              currency: d.currency || 'inr',
              interest_type: d.interest_type,
              interest_rate: d.interest_rate,
              notes: d.notes,
              created_at: d.created_at,
              lender_id: d.lender_id,
              borrower_id: d.borrower_id,
              counterparty: {
                id: other?.id || '',
                full_name: other?.full_name || other?.email || 'Counterparty',
                email: other?.email || '',
                avatar_url: other?.avatar_url || null,
              },
              direction: isLender ? 'lent' : 'borrowed',
            };
          });

        // 2. Contact requests
        const formattedContacts: IncomingContactRequest[] = (
          (contactReqsRes?.data as RawContactRequestRow[] | null) || []
        ).map((c) => {
          const sender = unwrapProfile(c.sender);
          return {
            id: c.id,
            created_at: c.created_at,
            sender: {
              id: sender?.id || '',
              full_name: sender?.full_name || sender?.email || 'Someone on DebtSync',
              email: sender?.email || '',
              avatar_url: sender?.avatar_url || null,
            },
          };
        });

        // 3. Unverified repayments on user's lent active/settled debts (derived from shared ledger cache)
        const lentDebtMap = new Map<string, Debt>();
        for (const d of ledger.debts) {
          if (d.lender_id === user.id && (d.status === 'active' || d.status === 'settled')) {
            lentDebtMap.set(d.id, d);
          }
        }
        const formattedPayments: PendingRepayment[] = ledger.payments
          .filter((p) => {
            if (!lentDebtMap.has(p.debt_id) || p.is_verified !== false) return false;
            const pWithStatus = p as Payment & { status?: string | null };
            const isDisputed =
              pWithStatus.status === 'disputed' ||
              p.verified_at != null ||
              (typeof p.note === 'string' && p.note.includes('[DISPUTED]'));
            return !isDisputed;
          })
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
          .map((p) => {
            const dMeta = lentDebtMap.get(p.debt_id)!;
            const splitMeta = parseSplitDetails(dMeta.notes);
            const cleanNotes = getCleanDebtNotes(dMeta.notes);
            const payer = p.paid_by === dMeta.lender_id ? dMeta.lender : dMeta.borrower;
            const debtLabel =
              splitMeta?.title ||
              cleanNotes ||
              `Loan #${String(p.debt_id || '').slice(0, 6)}`;
            return {
              id: p.id,
              debt_id: p.debt_id,
              debtLabel,
              debtPrincipal: Number(dMeta.principal) || 0,
              debtInterestRate: Number(dMeta.interest_rate) || 0,
              amount: Number(p.amount) || 0,
              currency: p.currency || 'inr',
              note: p.note,
              payment_method: p.payment_method || null,
              transaction_ref: p.transaction_ref || null,
              created_at: p.created_at,
              payer: {
                id: payer?.id || p.paid_by || '',
                full_name: payer?.full_name || payer?.email || 'Borrower',
                email: payer?.email || '',
                avatar_url: payer?.avatar_url || null,
              },
            };
          });

        // 4. Global share alerts (derived from shared ledger cache — no unindexable LIKE scan!)
        const alerts: GlobalShareAlert[] = [];
        for (const d of ledger.debts) {
          if (
            d.status === 'declined' ||
            (d.lender_id !== user.id && d.borrower_id !== user.id) ||
            typeof d.notes !== 'string' ||
            !d.notes.includes('[SHARE:')
          ) {
            continue;
          }
          const shareMeta = parseShareMetadata(d.notes);
          if (
            shareMeta &&
            shareMeta.globalEnabled &&
            shareMeta.enabledBy &&
            shareMeta.enabledBy !== user.id &&
            !(shareMeta.dismissedAlertBy || []).includes(user.id)
          ) {
            const isLender = d.lender_id === user.id;
            const other = isLender ? d.borrower : d.lender;
            alerts.push({
              debtId: d.id,
              principal: Number(d.principal) || 0,
              currency: d.currency || 'inr',
              notes: d.notes,
              enabledBy: shareMeta.enabledBy,
              enabledByName:
                shareMeta.enabledByName ||
                other?.full_name ||
                other?.email ||
                'Counterparty',
              enabledAt: shareMeta.enabledAt || new Date().toISOString(),
              counterparty: {
                id: other?.id || '',
                full_name: other?.full_name || other?.email || 'Counterparty',
                email: other?.email || '',
                avatar_url: other?.avatar_url || null,
              },
            });
          }
        }

        // 5. Pending counterparty edit suggestions on owner's pending debts
        let formattedEditSuggestions: IncomingEditSuggestion[] = [];
        if (ownerPendingRows.length > 0 && !suggestionsResult.migrationMissing) {
          const ownerDebtMap = new Map<string, Debt>();
          for (const row of ownerPendingRows) {
            ownerDebtMap.set(row.id, row);
          }
          formattedEditSuggestions = Object.values(suggestionsResult.suggestionsByDebt)
            .map((sug) => {
              const debtObj = ownerDebtMap.get(sug.debt_id);
              if (!debtObj) return null;
              const suggesterProf =
                sug.suggested_by === debtObj.lender_id ? debtObj.lender : debtObj.borrower;
              return {
                suggestion: sug,
                debt: debtObj,
                suggester: {
                  id: suggesterProf?.id || sug.suggested_by,
                  full_name: suggesterProf?.full_name || suggesterProf?.email || 'Counterparty',
                  email: suggesterProf?.email || '',
                  avatar_url: suggesterProf?.avatar_url || null,
                },
              };
            })
            .filter((item): item is IncomingEditSuggestion => item !== null)
            .sort(
              (a, b) =>
                Date.parse(b.suggestion.created_at) - Date.parse(a.suggestion.created_at)
            );
        }

        const nextState: SharedNotificationState = {
          debtRequests: formattedDebts,
          contactRequests: formattedContacts,
          pendingRepayments: formattedPayments,
          globalShareAlerts: alerts,
          editSuggestions: formattedEditSuggestions,
          pendingGroupVotes: formattedGroupVotes,
          lastFetchedAt: Date.now(),
        };
        broadcastSharedState(nextState);
        return nextState;
      } catch (err) {
        console.error('Error loading notifications:', err);
        return null;
      } finally {
        if (notifGeneration === genAtStart) {
          inFlightPromise = null;
        }
      }
    })();

    await inFlightPromise;
  }, [supabase]);

  useEffect(() => {
    ensureNotificationClearListener();

    const syncState = (next: SharedNotificationState) => {
      setDebtRequests(next.debtRequests);
      setContactRequests(next.contactRequests);
      setPendingRepayments(next.pendingRepayments);
      setGlobalShareAlerts(next.globalShareAlerts);
      setEditSuggestions(next.editSuggestions);
      setPendingGroupVotes(next.pendingGroupVotes);
    };
    stateSubscribers.add(syncState);
    singletonFetchRef = fetchNotifications;

    activeMountCount += 1;
    if (activeMountCount === 1) {
      attachSingletonEventListeners();
      void fetchNotifications(false);
    }

    return () => {
      stateSubscribers.delete(syncState);
      activeMountCount = Math.max(0, activeMountCount - 1);
      if (activeMountCount === 0) {
        detachSingletonEventListeners();
        singletonFetchRef = null;
      }
    };
  }, [fetchNotifications]);

  // Outside click, Escape key close listeners & mobile bottom-sheet scroll lock
  useEffect(() => {
    if (!isOpen) return;

    let didLock = false;
    if (openAsSheet) {
      acquireScrollLock();
      didLock = true;
    }

    function handleClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node) &&
        !triggerRef.current?.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      if (didLock) releaseScrollLock();
    };
  }, [isOpen, openAsSheet]);

  const handleAcceptDebt = async (debtId: string, decision: 'active' | 'declined') => {
    setActionLoadingId(debtId);
    try {
      await respondToDebtAgreement(supabase, debtId, decision);
      toast.success(decision === 'active' ? 'Agreement accepted!' : 'Agreement declined.');
      invalidateLedgerCache();
      await fetchNotifications(true);
    } catch (err) {
      console.error('Error responding to debt:', err);
      toast.error('Could not update agreement status.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleRespondEditSuggestion = async (
    suggestionId: string,
    decision: 'accepted' | 'rejected'
  ) => {
    setActionLoadingId(`sug-${suggestionId}`);
    try {
      const res = await respondToDebtEditSuggestion(suggestionId, decision, supabase);
      if (!res.success) {
        triggerHaptic('error');
        toast.error(res.error || 'Could not process edit suggestion.');
        return;
      }
      triggerHaptic(decision === 'accepted' ? 'success' : 'light');
      toast.success(
        decision === 'accepted' ? 'Suggested edit applied!' : 'Suggested edit declined.'
      );
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchNotifications(true);
    } catch (err) {
      triggerHaptic('error');
      console.error('Error responding to edit suggestion:', err);
      toast.error('Could not process edit suggestion.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleRespondContact = async (requestId: string, decision: 'accepted' | 'declined') => {
    setActionLoadingId(requestId);
    try {
      let success = false;
      try {
        const { data: rpcRes, error: rpcErr } = await supabase.rpc('respond_to_contact_request', {
          p_request_id: requestId,
          p_decision: decision,
        });
        if (!rpcErr && rpcRes && rpcRes.success) success = true;
      } catch {}

      if (!success) {
        const { data: reqRow } = await supabase
          .from('contact_requests')
          .select('sender_id, receiver_id')
          .eq('id', requestId)
          .single();

        await supabase
          .from('contact_requests')
          .update({
            status: decision,
            responded_at: new Date().toISOString(),
          })
          .eq('id', requestId);

        if (decision === 'accepted' && reqRow) {
          await supabase.from('contacts').upsert(
            [
              { owner_id: reqRow.sender_id, contact_id: reqRow.receiver_id },
              { owner_id: reqRow.receiver_id, contact_id: reqRow.sender_id },
            ],
            { onConflict: 'owner_id,contact_id' }
          );
        }
      }

      toast.success(decision === 'accepted' ? 'Friend added to People!' : 'Request ignored.');
      invalidateCooldownCache();
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchNotifications(true);
    } catch (err) {
      console.error('Error responding to contact request:', err);
      toast.error('Could not process friend request.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const groupedPendingRepayments = useMemo(() => {
    const groups = new Map<
      string,
      {
        groupKey: string;
        payer: PendingRepayment['payer'];
        currency: string;
        totalAmount: number;
        items: PendingRepayment[];
        paymentIds: string[];
        latestCreatedAt: string;
        paymentMethod: string | null;
        transactionRef: string | null;
        commonNote: string | null;
      }
    >();

    for (const rep of pendingRepayments) {
      const key = `${rep.payer.id || 'unknown'}-${rep.currency || 'inr'}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          groupKey: key,
          payer: rep.payer,
          currency: rep.currency || 'inr',
          totalAmount: 0,
          items: [],
          paymentIds: [],
          latestCreatedAt: rep.created_at,
          paymentMethod: rep.payment_method || null,
          transactionRef: rep.transaction_ref || null,
          commonNote: rep.note || null,
        };
        groups.set(key, group);
      }
      group.totalAmount = Math.round((group.totalAmount + rep.amount) * 100) / 100;
      group.items.push(rep);
      group.paymentIds.push(rep.id);
      if (!group.paymentMethod && rep.payment_method) group.paymentMethod = rep.payment_method;
      if (!group.transactionRef && rep.transaction_ref) group.transactionRef = rep.transaction_ref;
      if (!group.commonNote && rep.note) group.commonNote = rep.note;
    }

    return Array.from(groups.values());
  }, [pendingRepayments]);

  const handleVerifyRepaymentGroup = async (
    paymentIds: string[],
    decision: 'accepted' | 'declined',
    groupKey: string
  ) => {
    if (!paymentIds || paymentIds.length === 0) return;
    setActionLoadingId(groupKey);
    try {
      let success = false;

      if (paymentIds.length === 1) {
        try {
          const { data: rpcRes, error: rpcErr } = await supabase.rpc('verify_repayment', {
            p_payment_id: paymentIds[0],
            p_decision: decision,
          });
          if (!rpcErr && rpcRes && rpcRes.success) success = true;
        } catch {}
      } else {
        try {
          const { data: rpcRes, error: rpcErr } = await supabase.rpc('verify_all_repayments', {
            p_payment_ids: paymentIds,
            p_decision: decision,
          });
          if (!rpcErr && rpcRes && rpcRes.success) success = true;
        } catch {}
      }

      if (!success) {
        const user = await getCurrentUserFast(supabase);
        const nowIso = new Date().toISOString();
        const groupItems = pendingRepayments.filter((r) => paymentIds.includes(r.id));
        const totalAmount =
          Math.round(groupItems.reduce((sum, r) => sum + r.amount, 0) * 100) / 100;
        const breakdown = groupItems.map((r) => ({
          debt_id: r.debt_id,
          label: r.debtLabel,
          amount: r.amount,
          principal: r.debtPrincipal,
          interest_rate: r.debtInterestRate,
        }));

        if (decision === 'accepted') {
          const { error: updErr } = await supabase
            .from('payments')
            .update({
              is_verified: true,
              verified_at: nowIso,
              verified_by: user?.id,
            })
            .in('id', paymentIds);

          if (updErr) throw updErr;

          if (user?.id) {
            await supabase.from('activity_log').insert(
              groupItems.map((item, i) => {
                const isFirst = i === 0;
                return {
                  user_id: user.id,
                  debt_id: item.debt_id,
                  action: 'payment_verified',
                  details: {
                    payment_id: item.id,
                    amount: item.amount,
                    total_bulk_amount: totalAmount,
                    is_bulk: groupItems.length > 1,
                    allocations_count: groupItems.length,
                    verified_by: user.id,
                    suppress_notification: !isFirst,
                    ...(isFirst ? { breakdown } : {}),
                  },
                };
              })
            );
          }

          const affectedDebtIds = Array.from(new Set(groupItems.map((r) => r.debt_id)));
          await Promise.all(
            affectedDebtIds.map(async (dId) => {
              const [{ data: allP }, { data: dRec }] = await Promise.all([
                supabase.from('payments').select('*').eq('debt_id', dId),
                supabase.from('debts').select('*').eq('id', dId).single(),
              ]);
              if (dRec) {
                const calc = calculateDebtBalance(dRec, allP || []);
                if (calc.currentBalance <= 0.01 && dRec.status !== 'settled') {
                  await supabase
                    .from('debts')
                    .update({
                      status: 'settled',
                      settled_at: nowIso,
                      updated_at: nowIso,
                    })
                    .eq('id', dId);
                }
              }
            })
          );
        } else {
          await Promise.all(
            groupItems.map(async (item, i) => {
              const isFirst = i === 0;
              const existingNote = item.note || '';
              const disputedNote = existingNote.includes('[DISPUTED]')
                ? existingNote
                : existingNote
                  ? `${existingNote} [DISPUTED]`
                  : 'Disputed by lender [DISPUTED]';

              const { error: dispErr } = await supabase
                .from('payments')
                .update({
                  is_verified: false,
                  verified_at: nowIso,
                  verified_by: user?.id,
                  note: disputedNote,
                })
                .eq('id', item.id);

              if (dispErr) throw dispErr;

              if (user?.id) {
                await supabase.from('activity_log').insert({
                  user_id: user.id,
                  debt_id: item.debt_id,
                  action: 'payment_disputed',
                  details: {
                    payment_id: item.id,
                    amount: item.amount,
                    total_bulk_amount: totalAmount,
                    is_bulk: groupItems.length > 1,
                    allocations_count: groupItems.length,
                    note: disputedNote,
                    disputed_by: user.id,
                    suppress_notification: !isFirst,
                    ...(isFirst ? { breakdown } : {}),
                  },
                });
              }
            })
          );
        }
      }

      toast.success(
        decision === 'accepted' ? 'Repayment receipt verified!' : 'Repayment marked as disputed.'
      );
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchNotifications(true);
    } catch (err) {
      console.error('Error verifying repayment:', err);
      toast.error('Could not verify repayment.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleDisableGlobalShareAlert = async (alert: GlobalShareAlert) => {
    setActionLoadingId(`share-${alert.debtId}`);
    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) return;

      const existingShare = parseShareMetadata(alert.notes);
      const actorName = user.user_metadata?.full_name || user.email || 'Participant';
      const nowIso = new Date().toISOString();

      const nextShareMeta = {
        globalEnabled: false,
        globalToken: null,
        enabledBy: existingShare?.enabledBy || null,
        enabledByName: existingShare?.enabledByName || null,
        enabledAt: existingShare?.enabledAt || null,
        disabledBy: user.id,
        disabledByName: actorName,
        disabledAt: nowIso,
        dismissedAlertBy: [],
      };

      const updatedNotes = buildDebtNotesWithMetadata(alert.notes, {
        shareMetadata: nextShareMeta,
      });

      await supabase
        .from('debts')
        .update({
          notes: updatedNotes,
          updated_at: nowIso,
        })
        .eq('id', alert.debtId);

      await supabase.from('activity_log').insert({
        user_id: user.id,
        debt_id: alert.debtId,
        action: 'global_share_disabled',
        details: {
          by_user_id: user.id,
          by_name: actorName,
          actorName,
          note: `Global public link turned off by ${actorName} from notifications.`,
        },
      });

      toast.info('Public share link turned off.');
      invalidateLedgerCache();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      await fetchNotifications(true);
    } catch (err) {
      console.error('Error disabling global share:', err);
      toast.error('Could not turn off public link.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleDismissGlobalShareAlert = async (alert: GlobalShareAlert) => {
    setActionLoadingId(`dismiss-${alert.debtId}`);
    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) return;

      const existingShare = parseShareMetadata(alert.notes);
      if (!existingShare) return;

      const dismissedList = Array.from(new Set([...(existingShare.dismissedAlertBy || []), user.id]));
      const nextShareMeta = {
        ...existingShare,
        dismissedAlertBy: dismissedList,
      };

      const updatedNotes = buildDebtNotesWithMetadata(alert.notes, {
        shareMetadata: nextShareMeta,
      });

      await supabase
        .from('debts')
        .update({
          notes: updatedNotes,
        })
        .eq('id', alert.debtId);

      invalidateLedgerCache();
      await fetchNotifications(true);
    } catch (err) {
      console.error('Error dismissing global share alert:', err);
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleCopyReference = async (ref: string) => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(ref);
      }
      toast.success('Reference copied!');
    } catch {
      toast.error('Could not copy reference.');
    }
  };

  const visibleEditSuggestions = inAdminMode ? [] : editSuggestions;
  const visibleGroupVotes = inAdminMode ? [] : pendingGroupVotes;

  const totalNotifications =
    debtRequests.length +
    contactRequests.length +
    groupedPendingRepayments.length +
    globalShareAlerts.length +
    visibleEditSuggestions.length +
    visibleGroupVotes.length;

  const panelContent = (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Notifications"
      className={
        openAsSheet
          ? 'fixed inset-x-0 bottom-0 md:inset-x-auto md:right-8 md:top-16 md:bottom-auto md:w-[24rem] bg-[var(--surface-container-lowest)] rounded-t-3xl md:rounded-2xl border-t md:border border-[var(--outline-variant)]/35 shadow-2xl z-[60] overflow-hidden modal-animate-in md:animate-in md:fade-in md:zoom-in-95 flex flex-col max-h-[82dvh] pb-[env(safe-area-inset-bottom,0px)] md:pb-0'
          : 'md:absolute md:right-0 md:top-full md:mt-2 md:bottom-auto md:inset-x-auto md:w-[24rem] md:rounded-2xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/35 shadow-2xl z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[82dvh]'
      }
    >
      {/* Mobile Grabber Handle */}
      {openAsSheet && (
        <div className="pt-2.5 pb-1 bg-[var(--surface-container-low)] shrink-0 md:hidden">
          <div className="w-12 h-1.5 rounded-full bg-[var(--outline-variant)]/50 mx-auto" />
        </div>
      )}

      {/* Header */}
      <div className="p-3.5 pl-4 border-b border-[var(--outline-variant)]/20 flex items-center justify-between bg-[var(--surface-container-low)] shrink-0">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[var(--primary)] text-[20px]">
                notifications
              </span>
              <h2 className="font-heading font-bold text-sm text-[var(--on-surface)]">
                Notifications
              </h2>
              {totalNotifications > 0 && (
                <span className="text-[11px] font-mono tabular-nums font-bold px-2 py-0.5 rounded-full bg-[var(--primary)]/12 text-[var(--primary)]">
                  {totalNotifications}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close notifications"
              className="w-11 h-11 md:w-10 md:h-10 rounded-xl text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] flex items-center justify-center transition-colors cursor-pointer active:scale-90 native-tap"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>

          {/* Filter Pills */}
          <div
            role="tablist"
            aria-label="Notification categories"
            className="flex bg-[var(--surface-container)] p-1 border-b border-[var(--outline-variant)]/15 overflow-x-auto no-scrollbar text-xs font-semibold shrink-0 gap-0.5"
          >
            {[
              { id: 'all' as const, label: 'All', count: totalNotifications },
              {
                id: 'debts' as const,
                label: 'Loans',
                count: debtRequests.length + globalShareAlerts.length + visibleEditSuggestions.length,
              },
              { id: 'contacts' as const, label: 'Friends', count: contactRequests.length },
              { id: 'repayments' as const, label: 'Verify', count: groupedPendingRepayments.length },
              ...(visibleGroupVotes.length > 0 || activeTab === 'groups'
                ? [{ id: 'groups' as const, label: 'Groups', count: visibleGroupVotes.length }]
                : []),
            ].map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex-1 min-h-[38px] px-2 rounded-lg transition-all whitespace-nowrap cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs font-bold'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span>{tab.label}</span>{' '}
                  <span className="font-mono tabular-nums text-[11px] opacity-80">({tab.count})</span>
                </button>
              );
            })}
          </div>

          {/* Web Desktop Notifications Prompt */}
          {webPermission === 'default' && (
            <div className="p-3 mx-3 mt-2.5 rounded-xl bg-[var(--primary)]/10 border border-[var(--primary)]/20 flex items-center justify-between gap-2 text-xs text-[var(--on-surface)] shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="material-symbols-outlined text-[var(--primary)] text-[18px] shrink-0">
                  notifications_active
                </span>
                <span className="text-xs leading-snug">
                  Enable push alerts for approvals and repayments
                </span>
              </div>
              <button
                type="button"
                onClick={handleEnableWebNotifications}
                className="px-3 min-h-[38px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 shrink-0 shadow-xs cursor-pointer"
              >
                Enable
              </button>
            </div>
          )}

          {/* Scrollable List Content */}
          <div className="overflow-y-auto overscroll-contain p-3 space-y-3 flex-1">
            {totalNotifications === 0 ? (
              <div className="py-12 text-center">
                <div className="w-12 h-12 rounded-2xl bg-[var(--surface-container)] flex items-center justify-center mx-auto mb-2.5 text-[var(--on-surface-variant)]">
                  <span className="material-symbols-outlined text-[24px]">notifications_paused</span>
                </div>
                <p className="font-heading font-semibold text-sm text-[var(--on-surface)]">
                  All caught up!
                </p>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  No pending loans, friend requests, or verifications
                </p>
              </div>
            ) : null}

            {/* Global Share Privacy Alerts */}
            {(activeTab === 'all' || activeTab === 'debts') && globalShareAlerts.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-bold tracking-wide uppercase text-amber-700 dark:text-amber-400 px-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px]">public</span>
                  <span>Public Share Active ({globalShareAlerts.length})</span>
                </div>

                {globalShareAlerts.map((alert) => {
                  const cleanNote = getCleanDebtNotes(alert.notes);
                  return (
                    <div
                      key={`share-alert-${alert.debtId}`}
                      className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2.5 shadow-2xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <Avatar
                          src={alert.counterparty.avatar_url}
                          name={alert.counterparty.full_name}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className="text-xs font-bold text-[var(--on-surface)] truncate">
                              {alert.enabledByName}
                            </p>
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300 text-[10px] font-bold uppercase">
                              Public Link On
                            </span>
                          </div>
                          <p className="text-xs text-[var(--on-surface-variant)] mt-0.5 leading-snug">
                            Turned on a read-only public link for your{' '}
                            <strong className="text-[var(--on-surface)] font-numeric-ticker font-bold">
                              {formatCurrency(alert.principal, alert.currency)}
                            </strong>{' '}
                            record.
                          </p>
                          {cleanNote && (
                            <p className="text-xs text-[var(--on-surface-variant)]/85 italic mt-1 line-clamp-1">
                              &quot;{cleanNote}&quot;
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-amber-500/20">
                        <div className="flex items-center gap-1.5">
                          <Link
                            href={`/transactions?debt=${alert.debtId}`}
                            onClick={() => setIsOpen(false)}
                            className="px-2.5 min-h-[38px] rounded-xl border border-[var(--outline-variant)]/40 text-[var(--on-surface)] text-xs font-semibold hover:bg-[var(--surface-container)] transition-colors flex items-center"
                          >
                            View
                          </Link>
                          <button
                            type="button"
                            disabled={actionLoadingId === `dismiss-${alert.debtId}`}
                            onClick={() => handleDismissGlobalShareAlert(alert)}
                            className="px-2.5 min-h-[38px] rounded-xl text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] text-xs font-semibold cursor-pointer disabled:opacity-50"
                            title="Keep public link ON and dismiss this alert"
                          >
                            Keep On
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={actionLoadingId === `share-${alert.debtId}`}
                          onClick={() => handleDisableGlobalShareAlert(alert)}
                          className="px-3 min-h-[38px] rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-700 transition-colors shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[14px]">link_off</span>
                          <span>
                            {actionLoadingId === `share-${alert.debtId}` ? 'Turning Off...' : 'Turn Off'}
                          </span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Counterparty Edit Suggestions (Owner Review) */}
            {(activeTab === 'all' || activeTab === 'debts') && visibleEditSuggestions.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-bold tracking-wide uppercase text-[var(--primary)] px-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px]">edit_note</span>
                  <span>Edit Suggestions ({visibleEditSuggestions.length})</span>
                </div>

                {visibleEditSuggestions.map(({ suggestion, debt: sDebt, suggester }) => {
                  const diffs = getSuggestionDiffsFromRecord(sDebt, suggestion);
                  const loadingThis = actionLoadingId === `sug-${suggestion.id}`;
                  return (
                    <div
                      key={`sug-${suggestion.id}`}
                      className="p-3 rounded-xl bg-[var(--primary)]/8 border border-[var(--primary)]/25 space-y-2.5 shadow-2xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <Avatar
                          src={suggester.avatar_url}
                          name={suggester.full_name}
                          size="sm"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-bold text-[var(--on-surface)] truncate">
                              {suggester.full_name}
                            </p>
                            <Link
                              href={`/transactions?debt=${sDebt.id}`}
                              onClick={() => setIsOpen(false)}
                              className="text-[11px] font-semibold text-[var(--primary)] hover:underline shrink-0"
                            >
                              View
                            </Link>
                          </div>
                          <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                            Suggested term changes on your pending record
                          </p>
                          {diffs.length > 0 && (
                            <div className="mt-1.5 space-y-1 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 p-2 text-[11px]">
                              {diffs.slice(0, 3).map((diff) => (
                                <div key={diff.field} className="flex items-baseline gap-1 flex-wrap">
                                  <span className="font-semibold text-[var(--on-surface-variant)]">
                                    {diff.label}:
                                  </span>
                                  <span className="line-through opacity-70 font-mono tabular-nums">
                                    {diff.before}
                                  </span>
                                  <span className="text-[var(--primary)] font-bold font-mono tabular-nums">
                                    → {diff.after}
                                  </span>
                                </div>
                              ))}
                              {diffs.length > 3 && (
                                <span className="text-[10px] text-[var(--on-surface-variant)]">
                                  +{diffs.length - 3} more change{diffs.length - 3 === 1 ? '' : 's'}
                                </span>
                              )}
                            </div>
                          )}
                          {suggestion.reason && (
                            <p className="text-xs text-[var(--on-surface-variant)]/90 italic mt-1 line-clamp-2">
                              &ldquo;{suggestion.reason}&rdquo;
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--primary)]/15">
                        <button
                          type="button"
                          disabled={loadingThis}
                          onClick={() => handleRespondEditSuggestion(suggestion.id, 'rejected')}
                          className="px-3 min-h-[40px] rounded-xl border border-red-500/35 text-red-600 dark:text-red-400 text-xs font-bold hover:bg-red-500/10 transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          disabled={loadingThis}
                          onClick={() => handleRespondEditSuggestion(suggestion.id, 'accepted')}
                          className="px-3.5 min-h-[40px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
                        >
                          <span className="material-symbols-outlined text-[15px]">check</span>
                          <span>{loadingThis ? 'Applying...' : 'Accept'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pending Group Expense Votes */}
            {(activeTab === 'all' || activeTab === 'groups') && visibleGroupVotes.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-bold tracking-wide uppercase text-[var(--secondary)] px-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px]">groups</span>
                  <span>Group Votes Needed ({visibleGroupVotes.length})</span>
                </div>

                {visibleGroupVotes.map((item) => (
                  <Link
                    key={`gvote-${item.expenseId}`}
                    href={`/groups/detail?id=${item.groupId}`}
                    onClick={() => {
                      triggerHaptic('light');
                      setIsOpen(false);
                    }}
                    className="block p-3 rounded-xl bg-[var(--surface-container-low)] hover:bg-[var(--surface-container)] border border-[var(--secondary)]/25 space-y-2 shadow-2xs transition-colors"
                  >
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--secondary)]/12 text-[var(--secondary)] text-[10px] font-bold uppercase mb-1">
                          <span className="material-symbols-outlined text-[12px]">how_to_vote</span>
                          <span className="truncate max-w-[160px]">{item.groupName}</span>
                        </span>
                        <p className="text-xs font-bold text-[var(--on-surface)] truncate">
                          {item.title}
                        </p>
                        <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                          Approve or reject{' '}
                          <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                            {formatCurrency(item.amount, item.currency, { showDecimals: true })}
                          </strong>
                        </p>
                      </div>
                      <span className="min-h-[36px] px-2.5 rounded-xl bg-[var(--primary)]/12 text-[var(--primary)] text-[11px] font-bold flex items-center gap-1 shrink-0 self-center">
                        <span>Vote</span>
                        <span className="material-symbols-outlined text-[14px]">chevron_right</span>
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
            )}

            {/* Loan & Debt Requests */}
            {(activeTab === 'all' || activeTab === 'debts') && debtRequests.length > 0 && (
              <div className="space-y-2.5">
                <div className="text-[11px] font-bold tracking-wide uppercase text-[var(--on-surface-variant)] px-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px] text-amber-500">payments</span>
                  <span>Pending Approvals ({debtRequests.length})</span>
                </div>

                {debtRequests.map((req) => (
                  <div
                    key={req.id}
                    className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-amber-500/25 space-y-2.5 shadow-2xs"
                  >
                    <Link
                      href={`/directory/detail?id=${req.counterparty?.id || req.id}`}
                      onClick={() => setIsOpen(false)}
                      className="flex items-start gap-2.5 hover:opacity-90 group cursor-pointer"
                      title={`View ${req.counterparty.full_name}'s ledger`}
                    >
                      <Avatar
                        src={req.counterparty.avatar_url}
                        name={req.counterparty.full_name}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline transition-colors truncate">
                          {req.counterparty.full_name}
                        </p>
                        {/* FIXED COPY: direction === 'lent' means current user is lender -> counterparty wants to borrow */}
                        <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                          {req.direction === 'lent' ? 'Wants to borrow' : 'Sent you a loan of'}{' '}
                          <strong className="text-[var(--on-surface)] font-numeric-ticker font-bold">
                            {formatCurrency(req.principal, req.currency)}
                          </strong>
                        </p>
                        {(() => {
                          const split = parseSplitDetails(req);
                          const cleanNote = getCleanDebtNotes(req.notes);
                          return (
                            <>
                              {split && (
                                <div className="mt-1">
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25 text-[11px] font-semibold">
                                    <span className="material-symbols-outlined text-[12px]">call_split</span>
                                    <span>Split: {split.title}</span>
                                  </span>
                                </div>
                              )}
                              {cleanNote && (
                                <p className="text-xs text-[var(--on-surface-variant)]/85 italic mt-1 line-clamp-2">
                                  &quot;{cleanNote}&quot;
                                </p>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    </Link>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--outline-variant)]/15">
                      <button
                        type="button"
                        disabled={actionLoadingId === req.id}
                        onClick={() => handleAcceptDebt(req.id, 'declined')}
                        className="px-3 min-h-[40px] rounded-xl border border-[var(--error)]/30 text-[var(--error)] text-xs font-bold hover:bg-[var(--error)]/10 transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        Decline
                      </button>
                      <button
                        type="button"
                        disabled={actionLoadingId === req.id}
                        onClick={() => handleAcceptDebt(req.id, 'active')}
                        className="px-3.5 min-h-[40px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">check</span>
                        <span>Accept</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Contact Connection Requests */}
            {(activeTab === 'all' || activeTab === 'contacts') && contactRequests.length > 0 && (
              <div className="space-y-2.5 pt-1">
                <div className="text-[11px] font-bold tracking-wide uppercase text-[var(--on-surface-variant)] px-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px] text-[var(--primary)]">
                    person_add
                  </span>
                  <span>Friend Requests ({contactRequests.length})</span>
                </div>

                {contactRequests.map((req) => (
                  <div
                    key={req.id}
                    className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--primary)]/20 space-y-2.5 shadow-2xs"
                  >
                    <Link
                      href={`/directory/detail?id=${req.sender?.id || req.id}`}
                      onClick={() => setIsOpen(false)}
                      className="flex items-center gap-2.5 hover:opacity-90 group cursor-pointer"
                      title={`View ${req.sender.full_name}'s profile`}
                    >
                      <Avatar
                        src={req.sender.avatar_url}
                        name={req.sender.full_name}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-[var(--on-surface)] group-hover:text-[var(--primary)] group-hover:underline transition-colors truncate">
                          {req.sender.full_name}
                        </p>
                        <p className="text-xs text-[var(--on-surface-variant)]">
                          Wants to connect on DebtSync
                        </p>
                      </div>
                    </Link>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--outline-variant)]/15">
                      <button
                        type="button"
                        disabled={actionLoadingId === req.id}
                        onClick={() => handleRespondContact(req.id, 'declined')}
                        className="px-3 min-h-[40px] rounded-xl border border-[var(--outline-variant)]/40 text-[var(--on-surface-variant)] text-xs font-bold hover:bg-[var(--surface-container)] transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        Ignore
                      </button>
                      <button
                        type="button"
                        disabled={actionLoadingId === req.id}
                        onClick={() => handleRespondContact(req.id, 'accepted')}
                        className="px-3.5 min-h-[40px] rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">person_check</span>
                        <span>Connect</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Repayment Verifications */}
            {(activeTab === 'all' || activeTab === 'repayments') && groupedPendingRepayments.length > 0 && (
              <div className="space-y-2.5 pt-1">
                <div className="text-[11px] font-bold tracking-wide uppercase text-[var(--on-surface-variant)] px-1 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[14px] text-emerald-500">verified</span>
                  <span>Repayments to Verify ({groupedPendingRepayments.length})</span>
                </div>

                {groupedPendingRepayments.map((group) => (
                  <div
                    key={group.groupKey}
                    className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-emerald-500/25 space-y-2.5 shadow-2xs"
                  >
                    <div className="flex items-start gap-2.5">
                      <Avatar
                        src={group.payer.avatar_url}
                        name={group.payer.full_name}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <Link
                            href={`/directory/detail?id=${group.payer.id}`}
                            onClick={() => setIsOpen(false)}
                            className="text-xs font-bold text-[var(--on-surface)] hover:text-[var(--primary)] hover:underline truncate"
                          >
                            {group.payer.full_name}
                          </Link>
                          {group.items.length > 1 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 text-[10px] font-bold uppercase shrink-0">
                              {group.items.length} Loans
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                          Reported {group.items.length > 1 ? 'bulk repayment' : 'repayment'} of{' '}
                          <strong className="text-emerald-600 dark:text-emerald-400 font-numeric-ticker font-bold">
                            {formatCurrency(group.totalAmount, group.currency)}
                          </strong>
                        </p>

                        {/* Itemized Breakdown */}
                        <div className="mt-2 rounded-lg bg-[var(--surface-container)] border border-[var(--outline-variant)]/25 divide-y divide-[var(--outline-variant)]/15 overflow-hidden">
                          <div className="px-2.5 py-1 bg-[var(--surface-container-high)]/50 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
                            <span>Loan Breakdown</span>
                            <span>Allocated</span>
                          </div>
                          {group.items.map((item) => (
                            <div
                              key={item.id}
                              className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="text-[var(--on-surface)] font-medium truncate block">
                                  {item.debtLabel}
                                </span>
                                {item.debtInterestRate > 0 && (
                                  <span className="font-mono tabular-nums text-[10px] text-[var(--on-surface-variant)]">
                                    {item.debtInterestRate}% APR
                                  </span>
                                )}
                              </div>
                              <span className="font-numeric-ticker font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                                {formatCurrency(item.amount, group.currency)}
                              </span>
                            </div>
                          ))}
                        </div>

                        {group.commonNote && (
                          <p className="text-xs text-[var(--on-surface-variant)]/85 italic mt-1.5 line-clamp-2">
                            &quot;{group.commonNote}&quot;
                          </p>
                        )}

                        {group.transactionRef && (() => {
                          const disp = formatPaymentMethodDisplay(group.paymentMethod, group.transactionRef);
                          return (
                            <div className="mt-2 p-2 rounded-lg bg-[var(--surface-container)] border border-[var(--outline-variant)]/25 flex items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="material-symbols-outlined text-[15px] text-[var(--primary)] shrink-0">
                                  {disp.icon}
                                </span>
                                <span className="text-[var(--on-surface-variant)] font-medium shrink-0">
                                  {disp.fullLabel}:
                                </span>
                                <span className="font-mono tabular-nums font-bold text-[var(--on-surface)] truncate select-all">
                                  {group.transactionRef}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  if (group.transactionRef) {
                                    handleCopyReference(group.transactionRef);
                                  }
                                }}
                                className="text-[var(--primary)] hover:underline shrink-0 flex items-center gap-1 text-xs font-bold cursor-pointer min-h-[32px] px-1.5"
                                title="Copy reference ID"
                              >
                                <span className="material-symbols-outlined text-[14px]">content_copy</span>
                                <span>Copy</span>
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--outline-variant)]/15">
                      <button
                        type="button"
                        disabled={actionLoadingId === group.groupKey}
                        onClick={() =>
                          handleVerifyRepaymentGroup(group.paymentIds, 'declined', group.groupKey)
                        }
                        className="px-3 min-h-[40px] rounded-xl border border-[var(--error)]/30 text-[var(--error)] text-xs font-bold hover:bg-[var(--error)]/10 transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        Dispute
                      </button>
                      <button
                        type="button"
                        disabled={actionLoadingId === group.groupKey}
                        onClick={() =>
                          handleVerifyRepaymentGroup(group.paymentIds, 'accepted', group.groupKey)
                        }
                        className="px-3.5 min-h-[40px] rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 transition-colors shadow-xs disabled:opacity-50 cursor-pointer flex items-center gap-1"
                      >
                        <span className="material-symbols-outlined text-[15px]">done_all</span>
                        <span>
                          {actionLoadingId === group.groupKey
                            ? 'Verifying...'
                            : group.items.length > 1
                              ? `Verify All (${group.items.length})`
                              : 'Verify Receipt'}
                        </span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
  );

  return (
    <div className="relative">
      {/* Bell Button */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          triggerHaptic('light');
          if (typeof window !== 'undefined') {
            setOpenAsSheet(window.innerWidth < 768);
          }
          setIsOpen((prev) => !prev);
        }}
        className="relative w-11 h-11 md:w-10 md:h-10 rounded-xl flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors cursor-pointer shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/40 active:scale-90 native-tap"
        title="Notifications & pending requests"
        aria-label={
          totalNotifications > 0
            ? `Notifications (${totalNotifications} pending)`
            : 'Notifications'
        }
        aria-expanded={isOpen}
        aria-haspopup="dialog"
      >
        <span className="material-symbols-outlined text-[21px]">
          {totalNotifications > 0 ? 'notifications_active' : 'notifications'}
        </span>
        {totalNotifications > 0 && (
          <span className="absolute top-1 right-1 flex items-center justify-center min-w-[17px] h-[17px] px-1 bg-[var(--primary)] text-[var(--on-primary)] text-[10px] font-mono tabular-nums font-bold rounded-full shadow-sm">
            {totalNotifications}
          </span>
        )}
      </button>

      {/* Notification Sheet (portaled on mobile so backdrop-blur on <header> cannot trap position:fixed) */}
      {isOpen &&
        (openAsSheet && typeof document !== 'undefined'
          ? createPortal(
              <>
                <div
                  className="md:hidden fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] animate-in fade-in duration-150 touch-none"
                  onClick={() => setIsOpen(false)}
                  aria-hidden="true"
                />
                {panelContent}
              </>,
              document.body
            )
          : panelContent)}
    </div>
  );
}
