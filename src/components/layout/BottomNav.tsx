'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { triggerHaptic } from '@/lib/utils/haptics';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';

interface BottomNavProps {
  onNewTransaction?: () => void;
  isAdmin?: boolean;
}

let latestAdminTabOverride: string | null = null;

function readAdminTabFromUrl(): string {
  if (typeof window === 'undefined') return 'overview';
  const params = new URLSearchParams(window.location.search);
  const t = params.get('tab') || 'overview';
  return t === 'live' ? 'overview' : t;
}

function subscribeAdminTab(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  const handleTabChange = (e: Event) => {
    const custom = e as CustomEvent<{ tab?: string }>;
    if (custom.detail?.tab) {
      const t = custom.detail.tab;
      latestAdminTabOverride = t === 'live' ? 'overview' : t;
    }
    callback();
  };
  const handlePopState = () => {
    latestAdminTabOverride = null;
    callback();
  };
  window.addEventListener('debtsync:admin_tab_changed', handleTabChange);
  window.addEventListener('popstate', handlePopState);
  return () => {
    window.removeEventListener('debtsync:admin_tab_changed', handleTabChange);
    window.removeEventListener('popstate', handlePopState);
  };
}

function getAdminTabSnapshot(): string {
  return latestAdminTabOverride || readAdminTabFromUrl();
}

