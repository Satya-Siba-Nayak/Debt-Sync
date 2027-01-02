'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import QRCode from 'qrcode';
import { createClient } from '@/lib/supabase/client';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { useConfirm, useToast } from '@/components/ui/ToastProvider';
import { Avatar } from '@/components/ui/Avatar';
import { Modal } from '@/components/ui/Modal';
import { Skeleton, SkeletonTableRows } from '@/components/ui/Skeleton';
import { AddGroupExpenseModal } from '@/components/groups/AddGroupExpenseModal';
import { RecordGroupSettlementModal } from '@/components/groups/RecordGroupSettlementModal';
import { formatCurrency } from '@/lib/utils/currency';
import {
  computeGroupMemberBalances,
  getExpenseConsensusProgress,
  simplifyGroupDebts,
} from '@/lib/utils/group-settlement';
import { searchMyContacts } from '@/lib/utils/profile-lookup';
import { isMissingMigrationError } from '@/lib/utils/debt-edit-suggestions';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';
import { triggerHaptic } from '@/lib/utils/haptics';
import type {
  Group,
  GroupCategory,
  GroupExpense,
  GroupExpenseStatus,
  GroupExpenseVote,
  GroupMember,
  GroupSettlement,
  GroupVoteValue,
  Profile,
} from '@/lib/types/database';

type DetailTab = 'expenses' | 'settle' | 'members';

const CATEGORY_META: Record<GroupCategory, { label: string; icon: string }> = {
  project: { label: 'Project', icon: 'rocket_launch' },
  trip: { label: 'Trip', icon: 'flight' },
  household: { label: 'Household', icon: 'home' },
  event: { label: 'Event', icon: 'celebration' },
  other: { label: 'Other', icon: 'workspaces' },
};

const EXPENSE_ICON_MAP: Record<string, string> = {
  general: 'receipt_long',
  food: 'restaurant',
  travel: 'directions_car',
  lodging: 'hotel',
  supplies: 'inventory_2',
  software: 'terminal',
  utilities: 'bolt',
  other: 'category',
};

const UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

