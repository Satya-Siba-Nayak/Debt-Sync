'use client';

import { useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { Session } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { claimUserProfile } from '@/lib/utils/claim-profile';

function sanitizeRedirectDest(raw: string | null | undefined): string {
  if (!raw) return '/dash';
  let target = raw.trim().replace(/[\u0000-\u001F\u007F]/g, '');
  try {
    if (
      target.includes('%2F') ||
      target.includes('%2f') ||
      target.includes('%5C') ||
      target.includes('%5c')
    ) {
      target = decodeURIComponent(target);
    }
  } catch {}

  if (target.startsWith('http://') || target.startsWith('https://')) {
    try {
      const parsed = new URL(target);
      const rel = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      if (rel.startsWith('/') && !rel.startsWith('//') && !rel.startsWith('/\\')) {
        return rel === '/' ? '/dash' : rel;
      }
      return '/dash';
    } catch {
      return '/dash';
    }
  }

  if (target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\')) {
    return target === '/' ? '/dash' : target;
  }
  return '/dash';
}

function resolveRecoveryDest(dest: string, isRecovery: boolean): string {
  if (!isRecovery) return dest;
  return '/settings?tab=account&recovery=1';
}

function CallbackHandler() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const supabase = createClient();

  useEffect(() => {
    const rawNext = searchParams.get('next');
    const isRecoveryParam = searchParams.get('recovery') === '1';
    const baseDest = sanitizeRedirectDest(rawNext);
    let authSub: { unsubscribe: () => void } | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let navigated = false;

    const navigate = (target: string) => {
      if (navigated) return;
      navigated = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      router.replace(target);
    };

    async function processAuth() {
      const {
        data: { session },
        error,
      } = await supabase.auth.getSession();

      if (error || !session) {
        const { data: authListener } = supabase.auth.onAuthStateChange(
          async (event: string, currentSession: Session | null) => {
            if (event === 'PASSWORD_RECOVERY' && currentSession?.user) {
              await claimUserProfile(currentSession.user);
              navigate('/settings?tab=account&recovery=1');
              return;
            }
            if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && currentSession?.user) {
              await claimUserProfile(currentSession.user);
              navigate(resolveRecoveryDest(baseDest, isRecoveryParam));
            }
          }
        );
        authSub = authListener?.subscription || null;

        fallbackTimer = setTimeout(() => {
          navigate(rawNext ? `/login?next=${encodeURIComponent(rawNext)}` : '/login');
        }, 3500);
        return;
      }

      await claimUserProfile(session.user);
      navigate(resolveRecoveryDest(baseDest, isRecoveryParam));
    }

    processAuth();

    return () => {
      if (authSub) authSub.unsubscribe();
      if (fallbackTimer) clearTimeout(fallbackTimer);
    };
  }, [router, searchParams, supabase]);

  return (
    <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center p-6">
      <div className="text-center text-sm text-[var(--on-surface-variant)] flex flex-col items-center gap-3">
        <div className="w-8 h-8 rounded-full border-2 border-[var(--primary)] border-t-transparent animate-spin" />
        <span>Signing you in and syncing your ledger...</span>
      </div>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[var(--surface)]" />}>
      <CallbackHandler />
    </Suspense>
  );
}
