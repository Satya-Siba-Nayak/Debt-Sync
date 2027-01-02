'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { BottomNav } from './BottomNav';
import { RecordDebtModal, type PersonOption } from '../debts/RecordDebtModal';
import { SplitBillModal } from '../debts/SplitBillModal';
import { AddPersonModal } from '../directory/AddPersonModal';
import { CreateGroupModal } from '../groups/CreateGroupModal';
import { BugReportModal, ReportCategory } from '../feedback/BugReportModal';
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
  const supabase = createClient();
  const router = useRouter();

  // Lightweight Native Pull-to-Refresh state (mobile)
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const ptrStartYRef = useRef<number | null>(null);
  const ptrStartXRef = useRef<number>(0);
  const ptrStateRef = useRef<'idle' | 'pending' | 'pulling' | 'ignore'>('idle');
  const ptrThresholdFiredRef = useRef<boolean>(false);
  const ptrTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [ptrDistance, setPtrDistance] = useState(0);
  const [ptrRefreshing, setPtrRefreshing] = useState(false);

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
      if (ptrDistance !== 0) setPtrDistance(0);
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
      setPtrDistance(0);
      return;
    }

    const pulled = Math.min(PTR_MAX_PULL, dy * 0.48);
    setPtrDistance(pulled);

    if (pulled >= PTR_THRESHOLD && !ptrThresholdFiredRef.current) {
      ptrThresholdFiredRef.current = true;
      triggerHaptic('light');
    } else if (pulled < PTR_THRESHOLD && ptrThresholdFiredRef.current) {
      ptrThresholdFiredRef.current = false;
    }
  };

  const handlePtrTouchEnd = () => {
    const wasPulling = ptrStateRef.current === 'pulling';
    const currentPull = ptrDistance;
    ptrStartYRef.current = null;
    ptrStateRef.current = 'idle';
    ptrThresholdFiredRef.current = false;

    if (wasPulling && currentPull >= PTR_THRESHOLD && !ptrRefreshing) {
      setPtrRefreshing(true);
      setPtrDistance(52);
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      if (ptrTimeoutRef.current) clearTimeout(ptrTimeoutRef.current);
      ptrTimeoutRef.current = setTimeout(() => {
        setPtrRefreshing(false);
        setPtrDistance(0);
        ptrTimeoutRef.current = null;
      }, 800);
    } else {
      setPtrDistance(0);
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

      // Discard stale profile cache if it belongs to another user on this device; hydrate matching cache immediately
      const cached = getCachedUserProfile();
      if (cached && cached.id !== user.id) {
        clearAuthSessionData();
        setUserProfile({ id: user.id, email: user.email, is_admin: false });
      } else if (cached && cached.id === user.id) {
        setUserProfile(cached);
      }

      let profile: {
        id?: string;
        full_name?: string | null;
        email?: string | null;
        avatar_url?: string | null;
        recent_custom_avatars?: string[] | null;
        is_admin?: boolean | null;
      } | null = null;

      const { data: p1, error: p1Err } = await supabase
        .from('profiles')
        .select('id, full_name, email, avatar_url, recent_custom_avatars, is_admin')
        .eq('id', user.id)
        .single();

      if (!p1Err && p1) {
        profile = p1;
      } else {
        const { data: p2 } = await supabase
          .from('profiles')
          .select('id, full_name, email, avatar_url')
          .eq('id', user.id)
          .single();
        profile = p2;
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

      setUserProfile(resolved);
      setCachedUserProfile(resolved);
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
        return updated;
      });
    };
    window.addEventListener('debtsync:user_updated', handleUserUpdated);
    return () => window.removeEventListener('debtsync:user_updated', handleUserUpdated);
  }, [router, supabase]);

  const ptrProgress = Math.min(1, ptrDistance / PTR_THRESHOLD);
  const showPtrIndicator = ptrDistance > 6 || ptrRefreshing;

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

        {/* Mobile Pull-to-Refresh Floating Pill */}
        {showPtrIndicator && (
          <div
            aria-live="polite"
            className="md:hidden fixed left-1/2 z-[25] pointer-events-none"
            style={{
              top: 'calc(3.75rem + env(safe-area-inset-top, 0px))',
              transform: `translate(-50%, ${Math.round(Math.min(44, ptrDistance * 0.55))}px) scale(${0.8 + ptrProgress * 0.2})`,
              opacity: Math.min(1, ptrProgress * 1.25),
              transition: ptrDistance === 0 || ptrRefreshing ? 'transform 200ms cubic-bezier(0.32, 0.72, 0, 1), opacity 180ms ease' : 'none',
            }}
          >
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--surface-container-lowest)]/95 border border-[var(--outline-variant)]/40 shadow-lg backdrop-blur-md">
              <span
                className={`material-symbols-outlined text-[18px] text-[var(--primary)] ${
                  ptrRefreshing ? 'animate-spin' : ''
                }`}
                style={
                  ptrRefreshing
                    ? undefined
                    : { transform: `rotate(${Math.round(ptrProgress * 220)}deg)` }
                }
              >
                {ptrRefreshing ? 'progress_activity' : 'refresh'}
              </span>
              <span className="text-[11px] font-bold text-[var(--on-surface)] whitespace-nowrap">
                {ptrRefreshing
                  ? 'Refreshing...'
                  : ptrProgress >= 1
                  ? 'Release to refresh'
                  : 'Pull to refresh'}
              </span>
            </div>
          </div>
        )}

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

      {/* Global Split Bill & Group Expenses Modal */}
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

      {/* Global Add Person Modal */}
      <AddPersonModal
        isOpen={isAddPersonOpen}
        onClose={() => setIsAddPersonOpen(false)}
        onPersonAdded={() => {
          window.dispatchEvent(new CustomEvent('debtsync:refresh'));
        }}
      />

      {/* Global Create Group / Project Modal */}
      <CreateGroupModal
        isOpen={isCreateGroupOpen}
        onClose={() => setIsCreateGroupOpen(false)}
        onCreated={(groupId) => {
          window.dispatchEvent(new CustomEvent('debtsync:refresh'));
          router.push(`/groups/detail?id=${encodeURIComponent(groupId)}`);
        }}
      />

      {/* Global Bug & Feedback Modal */}
      <BugReportModal
        isOpen={isBugReportOpen}
        onClose={() => {
          setIsBugReportOpen(false);
          setBugReportParams(null);
        }}
        initialError={bugReportParams?.error}
        initialCategory={bugReportParams?.category}
      />

      {/* PWA Install Prompt */}
      <PWAInstallPrompt />
    </div>
  );
}
