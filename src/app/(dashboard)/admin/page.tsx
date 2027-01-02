'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef, useDeferredValue } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/client';
import type { Debt, Payment, Profile, ActivityLogEntry } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import {
  calculateDebtBalance,
  type DebtBalanceCalculation,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  isVerifiedEffectivePayment,
  round2,
} from '@/lib/utils/interest';
import { calculateTrustScore, type TrustScoreBreakdown } from '@/lib/utils/trust-score';
import {
  isUPIMethod,
  formatPaymentMethodDisplay,
  detectUPIApp,
} from '@/lib/utils/upi-link';
import { getCleanDebtNotes } from '@/lib/utils/split-bills';
import { Avatar } from '@/components/ui/Avatar';
import { Modal } from '@/components/ui/Modal';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { useToast } from '@/components/ui/ToastProvider';

const AdminAnalyticsView = dynamic(
  () => import('@/components/admin/AdminAnalyticsView').then((m) => m.AdminAnalyticsView),
  { ssr: false }
);

const SYSTEM_PURGED_USER_ID = '00000000-0000-0000-0000-000000000001';

export type AdminTab = 'overview' | 'users' | 'transactions' | 'analytics';

export interface TelemetryEvent {
  id: string;
  timestamp: string;
  relativeTime: string;
  table: 'debts' | 'payments' | 'profiles' | 'activity_log';
  eventType: 'INSERT' | 'UPDATE' | 'DELETE';
  title: string;
  description: string;
  badgeClass: string;
  icon: string;
  payload: unknown;
}

type UserWithMetrics = Profile & {
  debtsCount: number;
  totalLentBalance: number;
  totalOwedBalance: number;
  netBalance: number;
  trustScore: number;
  trustRating: string;
  trustRatingColor: string;
  trustBreakdown: TrustScoreBreakdown;
};

interface RealtimeChangePayload {
  eventType?: 'INSERT' | 'UPDATE' | 'DELETE';
  new?: Record<string, unknown> | null;
  old?: Record<string, unknown> | null;
}

