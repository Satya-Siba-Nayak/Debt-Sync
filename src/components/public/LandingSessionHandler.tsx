'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { getCachedUserProfile } from '@/lib/utils/auth-session';
import { createClient } from '@/lib/supabase/client';

function LandingSessionBannerInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const hasHomeParam =
    searchParams.get('home') === 'true' ||
    searchParams.get('stay') === 'true' ||
    searchParams.get('preview') === 'true';

  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [userProfile, setUserProfile] = useState<{ full_name?: string; email?: string } | null>(null);

  useEffect(() => {
    if (hasHomeParam) {
      try {
        sessionStorage.setItem('debtsync_viewing_public_site', 'true');
      } catch {}
    }
  }, [hasHomeParam]);

  useEffect(() => {
    let active = true;
    const isPublicSession =
      hasHomeParam ||
      (typeof window !== 'undefined' && sessionStorage.getItem('debtsync_viewing_public_site') === 'true');

    const cached = getCachedUserProfile();
    if (cached) {
      if (!isPublicSession) {
        router.replace('/dash');
        return;
      }
      Promise.resolve().then(() => {
        if (active) {
          setIsLoggedIn(true);
          setUserProfile({ full_name: cached.full_name, email: cached.email });
        }
      });
    }

    const supabase = createClient();
    supabase.auth.getSession().then((res: {
      data?: {
        session?: {
          user?: {
            email?: string;
            user_metadata?: { full_name?: string };
          };
        } | null;
      };
    }) => {
      const session = res?.data?.session;
      if (active && session?.user) {
        if (!isPublicSession) {
          router.replace('/dash');
          return;
        }
        setIsLoggedIn(true);
        setUserProfile({
          full_name: session.user.user_metadata?.full_name,
          email: session.user.email,
        });
      }
    });

    return () => {
      active = false;
    };
  }, [router, hasHomeParam]);

  if (!isLoggedIn) return null;

  const clearPublicSession = () => {
    try {
      sessionStorage.removeItem('debtsync_viewing_public_site');
    } catch {}
  };

  return (
    <div className="bg-gradient-to-r from-[var(--primary)]/15 via-teal-500/10 to-transparent border-b border-[var(--primary)]/20 px-4 py-2 font-mono text-xs flex items-center justify-between gap-3 text-[var(--on-surface)]">
      <div className="flex items-center gap-2 truncate">
        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 animate-pulse" />
        <span className="truncate">
          Signed in as <strong className="text-[var(--primary)]">{userProfile?.full_name || userProfile?.email || 'User'}</strong>
        </span>
      </div>
      <Link
        href="/dash"
        rel="nofollow"
        onClick={clearPublicSession}
        className="px-3.5 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] font-bold shrink-0 hover:opacity-90 active:scale-95 transition-all flex items-center gap-1 text-[11px] shadow-xs cursor-pointer min-h-[32px]"
      >
        <span>Open Dashboard</span>
        <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
      </Link>
    </div>
  );
}

export function LandingSessionHandler() {
  return (
    <Suspense fallback={null}>
      <LandingSessionBannerInner />
    </Suspense>
  );
}
