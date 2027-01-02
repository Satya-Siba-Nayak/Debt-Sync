'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { BottomNav } from './BottomNav';
import type { PersonOption } from '../debts/RecordDebtModal';
import type { ReportCategory } from '../feedback/BugReportModal';
import { PWAInstallPrompt } from '../ui/PWAInstallPrompt';
import { createClient } from '@/lib/supabase/client';
import { useRouter } from 'next/navigation';
import { getLocalRecentAvatars } from '@/lib/utils/avatar-storage';
import { initErrorTracker } from '@/lib/utils/error-tracker';
import { triggerHaptic } from '@/lib/utils/haptics';
import {
  getCurrentUserFast,
  getCachedUserProfile,
  setCachedUserProfile,
  clearAuthSessionData,
  CachedProfile,
} from '@/lib/utils/auth-session';
import {
  ensureRealtimeManager,
  setCurrentUserProfileCache,
  getCurrentUserProfileCache,
} from '@/lib/stores/ledger-store';
import type { Profile } from '@/lib/types/database';

const RecordDebtModal = dynamic(
  () => import('../debts/RecordDebtModal').then((m) => m.RecordDebtModal),
  { ssr: false }
);
const SplitBillModal = dynamic(
  () => import('../debts/SplitBillModal').then((m) => m.SplitBillModal),
  { ssr: false }
);
const AddPersonModal = dynamic(
  () => import('../directory/AddPersonModal').then((m) => m.AddPersonModal),
  { ssr: false }
);
const CreateGroupModal = dynamic(
  () => import('../groups/CreateGroupModal').then((m) => m.CreateGroupModal),
  { ssr: false }
);
const BugReportModal = dynamic(
  () => import('../feedback/BugReportModal').then((m) => m.BugReportModal),
  { ssr: false }
);

interface RecordModalParams {
  contactId?: string;
  person?: PersonOption | null;
}

const PTR_THRESHOLD = 68;
const PTR_MAX_PULL = 96;

