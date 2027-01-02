'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import {
  ensureRealtimeManager,
  fetchUserSettingsShared,
  getGroupsListCache,
  getUserSettingsCache,
  isGroupsListCacheFresh,
  setGroupsListCache,
} from '@/lib/stores/ledger-store';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { useToast } from '@/components/ui/ToastProvider';
import { Avatar } from '@/components/ui/Avatar';
import { Modal } from '@/components/ui/Modal';
import { Skeleton, SkeletonDirectoryGrid } from '@/components/ui/Skeleton';
import { formatCurrency, formatMultiCurrencySummary } from '@/lib/utils/currency';
import { computeGroupMemberBalances } from '@/lib/utils/group-settlement';
import { isMissingMigrationError } from '@/lib/utils/debt-edit-suggestions';
import { triggerHaptic } from '@/lib/utils/haptics';
import type {
  Group,
  GroupCategory,
  GroupExpense,
  GroupMember,
  GroupSettlement,
  Profile,
} from '@/lib/types/database';

const CreateGroupModal = dynamic(
  () => import('@/components/groups/CreateGroupModal').then((m) => m.CreateGroupModal),
  { ssr: false }
);

type GroupCardSummary = Pick<Group, 'id' | 'name' | 'description' | 'category' | 'currency'>;
type GroupMemberRow = Pick<GroupMember, 'id' | 'group_id' | 'user_id' | 'role'> & {
  profile?: Pick<Profile, 'id' | 'full_name' | 'avatar_url'>;
};
type GroupExpenseRow = Pick<GroupExpense, 'id' | 'group_id' | 'paid_by' | 'amount' | 'status' | 'split_shares'>;
type GroupSettlementRow = Pick<GroupSettlement, 'group_id' | 'from_user_id' | 'to_user_id' | 'amount' | 'is_verified'>;

interface GroupCardData {
  group: GroupCardSummary;
  members: GroupMemberRow[];
  totalApprovedSpend: number;
  userNetBalance: number;
  pendingVotesNeeded: number;
  pendingExpensesCount: number;
}

const CATEGORY_META: Record<GroupCategory, { label: string; icon: string }> = {
  project: { label: 'Project', icon: 'rocket_launch' },
  trip: { label: 'Trip', icon: 'flight' },
  household: { label: 'Household', icon: 'home' },
  event: { label: 'Event', icon: 'celebration' },
  other: { label: 'Other', icon: 'workspaces' },
};

const FILTER_OPTIONS: Array<{ id: 'all' | GroupCategory; label: string; icon: string }> = [
  { id: 'all', label: 'All', icon: 'apps' },
  { id: 'project', label: 'Project', icon: 'rocket_launch' },
  { id: 'trip', label: 'Trip', icon: 'flight' },
  { id: 'household', label: 'Household', icon: 'home' },
  { id: 'event', label: 'Event', icon: 'celebration' },
  { id: 'other', label: 'Other', icon: 'workspaces' },
];