function formatShortDate(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function LightboxModal({
  images,
  index,
  onClose,
  onChangeIndex,
}: {
  images: string[];
  index: number;
  onClose: () => void;
  onChangeIndex: (next: number) => void;
}) {
  useEffect(() => {
    acquireScrollLock();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' && images.length > 1) {
        onChangeIndex((index + 1) % images.length);
      } else if (e.key === 'ArrowLeft' && images.length > 1) {
        onChangeIndex((index - 1 + images.length) % images.length);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      releaseScrollLock();
    };
  }, [images.length, index, onClose, onChangeIndex]);

  const currentUrl = images[index];
  if (!currentUrl || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[150] bg-black/92 backdrop-blur-md flex flex-col justify-between p-3 sm:p-6 pt-[calc(0.75rem+env(safe-area-inset-top,0px))] pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]"
      role="dialog"
      aria-modal="true"
      aria-label="Receipt photo preview"
      onClick={onClose}
    >
      <div className="flex items-center justify-between gap-3 shrink-0" onClick={(e) => e.stopPropagation()}>
        <span className="font-mono text-xs font-semibold text-white/85 px-3 py-1.5 rounded-full bg-white/10">
          {images.length > 1 ? `Receipt ${index + 1} / ${images.length}` : 'Receipt Proof'}
        </span>
        <div className="flex items-center gap-2">
          <a
            href={currentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
            aria-label="Open original image"
          >
            <span className="material-symbols-outlined text-[20px]">open_in_new</span>
            <span className="hidden sm:inline">Open</span>
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close photo preview"
            className="w-11 h-11 rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer transition-colors"
          >
            <span className="material-symbols-outlined text-[22px]">close</span>
          </button>
        </div>
      </div>

      <div
        className="flex-1 min-h-0 flex items-center justify-center relative my-3 overflow-auto overscroll-contain"
        onClick={(e) => e.stopPropagation()}
      >
        {images.length > 1 && (
          <button
            type="button"
            onClick={() => onChangeIndex((index - 1 + images.length) % images.length)}
            aria-label="Previous receipt photo"
            className="absolute left-2 sm:left-4 z-10 w-11 h-11 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center cursor-pointer border border-white/20"
          >
            <span className="material-symbols-outlined text-[24px]">chevron_left</span>
          </button>
        )}

        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={currentUrl}
          alt={`Receipt proof ${index + 1}`}
          className="max-h-full max-w-full object-contain rounded-xl shadow-2xl"
        />

        {images.length > 1 && (
          <button
            type="button"
            onClick={() => onChangeIndex((index + 1) % images.length)}
            aria-label="Next receipt photo"
            className="absolute right-2 sm:right-4 z-10 w-11 h-11 rounded-full bg-black/60 hover:bg-black/80 text-white flex items-center justify-center cursor-pointer border border-white/20"
          >
            <span className="material-symbols-outlined text-[24px]">chevron_right</span>
          </button>
        )}
      </div>

      {images.length > 1 && (
        <div
          className="flex items-center justify-center gap-2 overflow-x-auto no-scrollbar shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {images.map((url, idx) => (
            <button
              key={url + idx}
              type="button"
              onClick={() => onChangeIndex(idx)}
              className={`w-12 h-12 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer transition-opacity ${
                idx === index
                  ? 'border-teal-400 opacity-100'
                  : 'border-white/20 opacity-60 hover:opacity-90'
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt={`Thumb ${idx + 1}`} className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body
  );
}

function GroupDetailContent() {
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const confirm = useConfirm();
  const { inAdminMode, toggleViewMode } = useViewMode(undefined);

  const rawGroupId = searchParams.get('id')?.trim() || '';
  const isValidGroupId = UUID_REGEX.test(rawGroupId);

  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [group, setGroup] = useState<Group | null>(null);
  const [members, setMembers] = useState<GroupMember[]>([]);
  const [expenses, setExpenses] = useState<GroupExpense[]>([]);
  const [votes, setVotes] = useState<GroupExpenseVote[]>([]);
  const [settlements, setSettlements] = useState<GroupSettlement[]>([]);
  const [loading, setLoading] = useState(true);
  const [migrationMissing, setMigrationMissing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<DetailTab>('expenses');
  const [expenseFilter, setExpenseFilter] = useState<'all' | GroupExpenseStatus>('all');
  const [isAddExpenseOpen, setIsAddExpenseOpen] = useState(false);
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [inviteQrUrl, setInviteQrUrl] = useState('');

  const [settlementTarget, setSettlementTarget] = useState<{
    member: GroupMember;
    amount: number;
  } | null>(null);

  const [votingExpenseId, setVotingExpenseId] = useState<string | null>(null);
  const [commentOpenExpenseId, setCommentOpenExpenseId] = useState<string | null>(null);
  const [voteComments, setVoteComments] = useState<Record<string, string>>({});
  const [expandedSplitIds, setExpandedSplitIds] = useState<Record<string, boolean>>({});
  const [verifyingSettlementId, setVerifyingSettlementId] = useState<string | null>(null);

  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);

  // Contacts-only add member state (group admins only)
  const [myContacts, setMyContacts] = useState<Profile[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [filteredContacts, setFilteredContacts] = useState<Profile[]>([]);
  const [addingMemberId, setAddingMemberId] = useState<string | null>(null);
  const [removingMemberId, setRemovingMemberId] = useState<string | null>(null);

  const loadGroupDetail = useCallback(async () => {
    if (!isValidGroupId) {
      setLoading(false);
      return;
    }

    setLoadError(null);
    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) {
        setLoading(false);
        return;
      }
      setCurrentUserId(user.id);

      const [
        { data: grpRow, error: grpErr },
        { data: memRows, error: memErr },
        { data: expRows, error: expErr },
        { data: voteRows, error: voteErr },
        { data: setRows, error: setErr },
      ] = await Promise.all([
        supabase.from('groups').select('*').eq('id', rawGroupId).maybeSingle(),
        supabase
          .from('group_members')
          .select('*')
          .eq('group_id', rawGroupId)
          .order('joined_at', { ascending: true }),
        supabase
          .from('group_expenses')
          .select('*')
          .eq('group_id', rawGroupId)
          .order('expense_date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('group_expense_votes')
          .select('*')
          .eq('group_id', rawGroupId),
        supabase
          .from('group_settlements')
          .select('*')
          .eq('group_id', rawGroupId)
          .order('created_at', { ascending: false }),
      ]);

      const firstErr = grpErr || memErr || expErr || voteErr || setErr;
      if (firstErr) {
        if (isMissingMigrationError(firstErr)) {
          setMigrationMissing(true);
          return;
        }
        throw firstErr;
      }

      setMigrationMissing(false);

      if (!grpRow) {
        setGroup(null);
        return;
      }

      const memList = (memRows || []) as GroupMember[];
      const expList = (expRows || []) as GroupExpense[];
      const voteList = (voteRows || []) as GroupExpenseVote[];
      const setList = (setRows || []) as GroupSettlement[];

      // Collect all referenced profile IDs and fetch in ONE batch using verified columns (full_name, NOT display_name)
      const idSet = new Set<string>();
      for (const m of memList) if (m.user_id) idSet.add(m.user_id);
      for (const e of expList) if (e.paid_by) idSet.add(e.paid_by);
      for (const v of voteList) if (v.voter_id) idSet.add(v.voter_id);
      for (const s of setList) {
        if (s.from_user_id) idSet.add(s.from_user_id);
        if (s.to_user_id) idSet.add(s.to_user_id);
        if (s.verified_by) idSet.add(s.verified_by);
      }

      const profileMap = new Map<string, Profile>();
      const profileIds = Array.from(idSet);
      if (profileIds.length > 0) {
        const { data: profilesData } = await supabase
          .from('profiles')
          .select('id, full_name, email, phone, avatar_url, upi_id, is_shadow, is_verified')
          .in('id', profileIds);
        if (Array.isArray(profilesData)) {
          for (const p of profilesData) {
            profileMap.set(p.id, p as Profile);
          }
        }
      }

      setGroup(grpRow as Group);
      setMembers(
        memList.map((m) => ({
          ...m,
          profile: profileMap.get(m.user_id),
        }))
      );
      setVotes(
        voteList.map((v) => ({
          ...v,
          voter: profileMap.get(v.voter_id),
        }))
      );
      setExpenses(
        expList.map((e) => ({
          ...e,
          payer: profileMap.get(e.paid_by),
        }))
      );
      setSettlements(
        setList.map((s) => ({
          ...s,
          from_user: profileMap.get(s.from_user_id),
          to_user: profileMap.get(s.to_user_id),
          verifier: s.verified_by ? profileMap.get(s.verified_by) : undefined,
        }))
      );
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Could not load group details.'
      );
    } finally {
      setLoading(false);
    }
  }, [isValidGroupId, rawGroupId, supabase]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void loadGroupDetail();
    });
    const handleRefresh = () => {
      void loadGroupDetail();
    };
    window.addEventListener('debtsync:refresh', handleRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener('debtsync:refresh', handleRefresh);
    };
  }, [loadGroupDetail]);

  // Supabase Realtime subscriptions scoped strictly to this group_id
  useEffect(() => {
    if (!isValidGroupId || migrationMissing) return;

    const channel = supabase
      .channel(`group-detail-${rawGroupId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'groups',
          filter: `id=eq.${rawGroupId}`,
        },
        () => {
          void loadGroupDetail();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'group_members',
          filter: `group_id=eq.${rawGroupId}`,
        },
        () => {
          void loadGroupDetail();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'group_expenses',
          filter: `group_id=eq.${rawGroupId}`,
        },
        () => {
          void loadGroupDetail();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'group_expense_votes',
          filter: `group_id=eq.${rawGroupId}`,
        },
        () => {
          void loadGroupDetail();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'group_settlements',
          filter: `group_id=eq.${rawGroupId}`,
        },
        () => {
          void loadGroupDetail();
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [isValidGroupId, migrationMissing, rawGroupId, supabase, loadGroupDetail]);

  const inviteUrl = useMemo(() => {
    if (!group?.invite_code) return '';
    const origin =
      typeof window !== 'undefined'
        ? window.location.origin
        : 'https://debt-sync.satya-nayak.dev';
    return `${origin}/groups?join=${encodeURIComponent(group.invite_code)}`;
  }, [group?.invite_code]);

  // Generate QR code whenever inviteUrl is ready and modal or Members tab is open
  useEffect(() => {
    if (!inviteUrl || (!isInviteOpen && activeTab !== 'members')) return;
    let cancelled = false;
    QRCode.toDataURL(inviteUrl, {
      width: 240,
      margin: 1.5,
      color: { dark: '#0a3b40', light: '#FFFFFF' },
      errorCorrectionLevel: 'M',
    })
      .then((dataUrl) => {
        if (!cancelled) setInviteQrUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setInviteQrUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [inviteUrl, isInviteOpen, activeTab]);

  const isGroupAdmin = useMemo(
    () =>
      Boolean(
        currentUserId &&
          members.some((m) => m.user_id === currentUserId && m.role === 'admin')
      ),
    [members, currentUserId]
  );

  // Load caller's contacts strictly for admin "Add Member" picker
  useEffect(() => {
    if (!isGroupAdmin || activeTab !== 'members' || !currentUserId) return;
    let cancelled = false;
    async function loadContacts() {
      const { data, error } = await supabase
        .from('contacts')
        .select(`
          nickname,
          profile:profiles!contacts_contact_id_fkey(
            id, full_name, email, phone, avatar_url, is_shadow, is_purged, is_verified, upi_id, created_at
          )
        `)
        .eq('owner_id', currentUserId);
      if (cancelled || error || !Array.isArray(data)) return;
      const memberIdSet = new Set(members.map((m) => m.user_id));
      const seen = new Set<string>();
      const list: Profile[] = [];
      for (const row of data) {
        const rawProf = (row as { profile?: Profile | Profile[] | null }).profile;
        const prof = Array.isArray(rawProf) ? rawProf[0] : rawProf;
        if (
          prof &&
          prof.id &&
          !prof.is_purged &&
          !memberIdSet.has(prof.id) &&
          !seen.has(prof.id)
        ) {
          seen.add(prof.id);
          list.push(prof);
        }
      }
      list.sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));
      setMyContacts(list);
      setFilteredContacts(list);
    }
    void loadContacts();
    return () => {
      cancelled = true;
    };
  }, [isGroupAdmin, activeTab, currentUserId, members, supabase]);

  useEffect(() => {
    if (!isGroupAdmin || activeTab !== 'members' || !currentUserId) return;
    const trimmed = contactSearch.trim();
    if (!trimmed) {
      let active = true;
      queueMicrotask(() => {
        if (active) setFilteredContacts(myContacts);
      });
      return () => {
        active = false;
      };
    }

    let cancelled = false;
    const memberIdSet = new Set(members.map((m) => m.user_id));
    const timer = setTimeout(async () => {
      const results = await searchMyContacts(currentUserId, trimmed, 15);
      if (!cancelled) {
        setFilteredContacts(
          results.filter((p) => !p.is_purged && !memberIdSet.has(p.id))
        );
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [contactSearch, myContacts, isGroupAdmin, activeTab, currentUserId, members]);

  const memberById = useMemo(() => {
    const map = new Map<string, GroupMember>();
    for (const m of members) map.set(m.user_id, m);
    return map;
  }, [members]);

  const votesByExpense = useMemo(() => {
    const map = new Map<string, GroupExpenseVote[]>();
    for (const v of votes) {
      const arr = map.get(v.expense_id) || [];
      arr.push(v);
      map.set(v.expense_id, arr);
    }
    return map;
  }, [votes]);

  const memberBalances = useMemo(
    () =>
      computeGroupMemberBalances(
        members.map((m) => m.user_id),
        expenses,
        settlements
      ),
    [members, expenses, settlements]
  );

  const simplifiedTransfers = useMemo(
    () => simplifyGroupDebts(memberBalances),
    [memberBalances]
  );

  const summaryStats = useMemo(() => {
    let totalApproved = 0;
    let pendingCount = 0;
    let myVotesNeeded = 0;
    for (const e of expenses) {
      if (e.status === 'approved') totalApproved += Number(e.amount) || 0;
      if (e.status === 'pending') {
        pendingCount++;
        if (currentUserId && e.paid_by !== currentUserId) {
          const ev = votesByExpense.get(e.id) || [];
          if (!ev.some((v) => v.voter_id === currentUserId)) {
            myVotesNeeded++;
          }
        }
      }
    }
    const unverifiedForMe = settlements.filter(
      (s) => !s.is_verified && s.to_user_id === currentUserId
    ).length;
    const myNet =
      memberBalances.find((b) => b.userId === currentUserId)?.netBalance ?? 0;

    return {
      totalApproved,
      pendingCount,
      myVotesNeeded,
      unverifiedForMe,
      myNet,
    };
  }, [expenses, settlements, currentUserId, votesByExpense, memberBalances]);

  const filteredExpenses = useMemo(() => {
    if (expenseFilter === 'all') return expenses;
    return expenses.filter((e) => e.status === expenseFilter);
  }, [expenses, expenseFilter]);

  const handleCopy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      triggerHaptic('success');
      toast.success(`${label} copied!`);
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}.`);
    }
  };

  // Mobile share sheet immunity: ALWAYS append \n${inviteUrl} inside `text`!
  const handleShareInvite = async () => {
    if (!group || !inviteUrl) return;
    const shareTitle = `Join "${group.name}" on DebtSync`;
    const baseText = `Track shared expenses, approve bills together, and settle up easily in "${group.name}" on DebtSync.\n${inviteUrl}`;

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: shareTitle,
          text: baseText,
          url: inviteUrl,
        });
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      }
    }
    await handleCopy(inviteUrl, 'Invite link');
  };

  const handleVote = async (expenseId: string, vote: GroupVoteValue) => {
    const comment = (voteComments[expenseId] || '').trim() || null;
    setVotingExpenseId(expenseId);
    triggerHaptic('medium');

    try {
      const { data, error } = await supabase.rpc('vote_group_expense', {
        p_expense_id: expenseId,
        p_vote: vote,
        p_comment: comment,
      });

      if (error) {
        throw new Error(error.message || 'Could not submit vote.');
      }

      const payload = data as {
        success?: boolean;
        error?: string;
        expense?: { status?: GroupExpenseStatus };
      } | null;

      if (!payload?.success) {
        throw new Error(payload?.error || 'Could not submit vote.');
      }

      if (payload.expense?.status === 'approved') {
        toast.success('Consensus reached — expense approved!');
      } else if (payload.expense?.status === 'rejected') {
        toast.warning('Expense rejected by group consensus.');
      } else {
        toast.success(vote === 'approve' ? 'Approval vote recorded.' : 'Rejection vote recorded.');
      }

      setCommentOpenExpenseId(null);
      setVoteComments((prev) => {
        const next = { ...prev };
        delete next[expenseId];
        return next;
      });
      await loadGroupDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Vote failed.');
    } finally {
      setVotingExpenseId(null);
    }
  };

  const handleVerifySettlement = async (settlementId: string) => {
    setVerifyingSettlementId(settlementId);
    triggerHaptic('medium');

    try {
      const { data, error } = await supabase.rpc('verify_group_settlement', {
        p_settlement_id: settlementId,
      });

      if (error) throw new Error(error.message || 'Could not verify settlement.');
      const payload = data as { success?: boolean; error?: string } | null;
      if (!payload?.success) {
        throw new Error(payload?.error || 'Could not verify settlement.');
      }

      toast.success('Settlement receipt verified! Group balances updated.');
      await loadGroupDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setVerifyingSettlementId(null);
    }
  };

  const handleAddMember = async (profile: Profile) => {
    if (!group) return;
    setAddingMemberId(profile.id);
    triggerHaptic('medium');
    try {
      const { data, error } = await supabase.rpc('add_group_member', {
        p_group_id: group.id,
        p_user_id: profile.id,
      });
      if (error) throw new Error(error.message || 'Could not add member.');
      const payload = data as {
        success?: boolean;
        already_member?: boolean;
        error?: string;
      } | null;
      if (!payload?.success) {
        throw new Error(payload?.error || 'Could not add member.');
      }
      toast.success(
        payload.already_member
          ? `${profile.full_name} is already in this group.`
          : `Added ${profile.full_name} to the group!`
      );
      setContactSearch('');
      await loadGroupDetail();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add member.');
    } finally {
      setAddingMemberId(null);
    }
  };

  const handleRemoveOrLeave = async (target: GroupMember) => {
    if (!group || !currentUserId) return;
    const isSelf = target.user_id === currentUserId;
    const targetName =
      target.profile?.full_name || target.profile?.email || 'this member';

    const ok = await confirm({
      title: isSelf ? 'Leave Group?' : 'Remove Member?',
      message: isSelf
        ? `Are you sure you want to leave "${group.name}"? You'll need a new invite link to rejoin.`
        : `Remove ${targetName} from "${group.name}"? Past approved expenses stay in history.`,
      confirmLabel: isSelf ? 'Leave Group' : 'Remove',
      variant: 'danger',
    });
    if (!ok) return;

    setRemovingMemberId(target.user_id);
    triggerHaptic('medium');
    try {
      const { data, error } = await supabase.rpc('remove_group_member', {
        p_group_id: group.id,
        p_user_id: target.user_id,
      });
      if (error) throw new Error(error.message || 'Action failed.');
      const payload = data as { success?: boolean; error?: string } | null;
      if (!payload?.success) {
        throw new Error(payload?.error || 'Action failed.');
      }

      if (isSelf) {
        toast.success(`You left "${group.name}".`);
        router.replace('/groups');
      } else {
        toast.success(`Removed ${targetName}.`);
        await loadGroupDetail();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setRemovingMemberId(null);
    }
  };

  if (inAdminMode) {
    return (
      <div className="max-w-xl mx-auto py-12 px-4 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center mx-auto border border-[var(--primary)]/20">
          <span className="material-symbols-outlined text-[28px]">
            admin_panel_settings
          </span>
        </div>
        <h2 className="font-heading text-xl font-bold text-[var(--on-surface)]">
          Group Details are in User View
        </h2>
        <p className="text-sm text-[var(--on-surface-variant)]">
          Switch to User View to inspect expenses, vote, and settle up with your group.
        </p>
        <button
          type="button"
          onClick={toggleViewMode}
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold inline-flex items-center gap-2 cursor-pointer"
        >
          <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
          <span>Switch to User View</span>
        </button>
      </div>
    );
  }

  if (!isValidGroupId) {
    return (
      <div className="max-w-lg mx-auto py-14 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] flex items-center justify-center mx-auto">
          <span className="material-symbols-outlined text-[28px]">search_off</span>
        </div>
        <h2 className="font-heading text-lg font-bold text-[var(--on-surface)]">
          Invalid Group Link
        </h2>
        <p className="text-sm text-[var(--on-surface-variant)]">
          The group identifier is missing or malformed.
        </p>
        <Link
          href="/groups"
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold inline-flex items-center gap-1.5"
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          <span>Back to Groups</span>
        </Link>
      </div>
    );
  }

  if (migrationMissing) {
    return (
      <div className="max-w-lg mx-auto py-12 text-center space-y-4">
        <div className="rounded-3xl border border-amber-500/30 bg-amber-500/10 p-6 sm:p-8 space-y-3">
          <span className="material-symbols-outlined text-[32px] text-amber-600 dark:text-amber-300">
            hourglass_top
          </span>
          <h2 className="font-heading text-lg font-bold text-[var(--on-surface)]">
            Groups feature is warming up
          </h2>
          <p className="text-sm text-[var(--on-surface-variant)]">
            Database update for collaborative groups is pending. Please check back shortly.
          </p>
          <Link
            href="/groups"
            className="min-h-[44px] px-5 py-2.5 rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface-container-lowest)] text-sm font-semibold text-[var(--on-surface)] inline-flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[18px]">arrow_back</span>
            <span>Back to Groups</span>
          </Link>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-44 rounded-3xl" />
        <Skeleton className="h-12 rounded-2xl" />
        <SkeletonTableRows rows={5} />
      </div>
    );
  }

  if (!group) {
    return (
      <div className="max-w-lg mx-auto py-14 text-center space-y-4">
        <div className="w-14 h-14 rounded-2xl bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] flex items-center justify-center mx-auto">
          <span className="material-symbols-outlined text-[28px]">lock</span>
        </div>
        <h2 className="font-heading text-lg font-bold text-[var(--on-surface)]">
          {loadError ? 'Unable to load group' : 'Group Not Found'}
        </h2>
        <p className="text-sm text-[var(--on-surface-variant)]">
          {loadError ||
            'This group may have been archived, or you are not currently a member.'}
        </p>
        <Link
          href="/groups"
          className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold inline-flex items-center gap-1.5"
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          <span>Back to Groups</span>
        </Link>
      </div>
    );
  }

  const currencyCode = (group.currency || 'inr').toLowerCase();
  const catMeta = CATEGORY_META[group.category] || CATEGORY_META.other;
  const adminCount = members.filter((m) => m.role === 'admin').length;

  return (
    <div className="space-y-5 page-enter">
      {/* Desktop back breadcrumb */}
      <div className="hidden md:flex items-center gap-2 text-xs text-[var(--on-surface-variant)]">
        <Link
          href="/groups"
          className="inline-flex items-center gap-1 hover:text-[var(--primary)] font-semibold transition-colors"
        >
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          <span>All Groups</span>
        </Link>
        <span>/</span>
        <span className="font-semibold text-[var(--on-surface)] truncate">
          {group.name}
        </span>
      </div>

      {/* Hero Accent Header Card */}
      <section className="hero-accent-card rounded-2xl p-4 sm:p-5 md:p-6 shadow-lg space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="space-y-2 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/15 text-teal-50 text-[11px] font-semibold">
                <span className="material-symbols-outlined text-[14px]">
                  {catMeta.icon}
                </span>
                <span>{catMeta.label}</span>
              </span>
              <span className="font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-white/15 text-white">
                {currencyCode.toUpperCase()}
              </span>
              <span className="text-xs text-teal-100/90 font-medium">
                {members.length} member{members.length === 1 ? '' : 's'}
              </span>
            </div>
            <h1 className="font-heading text-2xl sm:text-3xl font-bold text-white tracking-tight break-words">
              {group.name}
            </h1>
            {group.description && (
              <p className="text-xs sm:text-sm text-teal-100/90 max-w-2xl leading-relaxed">
                {group.description}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsInviteOpen(true);
              }}
              className="min-h-[44px] md:min-h-[36px] px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer active:scale-95 native-tap"
            >
              <span className="material-symbols-outlined text-[16px]">
                qr_code_2
              </span>
              <span>Invite</span>
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsAddExpenseOpen(true);
              }}
              className="min-h-[44px] md:min-h-[36px] px-3.5 py-2 rounded-lg bg-white text-[#073338] hover:bg-teal-50 text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-95 native-tap"
            >
              <span className="material-symbols-outlined text-[16px]">add</span>
              <span>Add Expense</span>
            </button>
          </div>
        </div>

        {/* Hero Metrics Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
          <div className="rounded-2xl bg-white/10 border border-white/15 p-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-teal-100/80 block">
              Approved Spend
            </span>
            <span className="font-heading tabular-nums text-lg sm:text-xl font-bold text-white mt-0.5 block">
              {formatCurrency(summaryStats.totalApproved, currencyCode, {
                showDecimals: true,
              })}
            </span>
          </div>
          <div className="rounded-2xl bg-white/10 border border-white/15 p-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-teal-100/80 block">
              Your Net Balance
            </span>
            <span
              className={`font-heading tabular-nums text-lg sm:text-xl font-bold mt-0.5 block ${
                summaryStats.myNet > 0.009
                  ? 'text-emerald-300'
                  : summaryStats.myNet < -0.009
                    ? 'text-rose-300'
                    : 'text-white'
              }`}
            >
              {summaryStats.myNet > 0.009 ? '+' : ''}
              {formatCurrency(summaryStats.myNet, currencyCode, {
                showDecimals: true,
              })}
            </span>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-2xl bg-white/10 border border-white/15 p-3">
            <span className="text-[10px] font-bold uppercase tracking-wider text-teal-100/80 block">
              Pending Approval
            </span>
            <span className="font-heading tabular-nums text-lg sm:text-xl font-bold text-amber-200 mt-0.5 block">
              {summaryStats.pendingCount}
              {summaryStats.myVotesNeeded > 0 && (
                <span className="font-sans text-[11px] font-semibold text-amber-100 ml-2">
                  ({summaryStats.myVotesNeeded} need your vote)
                </span>
              )}
            </span>
          </div>
        </div>
      </section>

      {/* Native Segmented Tab Bar */}
      <div
        className="grid grid-cols-3 gap-1 p-1 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30"
        role="tablist"
        aria-label="Group sections"
      >
        {(
          [
            {
              id: 'expenses',
              label: 'Expenses',
              icon: 'receipt_long',
              badge: summaryStats.myVotesNeeded,
              badgeTone: 'amber',
            },
            {
              id: 'settle',
              label: 'Settle Up',
              icon: 'swap_horiz',
              badge: summaryStats.unverifiedForMe,
              badgeTone: 'teal',
            },
            {
              id: 'members',
              label: 'Members',
              icon: 'groups',
              badge: 0,
              badgeTone: 'teal',
            },
          ] as Array<{
            id: DetailTab;
            label: string;
            icon: string;
            badge: number;
            badgeTone: 'amber' | 'teal';
          }>
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                triggerHaptic('light');
                setActiveTab(tab.id);
              }}
              className={`min-h-[44px] px-2 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                active
                  ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-sm border border-[var(--outline-variant)]/25'
                  : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
              }`}
            >
              <span className="material-symbols-outlined text-[18px]">
                {tab.icon}
              </span>
              <span className="truncate">{tab.label}</span>
              {tab.badge > 0 && (
                <span
                  className={`font-mono text-[10px] font-bold px-1.5 py-0.5 rounded-full leading-none ${
                    tab.badgeTone === 'amber'
                      ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300'
                      : 'bg-[var(--primary)]/15 text-[var(--primary)]'
                  }`}
                >
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ──────────────────── TAB 1: EXPENSES ──────────────────── */}
      {activeTab === 'expenses' && (
        <section className="space-y-4">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1" data-no-ptr="true">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'pending', label: 'Pending' },
                { id: 'approved', label: 'Approved' },
                { id: 'rejected', label: 'Rejected' },
              ] as Array<{ id: 'all' | GroupExpenseStatus; label: string }>
            ).map((opt) => {
              const active = expenseFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setExpenseFilter(opt.id);
                  }}
                  className={`min-h-[38px] px-3.5 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap transition-all shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                      : 'bg-[var(--surface-container-lowest)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/35 hover:bg-[var(--surface-container-high)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {filteredExpenses.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-[var(--outline-variant)]/60 bg-[var(--surface-container-lowest)] p-8 sm:p-10 text-center space-y-3">
              <div className="w-12 h-12 rounded-2xl bg-[var(--primary)]/10 text-[var(--primary)] flex items-center justify-center mx-auto">
                <span className="material-symbols-outlined text-[26px]">
                  receipt_long
                </span>
              </div>
              <h3 className="font-heading text-base font-bold text-[var(--on-surface)]">
                {expenseFilter === 'all'
                  ? 'No expenses logged yet'
                  : `No ${expenseFilter} expenses`}
              </h3>
              <p className="text-xs sm:text-sm text-[var(--on-surface-variant)] max-w-sm mx-auto">
                Log shared bills with receipt photos. Teammates vote to approve
                before amounts count toward balances.
              </p>
              <button
                type="button"
                onClick={() => setIsAddExpenseOpen(true)}
                className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90"
              >
                <span className="material-symbols-outlined text-[18px]">add</span>
                <span>Add Expense</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {filteredExpenses.map((expense) => {
                const expVotes = votesByExpense.get(expense.id) || [];
                const consensus = getExpenseConsensusProgress(
                  expense,
                  expVotes,
                  members.length
                );
                const myVote = expVotes.find((v) => v.voter_id === currentUserId);
                const canVote =
                  expense.status === 'pending' &&
                  Boolean(currentUserId) &&
                  expense.paid_by !== currentUserId;
                const isVotingThis = votingExpenseId === expense.id;
                const shareEntries = Object.entries(expense.split_shares || {}).filter(
                  ([, amt]) => Number(amt) > 0
                );
                const showSplits = Boolean(expandedSplitIds[expense.id]);
                const expIcon = EXPENSE_ICON_MAP[expense.category] || 'receipt_long';
                const payerName =
                  expense.paid_by === currentUserId
                    ? 'You'
                    : expense.payer?.full_name || expense.payer?.email || 'Member';
                const statusBadge =
                  expense.status === 'approved'
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                    : expense.status === 'rejected'
                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                      : 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35';

                return (
                  <article
                    key={expense.id}
                    className="rounded-2xl p-4 sm:p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 shadow-2xs space-y-3.5"
                  >
                    {/* Header */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-[var(--surface-container-high)] text-[var(--primary)] flex items-center justify-center shrink-0">
                          <span className="material-symbols-outlined text-[20px]">
                            {expIcon}
                          </span>
                        </div>
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-heading text-sm sm:text-base font-bold text-[var(--on-surface)] break-words">
                              {expense.title}
                            </h3>
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full border ${statusBadge}`}
                            >
                              {expense.status}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--on-surface-variant)]">
                            <span className="inline-flex items-center gap-1.5">
                              <Avatar
                                src={expense.payer?.avatar_url}
                                name={expense.payer?.full_name || 'Member'}
                                size="xs"
                                className="rounded-full"
                              />
                              <span>
                                Paid by{' '}
                                <strong className="text-[var(--on-surface)]">
                                  {payerName}
                                </strong>
                              </span>
                            </span>
                            <span>•</span>
                            <span className="font-mono">
                              {formatShortDate(expense.expense_date)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="font-heading tabular-nums text-base sm:text-lg font-bold text-[var(--on-surface)] block">
                          {formatCurrency(expense.amount, expense.currency, {
                            showDecimals: true,
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedSplitIds((prev) => ({
                              ...prev,
                              [expense.id]: !prev[expense.id],
                            }))
                          }
                          className="text-[11px] font-semibold text-[var(--primary)] hover:underline cursor-pointer"
                        >
                          {expense.split_mode === 'equal_all'
                            ? 'Equal all'
                            : expense.split_mode === 'equal_selected'
                              ? `Equal (${shareEntries.length})`
                              : `Exact (${shareEntries.length})`}{' '}
                          {showSplits ? '▲' : '▼'}
                        </button>
                      </div>
                    </div>

                    {expense.notes && (
                      <p className="text-xs text-[var(--on-surface-variant)] bg-[var(--surface-container-low)]/60 rounded-xl px-3 py-2 leading-relaxed">
                        {expense.notes}
                      </p>
                    )}

                    {/* Expandable Split Breakdown */}
                    {showSplits && shareEntries.length > 0 && (
                      <div className="rounded-xl bg-[var(--surface-container-low)]/70 border border-[var(--outline-variant)]/25 p-3 flex flex-wrap gap-2">
                        {shareEntries.map(([uid, shareAmt]) => {
                          const m = memberById.get(uid);
                          const name =
                            uid === currentUserId
                              ? 'You'
                              : m?.profile?.full_name || 'Member';
                          return (
                            <span
                              key={uid}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 text-xs"
                            >
                              <Avatar
                                src={m?.profile?.avatar_url}
                                name={m?.profile?.full_name || 'Member'}
                                size="xs"
                                className="rounded-full"
                              />
                              <span className="font-medium text-[var(--on-surface)]">
                                {name}
                              </span>
                              <span className="font-mono font-bold text-[var(--primary)]">
                                {formatCurrency(shareAmt, expense.currency, {
                                  showDecimals: true,
                                })}
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    )}

                    {/* Receipt Photo Thumbnails */}
                    {Array.isArray(expense.receipt_urls) &&
                      expense.receipt_urls.length > 0 && (
                        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar" data-no-ptr="true">
                          {expense.receipt_urls.map((url, idx) => (
                            <button
                              key={url + idx}
                              type="button"
                              onClick={() => {
                                triggerHaptic('light');
                                setLightbox({
                                  images: expense.receipt_urls,
                                  index: idx,
                                });
                              }}
                              aria-label={`View receipt photo ${idx + 1}`}
                              className="relative w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden border border-[var(--outline-variant)]/40 hover:border-[var(--primary)] shrink-0 cursor-pointer transition-transform active:scale-95"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={url}
                                alt={`Receipt ${idx + 1}`}
                                className="w-full h-full object-cover"
                                loading="lazy"
                              />
                              <span className="absolute bottom-1 right-1 w-5 h-5 rounded-md bg-black/60 text-white flex items-center justify-center">
                                <span className="material-symbols-outlined text-[12px]">
                                  zoom_in
                                </span>
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                    {/* Consensus Progress Bar */}
                    <div className="rounded-xl bg-[var(--surface-container-low)]/60 border border-[var(--outline-variant)]/25 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--on-surface)] flex items-center gap-1.5">
                          <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                            how_to_vote
                          </span>
                          {consensus.requiredApprovals === 0 ? (
                            <span>Auto-approved (solo group)</span>
                          ) : (
                            <span>
                              <span className="font-mono font-bold">
                                {consensus.approveCount} / {consensus.requiredApprovals}
                              </span>{' '}
                              approvals needed (&gt;50%)
                            </span>
                          )}
                        </span>
                        {consensus.rejectCount > 0 && (
                          <span className="font-mono text-[11px] font-bold text-rose-700 dark:text-rose-400">
                            {consensus.rejectCount} rejected
                          </span>
                        )}
                      </div>

                      <div className="h-2 rounded-full bg-[var(--surface-container-high)] overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${
                            expense.status === 'approved'
                              ? 'bg-emerald-500'
                              : expense.status === 'rejected'
                                ? 'bg-rose-500'
                                : 'bg-amber-500'
                          }`}
                          style={{
                            width: `${
                              expense.status === 'rejected'
                                ? 100
                                : consensus.progressPct
                            }%`,
                          }}
                        />
                      </div>

                      {/* Voter Chips */}
                      {expVotes.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {expVotes.map((v) => {
                            const voterName =
                              v.voter_id === currentUserId
                                ? 'You'
                                : v.voter?.full_name || 'Member';
                            const isApprove = v.vote === 'approve';
                            return (
                              <div
                                key={v.id}
                                className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] max-w-full ${
                                  isApprove
                                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                                    : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300'
                                }`}
                                title={v.comment || undefined}
                              >
                                <Avatar
                                  src={v.voter?.avatar_url}
                                  name={v.voter?.full_name || 'Member'}
                                  size="xs"
                                  className="rounded-full"
                                />
                                <span className="material-symbols-outlined text-[13px]">
                                  {isApprove ? 'check_circle' : 'cancel'}
                                </span>
                                <span className="font-semibold truncate">
                                  {voterName}
                                </span>
                                {v.comment && (
                                  <span className="opacity-80 truncate max-w-[140px]">
                                    — &ldquo;{v.comment}&rdquo;
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Approve / Reject Controls (non-spender teammates on pending expenses) */}
                    {canVote && (
                      <div className="space-y-2.5 pt-0.5">
                        {commentOpenExpenseId === expense.id && (
                          <input
                            type="text"
                            maxLength={300}
                            value={voteComments[expense.id] || ''}
                            onChange={(e) =>
                              setVoteComments((prev) => ({
                                ...prev,
                                [expense.id]: e.target.value,
                              }))
                            }
                            placeholder="Optional note or reason for your vote..."
                            className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35"
                          />
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isVotingThis}
                            onClick={() => void handleVote(expense.id, 'approve')}
                            className={`flex-1 min-w-[120px] min-h-[44px] px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 active:scale-[0.98] native-tap ${
                              myVote?.vote === 'approve'
                                ? 'bg-emerald-600 text-white shadow-sm'
                                : 'bg-emerald-500/12 hover:bg-emerald-600 text-emerald-700 dark:text-emerald-300 hover:text-white border border-emerald-500/35'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              thumb_up
                            </span>
                            <span>
                              {myVote?.vote === 'approve' ? 'Approved' : 'Approve'}
                            </span>
                          </button>

                          <button
                            type="button"
                            disabled={isVotingThis}
                            onClick={() => void handleVote(expense.id, 'reject')}
                            className={`flex-1 min-w-[120px] min-h-[44px] px-4 py-2 rounded-xl text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-50 active:scale-[0.98] native-tap ${
                              myVote?.vote === 'reject'
                                ? 'bg-rose-600 text-white shadow-sm'
                                : 'bg-rose-500/12 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white border border-rose-500/35'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              thumb_down
                            </span>
                            <span>
                              {myVote?.vote === 'reject' ? 'Rejected' : 'Reject'}
                            </span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setCommentOpenExpenseId((prev) =>
                                prev === expense.id ? null : expense.id
                              )
                            }
                            aria-label="Add vote comment"
                            className="min-h-[44px] px-3 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] text-xs font-semibold flex items-center gap-1 cursor-pointer"
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              comment
                            </span>
                            <span className="hidden sm:inline">Note</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ──────────────────── TAB 2: SETTLE UP ──────────────────── */}
      {activeTab === 'settle' && (
        <section className="space-y-6">
          {/* Who Pays Whom Equalizer */}
          <div className="space-y-3">
            <div>
              <h2 className="font-heading text-base sm:text-lg font-bold text-[var(--on-surface)] flex items-center gap-2">
                <span className="material-symbols-outlined text-[20px] text-[var(--primary)]">
                  auto_awesome
                </span>
                <span>Who Pays Whom Equalizer</span>
              </h2>
              <p className="text-xs text-[var(--on-surface-variant)]">
                Minimum simplified transfers computed from approved expenses &amp;
                verified settlements.
              </p>
            </div>

            {simplifiedTransfers.length === 0 ? (
              <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-6 text-center space-y-2">
                <span className="material-symbols-outlined text-[32px] text-emerald-600 dark:text-emerald-400">
                  verified
                </span>
                <p className="font-heading text-base font-bold text-[var(--on-surface)]">
                  Everyone is completely settled up!
                </p>
                <p className="text-xs text-[var(--on-surface-variant)]">
                  No pending transfers needed in {group.name}.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {simplifiedTransfers.map((tr) => {
                  const fromMem = memberById.get(tr.fromUserId);
                  const toMem = memberById.get(tr.toUserId);
                  const fromName =
                    tr.fromUserId === currentUserId
                      ? 'You'
                      : fromMem?.profile?.full_name || 'Member';
                  const toName =
                    tr.toUserId === currentUserId
                      ? 'You'
                      : toMem?.profile?.full_name || 'Member';
                  const iMustPay = tr.fromUserId === currentUserId;
                  const owedToMe = tr.toUserId === currentUserId;

                  return (
                    <div
                      key={`${tr.fromUserId}-${tr.toUserId}`}
                      className={`rounded-2xl p-4 border shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                        iMustPay
                          ? 'bg-rose-500/5 border-rose-500/30'
                          : owedToMe
                            ? 'bg-emerald-500/5 border-emerald-500/30'
                            : 'bg-[var(--surface-container-lowest)] border-[var(--outline-variant)]/30'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar
                          src={fromMem?.profile?.avatar_url}
                          name={fromMem?.profile?.full_name || 'Member'}
                          size="sm"
                          className="rounded-full"
                        />
                        <div className="min-w-0 flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-[var(--on-surface)] truncate">
                            {fromName}
                          </span>
                          <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                            arrow_forward
                          </span>
                          <Avatar
                            src={toMem?.profile?.avatar_url}
                            name={toMem?.profile?.full_name || 'Member'}
                            size="sm"
                            className="rounded-full"
                          />
                          <span className="text-sm font-bold text-[var(--on-surface)] truncate">
                            {toName}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <span className="font-heading tabular-nums text-base sm:text-lg font-bold text-[var(--on-surface)]">
                          {formatCurrency(tr.amount, currencyCode, {
                            showDecimals: true,
                          })}
                        </span>

                        {iMustPay && toMem && (
                          <button
                            type="button"
                            onClick={() => {
                              triggerHaptic('light');
                              setSettlementTarget({
                                member: toMem,
                                amount: tr.amount,
                              });
                            }}
                            className="min-h-[44px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold flex items-center gap-1.5 cursor-pointer hover:opacity-90 active:scale-95 native-tap"
                          >
                            <span className="material-symbols-outlined text-[16px]">
                              payments
                            </span>
                            <span>Record Settlement</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Member Balances Grid */}
          <div className="space-y-3">
            <h3 className="font-heading text-sm sm:text-base font-bold text-[var(--on-surface)]">
              Member Balances
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {memberBalances.map((bal) => {
                const mem = memberById.get(bal.userId);
                const name =
                  bal.userId === currentUserId
                    ? `${mem?.profile?.full_name || 'You'} (You)`
                    : mem?.profile?.full_name || mem?.profile?.email || 'Member';
                const positive = bal.netBalance > 0.009;
                const negative = bal.netBalance < -0.009;
                return (
                  <div
                    key={bal.userId}
                    className="rounded-2xl p-4 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar
                          src={mem?.profile?.avatar_url}
                          name={mem?.profile?.full_name || 'Member'}
                          size="sm"
                          className="rounded-full"
                        />
                        <span className="font-heading text-sm font-bold text-[var(--on-surface)] truncate">
                          {name}
                        </span>
                      </div>
                      <span
                        className={`font-heading tabular-nums text-sm font-bold shrink-0 ${
                          positive
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : negative
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-[var(--on-surface-variant)]'
                        }`}
                      >
                        {positive ? '+' : ''}
                        {formatCurrency(bal.netBalance, currencyCode, {
                          showDecimals: true,
                        })}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px] pt-2 border-t border-[var(--outline-variant)]/20">
                      <div>
                        <span className="text-[var(--on-surface-variant)] block">
                          Paid
                        </span>
                        <span className="font-mono font-semibold text-[var(--on-surface)]">
                          {formatCurrency(bal.totalPaid, currencyCode, {
                            showDecimals: true,
                          })}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[var(--on-surface-variant)] block">
                          Fair Share
                        </span>
                        <span className="font-mono font-semibold text-[var(--on-surface)]">
                          {formatCurrency(bal.totalShare, currencyCode, {
                            showDecimals: true,
                          })}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Settlements History */}
          <div className="space-y-3">
            <h3 className="font-heading text-sm sm:text-base font-bold text-[var(--on-surface)]">
              Settlements History
            </h3>
            {settlements.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[var(--outline-variant)]/50 bg-[var(--surface-container-lowest)] p-6 text-center text-xs text-[var(--on-surface-variant)]">
                No settlements recorded yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {settlements.map((s) => {
                  const fromName =
                    s.from_user_id === currentUserId
                      ? 'You'
                      : s.from_user?.full_name || 'Member';
                  const toName =
                    s.to_user_id === currentUserId
                      ? 'You'
                      : s.to_user?.full_name || 'Member';
                  const canVerify =
                    !s.is_verified && s.to_user_id === currentUserId;

                  return (
                    <div
                      key={s.id}
                      className="rounded-2xl p-4 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                              s.is_verified
                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[18px]">
                              {s.is_verified ? 'verified' : 'schedule'}
                            </span>
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[var(--on-surface)] truncate">
                              {fromName}{' '}
                              <span className="text-[var(--on-surface-variant)] font-normal">
                                paid
                              </span>{' '}
                              {toName}
                            </p>
                            <p className="font-mono text-[11px] text-[var(--on-surface-variant)]">
                              {formatShortDate(s.created_at)}
                              {s.reference_id ? ` · UTR: ${s.reference_id}` : ''}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                          <span className="font-heading tabular-nums text-base font-bold text-[var(--on-surface)]">
                            {formatCurrency(s.amount, s.currency, {
                              showDecimals: true,
                            })}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              s.is_verified
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                                : 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'
                            }`}
                          >
                            {s.is_verified ? 'Verified' : 'Pending'}
                          </span>
                        </div>
                      </div>

                      {(s.notes || s.receipt_url || canVerify) && (
                        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--outline-variant)]/20">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {s.receipt_url && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLightbox({
                                    images: [s.receipt_url as string],
                                    index: 0,
                                  })
                                }
                                className="w-12 h-12 rounded-lg overflow-hidden border border-[var(--outline-variant)]/40 shrink-0 cursor-pointer"
                                aria-label="View settlement proof"
                              >
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={s.receipt_url}
                                  alt="Settlement proof"
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            )}
                            {s.notes && (
                              <p className="text-xs text-[var(--on-surface-variant)] line-clamp-2">
                                {s.notes}
                              </p>
                            )}
                          </div>

                          {canVerify && (
                            <button
                              type="button"
                              disabled={verifyingSettlementId === s.id}
                              onClick={() => void handleVerifySettlement(s.id)}
                              className="min-h-[44px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 active:scale-95 native-tap"
                            >
                              {verifyingSettlementId === s.id ? (
                                <>
                                  <span className="material-symbols-outlined text-[16px] animate-spin">
                                    progress_activity
                                  </span>
                                  <span>Verifying...</span>
                                </>
                              ) : (
                                <>
                                  <span className="material-symbols-outlined text-[16px]">
                                    verified
                                  </span>
                                  <span>Verify Receipt</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {/* ──────────────────── TAB 3: MEMBERS ──────────────────── */}
      {activeTab === 'members' && (
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Roster */}
          <div className="lg:col-span-2 space-y-4">
            <h2 className="font-heading text-base font-bold text-[var(--on-surface)]">
              Group Roster ({members.length})
            </h2>

            <div className="space-y-2.5">
              {members.map((m) => {
                const isSelf = m.user_id === currentUserId;
                const displayName =
                  m.profile?.full_name || m.profile?.email || 'Member';
                const canRemoveOther = isGroupAdmin && !isSelf;
                const isOnlyAdminWithOthers =
                  m.role === 'admin' && adminCount <= 1 && members.length > 1;

                return (
                  <div
                    key={m.id}
                    className="rounded-2xl p-4 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar
                        src={m.profile?.avatar_url}
                        name={displayName}
                        size="md"
                        className="rounded-xl"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-heading text-sm font-bold text-[var(--on-surface)] truncate">
                            {displayName}
                            {isSelf ? ' (You)' : ''}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full border ${
                              m.role === 'admin'
                                ? 'bg-[var(--primary)]/12 text-[var(--primary)] border-[var(--primary)]/30'
                                : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] border-transparent'
                            }`}
                          >
                            {m.role}
                          </span>
                          {m.profile?.upi_id && currencyCode === 'inr' && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                              UPI ready
                            </span>
                          )}
                        </div>
                        {m.profile?.email && (
                          <p className="text-xs text-[var(--on-surface-variant)] truncate">
                            {m.profile.email}
                          </p>
                        )}
                        <p className="font-mono text-[11px] text-[var(--outline)]">
                          Joined {formatShortDate(m.joined_at)}
                        </p>
                      </div>
                    </div>

                    {(canRemoveOther || isSelf) && (
                      <button
                        type="button"
                        disabled={
                          removingMemberId === m.user_id ||
                          (isSelf && isOnlyAdminWithOthers)
                        }
                        onClick={() => void handleRemoveOrLeave(m)}
                        title={
                          isSelf && isOnlyAdminWithOthers
                            ? 'Assign another admin or remove other members first'
                            : undefined
                        }
                        className="min-h-[44px] px-3 py-2 rounded-xl border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 text-xs font-bold shrink-0 cursor-pointer disabled:opacity-40 transition-colors"
                      >
                        {isSelf ? 'Leave' : 'Remove'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Admin-Only Contacts Search to Add Member */}
            {isGroupAdmin && (
              <div className="rounded-2xl p-4 sm:p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="font-heading text-sm font-bold text-[var(--on-surface)] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                      person_add
                    </span>
                    <span>Add Member from Contacts</span>
                  </h3>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--outline)]">
                    Contacts Only
                  </span>
                </div>

                <div className="relative">
                  <span className="material-symbols-outlined text-[18px] text-[var(--outline)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
                    search
                  </span>
                  <input
                    type="text"
                    value={contactSearch}
                    onChange={(e) => setContactSearch(e.target.value)}
                    placeholder="Search your saved contacts..."
                    className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35"
                  />
                </div>

                <div className="max-h-52 overflow-y-auto overscroll-contain rounded-xl border border-[var(--outline-variant)]/25 divide-y divide-[var(--outline-variant)]/20">
                  {filteredContacts.length === 0 ? (
                    <div className="p-4 text-center text-xs text-[var(--on-surface-variant)]">
                      No eligible contacts found. Share the invite link or QR
                      code to add anyone else!
                    </div>
                  ) : (
                    filteredContacts.map((person) => (
                      <div
                        key={person.id}
                        className="p-2.5 flex items-center justify-between gap-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Avatar
                            src={person.avatar_url}
                            name={person.full_name}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[var(--on-surface)] truncate">
                              {person.full_name || 'Contact'}
                            </p>
                            <p className="text-xs text-[var(--on-surface-variant)] truncate">
                              {person.email || person.phone || 'Saved contact'}
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={addingMemberId === person.id}
                          onClick={() => void handleAddMember(person)}
                          className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          {addingMemberId === person.id ? 'Adding...' : 'Add'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Invite QR & Share Card */}
          <div className="rounded-2xl p-5 bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/30 space-y-4 h-fit">
            <div>
              <h3 className="font-heading text-base font-bold text-[var(--on-surface)]">
                Invite Teammates
              </h3>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                Anyone signed in to DebtSync can scan or open this link to join.
              </p>
            </div>

            {inviteQrUrl && (
              <div className="flex justify-center">
                <div className="p-3 rounded-2xl bg-white border border-[var(--outline-variant)]/30 shadow-sm">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={inviteQrUrl}
                    alt={`Invite QR code for ${group.name}`}
                    className="w-44 h-44 object-contain"
                  />
                </div>
              </div>
            )}

            <div className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
                Invite Code
              </span>
              <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/35">
                <span className="font-mono text-xs font-bold text-[var(--on-surface)] flex-1 truncate">
                  {group.invite_code}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopy(group.invite_code, 'Invite code')}
                  className="px-2.5 py-1 rounded-lg bg-[var(--surface-container-high)] hover:bg-[var(--primary)]/15 text-[11px] font-bold text-[var(--primary)] cursor-pointer shrink-0"
                >
                  Copy
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleCopy(inviteUrl, 'Invite link')}
                className="min-h-[44px] px-3 py-2 rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-xs font-bold text-[var(--on-surface)] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">
                  content_copy
                </span>
                <span>Copy Link</span>
              </button>
              <button
                type="button"
                onClick={() => void handleShareInvite()}
                className="min-h-[44px] px-3 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer hover:opacity-90"
              >
                <span className="material-symbols-outlined text-[16px]">share</span>
                <span>Share</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Invite QR Modal */}
      <Modal
        isOpen={isInviteOpen}
        onClose={() => setIsInviteOpen(false)}
        title={`Invite to ${group.name}`}
        subtitle="Share this QR code or link so teammates can join instantly."
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          {inviteQrUrl && (
            <div className="flex justify-center py-2">
              <div className="p-3 rounded-2xl bg-white border border-[var(--outline-variant)]/30 shadow-sm">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={inviteQrUrl}
                  alt={`Invite QR code for ${group.name}`}
                  className="w-48 h-48 object-contain"
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
              Invite Code
            </span>
            <div className="flex items-center gap-2 p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40">
              <span className="font-mono text-sm font-bold text-[var(--on-surface)] flex-1 truncate">
                {group.invite_code}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(group.invite_code, 'Invite code')}
                className="min-h-[36px] px-3 rounded-lg bg-[var(--surface-container-high)] hover:bg-[var(--primary)]/15 text-xs font-bold text-[var(--primary)] cursor-pointer shrink-0"
              >
                Copy
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
              Invite Link
            </span>
            <div className="flex items-center gap-2 p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40">
              <span className="font-mono text-xs text-[var(--on-surface-variant)] flex-1 truncate">
                {inviteUrl}
              </span>
              <button
                type="button"
                onClick={() => void handleCopy(inviteUrl, 'Invite link')}
                className="min-h-[36px] px-3 rounded-lg bg-[var(--surface-container-high)] hover:bg-[var(--primary)]/15 text-xs font-bold text-[var(--primary)] cursor-pointer shrink-0"
              >
                Copy
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleShareInvite()}
            className="w-full min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold flex items-center justify-center gap-2 cursor-pointer hover:opacity-90"
          >
            <span className="material-symbols-outlined text-[18px]">share</span>
            <span>Share Invite Link</span>
          </button>
        </div>
      </Modal>

      {/* Add Group Expense Modal */}
      {currentUserId && (
        <AddGroupExpenseModal
          isOpen={isAddExpenseOpen}
          onClose={() => setIsAddExpenseOpen(false)}
          group={group}
          members={members}
          currentUserId={currentUserId}
          onCreated={() => void loadGroupDetail()}
        />
      )}

      {/* Record Group Settlement Modal */}
      {currentUserId && settlementTarget && (
        <RecordGroupSettlementModal
          isOpen={Boolean(settlementTarget)}
          onClose={() => setSettlementTarget(null)}
          group={group}
          fromUserId={currentUserId}
          toMember={settlementTarget.member}
          suggestedAmount={settlementTarget.amount}
          onRecorded={() => void loadGroupDetail()}
        />
      )}

      {/* Receipt Lightbox Modal */}
      {lightbox && (
        <LightboxModal
          images={lightbox.images}
          index={lightbox.index}
          onClose={() => setLightbox(null)}
          onChangeIndex={(next) =>
            setLightbox((prev) => (prev ? { ...prev, index: next } : null))
          }
        />
      )}
    </div>
  );
}

export default function GroupDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-5">
          <Skeleton className="h-44 rounded-3xl" />
          <Skeleton className="h-12 rounded-2xl" />
          <SkeletonTableRows rows={5} />
        </div>
      }
    >
      <GroupDetailContent />
    </Suspense>
  );
}