function isInsideBlockedPullTarget(target: EventTarget | null, scrollContainer: HTMLElement): boolean {
  let node = target instanceof HTMLElement ? target : null;
  while (node && node !== scrollContainer) {
    const role = node.getAttribute('role');
    if (role === 'dialog' || role === 'alertdialog' || node.dataset.noPtr === 'true') {
      return true;
    }
    const style = window.getComputedStyle(node);
    if (
      (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
      node.scrollWidth > node.clientWidth + 4
    ) {
      return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function DashboardShell({ children }: { children: React.ReactNode }) {
  const [isRecordModalOpen, setIsRecordModalOpen] = useState(false);
  const [isSplitModalOpen, setIsSplitModalOpen] = useState(false);
  const [isAddPersonOpen, setIsAddPersonOpen] = useState(false);
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);
  const [isBugReportOpen, setIsBugReportOpen] = useState(false);
  const [bugReportParams, setBugReportParams] = useState<{
    error?: string | null;
    category?: ReportCategory;
  } | null>(null);
  const [recordModalParams, setRecordModalParams] = useState<RecordModalParams | null>(null);
  // Hydrate profile after mount to avoid React #418 SSR/client hydration mismatches
  const [userProfile, setUserProfile] = useState<CachedProfile | null>(null);
  const supabase = useMemo(() => createClient(), []);
  const router = useRouter();

  // Lightweight Native Pull-to-Refresh state (mobile) — transform driven via DOM refs to avoid per-pixel re-renders
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const ptrPillRef = useRef<HTMLDivElement>(null);
  const ptrIconRef = useRef<HTMLSpanElement>(null);
  const ptrDistanceRef = useRef<number>(0);
  const ptrStartYRef = useRef<number | null>(null);
  const ptrStartXRef = useRef<number>(0);
  const ptrStateRef = useRef<'idle' | 'pending' | 'pulling' | 'ignore'>('idle');
  const ptrThresholdFiredRef = useRef<boolean>(false);
  const ptrTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ptrActive, setPtrActive] = useState(false);
  const [ptrReady, setPtrReady] = useState(false);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);

  const applyPtrVisuals = (distance: number, refreshing: boolean) => {
    const pill = ptrPillRef.current;
    const icon = ptrIconRef.current;
    const progress = Math.min(1, distance / PTR_THRESHOLD);
    const visible = distance > 6 || refreshing;

    if (pill) {
      pill.style.visibility = visible ? 'visible' : 'hidden';
      pill.style.transform = `translate(-50%, ${Math.round(Math.min(44, distance * 0.55))}px) scale(${0.8 + progress * 0.2})`;
      pill.style.opacity = visible ? String(Math.min(1, progress * 1.25)) : '0';
      pill.style.transition =
        distance === 0 || refreshing
          ? 'transform 200ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease'
          : 'none';
    }
    if (icon) {
      icon.style.transform = refreshing ? '' : `rotate(${Math.round(progress * 220)}deg)`;
    }
  };

  useEffect(() => {
    return () => {
      if (ptrTimeoutRef.current) {
        clearTimeout(ptrTimeoutRef.current);
      }
    };
  }, []);

  const handlePtrTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (ptrRefreshing) return;
    if (typeof window !== 'undefined' && window.innerWidth >= 768) return;
    if (e.touches.length !== 1) return;

    const scrollEl = scrollContainerRef.current;
    if (!scrollEl || scrollEl.scrollTop > 0) return;
    if (isInsideBlockedPullTarget(e.target, scrollEl)) return;

    ptrStartYRef.current = e.touches[0].clientY;
    ptrStartXRef.current = e.touches[0].clientX;
    ptrStateRef.current = 'pending';
    ptrThresholdFiredRef.current = false;
  };

  const handlePtrTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (ptrRefreshing || ptrStartYRef.current === null || ptrStateRef.current === 'ignore' || ptrStateRef.current === 'idle') {
      return;
    }
    if (e.touches.length !== 1) return;

    const scrollEl = scrollContainerRef.current;
    if (!scrollEl || scrollEl.scrollTop > 0) {
      ptrStateRef.current = 'ignore';
      if (ptrDistanceRef.current !== 0) {
        ptrDistanceRef.current = 0;
        applyPtrVisuals(0, false);
        setPtrActive(false);
        setPtrReady(false);
      }
      return;
    }

    const dy = e.touches[0].clientY - ptrStartYRef.current;
    const dx = e.touches[0].clientX - ptrStartXRef.current;

    if (ptrStateRef.current === 'pending') {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (Math.abs(dx) > Math.abs(dy) || dy <= 0) {
        ptrStateRef.current = 'ignore';
        return;
      }
      ptrStateRef.current = 'pulling';
    }

    if (dy <= 0) {
      if (ptrDistanceRef.current !== 0) {
        ptrDistanceRef.current = 0;
        applyPtrVisuals(0, false);
        setPtrActive(false);
        setPtrReady(false);
      }
      return;
    }

    const pulled = Math.min(PTR_MAX_PULL, dy * 0.48);
    ptrDistanceRef.current = pulled;
    applyPtrVisuals(pulled, false);

    if (pulled > 6 && !ptrActive) {
      setPtrActive(true);
    }

    if (pulled >= PTR_THRESHOLD && !ptrThresholdFiredRef.current) {
      ptrThresholdFiredRef.current = true;
      setPtrReady(true);
      triggerHaptic('light');
    } else if (pulled < PTR_THRESHOLD && ptrThresholdFiredRef.current) {
      ptrThresholdFiredRef.current = false;
      setPtrReady(false);
    }
  };

  const handlePtrTouchEnd = () => {
    const wasPulling = ptrStateRef.current === 'pulling';
    const currentPull = ptrDistanceRef.current;
    ptrStartYRef.current = null;
    ptrStateRef.current = 'idle';
    ptrThresholdFiredRef.current = false;

    if (wasPulling && currentPull >= PTR_THRESHOLD && !ptrRefreshing) {
      ptrDistanceRef.current = 52;
      setPtrRefreshing(true);
      setPtrActive(true);
      setPtrReady(true);
      applyPtrVisuals(52, true);
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      if (ptrTimeoutRef.current) clearTimeout(ptrTimeoutRef.current);
      ptrTimeoutRef.current = setTimeout(() => {
        ptrDistanceRef.current = 0;
        setPtrRefreshing(false);
        setPtrActive(false);
        setPtrReady(false);
        applyPtrVisuals(0, false);
        ptrTimeoutRef.current = null;
      }, 800);
    } else {
      ptrDistanceRef.current = 0;
      setPtrActive(false);
      setPtrReady(false);
      applyPtrVisuals(0, false);
    }
  };

  useEffect(() => {
    initErrorTracker();

    const handleOpenRecordModal = (e: Event) => {
      const custom = e as CustomEvent<RecordModalParams>;
      setRecordModalParams(custom.detail || null);
      setIsSplitModalOpen(false);
      setIsAddPersonOpen(false);
      setIsCreateGroupOpen(false);
      setIsRecordModalOpen(true);
    };

    const handleOpenSplitModal = () => {
      setIsRecordModalOpen(false);
      setIsAddPersonOpen(false);
      setIsCreateGroupOpen(false);
      setIsSplitModalOpen(true);
    };

    const handleOpenAddPerson = () => {
      setIsRecordModalOpen(false);
      setIsSplitModalOpen(false);
      setIsCreateGroupOpen(false);
      setIsAddPersonOpen(true);
    };

    const handleOpenCreateGroup = () => {
      setIsRecordModalOpen(false);
      setIsSplitModalOpen(false);
      setIsAddPersonOpen(false);
      setIsCreateGroupOpen(true);
    };

    const handleOpenBugReport = (e: Event) => {
      const custom = e as CustomEvent<{ error?: string | null; category?: ReportCategory }>;
      setBugReportParams(custom.detail || null);
      setIsBugReportOpen(true);
    };

    window.addEventListener('debtsync:open_record_modal', handleOpenRecordModal);
    window.addEventListener('debtsync:open_split_modal', handleOpenSplitModal);
    window.addEventListener('debtsync:open_add_person', handleOpenAddPerson);
    window.addEventListener('debtsync:open_create_group', handleOpenCreateGroup);
    window.addEventListener('debtsync:open_bug_report', handleOpenBugReport);

    return () => {
      window.removeEventListener('debtsync:open_record_modal', handleOpenRecordModal);
      window.removeEventListener('debtsync:open_split_modal', handleOpenSplitModal);
      window.removeEventListener('debtsync:open_add_person', handleOpenAddPerson);
      window.removeEventListener('debtsync:open_create_group', handleOpenCreateGroup);
      window.removeEventListener('debtsync:open_bug_report', handleOpenBugReport);
    };
  }, []);

  useEffect(() => {
    async function loadUser() {
      const user = await getCurrentUserFast(supabase);
      if (!user) {
        clearAuthSessionData();
        const currentPath =
          typeof window !== 'undefined'
            ? window.location.pathname + window.location.search
            : '';
        const nextQuery =
          currentPath && currentPath !== '/' && currentPath !== '/dash'
            ? `?next=${encodeURIComponent(currentPath)}`
            : '';
        router.replace(`/login${nextQuery}`);
        return;
      }

      // Start the single session-wide Realtime manager once authenticated
      ensureRealtimeManager(supabase, user.id);

      // Discard stale profile cache if it belongs to another user on this device; hydrate matching cache immediately
      const cached = getCachedUserProfile();
      if (cached && cached.id !== user.id) {
        clearAuthSessionData();
        setUserProfile({ id: user.id, email: user.email, is_admin: false });
      } else if (cached && cached.id === user.id) {
        setUserProfile(cached);
      }

      let profile: Partial<Profile> | null = null;

      const { data: p1, error: p1Err } = await supabase
        .from('profiles')
        .select(
          'id, full_name, email, phone, avatar_url, upi_id, recent_custom_avatars, is_admin, is_super_admin, is_shadow, is_verified, is_isolated, is_purged, claimed_at, secondary_emails, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name, created_at'
        )
        .eq('id', user.id)
        .single();

      if (!p1Err && p1) {
        profile = p1 as Partial<Profile>;
      } else {
        const { data: p2 } = await supabase
          .from('profiles')
          .select('id, full_name, email, avatar_url')
          .eq('id', user.id)
          .single();
        profile = p2 as Partial<Profile> | null;
      }

      const recentFromDb = Array.isArray(profile?.recent_custom_avatars)
        ? profile.recent_custom_avatars
        : getLocalRecentAvatars(user.id);

      const resolved: CachedProfile = {
        id: user.id,
        full_name: profile?.full_name || user.user_metadata?.full_name,
        email: user.email,
        avatar_url: profile?.avatar_url || null,
        recent_custom_avatars: recentFromDb,
        is_admin: Boolean(profile?.is_admin),
      };

      const fullProfileCache: Profile = {
        id: user.id,
        email: profile?.email || user.email || '',
        full_name: profile?.full_name || user.user_metadata?.full_name || user.email || '',
        phone: profile?.phone ?? null,
        avatar_url: profile?.avatar_url ?? null,
        upi_id: profile?.upi_id ?? null,
        preferred_repayment_method: profile?.preferred_repayment_method ?? null,
        bank_name: profile?.bank_name ?? null,
        bank_account_number: profile?.bank_account_number ?? null,
        bank_ifsc: profile?.bank_ifsc ?? null,
        bank_account_holder_name: profile?.bank_account_holder_name ?? null,
        is_shadow: Boolean(profile?.is_shadow),
        is_admin: Boolean(profile?.is_admin),
        is_super_admin: Boolean(profile?.is_super_admin),
        is_isolated: Boolean(profile?.is_isolated),
        is_verified: Boolean(profile?.is_verified),
        is_purged: Boolean(profile?.is_purged),
        claimed_at: profile?.claimed_at ?? null,
        secondary_emails: Array.isArray(profile?.secondary_emails) ? profile.secondary_emails : undefined,
        recent_custom_avatars: recentFromDb,
        created_at: profile?.created_at || new Date().toISOString(),
      };

      setUserProfile(resolved);
      setCachedUserProfile(resolved);
      setCurrentUserProfileCache(user.id, fullProfileCache);
    }
    loadUser();

    const handleUserUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{
        fullName?: string;
        avatarUrl?: string | null;
        recentCustomAvatars?: string[];
        isAdmin?: boolean;
      }>).detail || {};
      setUserProfile((prev) => {
        const updated: CachedProfile = {
          id: prev?.id || '',
          full_name: detail.fullName !== undefined ? detail.fullName : prev?.full_name,
          email: prev?.email,
          avatar_url: detail.avatarUrl !== undefined ? detail.avatarUrl : prev?.avatar_url,
          recent_custom_avatars:
            detail.recentCustomAvatars !== undefined
              ? detail.recentCustomAvatars
              : prev?.recent_custom_avatars,
          is_admin: detail.isAdmin !== undefined ? detail.isAdmin : prev?.is_admin,
        };
        setCachedUserProfile(updated);
        if (updated.id) {
          const existing = getCurrentUserProfileCache(updated.id)?.data;
          if (existing) {
            setCurrentUserProfileCache(updated.id, {
              ...existing,
              full_name: updated.full_name ?? existing.full_name,
              avatar_url: updated.avatar_url ?? existing.avatar_url,
              recent_custom_avatars: updated.recent_custom_avatars ?? existing.recent_custom_avatars,
              is_admin: updated.is_admin ?? existing.is_admin,
            });
          }
        }
        return updated;
      });
    };
    window.addEventListener('debtsync:user_updated', handleUserUpdated);
    return () => window.removeEventListener('debtsync:user_updated', handleUserUpdated);
  }, [router, supabase]);

  const showPtrIndicator = ptrActive || ptrRefreshing;

  return (
    <div className="flex h-[100dvh] max-h-[100dvh] w-full max-w-full overflow-hidden bg-[var(--background)] text-[var(--on-background)] font-sans">
      {/* Desktop Sidebar */}
      <Sidebar
        isAdmin={userProfile?.is_admin}
        onNewTransaction={() => {
          setRecordModalParams(null);
          setIsRecordModalOpen(true);
        }}
      />

      {/* Main Content Area */}
      <div
        ref={scrollContainerRef}
        id="dashboard-scroll-container"
        onTouchStart={handlePtrTouchStart}
        onTouchMove={handlePtrTouchMove}
        onTouchEnd={handlePtrTouchEnd}
        onTouchCancel={handlePtrTouchEnd}
        className="flex-1 flex flex-col md:ml-60 h-[100dvh] max-h-[100dvh] overflow-y-auto overflow-x-hidden overscroll-y-contain min-w-0 max-w-full relative"
      >
        <TopBar
          userId={userProfile?.id}
          userName={userProfile?.full_name}
          userEmail={userProfile?.email}
          avatarUrl={userProfile?.avatar_url}
          recentCustomAvatars={userProfile?.recent_custom_avatars}
          isAdmin={userProfile?.is_admin}
          onNewTransaction={() => {
            setRecordModalParams(null);
            setIsRecordModalOpen(true);
          }}
        />

        {/* Mobile Pull-to-Refresh Floating Pill (DOM ref-driven transform/opacity) */}
        <div
          ref={ptrPillRef}
          aria-live="polite"
          aria-hidden={!showPtrIndicator}
          className="md:hidden fixed left-1/2 z-[25] pointer-events-none"
          style={{
            top: 'calc(3.75rem + env(safe-area-inset-top, 0px))',
            visibility: showPtrIndicator ? 'visible' : 'hidden',
            opacity: showPtrIndicator ? 1 : 0,
            transform: 'translate(-50%, 0px) scale(0.8)',
          }}
        >
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--surface-container-lowest)]/95 border border-[var(--outline-variant)]/40 shadow-lg backdrop-blur-md">
            <span
              ref={ptrIconRef}
              className={`material-symbols-outlined text-[18px] text-[var(--primary)] ${
                ptrRefreshing ? 'animate-spin' : ''
              }`}
            >
              {ptrRefreshing ? 'progress_activity' : 'refresh'}
            </span>
            <span className="text-[11px] font-bold text-[var(--on-surface)] whitespace-nowrap">
              {ptrRefreshing
                ? 'Refreshing...'
                : ptrReady
                ? 'Release to refresh'
                : 'Pull to refresh'}
            </span>
          </div>
        </div>

        <main className="flex-1 p-3.5 sm:p-4 md:px-6 lg:px-8 md:py-6 pb-[calc(6.25rem+env(safe-area-inset-bottom,0px))] md:pb-10 max-w-[1360px] mx-auto w-full min-w-0">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <BottomNav
        isAdmin={userProfile?.is_admin}
        onNewTransaction={() => {
          setRecordModalParams(null);
          setIsRecordModalOpen(true);
        }}
      />

      {/* Global Record New Debt Modal */}
      {isRecordModalOpen && (
        <RecordDebtModal
          isOpen={isRecordModalOpen}
          preselectedContactId={recordModalParams?.contactId}
          preselectedPerson={recordModalParams?.person}
          onClose={() => {
            setIsRecordModalOpen(false);
            setRecordModalParams(null);
          }}
          onSwitchToSplit={() => {
            setIsRecordModalOpen(false);
            setIsSplitModalOpen(true);
          }}
          onDebtCreated={() => {
            window.dispatchEvent(new CustomEvent('debtsync:refresh'));
          }}
        />
      )}

      {/* Global Split Bill & Group Expenses Modal */}
      {isSplitModalOpen && (
        <SplitBillModal
          isOpen={isSplitModalOpen}
          onClose={() => setIsSplitModalOpen(false)}
          onSwitchToSingle={() => {
            setIsSplitModalOpen(false);
            setRecordModalParams(null);
            setIsRecordModalOpen(true);
          }}
          onSplitCreated={() => {
            window.dispatchEvent(new CustomEvent('debtsync:refresh'));
          }}
        />
      )}

      {/* Global Add Person Modal */}
      {isAddPersonOpen && (
        <AddPersonModal
          isOpen={isAddPersonOpen}
          onClose={() => setIsAddPersonOpen(false)}
          onPersonAdded={() => {
            window.dispatchEvent(new CustomEvent('debtsync:refresh'));
          }}
        />
      )}

      {/* Global Create Group / Project Modal */}
      {isCreateGroupOpen && (
        <CreateGroupModal
          isOpen={isCreateGroupOpen}
          onClose={() => setIsCreateGroupOpen(false)}
          onCreated={(groupId) => {
            window.dispatchEvent(new CustomEvent('debtsync:refresh'));
            router.push(`/groups/detail?id=${encodeURIComponent(groupId)}`);
          }}
        />
      )}

      {/* Global Bug & Feedback Modal */}
      {isBugReportOpen && (
        <BugReportModal
          isOpen={isBugReportOpen}
          onClose={() => {
            setIsBugReportOpen(false);
            setBugReportParams(null);
          }}
          initialError={bugReportParams?.error}
          initialCategory={bugReportParams?.category}
        />
      )}

      {/* PWA Install Prompt */}
      <PWAInstallPrompt />
    </div>
  );
}
