/**
 * Auth session, profile caching, and global cache cleanup utilities.
 */

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { clearTrustScoreCache } from '@/lib/utils/trust-score';
import { clearCooldownCache } from '@/lib/utils/debt-cooldown';

const PROFILE_CACHE_KEY = 'debtsync_cached_profile';

export interface CachedProfile {
  id: string;
  full_name?: string;
  email?: string;
  avatar_url?: string | null;
  recent_custom_avatars?: string[];
  is_admin?: boolean;
}

/**
 * Resolves the authenticated user as fast as possible on page loads and reloads.
 */
export async function getCurrentUserFast(supabase: SupabaseClient): Promise<User | null> {
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.user) {
      return session.user;
    }
  } catch {}

  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    return user || null;
  } catch {
    return null;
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
  if (typeof window === 'undefined') return;

  // 1. Clear module-level in-memory caches
  try {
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
