/**
 * Auth session, profile caching, and global cache cleanup utilities.
 */

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { invalidateLedgerCache, teardownRealtimeManager } from '@/lib/stores/ledger-store';
import { clearTrustScoreCache } from '@/lib/utils/trust-score';
import { clearCooldownCache } from '@/lib/utils/debt-cooldown';

const PROFILE_CACHE_KEY = 'debtsync_cached_profile';
const USER_CACHE_TTL_MS = 15_000;

export interface CachedProfile {
  id: string;
  full_name?: string;
  email?: string;
  avatar_url?: string | null;
  recent_custom_avatars?: string[];
  is_admin?: boolean;
}

let cachedUserEntry: { user: User; timestamp: number } | null = null;
let inflightUserPromise: Promise<User | null> | null = null;
let userCacheGeneration = 0;
let clearListenerAttached = false;
let authListenerClient: SupabaseClient | null = null;
let authListenerUnsubscribe: (() => void) | null = null;

function clearCachedUserState(): void {
  userCacheGeneration++;
  cachedUserEntry = null;
  inflightUserPromise = null;
}

function ensureUserCacheListeners(supabase?: SupabaseClient): void {
  if (typeof window === 'undefined') return;

  if (!clearListenerAttached) {
    clearListenerAttached = true;
    window.addEventListener('debtsync:clear_memory_caches', () => {
      clearCachedUserState();
    });
  }

  if (
    supabase &&
    authListenerClient !== supabase &&
    typeof supabase.auth?.onAuthStateChange === 'function'
  ) {
    try {
      authListenerUnsubscribe?.();
    } catch {}
    authListenerClient = supabase;
    try {
      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'INITIAL_SESSION') return;
        if (event === 'SIGNED_OUT') {
          clearCachedUserState();
        } else if (
          event === 'SIGNED_IN' ||
          event === 'TOKEN_REFRESHED' ||
          event === 'USER_UPDATED'
        ) {
          userCacheGeneration++;
          inflightUserPromise = null;
          cachedUserEntry = session?.user
            ? { user: session.user, timestamp: Date.now() }
            : null;
        }
      });
      authListenerUnsubscribe = () => {
        try {
          data?.subscription?.unsubscribe?.();
        } catch {}
      };
    } catch {}
  }
}

/**
 * Resolves the authenticated user as fast as possible on page loads and reloads.
 * Uses a 15s in-memory TTL cache (authenticated users only) and in-flight promise deduplication.
 */
export async function getCurrentUserFast(supabase: SupabaseClient): Promise<User | null> {
  ensureUserCacheListeners(supabase);

  if (cachedUserEntry && Date.now() - cachedUserEntry.timestamp < USER_CACHE_TTL_MS) {
    return cachedUserEntry.user;
  }

  if (inflightUserPromise) {
    return inflightUserPromise;
  }

  const genAtStart = userCacheGeneration;
  const resolveUser = (async (): Promise<User | null> => {
    let resolved: User | null = null;
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.user) {
        resolved = session.user;
      }
    } catch {}

    if (!resolved) {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        resolved = user || null;
      } catch {
        resolved = null;
      }
    }

    if (userCacheGeneration === genAtStart && resolved) {
      cachedUserEntry = { user: resolved, timestamp: Date.now() };
    }
    return resolved;
  })();

  inflightUserPromise = resolveUser;
  try {
    return await resolveUser;
  } finally {
    if (inflightUserPromise === resolveUser) {
      inflightUserPromise = null;
    }
  }
}

export function getCachedUserProfile(): CachedProfile | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return null;
}

export function setCachedUserProfile(profile: CachedProfile | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (profile) {
      localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
    } else {
      localStorage.removeItem(PROFILE_CACHE_KEY);
    }
  } catch {}
}

function removeKeysByPrefix(storage: Storage, prefixes: string[]): void {
  const keysToRemove: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && prefixes.some((prefix) => k.startsWith(prefix))) {
      keysToRemove.push(k);
    }
  }
  for (const k of keysToRemove) {
    storage.removeItem(k);
  }
}

/**
 * Clears ALL auth, ledger, trust score, cooldown, draft, and Service Worker dynamic caches on sign-out.
 */
export function clearAuthSessionData(): void {
  clearCachedUserState();
  if (typeof window === 'undefined') return;

  // 1. Clear module-level in-memory caches and tear down singleton realtime channel
  try {
    teardownRealtimeManager();
    invalidateLedgerCache();
    clearTrustScoreCache();
    clearCooldownCache();
  } catch {}

  // 2. Clear explicit & prefixed localStorage/sessionStorage keys
  try {
    const exactKeys = [
      PROFILE_CACHE_KEY,
      'debtsync_view_mode',
      'debtsync_trust_cache_v1',
      'debtsync_server_trust_cache_v1',
      'debtsync_server_trust_scores_v2',
      'debtsync_ledger_cache_v2',
    ];
    for (const key of exactKeys) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }

    const prefixes = [
      'debtsync_claimed_',
      'debtsync_push_synced_',
      'debtsync_recent_avatars_',
      'debtsync_settings_draft_',
    ];
    removeKeysByPrefix(localStorage, prefixes);
    removeKeysByPrefix(sessionStorage, prefixes);
  } catch {}

  // 3. Notify modals and other components to purge module-level memory caches without circular imports
  try {
    window.dispatchEvent(new CustomEvent('debtsync:clear_memory_caches'));
  } catch {}

  // 4. Ask active Service Worker to clear authenticated/dynamic caches
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
      navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_AUTH_CACHE' });
    }
  } catch {}

  // 5. Directly clear non-static caches safely as defense-in-depth
  try {
    if ('caches' in window) {
      caches
        .keys()
        .then((names) =>
          Promise.all(
            names
              .filter((name) => !name.includes('static-assets'))
              .map((name) => caches.delete(name))
          )
        )
        .catch(() => {});
    }
  } catch {}
}