function extractInviteCode(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    if (trimmed.includes('://') || trimmed.includes('join=')) {
      const parsed = new URL(
        trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\/+/, '')}`
      );
      const joinParam = parsed.searchParams.get('join');
      if (joinParam) return joinParam.trim();
    }
  } catch {}
  return trimmed;
}

function GroupsPageContent() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const { inAdminMode, toggleViewMode } = useViewMode(undefined);

  const [initialCache] = useState(() => getGroupsListCache<GroupCardData>());
  const [currentUserId, setCurrentUserId] = useState<string | null>(() => initialCache?.userId ?? null);
  const [defaultCurrency, setDefaultCurrency] = useState(() => {
    const cachedSettings = initialCache?.userId ? getUserSettingsCache(initialCache.userId) : null;
    return cachedSettings?.data.default_currency || 'inr';
  });
  const [groupsData, setGroupsData] = useState<GroupCardData[]>(() => initialCache?.data ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<'all' | GroupCategory>('all');
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isJoinOpen, setIsJoinOpen] = useState(false);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [autoJoiningCode, setAutoJoiningCode] = useState<string | null>(null);

  const joinHandledRef = useRef<string | null>(null);
  const loadInFlightRef = useRef(false);
  const queuedLoadRef = useRef<{ needed: boolean; force: boolean }>({ needed: false, force: false });
  const rtDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadGroups = useCallback(async (force = false) => {
    if (loadInFlightRef.current) {
      queuedLoadRef.current = {
        needed: true,
        force: queuedLoadRef.current.force || force,
      };
      return;
    }

    loadInFlightRef.current = true;
    let currentForce = force;
    try {
      while (true) {
        setLoadError(null);
        try {
          const user = await getCurrentUserFast(supabase);
          if (!user) {
            setLoading(false);
            break;
          }
          setCurrentUserId(user.id);
          ensureRealtimeManager(supabase, user.id);

          const cachedForUser = getGroupsListCache<GroupCardData>(user.id);
          if (cachedForUser) {
            setGroupsData(cachedForUser.data);
            setLoading(false);
            if (!currentForce && isGroupsListCacheFresh(user.id)) {
              const settingsCached = getUserSettingsCache(user.id);
              if (settingsCached?.data.default_currency) {
                setDefaultCurrency(String(settingsCached.data.default_currency).toLowerCase());
              } else {
                fetchUserSettingsShared(supabase, user.id)
                  .then((s) => {
                    if (s?.default_currency) setDefaultCurrency(String(s.default_currency).toLowerCase());
                  })
                  .catch(() => {});
              }
              break;
            }
          } else {
            setGroupsData([]);
            setLoading(true);
          }

          // Parallelize user settings (shared SWR) and group memberships (eliminates serial waterfall)
          const [settings, membershipsRes] = await Promise.all([
            fetchUserSettingsShared(supabase, user.id).catch(() => null),
            supabase
              .from('group_members')
              .select('group_id')
              .eq('user_id', user.id),
          ]);

          if (settings?.default_currency) {
            setDefaultCurrency(String(settings.default_currency).toLowerCase());
          }

          const { data: myMemberships, error: memErr } = membershipsRes;
          if (memErr) {
            if (isMissingMigrationError(memErr)) {
              setMigrationMissing(true);
              setGroupsData([]);
              break;
            }
            throw memErr;
          }

          setMigrationMissing(false);

          const groupIds = Array.from(
            new Set(
              ((myMemberships || []) as Array<{ group_id: string }>)
                .map((m) => String(m.group_id || ''))
                .filter(Boolean)
            )
          );

          if (groupIds.length === 0) {
            setGroupsData([]);
            setGroupsListCache(user.id, []);
            break;
          }

          const [
            { data: groupRows, error: grpErr },
            { data: allMemberRows, error: allMemErr },
            { data: expenseRows, error: expErr },
            { data: voteRows, error: voteErr },
            { data: settlementRows, error: settleErr },
          ] = await Promise.all([
            supabase
              .from('groups')
              .select('id, name, description, category, currency')
              .in('id', groupIds)
              .eq('is_archived', false)
              .order('updated_at', { ascending: false }),
            supabase
              .from('group_members')
              .select('id, group_id, user_id, role')
              .in('group_id', groupIds),
            supabase
              .from('group_expenses')
              .select('id, group_id, paid_by, amount, status, split_shares')
              .in('group_id', groupIds),
            supabase
              .from('group_expense_votes')
              .select('expense_id')
              .in('group_id', groupIds)
              .eq('voter_id', user.id),
            supabase
              .from('group_settlements')
              .select('group_id, from_user_id, to_user_id, amount, is_verified')
              .in('group_id', groupIds),
          ]);

          const firstErr = grpErr || allMemErr || expErr || voteErr || settleErr;
          if (firstErr) {
            if (isMissingMigrationError(firstErr)) {
              setMigrationMissing(true);
              setGroupsData([]);
              break;
            }
            throw firstErr;
          }

          const memberList = (allMemberRows || []) as GroupMemberRow[];
          const expenseList = (expenseRows || []) as GroupExpenseRow[];
          const myVotedExpenseIds = new Set(
            ((voteRows || []) as Array<{ expense_id: string }>).map((v) => v.expense_id)
          );
          const settlementList = (settlementRows || []) as GroupSettlementRow[];

          // Batch fetch member profiles safely using verified column names (full_name, NOT display_name)
          const uniqueProfileIds = Array.from(
            new Set(memberList.map((m) => m.user_id).filter(Boolean))
          );
          const profileMap = new Map<string, Pick<Profile, 'id' | 'full_name' | 'avatar_url'>>();
          if (uniqueProfileIds.length > 0) {
            const { data: profilesData } = await supabase
              .from('profiles')
              .select('id, full_name, avatar_url')
              .in('id', uniqueProfileIds);

            if (Array.isArray(profilesData)) {
              for (const p of profilesData) {
                profileMap.set(p.id, p as Pick<Profile, 'id' | 'full_name' | 'avatar_url'>);
              }
            }
          }

          const membersByGroup = new Map<string, GroupMemberRow[]>();
          for (const m of memberList) {
            const hydrated: GroupMemberRow = { ...m, profile: profileMap.get(m.user_id) };
            const arr = membersByGroup.get(m.group_id) || [];
            arr.push(hydrated);
            membersByGroup.set(m.group_id, arr);
          }

          const expensesByGroup = new Map<string, GroupExpenseRow[]>();
          for (const exp of expenseList) {
            const arr = expensesByGroup.get(exp.group_id) || [];
            arr.push(exp);
            expensesByGroup.set(exp.group_id, arr);
          }

          const settlementsByGroup = new Map<string, GroupSettlementRow[]>();
          for (const s of settlementList) {
            const arr = settlementsByGroup.get(s.group_id) || [];
            arr.push(s);
            settlementsByGroup.set(s.group_id, arr);
          }

          const cards: GroupCardData[] = ((groupRows || []) as GroupCardSummary[]).map((g) => {
            const gMembers = membersByGroup.get(g.id) || [];
            const gExpenses = expensesByGroup.get(g.id) || [];
            const gSettlements = settlementsByGroup.get(g.id) || [];

            const balances = computeGroupMemberBalances(
              gMembers.map((m) => m.user_id),
              gExpenses,
              gSettlements
            );
            const myBal = balances.find((b) => b.userId === user.id)?.netBalance ?? 0;

            let totalApprovedSpend = 0;
            let pendingVotesNeeded = 0;
            let pendingExpensesCount = 0;

            for (const exp of gExpenses) {
              if (exp.status === 'approved') {
                totalApprovedSpend += Number(exp.amount) || 0;
              } else if (exp.status === 'pending') {
                pendingExpensesCount++;
                if (exp.paid_by !== user.id && !myVotedExpenseIds.has(exp.id)) {
                  pendingVotesNeeded++;
                }
              }
            }

            return {
              group: g,
              members: gMembers,
              totalApprovedSpend,
              userNetBalance: myBal,
              pendingVotesNeeded,
              pendingExpensesCount,
            };
          });

          setGroupsData(cards);
          setGroupsListCache(user.id, cards);
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : 'Unable to load groups right now.';
          setLoadError(msg);
        } finally {
          setLoading(false);
        }

        if (queuedLoadRef.current.needed) {
          currentForce = queuedLoadRef.current.force;
          queuedLoadRef.current = { needed: false, force: false };
          continue;
        }
        break;
      }
    } finally {
      loadInFlightRef.current = false;
    }
  }, [supabase]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadGroups(false);
    });
    const handleRefresh = () => {
      void loadGroups(true);
    };
    const handleRealtimeGroups = () => {
      if (rtDebounceRef.current !== null) {
        clearTimeout(rtDebounceRef.current);
      }
      rtDebounceRef.current = setTimeout(() => {
        rtDebounceRef.current = null;
        void loadGroups(true);
      }, 200);
    };
    window.addEventListener('debtsync:refresh', handleRefresh);
    window.addEventListener('debtsync:rt_groups', handleRealtimeGroups);
    return () => {
      cancelled = true;
      if (rtDebounceRef.current !== null) {
        clearTimeout(rtDebounceRef.current);
        rtDebounceRef.current = null;
      }
      window.removeEventListener('debtsync:refresh', handleRefresh);
      window.removeEventListener('debtsync:rt_groups', handleRealtimeGroups);
    };
  }, [loadGroups]);

  // Handle ?join=<invite_code> automatically once per code
  const joinParam = searchParams.get('join');
  useEffect(() => {
    if (!joinParam || inAdminMode) return;
    const cleanCode = joinParam.trim();
    if (!cleanCode || joinHandledRef.current === cleanCode) return;
    joinHandledRef.current = cleanCode;

    let cancelled = false;
    async function attemptAutoJoin() {
      setAutoJoiningCode(cleanCode);
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user || cancelled) return;

        const { data, error } = await supabase.rpc('join_group_by_invite', {
          p_invite_code: cleanCode,
        });

        if (cancelled) return;

        if (error) {
          if (isMissingMigrationError(error)) {
            setMigrationMissing(true);
            toast.warning('Groups feature is warming up — database update pending.');
            return;
          }
          toast.error(error.message || 'Could not join group from invite link.');
          return;
        }

        const payload = data as {
          success?: boolean;
          already_member?: boolean;
          error?: string;
          group?: { id?: string; name?: string };
        } | null;

        if (!payload?.success || !payload.group?.id) {
          toast.error(payload?.error || 'Invalid or expired group invite link.');
          return;
        }

        if (payload.already_member) {
          toast.info(`You're already in "${payload.group.name || 'this group'}".`);
        } else {
          toast.success(`Joined "${payload.group.name || 'group'}"!`);
        }

        router.replace(`/groups/detail?id=${encodeURIComponent(payload.group.id)}`);
      } catch (err) {
        if (!cancelled) {
          toast.error(
            err instanceof Error ? err.message : 'Failed to join group.'
          );
        }
      } finally {
        if (!cancelled) setAutoJoiningCode(null);
      }
    }

    void attemptAutoJoin();
    return () => {
      cancelled = true;
    };
  }, [joinParam, inAdminMode, supabase, router, toast]);

  const handleManualJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = extractInviteCode(joinCodeInput);
    if (!code) {
      setJoinError('Enter a valid invite code or paste the invite link.');
      return;
    }

    setJoining(true);
    setJoinError(null);
    triggerHaptic('medium');

    try {
      const { data, error } = await supabase.rpc('join_group_by_invite', {
        p_invite_code: code,
      });

      if (error) {
        if (isMissingMigrationError(error)) {
          throw new Error('Groups feature is warming up — database update pending.');
        }
        throw new Error(error.message || 'Could not join group.');
      }

      const payload = data as {
        success?: boolean;
        already_member?: boolean;
        error?: string;
        group?: { id?: string; name?: string };
      } | null;

      if (!payload?.success || !payload.group?.id) {
        throw new Error(payload?.error || 'Invalid or archived invite code.');
      }

      toast.success(
        payload.already_member
          ? `Opened "${payload.group.name || 'group'}"`
          : `Joined "${payload.group.name || 'group'}"!`
      );
      setIsJoinOpen(false);
      setJoinCodeInput('');
      router.push(`/groups/detail?id=${encodeURIComponent(payload.group.id)}`);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to join group.';
      setJoinError(msg);
      toast.error(msg);
    } finally {
      setJoining(false);
    }
  };

  const kpi = useMemo(() => {
    let totalPendingVotes = 0;
    const netByCurrency: Record<string, number> = {};
    for (const item of groupsData) {
      totalPendingVotes += item.pendingVotesNeeded;
      const cur = (item.group.currency || 'inr').toLowerCase();
      netByCurrency[cur] = (netByCurrency[cur] || 0) + item.userNetBalance;
    }
    const netSummary = formatMultiCurrencySummary(
      netByCurrency,
      defaultCurrency,
      true
    );
    const primaryNetVal = netByCurrency[defaultCurrency.toLowerCase()] ?? 0;
    return {
      activeGroups: groupsData.length,
      totalPendingVotes,
      netSummary,
      primaryNetVal,
    };
  }, [groupsData, defaultCurrency]);

  const filteredGroups = useMemo(() => {
    if (categoryFilter === 'all') return groupsData;
    return groupsData.filter((item) => item.group.category === categoryFilter);
  }, [groupsData, categoryFilter]);

  if (inAdminMode) {
    return (
      <div className="max-w-xl mx-auto py-12 px-4 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center mx-auto border border-[var(--primary)]/20">
          <span className="material-symbols-outlined text-[28px]">
            admin_panel_settings
          </span>
        </div>
        <h2 className="font-heading text-xl font-bold text-[var(--on-surface)]">
          Groups &amp; Projects are in User View
        </h2>
        <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
          Admin Mode keeps personal groups and shared project ledgers strictly
          separated from platform moderation. Switch to User View to manage your
          groups.
        </p>
        <button
          type="button"
          onClick={toggleViewMode}
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold inline-flex items-center gap-2 cursor-pointer hover:opacity-90 transition-opacity"
        >
          <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
          <span>Switch to User View</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6 page-enter">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <h2 className="font-heading text-lg sm:text-xl font-bold text-[var(--on-surface)] flex items-center gap-2">
            <span>Collaborative Groups</span>
            {autoJoiningCode && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--primary)]/10 text-[var(--primary)] text-[11px] font-semibold">
                <span className="material-symbols-outlined text-[14px] animate-spin">
                  progress_activity
                </span>
                Joining...
              </span>
            )}
          </h2>
          <p className="text-xs sm:text-sm text-[var(--on-surface-variant)]">
            Shared ledgers with &gt;50% approval voting, receipt proofs &amp; minimum-transfer settle-up.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setJoinError(null);
              setIsJoinOpen(true);
            }}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition-colors cursor-pointer active:scale-[0.98] native-tap"
          >
            <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
              link
            </span>
            <span>Join Code</span>
          </button>
          <button
            type="button"
            onClick={() => {
              triggerHaptic('light');
              setIsCreateOpen(true);
            }}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] hover:opacity-90 text-[var(--on-primary)] text-xs sm:text-sm font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-[0.98] native-tap"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
            <span>New Group</span>
          </button>
        </div>
      </div>

      {/* Missing Migration Warm-up State */}
      {migrationMissing ? (
        <div className="rounded-3xl border border-amber-500/30 bg-amber-500/10 p-6 sm:p-8 text-center space-y-3">
          <div className="w-12 h-12 rounded-2xl bg-amber-500/20 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
            <span className="material-symbols-outlined text-[26px]">
              hourglass_top
            </span>
          </div>
          <h3 className="font-heading text-base sm:text-lg font-bold text-[var(--on-surface)]">
            Groups feature is warming up
          </h3>
          <p className="text-sm text-[var(--on-surface-variant)] max-w-md mx-auto leading-relaxed">
            The database update for collaborative groups and consensus voting is
            pending. Once deployed, your groups and shared expenses will appear
            right here.
          </p>
        </div>
      ) : (
        <>
          {/* Compact KPI Strip */}
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Skeleton className="h-24 rounded-2xl" />
              <Skeleton className="h-24 rounded-2xl" />
              <Skeleton className="h-24 rounded-2xl" />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="rounded-2xl p-4 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-2xs flex items-center justify-between gap-3">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)] block">
                    Active Groups
                  </span>
                  <span className="font-heading tabular-nums text-2xl font-bold text-[var(--on-surface)] mt-1 block">
                    {kpi.activeGroups}
                  </span>
                </div>
                <div className="w-9 h-9 rounded-lg bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[19px]">
                    groups
                  </span>
                </div>
              </div>

              <div
                className={`rounded-2xl p-4 border shadow-2xs flex items-center justify-between gap-3 ${
                  kpi.totalPendingVotes > 0
                    ? 'bg-amber-500/10 border-amber-500/35'
                    : 'bg-[var(--surface-container-lowest)] border-[var(--outline-variant)]/30'
                }`}
              >
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)] block">
                    Pending Votes Needed
                  </span>
                  <span
                    className={`font-heading tabular-nums text-2xl font-bold mt-1 block ${
                      kpi.totalPendingVotes > 0
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-[var(--on-surface)]'
                    }`}
                  >
                    {kpi.totalPendingVotes}
                  </span>
                </div>
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                    kpi.totalPendingVotes > 0
                      ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                      : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[19px]">
                    how_to_vote
                  </span>
                </div>
              </div>

              <div className="hero-accent-card rounded-2xl p-4 shadow-sm flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-teal-100/80 block">
                    Net Across Groups
                  </span>
                  <span className="font-heading tabular-nums text-xl sm:text-2xl font-bold text-white mt-1 block truncate">
                    {kpi.primaryNetVal > 0 ? '+' : ''}
                    {kpi.netSummary.primary}
                  </span>
                  {kpi.netSummary.secondary.length > 0 && (
                    <span className="font-mono text-[11px] text-teal-100/85 block truncate mt-0.5">
                      {kpi.netSummary.secondary.join(' · ')}
                    </span>
                  )}
                </div>
                <div className="w-9 h-9 rounded-lg bg-white/15 text-white flex items-center justify-center shrink-0">
                  <span className="material-symbols-outlined text-[19px]">
                    balance
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* Category Filter Pills */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1" data-no-ptr="true">
            {FILTER_OPTIONS.map((opt) => {
              const active = categoryFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setCategoryFilter(opt.id);
                  }}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap flex items-center gap-1.5 transition-all shrink-0 cursor-pointer active:scale-95 native-tap ${
                    active
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-xs'
                      : 'bg-[var(--surface-container-lowest)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/35 hover:bg-[var(--surface-container-high)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">
                    {opt.icon}
                  </span>
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>

          {loadError && (
            <div className="p-4 rounded-2xl bg-red-500/10 border border-red-500/30 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[19px]">
                  error
                </span>
                <span>{loadError}</span>
              </span>
              <button
                type="button"
                onClick={() => void loadGroups(true)}
                className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold cursor-pointer shrink-0"
              >
                Retry
              </button>
            </div>
          )}

          {/* Group Cards Grid */}
          {loading ? (
            <SkeletonDirectoryGrid cards={6} />
          ) : filteredGroups.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-[var(--outline-variant)]/60 bg-[var(--surface-container-lowest)] p-8 sm:p-12 text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center mx-auto">
                <span className="material-symbols-outlined text-[30px]">
                  groups
                </span>
              </div>
              <div className="space-y-1 max-w-sm mx-auto">
                <h3 className="font-heading text-base sm:text-lg font-bold text-[var(--on-surface)]">
                  {categoryFilter === 'all'
                    ? 'No groups yet'
                    : `No ${categoryFilter} groups`}
                </h3>
                <p className="text-xs sm:text-sm text-[var(--on-surface-variant)]">
                  {categoryFilter === 'all'
                    ? 'Create a shared project, trip, or household group to split expenses with majority vote approval and settle cleanly.'
                    : 'Try switching category filters or create a new group in this category.'}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(true)}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold flex items-center gap-1.5 shadow-sm cursor-pointer hover:opacity-90"
                >
                  <span className="material-symbols-outlined text-[18px]">
                    group_add
                  </span>
                  <span>Create First Group</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsJoinOpen(true)}
                  className="min-h-[44px] px-5 py-2.5 rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-sm font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <span className="material-symbols-outlined text-[18px]">
                    link
                  </span>
                  <span>Join with Invite Code</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
              {filteredGroups.map((item) => {
                const { group, members, userNetBalance, pendingVotesNeeded, totalApprovedSpend } =
                  item;
                const catMeta = CATEGORY_META[group.category] || CATEGORY_META.other;
                const currency = (group.currency || 'inr').toLowerCase();
                const isOwed = userNetBalance > 0.009;
                const isOwing = userNetBalance < -0.009;
                const visibleAvatars = members.slice(0, 4);
                const extraCount = Math.max(0, members.length - visibleAvatars.length);

                return (
                  <Link
                    key={group.id}
                    href={`/groups/detail?id=${encodeURIComponent(group.id)}`}
                    onClick={() => triggerHaptic('light')}
                    className="group rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 hover:border-[var(--primary)]/45 shadow-2xs hover:shadow-md transition-all flex flex-col gap-4 active:scale-[0.99] native-tap"
                  >
                    {/* Card Top */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/20 flex items-center justify-center shrink-0">
                          <span className="material-symbols-outlined text-[22px]">
                            {catMeta.icon}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-heading text-base font-bold text-[var(--on-surface)] group-hover:text-[var(--primary)] transition-colors truncate">
                            {group.name}
                          </h3>
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                            <span className="text-[11px] font-semibold text-[var(--on-surface-variant)]">
                              {catMeta.label}
                            </span>
                            <span className="text-[var(--outline)]">•</span>
                            <span className="font-mono text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-[var(--surface-container-high)] text-[var(--on-surface-variant)]">
                              {currency.toUpperCase()}
                            </span>
                          </div>
                        </div>
                      </div>

                      {pendingVotesNeeded > 0 && (
                        <span className="px-2 py-1 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-800 dark:text-amber-300 text-[10px] font-bold flex items-center gap-1 shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                          <span>
                            {pendingVotesNeeded} vote{pendingVotesNeeded === 1 ? '' : 's'}
                          </span>
                        </span>
                      )}
                    </div>

                    {group.description && (
                      <p className="text-xs text-[var(--on-surface-variant)] line-clamp-2 leading-relaxed">
                        {group.description}
                      </p>
                    )}

                    {/* Avatar Stack & Approved Spend */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <div className="flex items-center">
                        <div className="flex -space-x-2">
                          {visibleAvatars.map((m) => (
                            <Avatar
                              key={m.id}
                              src={m.profile?.avatar_url}
                              name={m.profile?.full_name || 'Member'}
                              size="sm"
                              className="rounded-full ring-2 ring-[var(--surface-container-lowest)]"
                            />
                          ))}
                          {extraCount > 0 && (
                            <div className="w-8 h-8 rounded-full bg-[var(--surface-container-high)] ring-2 ring-[var(--surface-container-lowest)] flex items-center justify-center font-mono text-[10px] font-bold text-[var(--on-surface)]">
                              +{extraCount}
                            </div>
                          )}
                        </div>
                        <span className="ml-2 text-xs text-[var(--on-surface-variant)] font-medium">
                          {members.length} member{members.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      <div className="text-right">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-[var(--outline)] block">
                          Spend
                        </span>
                        <span className="font-mono text-xs font-bold text-[var(--on-surface)]">
                          {formatCurrency(totalApprovedSpend, currency, {
                            showDecimals: false,
                          })}
                        </span>
                      </div>
                    </div>

                    {/* Footer: Net Balance */}
                    <div className="mt-auto pt-3 border-t border-[var(--outline-variant)]/20 flex items-center justify-between gap-2">
                      <span
                        className={`text-xs font-semibold ${
                          isOwed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : isOwing
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-[var(--on-surface-variant)]'
                        }`}
                      >
                        {isOwed
                          ? 'You are owed'
                          : isOwing
                            ? 'You owe'
                            : 'All settled up'}
                      </span>
                      <span
                        className={`font-heading tabular-nums text-sm font-bold ${
                          isOwed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : isOwing
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-[var(--on-surface-variant)]'
                        }`}
                      >
                        {isOwed
                          ? `+${formatCurrency(userNetBalance, currency, { showDecimals: true })}`
                          : isOwing
                            ? formatCurrency(userNetBalance, currency, { showDecimals: true })
                            : formatCurrency(0, currency, { showDecimals: false })}
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Create Group Modal */}
      {isCreateOpen && (
        <CreateGroupModal
          isOpen={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          onCreated={(groupId) => {
            void loadGroups(true);
            router.push(`/groups/detail?id=${encodeURIComponent(groupId)}`);
          }}
        />
      )}

      {/* Join by Invite Code Modal */}
      <Modal
        isOpen={isJoinOpen}
        onClose={() => {
          if (!joining) setIsJoinOpen(false);
        }}
        title="Join Group by Invite"
        subtitle="Paste a group invite code or full invite URL shared by a teammate."
        maxWidth="max-w-md"
      >
        <form onSubmit={handleManualJoin} className="space-y-4">
          {joinError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs font-medium text-red-700 dark:text-red-300 flex items-start gap-2">
              <span className="material-symbols-outlined text-[18px] shrink-0">
                error
              </span>
              <span>{joinError}</span>
            </div>
          )}
          <div className="space-y-1.5">
            <label
              htmlFor="join-invite-code"
              className="block text-xs font-semibold text-[var(--on-surface)]"
            >
              Invite Code or Link
            </label>
            <input
              id="join-invite-code"
              type="text"
              required
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value)}
              placeholder="e.g., a1b2c3d4e5f67890 or https://.../groups?join=..."
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 font-mono text-base md:text-sm text-[var(--on-surface)] placeholder:font-sans placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
            />
          </div>
          {currentUserId && (
            <p className="text-[11px] text-[var(--on-surface-variant)]">
              You will join as a group member and can immediately view expenses,
              vote on pending bills, and log receipts.
            </p>
          )}
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-[var(--outline-variant)]/20">
            <button
              type="button"
              onClick={() => setIsJoinOpen(false)}
              disabled={joining}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface-container-lowest)] text-sm font-semibold text-[var(--on-surface)] cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={joining || !joinCodeInput.trim()}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 hover:opacity-90"
            >
              {joining ? (
                <>
                  <span className="material-symbols-outlined text-[18px] animate-spin">
                    progress_activity
                  </span>
                  <span>Joining...</span>
                </>
              ) : (
                <>
                  <span className="material-symbols-outlined text-[18px]">
                    login
                  </span>
                  <span>Join Group</span>
                </>
              )}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default function GroupsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
          </div>
          <SkeletonDirectoryGrid cards={6} />
        </div>
      }
    >
      <GroupsPageContent />
    </Suspense>
  );
}
