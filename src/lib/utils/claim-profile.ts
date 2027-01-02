import { createClient } from '../supabase/client';

export interface ClaimProfileOptions {
  ghostIdToMerge?: string;
  resolutionMode?: 'update' | 'secondary_keep' | 'primary_keep';
  ghostEmail?: string;
}

const inflightClaims = new Map<string, Promise<void>>();
let claimListenerAttached = false;

function ensureClaimClearListener(): void {
  if (typeof window === 'undefined' || claimListenerAttached) return;
  claimListenerAttached = true;
  window.addEventListener('debtsync:clear_memory_caches', () => {
    inflightClaims.clear();
  });
}

/**
 * Claims any shadow profiles belonging to the authenticated user strictly through
 * hardened server-side RPCs. Never scans `profiles` on the client and always keeps
 * `profiles.email` synchronized to `auth.users.email`.
 */
export async function claimUserProfile(user: {
  id?: string;
  email?: string | null;
  phone?: string | null;
  user_metadata?: Record<string, unknown>;
} | null | undefined, options?: ClaimProfileOptions) {
  if (!user?.id) return;
  ensureClaimClearListener();

  const userId = user.id;
  const isDefaultMountClaim = !options && !user.user_metadata?.resolve_ghost_id;

  const sessionKey = `debtsync_claimed_${userId}`;
  if (typeof window !== 'undefined' && isDefaultMountClaim) {
    try {
      if (sessionStorage.getItem(sessionKey) === '1') {
        return;
      }
    } catch {}

    const existing = inflightClaims.get(userId);
    if (existing) {
      return existing;
    }
  }

  const runClaim = async () => {
    const supabase = createClient();
    const userPhone =
      (typeof user.user_metadata?.phone === 'string' ? user.user_metadata.phone : null) ||
      user.phone ||
      null;

    try {
      // 1. Claim verified email shadows via Migration 032 RPC
      try {
        await supabase.rpc('claim_verified_email_shadows');
      } catch {}

      // 2. Claim confirmed phone shadows via hardened server RPC (no-op unless phone is confirmed)
      if (userPhone && user.email) {
        try {
          await supabase.rpc('resolve_ghost_profile_by_phone', {
            p_phone: userPhone,
            p_user_id: userId,
            p_user_email: user.email,
            p_keep_ghost_email_as_secondary: options?.resolutionMode !== 'update',
          });
        } catch {}
      }

      // 3. Ensure own profile row exists and `profiles.email` stays strictly synced with `auth.users.email`
      const { data: profile } = await supabase
        .from('profiles')
        .select('id, email, phone')
        .eq('id', userId)
        .maybeSingle();

      const authEmail = user.email?.trim().toLowerCase() || '';

      if (!profile && authEmail) {
        const displayName =
          (typeof user.user_metadata?.full_name === 'string' && user.user_metadata.full_name.trim()) ||
          authEmail.split('@')[0] ||
          'User';

        const newProfilePayload: Record<string, unknown> = {
          id: userId,
          email: authEmail,
          full_name: displayName,
          phone: userPhone,
          is_shadow: false,
          claimed_at: new Date().toISOString(),
        };
        if (user.user_metadata?.notify_email !== undefined) {
          newProfilePayload.notify_email = Boolean(user.user_metadata.notify_email);
        }

        await supabase.from('profiles').upsert(newProfilePayload, { onConflict: 'id' });
        await supabase.from('user_settings').upsert({ user_id: userId }, { onConflict: 'user_id' });
      } else if (profile) {
        const updates: Record<string, unknown> = {};
        if (!profile.phone && userPhone) {
          updates.phone = userPhone;
        }
        // Keep profiles.email synchronized to auth.users.email (fixes primary_keep desync)
        if (authEmail && (!profile.email || profile.email.trim().toLowerCase() !== authEmail)) {
          updates.email = authEmail;
        }
        if (Object.keys(updates).length > 0) {
          await supabase.from('profiles').update(updates).eq('id', userId);
        }
      }

      if (typeof window !== 'undefined') {
        try {
          sessionStorage.setItem(sessionKey, '1');
        } catch {}
      }
    } catch (err) {
      console.error('Error claiming user profile:', err);
    }
  };

  if (!isDefaultMountClaim) {
    return runClaim();
  }

  const claimPromise = runClaim();
  inflightClaims.set(userId, claimPromise);
  try {
    await claimPromise;
  } finally {
    if (inflightClaims.get(userId) === claimPromise) {
      inflightClaims.delete(userId);
    }
  }
}