function isDisputedPayment(p: Payment): boolean {
  return (
    (p.is_verified === false && p.verified_at != null) ||
    (typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
  );
}

function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function formatTelemetryLog(
  l: ActivityLogEntry,
  profileMap: Map<string, Profile>,
  debtMap: Map<string, Debt>
): TelemetryEvent {
  const details = (l.details || {}) as Record<string, unknown>;
  const actor = l.user_id ? profileMap.get(l.user_id) : undefined;
  const actorName =
    asString(details.by_name) ||
    asString(details.actorName) ||
    actor?.full_name ||
    actor?.email?.split('@')[0] ||
    'System';

  const debt = l.debt_id ? debtMap.get(l.debt_id) : undefined;
  const lender = debt ? profileMap.get(debt.lender_id) || debt.lender : undefined;
  const borrower = debt ? profileMap.get(debt.borrower_id) || debt.borrower : undefined;

  const counterparty = l.user_id && debt && l.user_id === debt.lender_id ? borrower : lender;
  const counterpartyName =
    asString(details.target_name) ||
    asString(details.counterparty_name) ||
    counterparty?.full_name ||
    counterparty?.email?.split('@')[0] ||
    (debt ? (l.user_id === debt.lender_id ? 'Borrower' : 'Lender') : '');

  const amount = details.amount ?? debt?.principal;
  const currency = asString(details.currency) || debt?.currency || 'inr';
  const formattedAmt = amount != null ? formatCurrency(Number(amount), currency) : '';
  const rawNote = asString(details.note) || debt?.notes || '';
  const note = getCleanDebtNotes(rawNote);
  const targetEmail = asString(details.target_email) || 'user';

  const isAdminAction = l.action.startsWith('ADMIN_');
  let title = '';
  let description = '';
  let badgeClass = 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-400 border-indigo-500/20';
  let icon = 'security';

  switch (l.action) {
    case 'ADMIN_USER_ISOLATED':
    case 'ADMIN_ISOLATE_USER':
      title = 'Admin Quarantined Account';
      description = `${actorName} isolated ${targetEmail}${
        details.reason ? ` (${String(details.reason)})` : ''
      }`;
      badgeClass = 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/20';
      icon = 'gpp_bad';
      break;

    case 'ADMIN_USER_RESTORED':
    case 'ADMIN_USER_UNISOLATED':
    case 'ADMIN_LIFT_ISOLATION':
      title = 'Admin Restored Account';
      description = `${actorName} lifted isolation for ${targetEmail}`;
      badgeClass = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/20';
      icon = 'verified_user';
      break;

    case 'ADMIN_USER_VERIFIED':
      title = 'Admin Verified Account';
      description = `${actorName} verified ${targetEmail}`;
      badgeClass = 'bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/20';
      icon = 'verified';
      break;

    case 'ADMIN_USER_UNVERIFIED':
      title = 'Admin Removed Verification';
      description = `${actorName} cleared verification for ${targetEmail}`;
      badgeClass = 'bg-neutral-500/15 text-neutral-700 dark:text-neutral-300 border-neutral-500/20';
      icon = 'remove_moderator';
      break;

    case 'ADMIN_FORCE_REVERIFICATION':
    case 'ADMIN_FORCE_REVERIFY':
      title = 'Admin Requested Reverification';
      description = `${actorName} flagged ${targetEmail} for reverification`;
      badgeClass = 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/20';
      icon = 'history_edu';
      break;

    case 'ADMIN_USER_PURGED':
    case 'ADMIN_PURGE_USER':
      title = 'Admin Purged Account';
      description = `${actorName} purged ${targetEmail}`;
      badgeClass = 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/20';
      icon = 'person_remove';
      break;

    case 'debt_pending_reminder': {
      const remCount = Number(details.reminder_number || details.reminder_count || 1);
      title = `Pending Reminder (${remCount}/2)`;
      description = `${actorName} reminded ${counterpartyName || 'borrower'}${
        formattedAmt ? ` for ${formattedAmt}` : ''
      }`;
      badgeClass = 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/20';
      icon = 'notification_important';
      break;
    }

    case 'payment_reminder': {
      const channel = asString(details.channel, 'all');
      const channelLabel =
        channel === 'both'
          ? 'Email + Push'
          : channel === 'email'
          ? 'Email'
          : channel === 'push'
          ? 'Push'
          : 'Reminder';
      title = `Payment Reminder (${channelLabel})`;
      description = `${actorName} reminded ${counterpartyName || 'borrower'}${
        formattedAmt ? ` for ${formattedAmt}` : ''
      }`;
      badgeClass = 'bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/20';
      icon = 'send_time_extension';
      break;
    }

    case 'due_date_reminder':
      title = 'Due Date Alert Sent';
      description = `Reminder sent to ${counterpartyName || 'borrower'}${
        formattedAmt ? ` for ${formattedAmt}` : ''
      }`;
      badgeClass = 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/20';
      icon = 'alarm';
      break;

    case 'payment_made':
    case 'payment_created':
    case 'repayment_reported':
      title = `Payment ${l.action === 'repayment_reported' ? 'Reported' : 'Submitted'}: ${formattedAmt}`;
      description = `${actorName} → ${counterpartyName || 'lender'}${note ? ` • "${note}"` : ''}`;
      badgeClass = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/20';
      icon = 'payments';
      break;

    case 'payment_verified':
      title = `Payment Verified: ${formattedAmt}`;
      description = `${actorName} verified repayment from ${counterpartyName || 'borrower'}`;
      badgeClass = 'bg-teal-500/15 text-teal-700 dark:text-teal-400 border-teal-500/20';
      icon = 'task_alt';
      break;

    case 'payment_disputed':
      title = 'Payment Disputed';
      description = `${actorName} disputed repayment with ${counterpartyName || 'counterparty'}`;
      badgeClass = 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/20';
      icon = 'report_problem';
      break;

    case 'debt_created':
      title = `Loan Created: ${formattedAmt}`;
      description = `${actorName} with ${counterpartyName || 'friend'}${note ? ` • "${note}"` : ''}`;
      badgeClass = 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-400 border-indigo-500/20';
      icon = 'receipt_long';
      break;

    case 'debt_accepted':
      title = 'Agreement Accepted';
      description = `${actorName} accepted request from ${counterpartyName || 'friend'}`;
      badgeClass = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/20';
      icon = 'check_circle';
      break;

    case 'debt_settled':
      title = `Loan Settled: ${formattedAmt}`;
      description = `Cleared between ${lender?.full_name || 'Lender'} and ${borrower?.full_name || 'Borrower'}`;
      badgeClass = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/20';
      icon = 'verified';
      break;

    case 'debt_declined':
      title = 'Agreement Declined';
      description = `${actorName} declined request from ${counterpartyName || 'friend'}`;
      badgeClass = 'bg-neutral-500/15 text-neutral-700 dark:text-neutral-400 border-neutral-500/20';
      icon = 'cancel';
      break;

    default:
      if (isAdminAction) {
        title = `Admin: ${l.action.replace('ADMIN_', '').replace(/_/g, ' ')}`;
        description = `${actorName}: ${targetEmail !== 'user' ? targetEmail : note || 'Moderation event'}`;
        badgeClass = 'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30';
        icon = 'admin_panel_settings';
      } else {
        title = l.action.replace(/_/g, ' ');
        description = `${actorName}${counterpartyName ? ` with ${counterpartyName}` : ''}${
          formattedAmt ? ` • ${formattedAmt}` : ''
        }`;
      }
      break;
  }

  const logDate = new Date(l.created_at);
  return {
    id: `hist_${l.id}`,
    timestamp: logDate.toISOString(),
    relativeTime: logDate.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    table: 'activity_log',
    eventType: 'INSERT',
    title,
    description,
    badgeClass,
    icon,
    payload: l,
  };
}

export default function AdminDashboardPage() {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();

  const [authChecked, setAuthChecked] = useState(false);
  const [isAdminAuthorized, setIsAdminAuthorized] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const { setViewMode } = useViewMode(isAdminAuthorized);

  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [currency, setCurrency] = useState('inr');

  const [allProfiles, setAllProfiles] = useState<Profile[]>([]);
  const [allDebts, setAllDebts] = useState<Debt[]>([]);
  const [allPayments, setAllPayments] = useState<Payment[]>([]);

  const allProfilesRef = useRef<Profile[]>([]);
  const allDebtsRef = useRef<Debt[]>([]);

  // Live telemetry
  const [liveEvents, setLiveEvents] = useState<TelemetryEvent[]>([]);
  const [isLivePaused, setIsLivePaused] = useState(false);
  const [isWebSocketActive, setIsWebSocketActive] = useState(false);
  const [liveFilter, setLiveFilter] = useState<'all' | 'payments' | 'debts' | 'profiles' | 'admin'>('all');
  const [selectedTelemetryEvent, setSelectedTelemetryEvent] = useState<TelemetryEvent | null>(null);
  const livePausedRef = useRef(isLivePaused);

  useEffect(() => {
    allProfilesRef.current = allProfiles;
  }, [allProfiles]);

  useEffect(() => {
    allDebtsRef.current = allDebts;
  }, [allDebts]);

  useEffect(() => {
    livePausedRef.current = isLivePaused;
  }, [isLivePaused]);

  // Users tab
  const [userSearch, setUserSearch] = useState('');
  const deferredUserSearch = useDeferredValue(userSearch);
  const [userFilter, setUserFilter] = useState<
    'all' | 'registered' | 'ghost' | 'isolated' | 'active_debts' | 'email_on' | 'email_off'
  >('all');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [emailStatsState, setEmailStatsState] = useState<{
    userId: string;
    count24h: number;
  } | null>(null);

  const [isolationTarget, setIsolationTarget] = useState<Profile | null>(null);
  const [isolationReasonInput, setIsolationReasonInput] = useState('');
  const [purgeTarget, setPurgeTarget] = useState<Profile | null>(null);
  const [purgeForceCascade, setPurgeForceCascade] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  // Transactions tab
  const [txnSearch, setTxnSearch] = useState('');
  const deferredTxnSearch = useDeferredValue(txnSearch);
  const [txnStatusFilter, setTxnStatusFilter] = useState<'all' | 'active' | 'settled' | 'pending' | 'disputed'>('all');
  const [txnMethodFilter, setTxnMethodFilter] = useState<string>('all');
  const [selectedDebtDetail, setSelectedDebtDetail] = useState<Debt | null>(null);

  const adminRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 1. Sync URL tab param on mount via queueMicrotask and listen to cross-component tab events
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const syncFromUrl = () => {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get('tab') as AdminTab | 'live' | null;
      if (tabParam === 'live' || tabParam === 'overview') {
        setActiveTab('overview');
      } else if (tabParam && ['users', 'transactions', 'analytics'].includes(tabParam)) {
        setActiveTab(tabParam as AdminTab);
      }
    };
    const timer = setTimeout(syncFromUrl, 0);

    const handleTabEvent = (e: Event) => {
      const t = (e as CustomEvent<{ tab?: string }>).detail?.tab;
      if (t === 'live' || t === 'overview') setActiveTab('overview');
      else if (t && ['users', 'transactions', 'analytics'].includes(t)) {
        setActiveTab(t as AdminTab);
      }
    };
    window.addEventListener('debtsync:admin_tab_changed', handleTabEvent);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('debtsync:admin_tab_changed', handleTabEvent);
    };
  }, []);

  // 2. Verify BOTH is_admin and is_super_admin BEFORE fetching platform data or opening Realtime!
  useEffect(() => {
    let cancelled = false;
    async function checkAdminPrivilege() {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user || cancelled) {
          if (!cancelled) {
            setIsAdminAuthorized(false);
            setAuthChecked(true);
            setLoading(false);
          }
          return;
        }
        setCurrentUserId(user.id);

        const { data: myProfile } = await supabase
          .from('profiles')
          .select('id, is_admin, is_super_admin')
          .eq('id', user.id)
          .maybeSingle();

        const authorized = Boolean(myProfile?.is_admin || myProfile?.is_super_admin);
        if (!cancelled) {
          setIsAdminAuthorized(authorized);
          setAuthChecked(true);
          if (!authorized) setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setIsAdminAuthorized(false);
          setAuthChecked(true);
          setLoading(false);
        }
      }
    }
    checkAdminPrivilege();
    return () => {
      cancelled = true;
    };
  }, [supabase]);

  const handleSelectTab = (tab: AdminTab) => {
    setActiveTab(tab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (tab === 'overview') url.searchParams.delete('tab');
      else url.searchParams.set('tab', tab);
      window.history.replaceState(window.history.state, '', url.toString());
      window.dispatchEvent(new CustomEvent('debtsync:admin_tab_changed', { detail: { tab } }));
    }
  };

  const addTelemetryEvent = useCallback(
    (event: Omit<TelemetryEvent, 'id' | 'timestamp' | 'relativeTime'>) => {
      const now = new Date();
      const newEvt: TelemetryEvent = {
        ...event,
        id: `evt-${Date.now()}-${Math.random().toString(36).substring(6)}`,
        timestamp: now.toISOString(),
        relativeTime: now.toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
      };
      setLiveEvents((prev) => [newEvt, ...prev].slice(0, 100));
    },
    []
  );

  const fetchAdminData = useCallback(
    async (isSilent = false) => {
      if (!isAdminAuthorized) return;
      if (!isSilent) setLoading(true);
      try {
        const user = await getCurrentUserFast(supabase);
        if (user) {
          const { data: settings } = await supabase
            .from('user_settings')
            .select('default_currency')
            .eq('user_id', user.id)
            .maybeSingle();
          if (settings?.default_currency) setCurrency(settings.default_currency);
        }

        const [profilesRes, debtsRes, paymentsRes, logsRes] = await Promise.all([
          supabase.from('profiles').select('*').order('created_at', { ascending: false }),
          supabase
            .from('debts')
            .select(`
              *,
              lender:profiles!debts_lender_id_fkey(*),
              borrower:profiles!debts_borrower_id_fkey(*)
            `)
            .order('created_at', { ascending: false }),
          supabase
            .from('payments')
            .select(`
              *,
              payer:profiles!payments_paid_by_fkey(*),
              debt:debts(*)
            `)
            .order('created_at', { ascending: false }),
          supabase
            .from('activity_log')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(100),
        ]);

        const fetchedProfiles = (profilesRes.data || []) as Profile[];
        const fetchedDebts = (debtsRes.data || []) as Debt[];
        const fetchedPayments = (paymentsRes.data || []) as Payment[];
        const fetchedLogs = (logsRes.data || []) as ActivityLogEntry[];

        if (profilesRes.data) {
          setAllProfiles(fetchedProfiles);
          allProfilesRef.current = fetchedProfiles;
        }
        if (debtsRes.data) {
          setAllDebts(fetchedDebts);
          allDebtsRef.current = fetchedDebts;
        }
        if (paymentsRes.data) setAllPayments(fetchedPayments);
        if (logsRes.data) {
          const pMap = new Map<string, Profile>(fetchedProfiles.map((p) => [p.id, p]));
          const dMap = new Map<string, Debt>(fetchedDebts.map((d) => [d.id, d]));
          setLiveEvents((prev) =>
            prev.length > 0 ? prev : fetchedLogs.slice(0, 30).map((l) => formatTelemetryLog(l, pMap, dMap))
          );
        }
      } catch (err) {
        console.error('Error fetching admin data:', err);
        toast.error('Failed to load admin records.');
      } finally {
        if (!isSilent) setLoading(false);
      }
    },
    [supabase, isAdminAuthorized, toast]
  );

  // Only load data once admin authorization is verified
  useEffect(() => {
    if (!authChecked || !isAdminAuthorized) return;
    const timer = setTimeout(() => {
      void fetchAdminData(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [authChecked, isAdminAuthorized, fetchAdminData]);

  const scheduleAdminRefresh = useCallback(() => {
    if (livePausedRef.current) return;
    if (adminRefreshTimerRef.current !== null) {
      clearTimeout(adminRefreshTimerRef.current);
    }
    adminRefreshTimerRef.current = setTimeout(() => {
      adminRefreshTimerRef.current = null;
      if (!livePausedRef.current) {
        void fetchAdminData(true);
      }
    }, 500);
  }, [fetchAdminData]);

  // Only subscribe to Realtime channels once admin authorization is verified
  useEffect(() => {
    if (!authChecked || !isAdminAuthorized) return;

    const channelName = `admin_live_stream_${Math.random().toString(36).substring(7)}`;
    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, (payload: RealtimeChangePayload) => {
        const rec = (payload.new || payload.old || {}) as Record<string, unknown>;
        const evType = payload.eventType || 'UPDATE';
        const payer = allProfilesRef.current.find((p) => p.id === rec.paid_by);
        const debt = allDebtsRef.current.find((d) => d.id === rec.debt_id);
        const lender = debt ? allProfilesRef.current.find((p) => p.id === debt.lender_id) : undefined;
        const payerName = payer?.full_name || payer?.email?.split('@')[0] || 'Borrower';
        const lenderName = lender?.full_name || lender?.email?.split('@')[0] || 'Lender';
        const amtStr = formatCurrency(Number(rec.amount || 0), asString(rec.currency, 'inr'));

        addTelemetryEvent({
          table: 'payments',
          eventType: evType,
          title: evType === 'INSERT' ? `Payment Submitted: ${amtStr}` : `Payment ${evType}: ${amtStr}`,
          description: `${payerName} → ${lenderName} via ${asString(rec.payment_method, 'UPI')} ${
            rec.is_verified ? '(Verified)' : '(Pending)'
          }`,
          badgeClass:
            evType === 'INSERT'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
              : 'bg-blue-500/15 text-blue-700 dark:text-blue-400 border-blue-500/20',
          icon: 'payments',
          payload,
        });
        scheduleAdminRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'debts' }, (payload: RealtimeChangePayload) => {
        const rec = (payload.new || payload.old || {}) as Record<string, unknown>;
        const evType = payload.eventType || 'UPDATE';
        const lender = allProfilesRef.current.find((p) => p.id === rec.lender_id);
        const borrower = allProfilesRef.current.find((p) => p.id === rec.borrower_id);
        const lenderName = lender?.full_name || lender?.email?.split('@')[0] || 'Lender';
        const borrowerName = borrower?.full_name || borrower?.email?.split('@')[0] || 'Borrower';
        const principalStr = formatCurrency(Number(rec.principal || 0), asString(rec.currency, 'inr'));
        const cleanNote = getCleanDebtNotes(asString(rec.notes));
        const statusStr = asString(rec.status, 'pending');

        addTelemetryEvent({
          table: 'debts',
          eventType: evType,
          title: evType === 'INSERT' ? `New Loan: ${principalStr}` : `Loan ${evType}: ${principalStr} (${statusStr})`,
          description: `${lenderName} → ${borrowerName} • Status: ${statusStr}${
            cleanNote ? ` • "${cleanNote}"` : ''
          }`,
          badgeClass:
            statusStr === 'settled'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
              : statusStr === 'disputed'
              ? 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/20'
              : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-400 border-indigo-500/20',
          icon: 'receipt_long',
          payload,
        });
        scheduleAdminRefresh();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, (payload: RealtimeChangePayload) => {
        const rec = (payload.new || payload.old || {}) as Record<string, unknown>;
        const evType = payload.eventType || 'UPDATE';
        addTelemetryEvent({
          table: 'profiles',
          eventType: evType,
          title:
            evType === 'INSERT'
              ? `New User: ${asString(rec.full_name) || asString(rec.email)}`
              : `Profile Updated: ${asString(rec.full_name) || asString(rec.email)}`,
          description: `${asString(rec.email)} ${
            rec.is_isolated ? '[ISOLATED]' : rec.is_verified ? '[VERIFIED]' : ''
          }`,
          badgeClass: rec.is_isolated
            ? 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/20'
            : 'bg-teal-500/15 text-teal-700 dark:text-teal-400 border-teal-500/20',
          icon: 'person',
          payload,
        });
        scheduleAdminRefresh();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity_log' }, (payload: RealtimeChangePayload) => {
        const rec = (payload.new || {}) as unknown as ActivityLogEntry;
        const pMap = new Map<string, Profile>(allProfilesRef.current.map((p) => [p.id, p]));
        const dMap = new Map<string, Debt>(allDebtsRef.current.map((d) => [d.id, d]));
        const evt = formatTelemetryLog(rec, pMap, dMap);
        addTelemetryEvent({
          table: 'activity_log',
          eventType: 'INSERT',
          title: evt.title,
          description: evt.description,
          badgeClass: evt.badgeClass,
          icon: evt.icon,
          payload,
        });
      })
      .subscribe((status: string) => {
        setIsWebSocketActive(status === 'SUBSCRIBED');
      });

    return () => {
      if (adminRefreshTimerRef.current !== null) {
        clearTimeout(adminRefreshTimerRef.current);
        adminRefreshTimerRef.current = null;
      }
      supabase.removeChannel(channel);
    };
  }, [authChecked, isAdminAuthorized, supabase, addTelemetryEvent, scheduleAdminRefresh]);

  // Scoped datasets
  const regularProfiles = useMemo(
    () => allProfiles.filter((p) => p.id !== SYSTEM_PURGED_USER_ID && !p.is_purged),
    [allProfiles]
  );

  const existingUserIds = useMemo(
    () => new Set(regularProfiles.map((p) => p.id)),
    [regularProfiles]
  );

  // Exclude purged and declined agreements from validDebts volume/KPIs
  const validDebts = useMemo(
    () =>
      allDebts.filter(
        (d) =>
          existingUserIds.has(d.lender_id) &&
          existingUserIds.has(d.borrower_id) &&
          !isDebtPurgedByAdmin(d) &&
          d.status !== 'purged' &&
          d.status !== 'declined'
      ),
    [allDebts, existingUserIds]
  );

  const validDebtIds = useMemo(() => new Set(validDebts.map((d) => d.id)), [validDebts]);

  const validPayments = useMemo(
    () =>
      allPayments.filter(
        (p) => validDebtIds.has(p.debt_id) && p.paid_by != null && existingUserIds.has(p.paid_by)
      ),
    [allPayments, validDebtIds, existingUserIds]
  );

  const paymentsByDebt = useMemo(
    () => groupPaymentsByDebt(validPayments),
    [validPayments]
  );

  const debtBalancesById = useMemo(() => {
    const map = new Map<string, DebtBalanceCalculation>();
    const empty: Payment[] = [];
    for (const d of validDebts) {
      map.set(d.id, calculateDebtBalance(d, paymentsByDebt.get(d.id) ?? empty));
    }
    return map;
  }, [validDebts, paymentsByDebt]);

  const debtsByUser = useMemo(() => {
    const map = new Map<
      string,
      { all: Debt[]; lent: Debt[]; borrowed: Debt[]; payments: Payment[] }
    >();
    const ensure = (id: string) => {
      let bucket = map.get(id);
      if (!bucket) {
        bucket = { all: [], lent: [], borrowed: [], payments: [] };
        map.set(id, bucket);
      }
      return bucket;
    };
    for (const d of validDebts) {
      const dPayments = paymentsByDebt.get(d.id) ?? [];
      const lenderBucket = ensure(d.lender_id);
      lenderBucket.all.push(d);
      lenderBucket.lent.push(d);
      for (const p of dPayments) lenderBucket.payments.push(p);

      if (d.borrower_id !== d.lender_id) {
        const borrowerBucket = ensure(d.borrower_id);
        borrowerBucket.all.push(d);
        borrowerBucket.borrowed.push(d);
        for (const p of dPayments) borrowerBucket.payments.push(p);
      } else {
        lenderBucket.borrowed.push(d);
      }
    }
    return map;
  }, [validDebts, paymentsByDebt]);

  // Compute trust scores ONCE per regular profile and share between KPI metrics and Users table
  const trustByUserId = useMemo(() => {
    const map = new Map<string, TrustScoreBreakdown>();
    for (const p of regularProfiles) {
      const bucket = debtsByUser.get(p.id);
      map.set(
        p.id,
        calculateTrustScore(bucket?.all ?? [], bucket?.payments ?? [], p.id, {
          isIsolated: p.is_isolated,
          isVerified: p.is_verified,
        })
      );
    }
    return map;
  }, [regularProfiles, debtsByUser]);

  const metrics = useMemo(() => {
    const totalUsers = regularProfiles.length;
    const registeredUsers = regularProfiles.filter((p) => !p.is_shadow).length;
    const ghostUsers = regularProfiles.filter((p) => p.is_shadow).length;
    const isolatedUsers = regularProfiles.filter((p) => p.is_isolated).length;

    let totalPrincipalVolume = 0;
    let totalOutstandingVolume = 0;
    let settledDebtsCount = 0;
    let activeDebtsCount = 0;
    let pendingDebtsCount = 0;
    let disputedCount = 0;

    for (const d of validDebts) {
      totalPrincipalVolume += Number(d.principal) || 0;
      if (d.status === 'settled') settledDebtsCount++;
      else if (d.status === 'active') activeDebtsCount++;
      else if (d.status === 'pending') pendingDebtsCount++;
      else if (d.status === 'disputed') disputedCount++;

      if (d.status === 'active' || d.status === 'disputed') {
        totalOutstandingVolume += debtBalancesById.get(d.id)?.currentBalance ?? 0;
      }
    }

    let totalRepaymentsVolume = 0;
    let pendingPaymentsCount = 0;
    let disputedPaymentsCount = 0;
    for (const p of validPayments) {
      if (isVerifiedEffectivePayment(p)) {
        totalRepaymentsVolume += Number(p.amount) || 0;
      }
      if (isDisputedPayment(p)) {
        disputedPaymentsCount++;
      } else if (!p.is_verified) {
        pendingPaymentsCount++;
      }
    }

    let scoreSum = 0;
    let scoredCount = 0;
    for (const trust of trustByUserId.values()) {
      if (trust.score > 0) {
        scoreSum += trust.score;
        scoredCount++;
      }
    }
    const avgTrustScore = scoredCount > 0 ? Math.round(scoreSum / scoredCount) : -1;

    return {
      totalUsers,
      registeredUsers,
      ghostUsers,
      isolatedUsers,
      totalPrincipalVolume: round2(totalPrincipalVolume),
      totalOutstandingVolume: round2(totalOutstandingVolume),
      totalRepaymentsVolume: round2(totalRepaymentsVolume),
      totalDebts: validDebts.length,
      settledDebtsCount,
      activeDebtsCount,
      pendingDebtsCount,
      disputedCount: disputedCount + disputedPaymentsCount,
      pendingPaymentsCount,
      avgTrustScore,
    };
  }, [regularProfiles, validDebts, validPayments, debtBalancesById, trustByUserId]);

  // Lazily build usersWithMetrics ONLY when Users tab or User Controls modal is active
  const usersWithMetrics = useMemo<UserWithMetrics[]>(() => {
    if (activeTab !== 'users' && !selectedUserId) return [];
    return allProfiles.map((profile) => {
      const bucket = debtsByUser.get(profile.id);
      const userDebts = bucket?.all ?? [];
      const userLentDebts = bucket?.lent ?? [];
      const userBorrowDebts = bucket?.borrowed ?? [];

      let totalLentBalance = 0;
      for (const d of userLentDebts) {
        if (d.status !== 'active' && d.status !== 'disputed') continue;
        totalLentBalance += debtBalancesById.get(d.id)?.currentBalance ?? 0;
      }

      let totalOwedBalance = 0;
      for (const d of userBorrowDebts) {
        if (d.status !== 'active' && d.status !== 'disputed') continue;
        totalOwedBalance += debtBalancesById.get(d.id)?.currentBalance ?? 0;
      }

      const trust =
        trustByUserId.get(profile.id) ??
        calculateTrustScore(userDebts, bucket?.payments ?? [], profile.id, {
          isIsolated: profile.is_isolated,
          isVerified: profile.is_verified,
        });

      return {
        ...profile,
        debtsCount: userDebts.length,
        totalLentBalance: round2(totalLentBalance),
        totalOwedBalance: round2(totalOwedBalance),
        netBalance: round2(totalLentBalance - totalOwedBalance),
        trustScore: trust.score,
        trustRating: trust.rating,
        trustRatingColor: trust.ratingColor,
        trustBreakdown: trust,
      };
    });
  }, [activeTab, selectedUserId, allProfiles, debtsByUser, debtBalancesById, trustByUserId]);

  const selectedUser = useMemo<UserWithMetrics | null>(
    () => (selectedUserId ? usersWithMetrics.find((u) => u.id === selectedUserId) || null : null),
    [selectedUserId, usersWithMetrics]
  );

  const selectedUserEmailStats: { count24h: number; loading: boolean } | null =
    !isAdminAuthorized || !selectedUser || selectedUser.is_shadow
      ? null
      : emailStatsState?.userId === selectedUser.id
        ? { count24h: emailStatsState.count24h, loading: false }
        : { count24h: 0, loading: true };

  // Fetch 24h email dispatch stats for selected user
  useEffect(() => {
    if (!isAdminAuthorized || !selectedUser || selectedUser.is_shadow) return;

    const targetId = selectedUser.id;
    let isCancelled = false;

    async function fetchEmailStats() {
      try {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const { count, error } = await supabase
          .from('email_logs')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', targetId)
          .eq('status', 'sent')
          .gte('created_at', since);

        if (!isCancelled) {
          setEmailStatsState({
            userId: targetId,
            count24h: error ? 0 : count || 0,
          });
        }
      } catch {
        if (!isCancelled) setEmailStatsState({ userId: targetId, count24h: 0 });
      }
    }

    fetchEmailStats();
    return () => {
      isCancelled = true;
    };
  }, [isAdminAuthorized, selectedUser, supabase]);

  const filteredUsers = useMemo(() => {
    if (activeTab !== 'users') return [];
    const q = deferredUserSearch.toLowerCase().trim();
    return usersWithMetrics.filter((u) => {
      const isTombstone = u.id === SYSTEM_PURGED_USER_ID || Boolean(u.is_purged);
      if (userFilter === 'registered' && (u.is_shadow || isTombstone)) return false;
      if (userFilter === 'ghost' && (!u.is_shadow || isTombstone)) return false;
      if (userFilter === 'isolated' && (!u.is_isolated || isTombstone)) return false;
      if (userFilter === 'active_debts' && (u.debtsCount === 0 || isTombstone)) return false;
      if (userFilter === 'email_on' && (!u.notify_email || isTombstone || u.is_shadow)) return false;
      if (userFilter === 'email_off' && (u.notify_email || isTombstone || u.is_shadow)) return false;
      if (userFilter === 'all' && isTombstone && !q) return false;

      if (!q) return true;
      return (
        Boolean(u.full_name?.toLowerCase().includes(q)) ||
        Boolean(u.email?.toLowerCase().includes(q)) ||
        Boolean(u.phone?.includes(q)) ||
        Boolean(u.upi_id?.toLowerCase().includes(q)) ||
        u.id.includes(q)
      );
    });
  }, [activeTab, usersWithMetrics, deferredUserSearch, userFilter]);

  const filteredLiveEvents = useMemo(() => {
    if (liveFilter === 'all') return liveEvents;
    if (liveFilter === 'payments') return liveEvents.filter((e) => e.table === 'payments');
    if (liveFilter === 'debts') return liveEvents.filter((e) => e.table === 'debts');
    if (liveFilter === 'profiles') return liveEvents.filter((e) => e.table === 'profiles');
    if (liveFilter === 'admin') return liveEvents.filter((e) => e.table === 'activity_log');
    return liveEvents;
  }, [liveEvents, liveFilter]);

  const filteredDebtRows = useMemo(() => {
    if (activeTab !== 'transactions') return [];
    const q = deferredTxnSearch.toLowerCase().trim();
    const empty: Payment[] = [];
    const rows: Array<{
      debt: Debt;
      balance: number;
      totalPaid: number;
      latestPayment: Payment | undefined;
      methodLabel: string | null;
    }> = [];

    for (const d of validDebts) {
      if (txnStatusFilter !== 'all' && d.status !== txnStatusFilter) continue;

      const debtPayments = paymentsByDebt.get(d.id) ?? empty;

      if (txnMethodFilter !== 'all') {
        const hasMethod = debtPayments.some((p) => {
          if (txnMethodFilter === 'upi') return isUPIMethod(p.payment_method);
          return (p.payment_method || 'other') === txnMethodFilter;
        });
        if (!hasMethod) continue;
      }

      if (q) {
        const lenderName = d.lender?.full_name?.toLowerCase() || d.lender?.email?.toLowerCase() || '';
        const borrowerName = d.borrower?.full_name?.toLowerCase() || d.borrower?.email?.toLowerCase() || '';
        const notes = getCleanDebtNotes(d.notes).toLowerCase();
        const matchesUtr = debtPayments.some(
          (p) => p.transaction_ref?.toLowerCase().includes(q)
        );

        if (
          !lenderName.includes(q) &&
          !borrowerName.includes(q) &&
          !notes.includes(q) &&
          !d.id.toLowerCase().includes(q) &&
          !matchesUtr
        ) {
          continue;
        }
      }

      const calc = debtBalancesById.get(d.id) ?? calculateDebtBalance(d, debtPayments);
      const latestPayment = debtPayments[0];
      const methodDisp = latestPayment
        ? formatPaymentMethodDisplay(latestPayment.payment_method, latestPayment.transaction_ref)
        : null;

      rows.push({
        debt: d,
        balance: calc.currentBalance,
        totalPaid: calc.totalPaid,
        latestPayment,
        methodLabel: methodDisp?.fullLabel ?? null,
      });
    }

    return rows;
  }, [activeTab, validDebts, paymentsByDebt, debtBalancesById, deferredTxnSearch, txnStatusFilter, txnMethodFilter]);

  const selectedDebtPayments = useMemo(
    () => (selectedDebtDetail ? paymentsByDebt.get(selectedDebtDetail.id) ?? [] : []),
    [selectedDebtDetail, paymentsByDebt]
  );

  // --- Moderation handlers (no duplicate activity_log inserts when RPC succeeds!) ---
  const handleToggleIsolation = async (targetUser: Profile, isolate: boolean, reason?: string) => {
    setActionLoading(true);
    try {
      let rpcSuccess = false;
      const { data, error } = await supabase.rpc('admin_toggle_user_isolation', {
        target_user_id: targetUser.id,
        isolate,
        reason: reason || null,
      });
      if (!error && data?.success) {
        rpcSuccess = true;
      } else {
        const { error: updErr } = await supabase
          .from('profiles')
          .update({
            is_isolated: isolate,
            isolation_reason: isolate ? reason || 'Isolated by admin' : null,
          })
          .eq('id', targetUser.id);
        if (updErr) throw updErr;
      }

      setAllProfiles((prev) =>
        prev.map((p) =>
          p.id === targetUser.id
            ? { ...p, is_isolated: isolate, isolation_reason: isolate ? reason || null : null }
            : p
        )
      );

      if (!rpcSuccess && currentUserId) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          action: isolate ? 'ADMIN_USER_ISOLATED' : 'ADMIN_USER_RESTORED',
          details: {
            target_user_id: targetUser.id,
            target_email: targetUser.email,
            reason: reason || null,
          },
        });
      }

      setIsolationTarget(null);
      setIsolationReasonInput('');
      toast.success(isolate ? 'Account placed in isolation.' : 'Account isolation lifted.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleToggleVerification = async (targetUser: Profile, verified: boolean) => {
    setActionLoading(true);
    try {
      let rpcSuccess = false;
      const { data, error } = await supabase.rpc('admin_toggle_user_verification', {
        target_user_id: targetUser.id,
        verified,
      });
      if (!error && data?.success) {
        rpcSuccess = true;
      } else {
        const { error: updErr } = await supabase
          .from('profiles')
          .update({ is_verified: verified, needs_reverification: false })
          .eq('id', targetUser.id);
        if (updErr) throw updErr;
      }

      setAllProfiles((prev) =>
        prev.map((p) =>
          p.id === targetUser.id
            ? { ...p, is_verified: verified, needs_reverification: false }
            : p
        )
      );

      if (!rpcSuccess && currentUserId) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          action: verified ? 'ADMIN_USER_VERIFIED' : 'ADMIN_USER_UNVERIFIED',
          details: { target_user_id: targetUser.id, target_email: targetUser.email },
        });
      }

      toast.success(verified ? 'Account marked verified.' : 'Verification cleared.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleForceReverification = async (targetUser: Profile) => {
    setActionLoading(true);
    try {
      let rpcSuccess = false;
      const { data, error } = await supabase.rpc('admin_force_reverification', {
        target_user_id: targetUser.id,
      });
      if (!error && data?.success) {
        rpcSuccess = true;
      } else {
        const { error: updErr } = await supabase
          .from('profiles')
          .update({ needs_reverification: true, is_verified: false })
          .eq('id', targetUser.id);
        if (updErr) throw updErr;
      }

      setAllProfiles((prev) =>
        prev.map((p) =>
          p.id === targetUser.id
            ? { ...p, needs_reverification: true, is_verified: false }
            : p
        )
      );

      if (!rpcSuccess && currentUserId) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          action: 'ADMIN_FORCE_REVERIFICATION',
          details: { target_user_id: targetUser.id, target_email: targetUser.email },
        });
      }

      toast.success('Reverification required for this account.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleToggleUserEmailNotif = async (targetUser: Profile, enabled: boolean) => {
    setActionLoading(true);
    try {
      let rpcSuccess = false;
      const { data, error } = await supabase.rpc('admin_toggle_user_email_notif', {
        p_target_user_id: targetUser.id,
        p_enabled: enabled,
      });
      if (!error && data?.success) {
        rpcSuccess = true;
      } else {
        const { error: updErr } = await supabase
          .from('profiles')
          .update({ notify_email: enabled })
          .eq('id', targetUser.id);
        if (updErr) throw updErr;
      }

      setAllProfiles((prev) =>
        prev.map((p) => (p.id === targetUser.id ? { ...p, notify_email: enabled } : p))
      );

      if (!rpcSuccess && currentUserId) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          action: enabled ? 'ADMIN_USER_EMAIL_ENABLED' : 'ADMIN_USER_EMAIL_MUTED',
          details: { target_user_id: targetUser.id, target_email: targetUser.email, notify_email: enabled },
        });
      }

      toast.success(enabled ? 'Email notifications enabled.' : 'Email notifications muted.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to update email preference.');
    } finally {
      setActionLoading(false);
    }
  };

  const handleResetUserEmailLimit = async (targetUser: Profile) => {
    setActionLoading(true);
    try {
      let rpcSuccess = false;
      const { data, error } = await supabase.rpc('admin_reset_user_email_limit', {
        p_target_user_id: targetUser.id,
      });
      if (!error && data?.success) {
        rpcSuccess = true;
      } else {
        await supabase
          .from('email_logs')
          .delete()
          .eq('user_id', targetUser.id)
          .gte('created_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
      }

      setEmailStatsState({ userId: targetUser.id, count24h: 0 });

      if (!rpcSuccess && currentUserId) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          action: 'ADMIN_RESET_USER_EMAIL_LIMIT',
          details: { target_user_id: targetUser.id, target_email: targetUser.email },
        });
      }

      toast.success('24-hour email limit reset.');
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset email limit.');
    } finally {
      setActionLoading(false);
    }
  };

  const handlePurgeUser = async (targetUser: Profile, forceCascade = false) => {
    if (
      targetUser.id === SYSTEM_PURGED_USER_ID ||
      targetUser.is_purged ||
      targetUser.email === 'purged-account@debtsync.local'
    ) {
      toast.warning('Protected system account cannot be purged.');
      return;
    }

    setActionLoading(true);
    try {
      const userDebts = allDebts.filter(
        (d) => d.lender_id === targetUser.id || d.borrower_id === targetUser.id
      );
      const liveDebts = userDebts.filter((d) => d.status === 'active' || d.status === 'pending');

      if (liveDebts.length > 0 && !forceCascade) {
        throw new Error(
          `Cannot purge account with ${liveDebts.length} active/pending transaction(s). Enable Force Cascade to proceed.`
        );
      }

      let rpcSuccess = false;
      const { data, error } = await supabase.rpc('admin_delete_user', {
        target_user_id: targetUser.id,
        p_force_cascade: forceCascade,
      });
      if (!error && data?.success) {
        rpcSuccess = true;
      } else {
        const purgeNotice = `[TRANSACTION PURGED BY ADMIN: Counterparty account was purged by an administrator. Contact support@satya-nayak.dev for inquiries.]`;
        for (const d of userDebts) {
          if (d.lender_id === targetUser.id && d.borrower_id === targetUser.id) {
            await supabase.from('payments').delete().eq('debt_id', d.id);
            await supabase.from('debts').delete().eq('id', d.id);
          } else {
            const updatePayload: Record<string, unknown> = {
              status: 'purged',
              notes: d.notes ? `${purgeNotice}\n\n${d.notes}` : purgeNotice,
            };
            if (d.lender_id === targetUser.id) updatePayload.lender_id = SYSTEM_PURGED_USER_ID;
            if (d.borrower_id === targetUser.id) updatePayload.borrower_id = SYSTEM_PURGED_USER_ID;
            if (d.created_by === targetUser.id) updatePayload.created_by = SYSTEM_PURGED_USER_ID;
            await supabase.from('debts').update(updatePayload).eq('id', d.id);
          }
        }
        await supabase.from('user_settings').delete().eq('user_id', targetUser.id);
        await supabase
          .from('contacts')
          .delete()
          .or(`owner_id.eq.${targetUser.id},contact_id.eq.${targetUser.id}`);
        await supabase
          .from('contact_requests')
          .delete()
          .or(`sender_id.eq.${targetUser.id},receiver_id.eq.${targetUser.id}`);
        const { error: delErr } = await supabase.from('profiles').delete().eq('id', targetUser.id);
        if (delErr) throw delErr;
      }

      if (!rpcSuccess && currentUserId) {
        await supabase.from('activity_log').insert({
          user_id: currentUserId,
          action: 'ADMIN_USER_PURGED',
          details: {
            target_user_id: targetUser.id,
            target_email: targetUser.email,
            debts_purged_count: userDebts.length,
            forced_cascade: forceCascade,
          },
        });
      }

      setAllProfiles((prev) => prev.filter((p) => p.id !== targetUser.id));
      setSelectedUserId(null);
      setPurgeTarget(null);
      setPurgeForceCascade(false);
      toast.success(`Purged ${targetUser.email}.`);
      await fetchAdminData(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Purge failed.');
    } finally {
      setActionLoading(false);
    }
  };

  if (!authChecked) {
    return (
      <div className="page-enter min-h-[50vh] flex items-center justify-center">
        <div className="flex items-center gap-2 text-sm text-[var(--on-surface-variant)]">
          <span className="material-symbols-outlined animate-spin text-[20px] text-[var(--primary)]">
            progress_activity
          </span>
          <span>Verifying access...</span>
        </div>
      </div>
    );
  }

  // Access denied screen — NO raw SQL snippets!
  if (!isAdminAuthorized) {
    return (
      <div className="page-enter min-h-[65vh] flex flex-col items-center justify-center text-center p-6 space-y-5 max-w-md mx-auto font-sans">
        <div className="w-16 h-16 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 flex items-center justify-center border border-red-500/20">
          <span className="material-symbols-outlined text-[34px]">lock</span>
        </div>
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold text-[var(--on-surface)]">Access Restricted</h1>
          <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
            This area requires administrator privileges. If you believe this is an error, contact your platform administrator.
          </p>
        </div>
        <Link
          href="/dash"
          className="inline-flex min-h-[44px] items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 transition-all shadow-sm"
        >
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          <span>Return to Home</span>
        </Link>
      </div>
    );
  }

  const purgeTargetDebts = purgeTarget
    ? allDebts.filter(
        (d) => d.lender_id === purgeTarget.id || d.borrower_id === purgeTarget.id
      )
    : [];
  const purgeActiveDebts = purgeTargetDebts.filter(
    (d) => d.status === 'active' || d.status === 'pending'
  );
  const purgeHasLiveDebts = purgeActiveDebts.length > 0;

  return (
    <div className="page-enter space-y-6 font-sans">
      {/* Header (mobile h1 only; desktop heading shown in TopBar) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="md:hidden text-2xl font-bold text-[var(--on-surface)]">
              Admin Observatory
            </h1>
            <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>Live System</span>
            </div>
          </div>
          <p className="text-xs text-[var(--on-surface-variant)] mt-1">
            Monitor accounts, live telemetry, moderation, and platform ledgers
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dash"
            onClick={() => setViewMode('user')}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">person</span>
            <span>User View</span>
          </Link>

          <button
            type="button"
            onClick={() => fetchAdminData(false)}
            disabled={loading}
            className="min-h-[40px] px-3.5 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <span className={`material-symbols-outlined text-[16px] ${loading ? 'animate-spin' : ''}`}>
              sync
            </span>
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1.5 border-b border-[var(--outline-variant)]/20 pb-2 overflow-x-auto no-scrollbar">
        {(
          [
            {
              id: 'overview' as AdminTab,
              label: `Platform Live View`,
              count: liveEvents.length,
              icon: 'sensors',
              badge: isWebSocketActive ? 'LIVE' : 'CONN',
            },
            {
              id: 'users' as AdminTab,
              label: `Users`,
              count: regularProfiles.length,
              icon: 'manage_accounts',
              badge: metrics.isolatedUsers > 0 ? `${metrics.isolatedUsers} Isolated` : undefined,
            },
            {
              id: 'transactions' as AdminTab,
              label: `All Ledgers`,
              count: validDebts.length,
              icon: 'receipt_long',
              badge: undefined,
            },
            {
              id: 'analytics' as AdminTab,
              label: 'System Analytics',
              count: 0,
              icon: 'monitoring',
              badge: undefined,
            },
          ] as const
        ).map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => handleSelectTab(t.id)}
              className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 whitespace-nowrap transition-all cursor-pointer shrink-0 ${
                active
                  ? 'bg-[var(--primary)] text-[var(--on-primary)] shadow-sm'
                  : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] hover:bg-[var(--surface-container-high)] hover:text-[var(--on-surface)]'
              }`}
            >
              <span className="material-symbols-outlined text-[17px]">{t.icon}</span>
              <span>{t.label}</span>
              {t.count > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-full font-mono tabular-nums text-[10px] font-bold ${
                    active
                      ? 'bg-[var(--on-primary)]/15 text-[var(--on-primary)]'
                      : 'bg-[var(--surface-container-lowest)] text-[var(--on-surface-variant)]'
                  }`}
                >
                  {t.count}
                </span>
              )}
              {t.badge && (
                <span
                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                    active
                      ? 'bg-[var(--on-primary)]/15 text-[var(--on-primary)]'
                      : t.badge.includes('Isolated')
                      ? 'bg-red-500/15 text-red-700 dark:text-red-400'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {t.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: PLATFORM LIVE VIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
              <span className="text-xs font-medium text-[var(--on-surface-variant)] block">
                Total Users
              </span>
              <div className="font-mono tabular-nums text-2xl font-bold text-[var(--on-surface)] mt-1">
                {metrics.totalUsers}
              </div>
              <div className="text-[11px] text-[var(--on-surface-variant)] mt-1 flex items-center gap-2 flex-wrap">
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  {metrics.registeredUsers} Registered
                </span>
                <span className="text-amber-700 dark:text-amber-400 font-semibold">
                  {metrics.ghostUsers} Invited
                </span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
              <span className="text-xs font-medium text-[var(--on-surface-variant)] block">
                Active Ledgers
              </span>
              <div className="font-mono tabular-nums text-2xl font-bold text-[var(--on-surface)] mt-1">
                {metrics.totalDebts}
              </div>
              <div className="text-[11px] text-[var(--on-surface-variant)] mt-1 flex items-center gap-2 flex-wrap">
                <span className="text-blue-700 dark:text-blue-400 font-semibold">
                  {metrics.activeDebtsCount} Open
                </span>
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  {metrics.settledDebtsCount} Settled
                </span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
              <span className="text-xs font-medium text-[var(--on-surface-variant)] block">
                Outstanding Balance
              </span>
              <div className="font-mono tabular-nums text-2xl font-bold text-[var(--primary)] mt-1">
                {formatCurrency(metrics.totalOutstandingVolume, currency)}
              </div>
              <div className="text-[11px] text-[var(--on-surface-variant)] mt-1">
                Total Issued:{' '}
                <span className="font-mono tabular-nums">
                  {formatCurrency(metrics.totalPrincipalVolume, currency)}
                </span>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30">
              <span className="text-xs font-medium text-[var(--on-surface-variant)] block">
                Avg Trust Score
              </span>
              <div
                className={`text-2xl font-bold mt-1 ${
                  metrics.avgTrustScore > 0
                    ? 'font-mono tabular-nums text-emerald-700 dark:text-emerald-400'
                    : 'text-[var(--on-surface-variant)]'
                }`}
              >
                {metrics.avgTrustScore > 0 ? metrics.avgTrustScore : 'New'}
              </div>
              <div className="text-[11px] text-[var(--on-surface-variant)] mt-1">
                {metrics.pendingPaymentsCount} pending receipt{metrics.pendingPaymentsCount === 1 ? '' : 's'}
              </div>
            </div>
          </div>

          <div className="space-y-4">
            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/20 text-xs">
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${
                      isWebSocketActive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                    }`}
                  />
                  <span className="font-semibold text-[var(--on-surface)]">
                    {isWebSocketActive ? 'Connected' : 'Connecting...'}
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)]">
                    {liveEvents.length} events
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setIsLivePaused(!isLivePaused)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                    isLivePaused
                      ? 'bg-amber-500 text-white'
                      : 'bg-[var(--surface-container-high)] text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">
                    {isLivePaused ? 'play_arrow' : 'pause'}
                  </span>
                  <span>{isLivePaused ? 'Resume' : 'Pause'}</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'payments', label: 'Payments' },
                    { id: 'debts', label: 'Loans' },
                    { id: 'profiles', label: 'Users' },
                    { id: 'admin', label: 'Logs' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setLiveFilter(f.id)}
                    className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      liveFilter === f.id
                        ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                        : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setLiveEvents([])}
                  className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-[var(--outline-variant)]/40 hover:bg-red-500/10 text-red-600 dark:text-red-400 text-xs font-semibold cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="bg-[var(--surface-container-lowest)] rounded-2xl border border-[var(--outline-variant)]/30 overflow-hidden shadow-sm">
              <div className="p-3 bg-[var(--surface-container)] border-b border-[var(--outline-variant)]/20 text-xs flex items-center justify-between">
                <span className="font-semibold text-[var(--on-surface)]">Live Activity Stream</span>
                <span className="text-[11px] text-[var(--on-surface-variant)]">Click to inspect JSON</span>
              </div>

              <div className="divide-y divide-[var(--outline-variant)]/10 text-xs max-h-[75dvh] overflow-y-auto overscroll-contain">
                {filteredLiveEvents.length === 0 ? (
                  <div className="py-12 text-center text-[var(--on-surface-variant)] space-y-1">
                    <span className="material-symbols-outlined text-[32px] block">wifi_tethering</span>
                    <p className="font-semibold">Awaiting events</p>
                  </div>
                ) : (
                  filteredLiveEvents.map((evt) => (
                    <div
                      key={evt.id}
                      onClick={() => setSelectedTelemetryEvent(evt)}
                      className="p-3.5 flex items-start justify-between gap-4 hover:bg-[var(--surface-container-low)] transition-colors cursor-pointer"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-8 h-8 rounded-xl bg-[var(--surface-container)] flex items-center justify-center shrink-0 mt-0.5">
                          <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                            {evt.icon}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-[var(--on-surface)]">{evt.title}</span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${evt.badgeClass}`}>
                              {evt.table} • {evt.eventType}
                            </span>
                          </div>
                          <p className="text-[11px] text-[var(--on-surface-variant)] mt-0.5 truncate">
                            {evt.description}
                          </p>
                        </div>
                      </div>
                      <span className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)] shrink-0">
                        {evt.relativeTime}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: USERS */}
      {activeTab === 'users' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)]">
                search
              </span>
              <input
                type="text"
                aria-label="Search users"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search by name, email, phone, UPI, or ID..."
                className="w-full pl-9 pr-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 sm:pb-0">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'registered', label: 'Registered' },
                  { id: 'ghost', label: 'Invited' },
                  { id: 'isolated', label: 'Isolated' },
                  { id: 'active_debts', label: 'With Loans' },
                  { id: 'email_on', label: 'Email On' },
                  { id: 'email_off', label: 'Email Off' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setUserFilter(f.id)}
                  className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                    userFilter === f.id
                      ? 'bg-[var(--primary)] text-[var(--on-primary)]'
                      : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-[var(--surface-container-lowest)] rounded-2xl border border-[var(--outline-variant)]/30 overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--surface-container)] border-b border-[var(--outline-variant)]/20 text-[var(--on-surface-variant)]">
                  <tr>
                    <th className="py-3 px-4 font-semibold">User</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold">Trust Score</th>
                    <th className="py-3 px-4 font-semibold">UPI</th>
                    <th className="py-3 px-4 font-semibold">Lent / Owed</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-variant)]/10">
                  {filteredUsers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[var(--on-surface-variant)]">
                        No users match your search.
                      </td>
                    </tr>
                  ) : (
                    filteredUsers.map((u) => {
                      const detectedVpa = detectUPIApp(u.upi_id);
                      const isTombstone = u.id === SYSTEM_PURGED_USER_ID || Boolean(u.is_purged);
                      return (
                        <tr key={u.id} className="hover:bg-[var(--surface-container-low)] transition-colors">
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              <Avatar src={u.avatar_url} name={u.full_name || u.email} size="sm" />
                              <div className="min-w-0">
                                <div className="font-semibold text-[var(--on-surface)] truncate">
                                  {u.full_name || 'Unnamed User'}
                                </div>
                                <span className="text-[11px] text-[var(--on-surface-variant)] block truncate">
                                  {u.email}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {isTombstone ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-neutral-500/15 text-[var(--on-surface-variant)]">
                                  System
                                </span>
                              ) : u.is_isolated ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-500/15 text-red-700 dark:text-red-400">
                                  Isolated
                                </span>
                              ) : u.needs_reverification ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400">
                                  Reverify
                                </span>
                              ) : u.is_verified ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-700 dark:text-blue-400">
                                  Verified
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                                  Active
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            {u.trustScore === -1 ? (
                              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]">
                                New
                              </span>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono tabular-nums font-bold text-[var(--on-surface)]">
                                  {u.trustScore}
                                </span>
                                <span className={`text-[11px] font-medium ${u.trustRatingColor}`}>
                                  {u.trustRating}
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            {u.upi_id ? (
                              <div className="flex items-center gap-1.5">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${detectedVpa.badgeClass}`}>
                                  {detectedVpa.shortName}
                                </span>
                                <span className="font-mono text-[11px] text-[var(--on-surface-variant)] truncate max-w-[120px]">
                                  {u.upi_id}
                                </span>
                              </div>
                            ) : (
                              <span className="text-[11px] text-[var(--on-surface-variant)]">—</span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-[11px]">
                            <span className="text-emerald-700 dark:text-emerald-400 font-semibold block">
                              +{formatCurrency(u.totalLentBalance, currency)}
                            </span>
                            <span className="text-[var(--error)] font-semibold block">
                              -{formatCurrency(u.totalOwedBalance, currency)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            {isTombstone ? (
                              <span className="text-[11px] text-[var(--on-surface-variant)]">Protected</span>
                            ) : (
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setSelectedUserId(u.id)}
                                  className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[var(--surface-container-high)] text-[var(--primary)] font-semibold hover:bg-[var(--primary)] hover:text-[var(--on-primary)] transition-all cursor-pointer"
                                >
                                  Controls
                                </button>
                                {u.is_isolated ? (
                                  <button
                                    type="button"
                                    onClick={() => handleToggleIsolation(u, false)}
                                    className="min-h-[36px] px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-semibold cursor-pointer"
                                  >
                                    Restore
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIsolationTarget(u);
                                      setIsolationReasonInput('');
                                    }}
                                    className="min-h-[36px] px-2.5 py-1 rounded-lg bg-red-500/15 text-red-700 dark:text-red-400 font-semibold cursor-pointer"
                                  >
                                    Isolate
                                  </button>
                                )}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ALL LEDGERS */}
      {activeTab === 'transactions' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
            <div className="relative flex-1 max-w-md">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)]">
                search
              </span>
              <input
                type="text"
                aria-label="Search ledgers"
                value={txnSearch}
                onChange={(e) => setTxnSearch(e.target.value)}
                placeholder="Search by friend, note, UTR, or ID..."
                className="w-full pl-9 pr-4 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            <div className="flex items-center gap-2 overflow-x-auto">
              <select
                aria-label="Filter by status"
                value={txnStatusFilter}
                onChange={(e) =>
                  setTxnStatusFilter(e.target.value as 'all' | 'active' | 'settled' | 'pending' | 'disputed')
                }
                className="min-h-[44px] px-3 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] text-[var(--on-surface)] text-base md:text-xs outline-none"
              >
                <option value="all">All Statuses</option>
                <option value="active">Active</option>
                <option value="settled">Settled</option>
                <option value="pending">Pending</option>
                <option value="disputed">Disputed</option>
              </select>

              <select
                aria-label="Filter by payment method"
                value={txnMethodFilter}
                onChange={(e) => setTxnMethodFilter(e.target.value)}
                className="min-h-[44px] px-3 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] text-[var(--on-surface)] text-base md:text-xs outline-none"
              >
                <option value="all">All Methods</option>
                <option value="upi">UPI</option>
                <option value="bank_transfer">Bank Transfer</option>
                <option value="cash">Cash</option>
                <option value="other">Other</option>
              </select>
            </div>
          </div>

          <div className="bg-[var(--surface-container-lowest)] rounded-2xl border border-[var(--outline-variant)]/30 overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--surface-container)] border-b border-[var(--outline-variant)]/20 text-[var(--on-surface-variant)]">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Agreement</th>
                    <th className="py-3 px-4 font-semibold">Principal</th>
                    <th className="py-3 px-4 font-semibold">Balance</th>
                    <th className="py-3 px-4 font-semibold">Latest Ref</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                    <th className="py-3 px-4 font-semibold">Date</th>
                    <th className="py-3 px-4 font-semibold text-right">Inspect</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--outline-variant)]/10">
                  {filteredDebtRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[var(--on-surface-variant)]">
                        No agreements found.
                      </td>
                    </tr>
                  ) : (
                    filteredDebtRows.map(({ debt: d, balance, latestPayment, methodLabel }) => {
                      return (
                        <tr key={d.id} className="hover:bg-[var(--surface-container-low)] transition-colors">
                          <td className="py-3 px-4">
                            <span className="font-semibold text-[var(--on-surface)] block truncate">
                              {d.lender?.full_name || 'Lender'} → {d.borrower?.full_name || 'Borrower'}
                            </span>
                            <span className="font-mono text-[10px] text-[var(--on-surface-variant)] block">
                              {d.id.substring(0, 8)}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums font-bold">
                            <span>{formatCurrency(d.principal, d.currency)}</span>
                            {d.interest_type !== 'none' && (
                              <span className="text-[10px] text-[var(--primary)] block font-normal">
                                {d.interest_rate}% {d.interest_type}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums font-bold">
                            <span
                              className={
                                d.status === 'settled'
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-[var(--on-surface)]'
                              }
                            >
                              {formatCurrency(balance, d.currency)}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            {latestPayment?.transaction_ref ? (
                              <div>
                                <span className="font-mono font-semibold text-[var(--primary)] block truncate max-w-[120px]">
                                  {latestPayment.transaction_ref}
                                </span>
                                <span className="text-[10px] text-[var(--on-surface-variant)] block">
                                  {methodLabel}
                                </span>
                              </div>
                            ) : (
                              <span className="text-[var(--on-surface-variant)]">—</span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold capitalize ${
                                d.status === 'settled'
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                  : d.status === 'active'
                                  ? 'bg-blue-500/15 text-blue-700 dark:text-blue-400'
                                  : d.status === 'disputed'
                                  ? 'bg-red-500/15 text-red-700 dark:text-red-400'
                                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              {d.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)]">
                            {new Date(d.created_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => setSelectedDebtDetail(d)}
                              className="min-h-[36px] px-2.5 py-1 rounded-lg bg-[var(--surface-container-high)] text-[var(--primary)] font-semibold hover:bg-[var(--primary)] hover:text-[var(--on-primary)] transition-all cursor-pointer"
                            >
                              Audit
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: SYSTEM ANALYTICS */}
      {activeTab === 'analytics' && (
        <AdminAnalyticsView
          debts={validDebts}
          payments={validPayments}
          profiles={regularProfiles}
          currency={currency}
        />
      )}

      {/* USER MODERATION MODAL */}
      {selectedUser && (
        <Modal
          isOpen={Boolean(selectedUser)}
          onClose={() => setSelectedUserId(null)}
          title="User Controls"
          subtitle={selectedUser.email}
          maxWidth="max-w-2xl"
        >
          <div className="space-y-5 font-sans text-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 bg-[var(--surface-container)] rounded-2xl">
              <div className="flex items-center gap-3 min-w-0">
                <Avatar src={selectedUser.avatar_url} name={selectedUser.full_name || selectedUser.email} size="md" />
                <div className="min-w-0">
                  <h3 className="font-bold text-base text-[var(--on-surface)] truncate">
                    {selectedUser.full_name || 'Unnamed User'}
                  </h3>
                  <p className="text-xs text-[var(--on-surface-variant)] truncate">{selectedUser.email}</p>
                  {selectedUser.phone && (
                    <p className="font-mono text-[11px] text-[var(--on-surface-variant)]">{selectedUser.phone}</p>
                  )}
                </div>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border self-start sm:self-center shrink-0 ${
                  selectedUser.is_isolated
                    ? 'bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30'
                }`}
              >
                {selectedUser.is_isolated ? 'Isolated' : 'Active'}
              </span>
            </div>

            {selectedUser.is_isolated && selectedUser.isolation_reason && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-400">
                <span className="font-bold block">Isolation Reason</span>
                <span>{selectedUser.isolation_reason}</span>
              </div>
            )}

            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 space-y-3">
              <span className="font-bold text-[var(--on-surface)] block">Moderation Actions</span>
              <div className="flex flex-wrap items-center gap-2">
                {selectedUser.is_isolated ? (
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleToggleIsolation(selectedUser, false)}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer"
                  >
                    Restore Account
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => {
                      setIsolationTarget(selectedUser);
                      setIsolationReasonInput('');
                    }}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
                  >
                    Isolate Account
                  </button>
                )}

                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => handleToggleVerification(selectedUser, !selectedUser.is_verified)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer"
                >
                  {selectedUser.is_verified ? 'Clear Verification' : 'Verify Account'}
                </button>

                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => handleForceReverification(selectedUser)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-amber-500/40 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10 font-semibold cursor-pointer"
                >
                  Require Reverification
                </button>

                <button
                  type="button"
                  disabled={actionLoading}
                  onClick={() => setPurgeTarget(selectedUser)}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl bg-red-500/15 text-red-700 dark:text-red-400 hover:bg-red-500/25 font-semibold cursor-pointer ml-auto"
                >
                  Purge User
                </button>
              </div>
            </div>

            {!selectedUser.is_shadow && (
              <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[var(--on-surface)]">Email Notifications</span>
                  <span className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)]">
                    {selectedUserEmailStats?.loading
                      ? 'Checking...'
                      : `${selectedUserEmailStats?.count24h ?? 0} / 5 sent (24h)`}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={actionLoading}
                    onClick={() => handleToggleUserEmailNotif(selectedUser, !selectedUser.notify_email)}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] font-semibold cursor-pointer"
                  >
                    {selectedUser.notify_email ? 'Mute Emails' : 'Enable Emails'}
                  </button>
                  <button
                    type="button"
                    disabled={actionLoading || (selectedUserEmailStats?.count24h ?? 0) === 0}
                    onClick={() => handleResetUserEmailLimit(selectedUser)}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] font-semibold cursor-pointer disabled:opacity-40"
                  >
                    Reset 24h Limit
                  </button>
                </div>
              </div>
            )}

            {/* Trust Score Breakdown (fully typed, zero @ts-ignore!) */}
            <div className="p-4 rounded-2xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-[var(--on-surface)]">Trust Score Analysis</span>
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums font-bold text-lg text-[var(--primary)]">
                    {selectedUser.trustScore === -1 ? 'New' : selectedUser.trustScore}
                  </span>
                  {selectedUser.trustScore !== -1 && (
                    <span className={`text-xs font-semibold ${selectedUser.trustRatingColor}`}>
                      {selectedUser.trustRating}
                    </span>
                  )}
                </div>
              </div>

              {selectedUser.trustScore === -1 ? (
                <p className="text-xs text-[var(--on-surface-variant)]">
                  No completed or active history yet. Score calibrates after the first agreement.
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-3 pt-1">
                  {(
                    [
                      { label: 'Payment Reliability', val: selectedUser.trustBreakdown.pillars.paymentHistory, color: 'bg-emerald-500' },
                      { label: 'Debt Clearance', val: selectedUser.trustBreakdown.pillars.debtClearance, color: 'bg-blue-500' },
                      { label: 'Network Breadth', val: selectedUser.trustBreakdown.pillars.networkBreadth, color: 'bg-indigo-500' },
                      { label: 'Dispute Cleanliness', val: selectedUser.trustBreakdown.pillars.disputeCleanliness, color: 'bg-purple-500' },
                    ] as const
                  ).map((pillar) => (
                    <div key={pillar.label} className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[var(--on-surface-variant)]">{pillar.label}</span>
                        <span className="font-mono tabular-nums font-bold">{pillar.val}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-[var(--surface-container-high)] overflow-hidden">
                        <div className={`h-full rounded-full ${pillar.color}`} style={{ width: `${pillar.val}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-[var(--outline-variant)]/20 text-right">
              <button
                type="button"
                onClick={() => setSelectedUserId(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container-high)] text-[var(--on-surface)] font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ISOLATION MODAL */}
      {isolationTarget && (
        <Modal
          isOpen={Boolean(isolationTarget)}
          onClose={() => setIsolationTarget(null)}
          title="Isolate Account"
          subtitle={isolationTarget.full_name || isolationTarget.email}
          maxWidth="max-w-md"
        >
          <div className="space-y-4 font-sans text-xs">
            <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200">
              This user will be unable to create new agreements or submit repayments until restored.
            </div>
            <div>
              <label htmlFor="isolation-reason" className="font-semibold text-[var(--on-surface)] block mb-1.5">
                Reason (optional)
              </label>
              <textarea
                id="isolation-reason"
                value={isolationReasonInput}
                onChange={(e) => setIsolationReasonInput(e.target.value)}
                placeholder="Reason for placing account in isolation..."
                rows={3}
                className="w-full p-3 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-[var(--on-surface)] outline-none focus:border-red-500 text-base md:text-sm"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsolationTarget(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container)] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading}
                onClick={() => handleToggleIsolation(isolationTarget, true, isolationReasonInput)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold cursor-pointer"
              >
                {actionLoading ? 'Isolating...' : 'Confirm Isolation'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* PURGE MODAL */}
      {purgeTarget && (
        <Modal
          isOpen={Boolean(purgeTarget)}
          onClose={() => {
            setPurgeTarget(null);
            setPurgeForceCascade(false);
          }}
          title="Permanent User Purge"
          subtitle={purgeTarget.email}
          maxWidth="max-w-md"
        >
          <div className="space-y-4 font-sans text-xs">
            {purgeHasLiveDebts ? (
              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/40 text-amber-800 dark:text-amber-300 space-y-2.5">
                <p className="leading-relaxed">
                  This account has <strong>{purgeActiveDebts.length} active/pending agreement(s)</strong>.
                  Force cascade preserves counterparty history as purged records.
                </p>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={purgeForceCascade}
                    onChange={(e) => setPurgeForceCascade(e.target.checked)}
                    className="mt-0.5 rounded accent-red-600"
                  />
                  <span className="font-semibold text-red-700 dark:text-red-400">
                    Force cascade and preserve counterparty audit records
                  </span>
                </label>
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-400">
                This permanently deletes the account profile and contacts.
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setPurgeTarget(null);
                  setPurgeForceCascade(false);
                }}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container)] font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={actionLoading || (purgeHasLiveDebts && !purgeForceCascade)}
                onClick={() => handlePurgeUser(purgeTarget, purgeForceCascade)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white font-semibold cursor-pointer"
              >
                {actionLoading ? 'Purging...' : purgeHasLiveDebts ? 'Force Purge' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* TELEMETRY INSPECT MODAL */}
      {selectedTelemetryEvent && (
        <Modal
          isOpen={Boolean(selectedTelemetryEvent)}
          onClose={() => setSelectedTelemetryEvent(null)}
          title="Event Payload"
          subtitle={selectedTelemetryEvent.relativeTime}
          maxWidth="max-w-xl"
        >
          <div className="space-y-4 font-sans text-xs">
            <div className="p-3 rounded-xl bg-[var(--surface-container)] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-semibold text-[var(--on-surface)] block truncate">
                  {selectedTelemetryEvent.title}
                </span>
                <span className="text-[11px] text-[var(--on-surface-variant)] block truncate">
                  {selectedTelemetryEvent.description}
                </span>
              </div>
              <span className={`px-2 py-0.5 rounded text-[10px] font-semibold border shrink-0 ${selectedTelemetryEvent.badgeClass}`}>
                {selectedTelemetryEvent.eventType}
              </span>
            </div>

            <pre className="p-3 rounded-xl bg-[var(--surface-container-high)] text-[var(--primary)] font-mono text-[11px] overflow-x-auto max-h-72 border border-[var(--outline-variant)]/20">
              {JSON.stringify(selectedTelemetryEvent.payload, null, 2)}
            </pre>

            <div className="text-right">
              <button
                type="button"
                onClick={() => setSelectedTelemetryEvent(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container-high)] font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* DEBT AUDIT MODAL */}
      {selectedDebtDetail && (
        <Modal
          isOpen={Boolean(selectedDebtDetail)}
          onClose={() => setSelectedDebtDetail(null)}
          title="Ledger Audit"
          subtitle={`ID ${selectedDebtDetail.id.slice(0, 8)}`}
          maxWidth="max-w-xl"
        >
          <div className="space-y-4 font-sans text-xs">
            <div className="grid grid-cols-2 gap-3 p-3 bg-[var(--surface-container)] rounded-xl">
              <div>
                <span className="text-[var(--on-surface-variant)] block">Lender</span>
                <span className="font-semibold text-[var(--on-surface)]">
                  {selectedDebtDetail.lender?.full_name || selectedDebtDetail.lender?.email}
                </span>
              </div>
              <div>
                <span className="text-[var(--on-surface-variant)] block">Borrower</span>
                <span className="font-semibold text-[var(--on-surface)]">
                  {selectedDebtDetail.borrower?.full_name || selectedDebtDetail.borrower?.email}
                </span>
              </div>
            </div>

            <div className="p-3 bg-[var(--surface-container)] rounded-xl space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[var(--on-surface-variant)]">Principal</span>
                <span className="font-mono tabular-nums font-bold">
                  {formatCurrency(selectedDebtDetail.principal, selectedDebtDetail.currency, {
                    showDecimals: true,
                  })}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--on-surface-variant)]">Interest</span>
                <span className="font-mono tabular-nums font-semibold">
                  {selectedDebtDetail.interest_rate || 0}% ({selectedDebtDetail.interest_type})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--on-surface-variant)]">Status</span>
                <span className="font-semibold capitalize">{selectedDebtDetail.status}</span>
              </div>
            </div>

            <div>
              <span className="font-semibold text-[var(--on-surface)] block mb-1.5">Payments</span>
              <div className="max-h-44 overflow-y-auto space-y-1.5">
                {selectedDebtPayments.length === 0 ? (
                  <p className="text-[var(--on-surface-variant)] text-xs">No repayments recorded.</p>
                ) : (
                  selectedDebtPayments.map((p) => {
                      const disp = formatPaymentMethodDisplay(p.payment_method, p.transaction_ref);
                      return (
                        <div
                          key={p.id}
                          className="p-2.5 rounded-lg bg-[var(--surface-container)] flex items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-mono tabular-nums font-bold">
                              {formatCurrency(p.amount, p.currency, { showDecimals: true })}
                            </span>
                            <span className="text-[11px] text-[var(--on-surface-variant)] block">
                              {disp.fullLabel}
                              {p.transaction_ref ? ` • Ref ${p.transaction_ref}` : ''}
                            </span>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              isDisputedPayment(p)
                                ? 'bg-red-500/15 text-red-700 dark:text-red-400'
                                : p.is_verified
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                            }`}
                          >
                            {isDisputedPayment(p) ? 'Disputed' : p.is_verified ? 'Verified' : 'Pending'}
                          </span>
                        </div>
                      );
                    })
                )}
              </div>
            </div>

            <div className="pt-2 border-t border-[var(--outline-variant)]/20 text-right">
              <button
                type="button"
                onClick={() => setSelectedDebtDetail(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--surface-container-high)] font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
