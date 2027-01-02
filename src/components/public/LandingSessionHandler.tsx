'use client';

import React, { Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import type { CachedProfile } from '@/lib/utils/auth-session';

export interface SharedSessionUser {
  id: string;
  email?: string;
  user_metadata?: { full_name?: string };
}

function hasPotentialAuthSession(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (localStorage.getItem('debtsync_cached_profile')) return true;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sb-')) return true;
    }
  } catch {}
  try {
    if (document.cookie && /(?:^|;\s*)sb-[^=]*=/.test(document.cookie)) {
      return true;
    }
  } catch {}
  return false;
}

// Module-level deduplicated promise so LandingSessionHandler, PublicNav, and LandingAuthCtas
// share a single supabase.auth.getSession() request on landing/public page mount.
let sharedSessionPromise: Promise<SharedSessionUser | null> | null = null;

export function getSharedAuthSession(): Promise<SharedSessionUser | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  // Skip downloading @supabase/supabase-js completely when no cached profile or sb-* session exists.
  if (!hasPotentialAuthSession()) {
    return Promise.resolve(null);
  }
  if (!sharedSessionPromise) {
    const promise: Promise<SharedSessionUser | null> = import('@/lib/supabase/client')
      .then(({ createClient }) => createClient().auth.getSession())
      .then((res: { data?: { session?: { user?: SharedSessionUser | null } | null } }) => {
        const user = res?.data?.session?.user;
        if (!user) return null;
        return {
          id: user.id,
          email: user.email,
          user_metadata: user.user_metadata,
        };
      })
      .catch(() => null);

    sharedSessionPromise = promise;

    // Allow re-checking after 5 seconds if the user navigates back after signing in/out
    setTimeout(() => {
      sharedSessionPromise = null;
    }, 5000);
    return promise;
  }
  return sharedSessionPromise;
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

function getStoredPublicSiteSnapshot(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return sessionStorage.getItem('debtsync_viewing_public_site') === 'true';
  } catch {
    return false;
  }
}

function LandingSessionBannerInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const hasHomeParam =
    searchParams.get('home') === 'true' ||
    searchParams.get('stay') === 'true' ||
    searchParams.get('preview') === 'true';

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

  const storedPublicSite = useSyncExternalStore(
    emptySubscribe,
    getStoredPublicSiteSnapshot,
    () => false
  );
  const isPublicSession = hasHomeParam || storedPublicSite;

  const [sessionUser, setSessionUser] = useState<{ full_name?: string; email?: string } | null>(null);

  const isLoggedIn = isPublicSession && Boolean(sessionUser || cachedProfile);
  const userProfile = sessionUser || (cachedProfile ? { full_name: cachedProfile.full_name, email: cachedProfile.email } : null);

  useEffect(() => {
    if (hasHomeParam) {
      try {
        sessionStorage.setItem('debtsync_viewing_public_site', 'true');
      } catch {}
    }
  }, [hasHomeParam]);

  useEffect(() => {
    let active = true;

    if (cachedProfile && !isPublicSession) {
      router.replace('/dash');
      return;
    }

    getSharedAuthSession().then((user) => {
      if (active && user) {
        if (!isPublicSession) {
          router.replace('/dash');
          return;
        }
        setSessionUser({
          full_name: user.user_metadata?.full_name,
          email: user.email,
        });
      }
    });

    return () => {
      active = false;
    };
  }, [router, isPublicSession, cachedProfile]);

  if (!isLoggedIn) return null;

  const clearPublicSession = () => {
    try {
      sessionStorage.removeItem('debtsync_viewing_public_site');
    } catch {}
  };

  return (
    <div className="bg-gradient-to-r from-[var(--primary)]/15 via-teal-500/10 to-transparent border-b border-[var(--primary)]/20 px-4 py-2 text-xs flex items-center justify-between gap-3 text-[var(--on-surface)]">
      <div className="flex items-center gap-2 truncate">
        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 animate-pulse" />
        <span className="truncate">
          Signed in as{' '}
          <strong className="text-[var(--primary)]">
            {userProfile?.full_name || userProfile?.email || 'User'}
          </strong>
        </span>
      </div>
      <Link
        href="/dash"
        rel="nofollow"
        onClick={clearPublicSession}
        className="px-3.5 py-1.5 rounded-lg bg-[var(--primary)] text-[var(--on-primary)] font-bold shrink-0 hover:opacity-90 active:scale-95 transition-all flex items-center gap-1 text-xs shadow-xs cursor-pointer min-h-[36px]"
      >
        <span>Open Dashboard</span>
        <span className="material-symbols-outlined text-[15px]">arrow_forward</span>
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
