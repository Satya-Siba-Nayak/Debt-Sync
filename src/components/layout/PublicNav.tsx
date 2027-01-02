'use client';

import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { CachedProfile } from '@/lib/utils/auth-session';
import { getSharedAuthSession } from '@/components/public/LandingSessionHandler';

interface PublicNavProps {
  currentPath?: string;
}

const emptySubscribe = () => () => {};

function subscribeStorage(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('storage', callback);
  return () => window.removeEventListener('storage', callback);
}

function getCachedProfileRawSnapshot(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem('debtsync_cached_profile');
  } catch {
    return null;
  }
}

function getIsHomeActiveSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const hasHome =
    params.get('home') === 'true' ||
    params.get('stay') === 'true' ||
    params.get('preview') === 'true';
  let stored = false;
  try {
    stored = sessionStorage.getItem('debtsync_viewing_public_site') === 'true';
  } catch {}
  return hasHome || stored;
}

export function PublicNav({ currentPath }: PublicNavProps) {
  const cachedProfileRaw = useSyncExternalStore(
    subscribeStorage,
    getCachedProfileRawSnapshot,
    () => null
  );
  const cachedProfile = useMemo<CachedProfile | null>(() => {
    if (!cachedProfileRaw) return null;
    try {
      return JSON.parse(cachedProfileRaw) as CachedProfile;
    } catch {
      return null;
    }
  }, [cachedProfileRaw]);

  const isHomeActive = useSyncExternalStore(
    emptySubscribe,
    getIsHomeActiveSnapshot,
    () => false
  );
  const [sessionProfile, setSessionProfile] = useState<CachedProfile | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const profile = sessionProfile || cachedProfile;

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const hasHome =
        params.get('home') === 'true' ||
        params.get('stay') === 'true' ||
        params.get('preview') === 'true';
      let stored = false;
      try {
        stored = sessionStorage.getItem('debtsync_viewing_public_site') === 'true';
      } catch {}
      if (hasHome || stored) {
        try {
          sessionStorage.setItem('debtsync_viewing_public_site', 'true');
        } catch {}
      }
    }

    let active = true;
    getSharedAuthSession().then((user) => {
      if (active && user) {
        setSessionProfile({
          id: user.id,
          email: user.email,
          full_name: user.user_metadata?.full_name,
        });
      }
    });

    return () => {
      active = false;
    };
  }, []);

  // Close mobile drawer on Escape key
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsMobileMenuOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isMobileMenuOpen]);

  const shouldKeepHomeQuery = Boolean(profile || isHomeActive);
  const homeHref = shouldKeepHomeQuery ? '/?home=true' : '/';
  const privacyHref = shouldKeepHomeQuery ? '/privacy?home=true' : '/privacy';
  const termsHref = shouldKeepHomeQuery ? '/terms?home=true' : '/terms';
  const contactHref = shouldKeepHomeQuery ? '/contact?home=true' : '/contact';

  const clearPublicSession = () => {
    try {
      sessionStorage.removeItem('debtsync_viewing_public_site');
    } catch {}
  };

  const navLinkClass = (pathMatch?: string) => {
    const isActive = pathMatch && currentPath === pathMatch;
    return isActive
      ? 'text-[var(--primary)] font-bold transition-colors'
      : 'text-[var(--on-surface-variant)] hover:text-[var(--primary)] font-medium transition-colors';
  };

  const mobileLinkClass = (pathMatch?: string) => {
    const isActive = pathMatch && currentPath === pathMatch;
    return `min-h-[44px] px-3 rounded-xl flex items-center transition-colors ${
      isActive
        ? 'bg-[var(--primary)]/10 text-[var(--primary)] font-bold'
        : 'text-[var(--on-surface)] hover:bg-[var(--surface-container)] font-medium'
    }`;
  };

  return (
    <>
      <header className="sticky top-0 z-50 backdrop-blur-xl bg-[var(--surface)]/90 border-b border-[var(--outline-variant)]/25 transition-colors">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          {/* Brand Logo */}
          <div className="shrink-0 flex items-center">
            <BrandLogo size="sm" showTagline={false} href={homeHref} />
          </div>

          {/* Desktop Navigation Links */}
          <nav className="hidden md:flex items-center gap-6 text-sm" aria-label="Main navigation">
            <Link
              href={shouldKeepHomeQuery ? '/?home=true#whats-new' : '/#whats-new'}
              className={navLinkClass()}
            >
              What&apos;s New
            </Link>
            <Link
              href={shouldKeepHomeQuery ? '/?home=true#features' : '/#features'}
              className={navLinkClass()}
            >
              Features
            </Link>
            <Link
              href={shouldKeepHomeQuery ? '/?home=true#how-it-works' : '/#how-it-works'}
              className={navLinkClass()}
            >
              How It Works
            </Link>
            <Link
              href={shouldKeepHomeQuery ? '/?home=true#screenshots' : '/#screenshots'}
              className={navLinkClass()}
            >
              Live Demo
            </Link>
            <Link
              href={shouldKeepHomeQuery ? '/?home=true#faq' : '/#faq'}
              className={navLinkClass()}
            >
              FAQ
            </Link>
            <Link
              href={contactHref}
              aria-current={currentPath === '/contact' ? 'page' : undefined}
              className={navLinkClass('/contact')}
            >
              Contact
            </Link>
            <a
              href="https://github.com/Satya-Siba-Nayak/Debt-Sync"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--on-surface-variant)] hover:text-[var(--primary)] font-medium transition-colors flex items-center gap-1"
            >
              <span>GitHub</span>
              <span className="material-symbols-outlined text-[15px]">open_in_new</span>
            </a>
          </nav>

          {/* Right CTA Actions & Theme Toggle */}
          <div className="hidden md:flex items-center gap-2.5">
            <ThemeToggle compact />

            {profile ? (
              <Link
                href="/dash"
                rel="nofollow"
                onClick={clearPublicSession}
                className="px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 active:scale-95 transition-all shadow-sm flex items-center gap-1.5 min-h-[40px]"
              >
                <span>Dashboard</span>
                <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
              </Link>
            ) : (
              <div className="flex items-center gap-2">
                <Link
                  href="/login"
                  className="px-3.5 py-2 rounded-xl text-xs font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] transition-colors min-h-[40px] flex items-center"
                >
                  Sign In
                </Link>
                <Link
                  href="/signup"
                  className="px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 active:scale-95 transition-all shadow-sm min-h-[40px] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span>Get Started Free</span>
                  <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                </Link>
              </div>
            )}
          </div>

          {/* Mobile Hamburger Button */}
          <div className="flex items-center gap-1 md:hidden">
            <ThemeToggle compact />
            <button
              type="button"
              onClick={() => setIsMobileMenuOpen((prev) => !prev)}
              className="w-11 h-11 rounded-xl flex items-center justify-center text-[var(--on-surface)] border border-[var(--outline-variant)]/35 hover:bg-[var(--surface-container)] transition-colors cursor-pointer"
              aria-label="Toggle navigation menu"
              aria-expanded={isMobileMenuOpen}
              aria-controls="public-mobile-drawer"
            >
              <span className="material-symbols-outlined text-[22px]">
                {isMobileMenuOpen ? 'close' : 'menu'}
              </span>
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {isMobileMenuOpen && (
          <div
            id="public-mobile-drawer"
            className="md:hidden relative z-50 border-t border-[var(--outline-variant)]/20 bg-[var(--surface)] px-4 pt-3 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] space-y-3 text-sm shadow-lg max-h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain"
          >
            <div className="flex flex-col space-y-1">
              <Link
                href={shouldKeepHomeQuery ? '/?home=true#whats-new' : '/#whats-new'}
                onClick={() => setIsMobileMenuOpen(false)}
                className={mobileLinkClass()}
              >
                What&apos;s New
              </Link>
              <Link
                href={shouldKeepHomeQuery ? '/?home=true#features' : '/#features'}
                onClick={() => setIsMobileMenuOpen(false)}
                className={mobileLinkClass()}
              >
                Features
              </Link>
              <Link
                href={shouldKeepHomeQuery ? '/?home=true#how-it-works' : '/#how-it-works'}
                onClick={() => setIsMobileMenuOpen(false)}
                className={mobileLinkClass()}
              >
                How It Works
              </Link>
              <Link
                href={shouldKeepHomeQuery ? '/?home=true#screenshots' : '/#screenshots'}
                onClick={() => setIsMobileMenuOpen(false)}
                className={mobileLinkClass()}
              >
                Live Demo
              </Link>
              <Link
                href={shouldKeepHomeQuery ? '/?home=true#faq' : '/#faq'}
                onClick={() => setIsMobileMenuOpen(false)}
                className={mobileLinkClass()}
              >
                FAQ
              </Link>
              <Link
                href={privacyHref}
                onClick={() => setIsMobileMenuOpen(false)}
                aria-current={currentPath === '/privacy' ? 'page' : undefined}
                className={mobileLinkClass('/privacy')}
              >
                Privacy Policy
              </Link>
              <Link
                href={termsHref}
                onClick={() => setIsMobileMenuOpen(false)}
                aria-current={currentPath === '/terms' ? 'page' : undefined}
                className={mobileLinkClass('/terms')}
              >
                Terms of Service
              </Link>
              <Link
                href={contactHref}
                onClick={() => setIsMobileMenuOpen(false)}
                aria-current={currentPath === '/contact' ? 'page' : undefined}
                className={mobileLinkClass('/contact')}
              >
                Contact &amp; Support
              </Link>
              <a
                href="https://github.com/Satya-Siba-Nayak/Debt-Sync"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-3 rounded-xl text-[var(--primary)] font-semibold flex items-center justify-between hover:bg-[var(--surface-container)]"
              >
                <span>GitHub Repository</span>
                <span className="material-symbols-outlined text-[16px]">open_in_new</span>
              </a>
            </div>

            <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex flex-col gap-2">
              {profile ? (
                <Link
                  href="/dash"
                  rel="nofollow"
                  onClick={() => {
                    clearPublicSession();
                    setIsMobileMenuOpen(false);
                  }}
                  className="w-full py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-center flex items-center justify-center gap-1.5 min-h-[44px]"
                >
                  <span>Open Dashboard</span>
                  <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                </Link>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="w-full py-2.5 rounded-xl border border-[var(--outline-variant)]/40 font-semibold text-center text-[var(--on-surface)] min-h-[44px] flex items-center justify-center"
                  >
                    Sign In
                  </Link>
                  <Link
                    href="/signup"
                    onClick={() => setIsMobileMenuOpen(false)}
                    className="w-full py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-bold text-center min-h-[44px] flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    <span>Get Started Free</span>
                    <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      {/* Mobile Drawer Backdrop Scrim */}
      {isMobileMenuOpen && (
        <div
          className="fixed inset-0 top-16 z-40 bg-black/45 backdrop-blur-[1px] md:hidden"
          aria-hidden="true"
          onClick={() => setIsMobileMenuOpen(false)}
        />
      )}
    </>
  );
}

export function DashboardReturnLink({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href="/dash"
      rel="nofollow"
      onClick={() => {
        try {
          sessionStorage.removeItem('debtsync_viewing_public_site');
        } catch {}
      }}
      className={className}
    >
      {children}
    </Link>
  );
}
