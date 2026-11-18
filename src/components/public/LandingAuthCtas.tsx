'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { getCachedUserProfile } from '@/lib/utils/auth-session';
import { createClient } from '@/lib/supabase/client';

interface LandingAuthCtasProps {
  variant: 'hero' | 'footer' | 'showcase';
  samplePublicShareUrl: string;
}

export function LandingAuthCtas({ variant, samplePublicShareUrl }: LandingAuthCtasProps) {
  const [isLoggedIn, setIsLoggedIn] = useState(false);

  useEffect(() => {
    let active = true;
    const cached = getCachedUserProfile();
    if (cached) {
      Promise.resolve().then(() => {
        if (active) setIsLoggedIn(true);
      });
    }
    const supabase = createClient();
    supabase.auth.getSession().then((res: { data?: { session?: { user?: unknown } | null } }) => {
      if (active && res?.data?.session?.user) {
        setIsLoggedIn(true);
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
            className="px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-xs font-bold hover:opacity-90 transition-opacity min-h-[44px] inline-flex items-center gap-1.5 shadow-xs"
          >
            <span className="material-symbols-outlined text-[15px]">dashboard</span>
            <span>Open Your Dashboard</span>
          </Link>
        ) : (
          <Link
            href="/signup"
            className="px-5 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-xs font-bold hover:opacity-90 transition-opacity min-h-[44px] inline-flex items-center gap-1.5 shadow-xs"
          >
            <span>Try DebtSync Now</span>
            <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
          </Link>
        )}
        <a
          href={samplePublicShareUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] font-mono text-xs font-semibold text-[var(--on-surface)] min-h-[44px] inline-flex items-center gap-1.5"
        >
          <span className="material-symbols-outlined text-[15px]">receipt_long</span>
          <span>Sample Public Receipt</span>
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
            className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md min-h-[48px] flex items-center justify-center gap-2"
          >
            <span className="material-symbols-outlined text-[18px]">dashboard</span>
            <span>Return to Your Dashboard</span>
          </Link>
        ) : (
          <>
            <Link
              href="/signup"
              className="w-full sm:w-auto px-8 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md min-h-[48px] flex items-center justify-center gap-2"
            >
              <span>Get Started Free</span>
              <span className="material-symbols-outlined text-[18px]">rocket_launch</span>
            </Link>
            <Link
              href="/login"
              className="w-full sm:w-auto px-6 py-3.5 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] font-mono text-sm font-semibold text-[var(--on-surface)] min-h-[48px] flex items-center justify-center"
            >
              Sign In
            </Link>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3.5">
      {isLoggedIn ? (
        <Link
          href="/dash"
          rel="nofollow"
          onClick={clearPublicSession}
          className="w-full sm:w-auto px-7 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 min-h-[48px]"
        >
          <span className="material-symbols-outlined text-[18px]">dashboard</span>
          <span>Open Your Dashboard</span>
        </Link>
      ) : (
        <>
          <Link
            href="/signup"
            className="w-full sm:w-auto px-7 py-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] font-mono text-sm font-bold hover:opacity-90 active:scale-95 transition-all shadow-md flex items-center justify-center gap-2 min-h-[48px]"
          >
            <span>Create Free Account</span>
            <span className="material-symbols-outlined text-[18px]">arrow_forward</span>
          </Link>
          <a
            href="#screenshots"
            className="w-full sm:w-auto px-6 py-3.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container)] hover:bg-[var(--surface-container-high)] text-[var(--on-surface)] font-mono text-sm font-semibold transition-colors flex items-center justify-center gap-2 min-h-[48px]"
          >
            <span className="material-symbols-outlined text-[18px]">play_circle</span>
            <span>Explore Live Preview</span>
          </a>
        </>
      )}

      <a
        href={samplePublicShareUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Open a read-only sample of a public share receipt"
        className="w-full sm:w-auto px-6 py-3.5 rounded-xl border border-[var(--primary)]/30 bg-[var(--primary)]/10 hover:bg-[var(--primary)]/15 text-[var(--primary)] font-mono text-sm font-bold transition-colors flex items-center justify-center gap-2 min-h-[48px]"
      >
        <span className="material-symbols-outlined text-[18px]">receipt_long</span>
        <span>View Sample Receipt</span>
      </a>
    </div>
  );
}
