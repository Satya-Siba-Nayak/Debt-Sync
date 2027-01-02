'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { ThemeToggle } from '../ui/ThemeToggle';
import { BrandLogo } from '../ui/BrandLogo';
import { clearAuthSessionData } from '@/lib/utils/auth-session';
import { unsubscribeFromPush } from '@/lib/utils/push-notifications';
import { useViewMode } from '@/lib/hooks/useViewMode';

interface SidebarProps {
  onNewTransaction?: () => void;
  isAdmin?: boolean;
}

interface NavItem {
  label: string;
  href: string;
  icon: string;
  badge?: string;
}

export function Sidebar({ onNewTransaction, isAdmin }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const supabase = createClient();
  const {
    isAdmin: effectiveIsAdmin,
    inAdminMode,
    toggleViewMode: handleToggleMode,
  } = useViewMode(isAdmin);

  const handleSignOut = async () => {
    await unsubscribeFromPush().catch(() => {});
    clearAuthSessionData();
    await supabase.auth.signOut();
    router.push('/login');
  };

  const adminNavItems: NavItem[] = [
    { label: 'Admin Hub', href: '/admin', icon: 'admin_panel_settings', badge: 'ROOT' },
    { label: 'Settings', href: '/settings', icon: 'settings' },
  ];

  const userNavItems: NavItem[] = [
    { label: 'Home', href: '/dash', icon: 'space_dashboard' },
    { label: 'Groups', href: '/groups', icon: 'groups' },
    { label: 'People', href: '/directory', icon: 'group' },
    { label: 'Transactions', href: '/transactions', icon: 'receipt_long' },
    { label: 'Analytics', href: '/analytics', icon: 'monitoring' },
    { label: 'Settings', href: '/settings', icon: 'settings' },
  ];

  const navItems: NavItem[] = inAdminMode ? adminNavItems : userNavItems;

  return (
    <aside className="hidden md:flex bg-[var(--surface-container)] h-[100dvh] w-60 fixed left-0 top-0 flex-col p-4 border-r border-[var(--outline-variant)]/30 z-40 transition-colors overflow-hidden">
      {/* Brand Header */}
      <div className="mb-5 w-full max-w-full overflow-hidden">
        <BrandLogo
          size="md"
          tagline={inAdminMode ? 'Admin Console' : 'Synced Ledgers'}
          href={inAdminMode ? '/admin' : '/dash'}
        />
      </div>

      {/* Primary Action CTA or Admin Console Status */}
      {inAdminMode ? (
        <div className="space-y-2 mb-5">
          <div className="p-3 rounded-2xl bg-[var(--primary)]/10 border border-[var(--primary)]/20 flex items-center justify-between shadow-2xs">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-xs font-semibold text-[var(--primary)]">Admin Active</span>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[var(--primary)] text-[var(--on-primary)]">
              SUPERUSER
            </span>
          </div>

          <button
            type="button"
            onClick={handleToggleMode}
            className="w-full py-2.5 px-3 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            title="Switch to Normal User View"
          >
            <span className="material-symbols-outlined text-[16px]">swap_horiz</span>
            <span>Switch to User View</span>
          </button>
        </div>
      ) : (
        <div className="space-y-2 mb-5">
          {onNewTransaction ? (
            <button
              type="button"
              onClick={onNewTransaction}
              className="bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold py-2 px-3.5 rounded-lg w-full flex justify-center items-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all shadow-sm cursor-pointer min-h-[36px]"
            >
              <span className="material-symbols-outlined text-[17px]">add_circle</span>
              <span>Record Debt / Loan</span>
            </button>
          ) : (
            <Link
              href="/dash?action=new"
              className="bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold py-2 px-3.5 rounded-lg w-full flex justify-center items-center gap-1.5 hover:opacity-95 active:scale-[0.98] transition-all shadow-sm text-center min-h-[36px]"
            >
              <span className="material-symbols-outlined text-[17px]">add_circle</span>
              <span>Record Debt / Loan</span>
            </Link>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_split_modal'))}
              className="py-1.5 px-2 rounded-lg border border-[var(--outline-variant)]/35 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] hover:border-[var(--primary)]/35 text-[var(--on-surface)] text-[11px] font-semibold flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer whitespace-nowrap"
              title="Split a bill among multiple people"
            >
              <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">call_split</span>
              <span>Split Bill</span>
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_add_person'))}
              className="py-1.5 px-2 rounded-lg border border-[var(--outline-variant)]/35 bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] hover:border-[var(--secondary)]/35 text-[var(--on-surface)] text-[11px] font-semibold flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer whitespace-nowrap"
              title="Add a new friend or contact to your directory"
            >
              <span className="material-symbols-outlined text-[16px] text-[var(--secondary)]">person_add</span>
              <span>Add Friend</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Nav Links */}
      <nav className="flex-1 flex flex-col gap-1" aria-label="Sidebar navigation">
        {navItems.map((item) => {
          const isActive =
            pathname === item.href ||
            (item.href !== '/admin' && item.href !== '/dash' && pathname.startsWith(item.href + '/'));

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? 'page' : undefined}
              className={`flex items-center justify-between px-3 py-2 rounded-lg text-[13px] transition-all native-tap ${
                isActive
                  ? 'bg-[var(--surface-container-high)] text-[var(--primary)] dark:text-[var(--primary-fixed-dim)] font-semibold shadow-2xs'
                  : 'text-[var(--on-surface-variant)] font-medium hover:bg-[var(--surface-container-high)]/60 hover:text-[var(--on-surface)]'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span
                  className="material-symbols-outlined text-[18px]"
                  style={isActive ? { fontVariationSettings: "'FILL' 1" } : undefined}
                >
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </div>
              {item.badge && (
                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold tracking-wide bg-[var(--primary)]/15 text-[var(--primary)]">
                  {item.badge}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Bottom Footer Area */}
      <div className="mt-auto flex flex-col gap-2 border-t border-[var(--outline-variant)]/25 pt-4">
        {effectiveIsAdmin && !inAdminMode && (
          <div className="flex items-center justify-between px-1 mb-1">
            <span className="text-xs font-medium text-[var(--on-surface-variant)]">View Mode</span>
            <button
              type="button"
              onClick={handleToggleMode}
              className="px-2.5 py-1 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-[11px] font-semibold transition-all cursor-pointer flex items-center gap-1 text-amber-700 dark:text-amber-300"
              title="Click to restore Administrator View"
            >
              <span>User Mode</span>
              <span className="material-symbols-outlined text-[13px]">swap_horiz</span>
            </button>
          </div>
        )}

        <div className="flex items-center justify-between px-1 mb-1">
          <span className="text-xs font-medium text-[var(--on-surface-variant)]">Theme</span>
          <ThemeToggle />
        </div>

        {/* Distinctly elevated About & Report utility buttons */}
        <div className="grid grid-cols-2 gap-1.5 my-1">
          <Link
            href="/?home=true"
            className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 transition-all text-center shadow-2xs"
            title="Visit public homepage & documentation"
          >
            <span className="material-symbols-outlined text-[14px]">public</span>
            <span>About</span>
          </Link>

          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('debtsync:open_bug_report'))}
            className="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] bg-[var(--surface-container-low)] hover:bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 transition-all cursor-pointer text-center shadow-2xs"
            title="Report an issue or submit feedback"
          >
            <span className="material-symbols-outlined text-[14px]">feedback</span>
            <span>Report</span>
          </button>
        </div>

        <button
          type="button"
          onClick={handleSignOut}
          className="flex items-center gap-2.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-[var(--on-surface-variant)] hover:bg-red-500/10 hover:text-[var(--error)] transition-colors text-left w-full cursor-pointer native-tap"
        >
          <span className="material-symbols-outlined text-[16px]">logout</span>
          <span>Sign Out</span>
        </button>
      </div>
    </aside>
  );
}