export function BottomNav({ onNewTransaction, isAdmin }: BottomNavProps) {
  const pathname = usePathname();
  const { inAdminMode } = useViewMode(isAdmin);
  const adminTab = React.useSyncExternalStore(
    subscribeAdminTab,
    getAdminTabSnapshot,
    () => 'overview'
  );
  const [quickMenuPath, setQuickMenuPath] = React.useState<string | null>(null);
  const isQuickMenuOpen = quickMenuPath === pathname;

  const setIsQuickMenuOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    setQuickMenuPath((prevPath) => {
      const currentlyOpen = prevPath === pathname;
      const resolved = typeof next === 'function' ? next(currentlyOpen) : next;
      return resolved ? pathname : null;
    });
  };

  useEffect(() => {
    if (!isQuickMenuOpen || inAdminMode) return;
    acquireScrollLock();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickMenuPath(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      releaseScrollLock();
    };
  }, [isQuickMenuOpen, inAdminMode]);

  const checkIsActive = (href: string) => {
    if (inAdminMode) {
      if (href === '/settings') return pathname === '/settings';
      if (pathname !== '/admin') return false;
      const targetTab = href.includes('tab=')
        ? new URLSearchParams(href.split('?')[1]).get('tab')
        : 'overview';
      const effectiveTarget = targetTab === 'live' ? 'overview' : targetTab;
      return adminTab === effectiveTarget;
    }
    if (href === '/dash') return pathname === '/dash';
    return pathname === href || pathname.startsWith(href + '/');
  };

  const handleNavClick = (href: string) => {
    triggerHaptic('light');
    if (href.includes('tab=')) {
      const t = new URLSearchParams(href.split('?')[1]).get('tab');
      if (t) {
        const resolvedTab = t === 'live' ? 'overview' : t;
        window.dispatchEvent(
          new CustomEvent('debtsync:admin_tab_changed', { detail: { tab: resolvedTab } })
        );
      }
    } else if (href === '/admin') {
      window.dispatchEvent(
        new CustomEvent('debtsync:admin_tab_changed', { detail: { tab: 'overview' } })
      );
    }
  };

  const leftItems = inAdminMode
    ? [
        { label: 'Live', href: '/admin?tab=overview', icon: 'sensors' },
        { label: 'Users', href: '/admin?tab=users', icon: 'manage_accounts' },
      ]
    : [
        { label: 'Home', href: '/dash', icon: 'space_dashboard' },
        { label: 'People', href: '/directory', icon: 'group' },
      ];

  const rightItems = inAdminMode
    ? [
        { label: 'Ledgers', href: '/admin?tab=transactions', icon: 'receipt_long' },
        { label: 'Analytics', href: '/admin?tab=analytics', icon: 'monitoring' },
      ]
    : [
        { label: 'History', href: '/transactions', icon: 'receipt_long' },
        { label: 'Analytics', href: '/analytics', icon: 'monitoring' },
      ];

  const renderItem = (item: { label: string; href: string; icon: string }) => {
    const isActive = checkIsActive(item.href);
    return (
      <Link
        key={item.href}
        href={item.href}
        onClick={() => {
          setIsQuickMenuOpen(false);
          handleNavClick(item.href);
        }}
        aria-current={isActive ? 'page' : undefined}
        className={`relative flex flex-col items-center justify-center flex-1 min-w-[52px] h-14 rounded-xl transition-colors active:scale-95 native-tap ${
          isActive
            ? 'text-[var(--primary)] dark:text-[var(--primary-fixed-dim)]'
            : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
        }`}
      >
        <span
          className={`flex items-center justify-center w-12 h-7 rounded-full transition-colors ${
            isActive ? 'bg-[var(--primary)]/12 dark:bg-[var(--primary-fixed-dim)]/15' : ''
          }`}
        >
          <span
            className="material-symbols-outlined text-[22px]"
            style={isActive ? { fontVariationSettings: "'FILL' 1" } : undefined}
          >
            {item.icon}
          </span>
        </span>
        <span
          className={`font-sans text-[10px] tracking-tight mt-0.5 truncate max-w-full px-0.5 ${
            isActive ? 'font-bold' : 'font-medium'
          }`}
        >
          {item.label}
        </span>
      </Link>
    );
  };

  const fabClass =
    'hero-accent-card w-14 h-14 rounded-2xl text-white shadow-lg flex items-center justify-center ring-4 ring-[var(--surface-container-lowest)] active:scale-90 transition-all cursor-pointer native-tap';

  return (
    <>
      {/* Mobile Quick Create Full-Width Bottom Action Sheet docked above BottomNav */}
      {isQuickMenuOpen && !inAdminMode && (
        <>
          <div
            className="md:hidden fixed inset-0 z-30 bg-black/45 backdrop-blur-[2px] animate-in fade-in duration-150 touch-none"
            onClick={() => setIsQuickMenuOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-label="Quick actions"
            className="md:hidden fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-30 w-full max-h-[78dvh] overflow-y-auto overscroll-contain bg-[var(--surface-container-lowest)] border-t border-[var(--outline-variant)]/40 rounded-t-3xl px-4 pt-3 pb-9 shadow-2xl space-y-2.5 modal-animate-in"
          >
            {/* Grabber Handle */}
            <div className="w-12 h-1.5 rounded-full bg-[var(--outline-variant)]/50 mx-auto mb-1" />

            <div className="px-1 pb-1">
              <span className="text-[11px] uppercase tracking-wider font-bold text-[var(--on-surface-variant)]">
                Quick Actions
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsQuickMenuOpen(false);
                onNewTransaction?.();
              }}
              className="w-full p-3.5 rounded-2xl bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 border border-[var(--primary)]/30 flex items-center gap-3 text-left transition-colors active:scale-[0.985] cursor-pointer min-h-[58px] native-tap"
            >
              <div className="w-10 h-10 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] flex items-center justify-center shrink-0 shadow-xs">
                <span className="material-symbols-outlined text-[20px]">add_card</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Record Debt or Loan
                </div>
                <div className="text-xs text-[var(--on-surface-variant)] truncate">
                  Log money you lent or borrowed (1-on-1)
                </div>
              </div>
              <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                chevron_right
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsQuickMenuOpen(false);
                window.dispatchEvent(new CustomEvent('debtsync:open_split_modal'));
              }}
              className="w-full p-3.5 rounded-2xl bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 flex items-center gap-3 text-left transition-colors active:scale-[0.985] cursor-pointer min-h-[58px] native-tap"
            >
              <div className="w-10 h-10 rounded-xl bg-[var(--primary)]/15 text-[var(--primary)] flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[20px]">call_split</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Split a Group Bill
                </div>
                <div className="text-xs text-[var(--on-surface-variant)] truncate">
                  Divide dinner, rent, or trip expenses
                </div>
              </div>
              <span className="material-symbols-outlined text-[18px] text-[var(--on-surface-variant)]">
                chevron_right
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsQuickMenuOpen(false);
                window.dispatchEvent(new CustomEvent('debtsync:open_create_group'));
              }}
              className="w-full p-3.5 rounded-2xl bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 flex items-center gap-3 text-left transition-colors active:scale-[0.985] cursor-pointer min-h-[58px] native-tap"
            >
              <div className="w-10 h-10 rounded-xl bg-teal-500/15 text-teal-700 dark:text-teal-300 flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[20px]">groups</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Create Group / Project
                </div>
                <div className="text-xs text-[var(--on-surface-variant)] truncate">
                  Shared ledger with approval voting &amp; receipts
                </div>
              </div>
              <span className="material-symbols-outlined text-[18px] text-[var(--on-surface-variant)]">
                chevron_right
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsQuickMenuOpen(false);
                window.dispatchEvent(new CustomEvent('debtsync:open_add_person'));
              }}
              className="w-full p-3.5 rounded-2xl bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 flex items-center gap-3 text-left transition-colors active:scale-[0.985] cursor-pointer min-h-[58px] native-tap"
            >
              <div className="w-10 h-10 rounded-xl bg-[var(--secondary)]/15 text-[var(--secondary)] flex items-center justify-center shrink-0">
                <span className="material-symbols-outlined text-[20px]">person_add</span>
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-heading text-sm font-bold text-[var(--on-surface)]">
                  Add Friend
                </div>
                <div className="text-xs text-[var(--on-surface-variant)] truncate">
                  Add someone new to your People list
                </div>
              </div>
              <span className="material-symbols-outlined text-[18px] text-[var(--on-surface-variant)]">
                chevron_right
              </span>
            </button>
          </div>
        </>
      )}

      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[var(--surface-container-lowest)]/95 backdrop-blur-lg border-t border-[var(--outline-variant)]/30 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] pb-[env(safe-area-inset-bottom,0px)] pl-[max(0.25rem,env(safe-area-inset-left,0px))] pr-[max(0.25rem,env(safe-area-inset-right,0px))] native-tap"
        aria-label="Primary"
      >
        <div className="h-16 px-1 flex items-center">
          <div className="flex items-center flex-1">{leftItems.map(renderItem)}</div>

          {/* Center Floating Action Button */}
          <div className="relative -top-4 px-1.5 shrink-0 flex flex-col items-center">
            {inAdminMode ? (
              <Link
                href="/admin?tab=overview"
                onClick={() => handleNavClick('/admin?tab=overview')}
                className={fabClass}
                title="Observatory"
                aria-label="Admin Observatory"
              >
                <span className="material-symbols-outlined text-[26px]">shield_person</span>
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setIsQuickMenuOpen((prev) => !prev);
                }}
                className={fabClass}
                title="Create: Record Debt, Split Bill, or Add Friend"
                aria-label={isQuickMenuOpen ? 'Close quick create menu' : 'Open quick create menu'}
                aria-expanded={isQuickMenuOpen}
              >
                <span
                  className={`material-symbols-outlined text-[28px] transition-transform duration-200 ${
                    isQuickMenuOpen ? 'rotate-45' : ''
                  }`}
                >
                  add
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center flex-1">{rightItems.map(renderItem)}</div>
        </div>
      </nav>
    </>
  );
}
