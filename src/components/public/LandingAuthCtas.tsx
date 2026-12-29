'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { getSharedAuthSession } from '@/components/public/LandingSessionHandler';

interface LandingAuthCtasProps {
  variant: 'hero' | 'footer' | 'showcase';
  samplePublicShareUrl: string;
}

function subscribeStorage(callback: () => void) {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('storage', callback);
  return () => window.removeEventListener('storage', callback);
}

function getHasCachedProfileSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean(localStorage.getItem('debtsync_cached_profile'));
  } catch {
    return false;
  }
}

export function LandingAuthCtas({ variant, samplePublicShareUrl }: LandingAuthCtasProps) {
  const hasCachedUser = useSyncExternalStore(
    subscribeStorage,
    getHasCachedProfileSnapshot,
    () => false
  );
  const [sessionLoggedIn, setSessionLoggedIn] = useState(false);
  const isLoggedIn = hasCachedUser || sessionLoggedIn;

  useEffect(() => {
    let active = true;
    getSharedAuthSession().then((user) => {
      if (active && user) {
        setSessionLoggedIn(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const clearPublicSession = () => {
    try {
      sessionStorage.removeItem('debtsync_viewing_public_site');
    } catch {}
  };

  if (variant === 'showcase') {
    return (
      <div className="flex flex-wrap items-center gap-3">
        {isLoggedIn ? (
          <Link
            href="/dash"
            rel="nofollow"
            onClick={clearPublicSession}
            className="px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity min-h-[44px] inline-flex items-center gap-1.5 shadow-xs"
          >
            <span className="material-symbols-outlined text-[16px]">dashboard</span>
            <span>Open Dashboard</span>
          </Link>
        ) : (
          <Link
            href="/signup"
            className="px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-90 transition-opacity min-h-[44px] inline-flex items-center gap-1.5 shadow-xs"
          >
            <span>Try DebtSync Free</span>
            <span className="material-symbols-outlined text-[16px]">arrow_forward</span>
          </Link>
        )}
        <a
          href={samplePublicShareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] text-xs font-semibold text-[var(--on-surface)] min-h-[44px] inline-flex items-center gap-1.5"
        >
          <span className="material-symbols-outlined text-[16px]">receipt_long</span>
          <span>Sample Receipt</span>
        </a>
      </div>
    );
  }

  if (variant === 'footer') {
    return (
      <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
        {isLoggedIn ? (
          <Link
            href="/dash"
            rel="nofollow"
            onClick={clearPublicSession}
            className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md min-h-[48px] flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-[18px]">dashboard</span>
            <span>Return to Dashboard</span>
          </Link>
        ) : (
          <>
            <Link
              href="/signup"
              className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md min-h-[48px] flex items-center justify-center gap-2"
            >
              <span>Get Started Free</span>
              <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
            </Link>
            <Link
              href="/login"
              className="w-full sm:w-auto px-6 py-3.5 rounded-xl border border-[var(--outline-variant)]/45 hover:bg-[var(--surface-container)] text-sm font-semibold text-[var(--on-surface)] min-h-[48px] flex items-center justify-center"
            >
              Sign In
            </Link>
          </>
        )}
      </div>
    );
  }

  // Streamlined Hero: 1 primary CTA ("Get Started Free") + 1 secondary ("Try Live Demo")
  return (
    <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3.5">
      {isLoggedIn ? (
        <Link
          href="/dash"
          rel="nofollow"
          onClick={clearPublicSession}
          className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 min-h-[48px]"
        >
          <span className="material-symbols-outlined text-[18px]">dashboard</span>
          <span>Open Dashboard</span>
        </Link>
      ) : (
        <Link
          href="/signup"
          className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 min-h-[48px]"
        >
          <span>Get Started Free</span>
          <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
        </Link>
      )}
      <a
        href="#screenshots"
        className="w-full sm:w-auto px-7 py-3.5 rounded-xl border border-[var(--outline-variant)]/45 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container)] text-[var(--on-surface)] text-sm font-semibold transition-colors flex items-center justify-center gap-2 min-h-[48px] shadow-2xs"
      >
        <span className="material-symbols-outlined text-[19px] text-[var(--primary)]">
          play_circle
        </span>
        <span>Try Live Demo</span>
      </a>
    </div>
  );
}
