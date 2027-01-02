'use client';

import React, { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useRouter, usePathname } from 'next/navigation';
import { ThemeToggle } from '../ui/ThemeToggle';
import { Avatar, AVATAR_PRESETS } from '../ui/Avatar';
import { BrandLogo } from '../ui/BrandLogo';
import { NotificationCenter } from './NotificationCenter';
import { createClient } from '@/lib/supabase/client';
import { clearAuthSessionData } from '@/lib/utils/auth-session';
import { unsubscribeFromPush } from '@/lib/utils/push-notifications';
import { useViewMode } from '@/lib/hooks/useViewMode';
import { acquireScrollLock, releaseScrollLock } from '@/lib/utils/scroll-lock';
import { triggerHaptic } from '@/lib/utils/haptics';

interface TopBarProps {
  title?: string;
  userId?: string;
  userName?: string;
  userEmail?: string;
  avatarUrl?: string | null;
  recentCustomAvatars?: string[];
  isAdmin?: boolean;
  onNewTransaction?: () => void;
}

export function TopBar({
  title,
  userId,
  userName,
  userEmail,
  avatarUrl,
  recentCustomAvatars = [],
  isAdmin,
  onNewTransaction,
}: TopBarProps) {
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const {
    isAdmin: effectiveIsAdmin,
    viewMode,
    inAdminMode,
    toggleViewMode: handleToggleMode,
  } = useViewMode(isAdmin);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerMobileRef = useRef<HTMLButtonElement>(null);
  const triggerDesktopRef = useRef<HTMLButtonElement>(null);
  const supabase = createClient();
  const router = useRouter();
  const pathname = usePathname();

  const resolvedHeader = React.useMemo(() => {
    if (title) {
      return {
        heading: title,
        mobileHeading: title,
        subtitle: 'Shared loans, expenses & verified repayments',
        icon: 'space_dashboard',
      };
    }
    if (pathname?.startsWith('/admin')) {
      return {
        heading: 'Admin Observatory',
        mobileHeading: 'Admin',
        subtitle: 'Platform health, user management & live ledgers',
        icon: 'shield_person',
      };
    }
    if (pathname?.startsWith('/groups/detail')) {
      return {
        heading: 'Group Details',
        mobileHeading: 'Group Details',
        subtitle: 'Shared expenses, consensus approvals & simplified settlements',
        icon: 'groups',
      };
    }
    if (pathname?.startsWith('/groups')) {
      return {
        heading: 'Groups & Projects',
        mobileHeading: 'Groups',
        subtitle: 'Collaborative ledgers, consensus voting & settle-up equalizer',
        icon: 'groups',
      };
    }
    if (pathname?.startsWith('/directory/detail')) {
      return {
        heading: 'Friend Ledger & Settle',
        mobileHeading: 'Person Ledger',
        subtitle: 'Shared balance, loan history & 1-tap settlement',
        icon: 'menu_book',
      };
    }
    if (pathname?.startsWith('/directory')) {
      return {
        heading: 'People',
        mobileHeading: 'People',
        subtitle: 'Friends, balances & trust scores',
        icon: 'group',
      };
    }
    if (pathname?.startsWith('/transactions')) {
      return {
        heading: 'Transactions',
        mobileHeading: 'History',
        subtitle: 'History of lent, borrowed, pending & settled records',
        icon: 'receipt_long',
      };
    }
    if (pathname?.startsWith('/analytics')) {
      return {
        heading: 'Analytics',
        mobileHeading: 'Analytics',
        subtitle: 'Repayment speed, interest earned & cashflow trends',
        icon: 'monitoring',
      };
    }
    if (pathname?.startsWith('/settings')) {
      return {
        heading: 'Settings',
        mobileHeading: 'Settings',
        subtitle: 'Profile, UPI payment ID & alert preferences',
        icon: 'tune',
      };
    }
    return {
      heading: 'Home',
      mobileHeading: 'Home',
      subtitle: 'Your balances, pending approvals & activity',
      icon: 'space_dashboard',
    };
  }, [title, pathname]);

  const isDashRoute = !pathname || pathname === '/dash';
  const isPersonDetailRoute = Boolean(pathname?.startsWith('/directory/detail'));
  const isGroupDetailRoute = Boolean(pathname?.startsWith('/groups/detail'));
  const isGroupsRoute = Boolean(
    pathname === '/groups' || pathname?.startsWith('/groups/')
  );

  // Close dropdown on outside click or escape, lock scroll for mobile bottom sheet
  useEffect(() => {
    if (!isDropdownOpen) return;

    let didLock = false;
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      acquireScrollLock();
      didLock = true;
    }

    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(target) &&
        !triggerMobileRef.current?.contains(target) &&
        !triggerDesktopRef.current?.contains(target)
      ) {
        setIsDropdownOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      if (didLock) releaseScrollLock();
    };
  }, [isDropdownOpen]);

  const handleSelectAvatar = async (selectedUrl: string) => {
    if (!userId) return;
    try {
      await supabase
        .from('profiles')
        .update({ avatar_url: selectedUrl })
        .eq('id', userId);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('debtsync:user_updated', {
            detail: { avatarUrl: selectedUrl },
          })
        );
      }
    } catch (err) {
      console.error('Failed to switch avatar from dropdown:', err);
    }
  };

  const handleSignOut = async () => {
    setIsDropdownOpen(false);
    await unsubscribeFromPush().catch(() => {});
    clearAuthSessionData();
    await supabase.auth.signOut();
    router.push('/login');
  };

  return (
    <>
      {/* Mobile Header (True Edge-to-Edge with Safe Areas & Route Context) */}
      <header className="bg-[var(--surface)]/95 w-full sticky top-0 z-30 md:hidden border-b border-[var(--outline-variant)]/30 backdrop-blur-md pt-[env(safe-area-inset-top,0px)] pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.5rem,env(safe-area-inset-right,0px))] transition-colors">
        <div className="flex justify-between items-center w-full h-14 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 pr-1">
            {isDashRoute ? (
              <>
                <BrandLogo size="sm" showTagline={false} href={inAdminMode ? '/admin' : '/dash'} />
                {inAdminMode && (
                  <span className="px-1.5 py-0.5 rounded-md text-[9px] font-bold tracking-wide bg-[var(--primary)]/15 text-[var(--primary)] shrink-0">
                    ADMIN
                  </span>
                )}
              </>
            ) : isGroupDetailRoute ? (
              <div className="flex items-center gap-1 min-w-0">
                <Link
                  href="/groups"
                  aria-label="Back to Groups"
                  onClick={() => triggerHaptic('light')}
                  className="w-11 h-11 -ml-2 rounded-xl flex items-center justify-center text-[var(--on-surface)] hover:bg-[var(--surface-container-high)]/60 active:scale-95 transition-all shrink-0 native-tap"
                >
                  <span className="material-symbols-outlined text-[22px]">arrow_back</span>
                </Link>
                <span className="font-heading text-base font-bold text-[var(--on-surface)] truncate">
                  Group Details
                </span>
              </div>
            ) : isPersonDetailRoute ? (
              <div className="flex items-center gap-1 min-w-0">
                <Link
                  href="/directory"
                  aria-label="Back to People"
                  onClick={() => triggerHaptic('light')}
                  className="w-11 h-11 -ml-2 rounded-xl flex items-center justify-center text-[var(--on-surface)] hover:bg-[var(--surface-container-high)]/60 active:scale-95 transition-all shrink-0 native-tap"
                >
                  <span className="material-symbols-outlined text-[22px]">arrow_back</span>
                </Link>
                <span className="font-heading text-base font-bold text-[var(--on-surface)] truncate">
                  Person Ledger
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 min-w-0 pl-0.5">
                <span className="font-heading text-[18px] font-bold tracking-tight text-[var(--on-surface)] truncate">
                  {resolvedHeader.mobileHeading}
                </span>
                {inAdminMode && pathname?.startsWith('/admin') && (
                  <span className="px-1.5 py-0.5 rounded-md text-[9px] font-bold tracking-wide bg-[var(--primary)]/15 text-[var(--primary)] shrink-0">
                    ADMIN
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center shrink-0">
            {!inAdminMode && (
              <Link
                href="/groups"
                onClick={() => triggerHaptic('light')}
                aria-label="Groups & Projects"
                title="Groups & Projects"
                aria-current={isGroupsRoute ? 'page' : undefined}
                className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors shrink-0 active:scale-95 native-tap ${
                  isGroupsRoute
                    ? 'text-[var(--primary)] bg-[var(--primary)]/12'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container-high)]/60'
                }`}
              >
                <span
                  className="material-symbols-outlined text-[21px]"
                  style={isGroupsRoute ? { fontVariationSettings: "'FILL' 1" } : undefined}
                >
                  groups
                </span>
              </Link>
            )}
            <NotificationCenter />
            <ThemeToggle compact />
            <button
              ref={triggerMobileRef}
              type="button"
              onClick={() => {
                triggerHaptic('light');
                setIsDropdownOpen((prev) => !prev);
              }}
              className="w-11 h-11 flex items-center justify-center rounded-full cursor-pointer shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/40 active:scale-95 transition-transform native-tap"
              title="Profile menu"
              aria-label="Open profile menu"
              aria-haspopup="menu"
              aria-expanded={isDropdownOpen}
            >
              <Avatar
                src={avatarUrl}
                name={userName || userEmail}
                size="sm"
                className="rounded-full ring-2 ring-[var(--outline-variant)]/30"
              />
            </button>
          </div>
        </div>
      </header>

      {/* Desktop Header */}
      <div className="hidden md:flex justify-between items-center px-6 lg:px-8 py-3 sticky top-0 bg-[var(--surface)]/90 backdrop-blur-md z-30 border-b border-[var(--outline-variant)]/20">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[var(--surface-container-high)] text-[var(--primary)] flex items-center justify-center shrink-0 border border-[var(--outline-variant)]/20">
            <span className="material-symbols-outlined text-[17px]">
              {resolvedHeader.icon}
            </span>
          </div>
          <div className="min-w-0">
            <h1 className="font-heading text-lg font-bold text-[var(--on-surface)] truncate leading-tight">
              {resolvedHeader.heading}
            </h1>
            <p className="text-[11px] text-[var(--on-surface-variant)] truncate leading-tight">
              {resolvedHeader.subtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!inAdminMode && (
            <>
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_split_modal'))}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--outline-variant)]/35 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                title="Split a bill among multiple people"
              >
                <span className="material-symbols-outlined text-[15px] text-[var(--primary)]">call_split</span>
                <span>Split Bill</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onNewTransaction) onNewTransaction();
                  else window.dispatchEvent(new CustomEvent('debtsync:open_record_modal'));
                }}
                className="px-3 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] hover:opacity-95 text-xs font-bold flex items-center gap-1 transition-all cursor-pointer shrink-0 shadow-2xs"
                title="Record a new debt or loan"
              >
                <span className="material-symbols-outlined text-[15px]">add</span>
                <span>New Entry</span>
              </button>
            </>
          )}

          <NotificationCenter />

          <button
            ref={triggerDesktopRef}
            type="button"
            onClick={() => setIsDropdownOpen(!isDropdownOpen)}
            aria-haspopup="menu"
            aria-expanded={isDropdownOpen}
            aria-label="Open profile and settings menu"
            className="flex items-center gap-2 pl-2.5 pr-1 py-1 rounded-lg border-l border-[var(--outline-variant)]/20 group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]/40 active:scale-[0.98] transition-transform native-tap"
            title="Profile & Settings menu"
          >
            <Avatar
              src={avatarUrl}
              name={userName || userEmail}
              size="sm"
              className="rounded-full group-hover:ring-2 ring-[var(--primary)]/30 transition-all shadow-sm"
            />
            {userName && (
              <span className="text-xs font-semibold text-[var(--on-surface)] group-hover:text-[var(--primary)] transition-colors max-w-[140px] truncate">
                {userName}
              </span>
            )}
            <span className="material-symbols-outlined text-[16px] text-[var(--on-surface-variant)] transition-transform duration-150">
              {isDropdownOpen ? 'keyboard_arrow_up' : 'keyboard_arrow_down'}
            </span>
          </button>
        </div>
      </div>

      {/* Profile Sheet (Mobile Bottom Sheet) & Anchored Dropdown (Desktop) */}
      {isDropdownOpen && (
        <>
          {/* Mobile Dimmed Backdrop Scrim */}
          <div
            className="md:hidden fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] animate-in fade-in duration-150 touch-none"
            onClick={() => setIsDropdownOpen(false)}
            aria-hidden="true"
          />

          <div
            ref={dropdownRef}
            className="fixed inset-x-0 bottom-0 md:right-8 md:top-16 md:bottom-auto md:inset-x-auto md:w-[19rem] max-h-[86dvh] overflow-y-auto overscroll-contain bg-[var(--surface-container-lowest)] rounded-t-3xl md:rounded-2xl px-4 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] md:p-3.5 border-t md:border border-[var(--outline-variant)]/35 shadow-2xl z-[60] modal-animate-in md:animate-in md:fade-in md:zoom-in-95 space-y-3"
            role="menu"
          >
            {/* Mobile Grabber Handle */}
            <div className="w-12 h-1.5 rounded-full bg-[var(--outline-variant)]/50 mx-auto mb-1 md:hidden" />

            {/* User Details */}
            <div className="flex items-center gap-3 pb-2.5 border-b border-[var(--outline-variant)]/20">
              <Avatar src={avatarUrl} name={userName || userEmail} size="md" />
              <div className="min-w-0 flex-1">
                <p className="font-heading text-sm font-bold text-[var(--on-surface)] truncate">
                  {userName || 'User'}
                </p>
                <p className="text-xs text-[var(--on-surface-variant)] truncate">
                  {userEmail}
                </p>
              </div>
            </div>

            {/* Account Settings */}
            <div className="pb-2.5 border-b border-[var(--outline-variant)]/20">
              <Link
                href="/settings"
                onClick={() => setIsDropdownOpen(false)}
                className="w-full flex items-center justify-between px-3 min-h-[44px] rounded-xl bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 border border-[var(--primary)]/25 text-xs font-bold text-[var(--on-surface)] transition-colors active:scale-[0.98] native-tap"
                role="menuitem"
              >
                <span className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    manage_accounts
                  </span>
                  <span>Settings, UPI &amp; Profile</span>
                </span>
                <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                  chevron_right
                </span>
              </Link>
            </div>

            {/* Quick Avatar Switcher */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-[var(--outline)] uppercase tracking-wider font-semibold">
                  Quick Avatar
                </span>
                <Link
                  href="/settings"
                  onClick={() => setIsDropdownOpen(false)}
                  className="text-[11px] font-semibold text-[var(--primary)] hover:underline flex items-center gap-0.5"
                >
                  <span>Custom Photo</span>
                  <span className="material-symbols-outlined text-[13px]">chevron_right</span>
                </Link>
              </div>

              {recentCustomAvatars && recentCustomAvatars.length > 0 && (
                <div>
                  <span className="text-[11px] text-[var(--on-surface-variant)] block mb-1">
                    Recent photos
                  </span>
                  <div className="flex items-center gap-2">
                    {recentCustomAvatars.map((url, idx) => (
                      <button
                        key={url}
                        type="button"
                        onClick={() => handleSelectAvatar(url)}
                        aria-label={`Use custom photo ${idx + 1}`}
                        className={`relative w-9 h-9 rounded-xl overflow-hidden border-2 transition-transform hover:scale-105 shrink-0 cursor-pointer shadow-2xs ${
                          avatarUrl === url
                            ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/30 scale-105'
                            : 'border-transparent opacity-80 hover:opacity-100'
                        }`}
                        title={`Custom Photo ${idx + 1}`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={url} alt={`Custom ${idx + 1}`} className="w-full h-full object-cover pointer-events-none" />
                        {avatarUrl === url && (
                          <div className="absolute inset-0 bg-[var(--primary)]/25 flex items-center justify-center">
                            <span className="material-symbols-outlined text-[13px] text-white font-bold drop-shadow">
                              check
                            </span>
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <span className="text-[11px] text-[var(--on-surface-variant)] block mb-1">
                  Presets
                </span>
                <div className="flex items-center gap-2">
                  {AVATAR_PRESETS.slice(0, 5).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectAvatar(preset.url)}
                      aria-label={`Select ${preset.label} avatar`}
                      className={`relative w-9 h-9 rounded-xl overflow-hidden border-2 transition-transform hover:scale-105 shrink-0 cursor-pointer shadow-2xs ${
                        avatarUrl === preset.url
                          ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/30 scale-105'
                          : 'border-transparent opacity-80 hover:opacity-100'
                      }`}
                      title={preset.label}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={preset.url} alt={preset.label} width={40} height={40} loading="lazy" decoding="async" className="w-full h-full object-cover pointer-events-none" />
                      {avatarUrl === preset.url && (
                        <div className="absolute inset-0 bg-[var(--primary)]/25 flex items-center justify-center">
                          <span className="material-symbols-outlined text-[13px] text-white font-bold drop-shadow">
                            check
                          </span>
                        </div>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Menu Actions */}
            <div className="pt-2 border-t border-[var(--outline-variant)]/20 space-y-1.5">
              {effectiveIsAdmin && (
                <div className="md:hidden p-2 mb-1 rounded-xl bg-[var(--surface-container)]/60 border border-[var(--outline-variant)]/20 space-y-2">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[11px] text-[var(--outline)] uppercase tracking-wider font-semibold">
                      View Mode
                    </span>
                    <Link
                      href="/admin"
                      onClick={() => setIsDropdownOpen(false)}
                      className="text-[11px] font-bold text-[var(--primary)] hover:underline flex items-center gap-0.5"
                    >
                      <span className="material-symbols-outlined text-[14px]">shield_person</span>
                      <span>Observatory</span>
                    </Link>
                  </div>
                  <div
                    className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-[var(--surface-container-high)]/60"
                    role="radiogroup"
                    aria-label="View mode"
                  >
                    {(['user', 'admin'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={viewMode === mode}
                        onClick={() => {
                          if (viewMode !== mode) handleToggleMode();
                          setIsDropdownOpen(false);
                        }}
                        className={`min-h-[40px] rounded-md text-xs font-bold flex items-center justify-center gap-1 transition-all cursor-pointer active:scale-[0.98] native-tap ${
                          viewMode === mode
                            ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-sm'
                            : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                        }`}
                      >
                        <span className="material-symbols-outlined text-[15px]">
                          {mode === 'admin' ? 'admin_panel_settings' : 'person'}
                        </span>
                        <span>{mode === 'admin' ? 'Admin' : 'User'}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* About & Report — mobile only */}
              <div className="md:hidden grid grid-cols-2 gap-1.5 my-0.5">
                <Link
                  href="/?home=true"
                  onClick={() => setIsDropdownOpen(false)}
                  className="flex items-center justify-center gap-1.5 px-2 min-h-[44px] rounded-xl text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 transition-all text-center active:scale-[0.98] native-tap"
                  role="menuitem"
                  title="About DebtSync"
                >
                  <span className="material-symbols-outlined text-[15px]">public</span>
                  <span>About</span>
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setIsDropdownOpen(false);
                    window.dispatchEvent(new CustomEvent('debtsync:open_bug_report'));
                  }}
                  className="flex items-center justify-center gap-1.5 px-2 min-h-[44px] rounded-xl text-xs font-semibold text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 transition-all cursor-pointer text-center active:scale-[0.98] native-tap"
                  role="menuitem"
                  title="Report Issue / Feedback"
                >
                  <span className="material-symbols-outlined text-[15px]">feedback</span>
                  <span>Report</span>
                </button>
              </div>

              <button
                type="button"
                onClick={handleSignOut}
                className="w-full flex items-center gap-2.5 px-3 min-h-[44px] md:min-h-[40px] rounded-xl text-xs font-semibold text-[var(--error)] hover:bg-red-500/10 transition-colors cursor-pointer text-left active:scale-[0.98] native-tap"
                role="menuitem"
              >
                <span className="material-symbols-outlined text-[18px]">logout</span>
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
