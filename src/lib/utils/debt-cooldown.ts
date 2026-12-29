import { SupabaseClient } from '@supabase/supabase-js';
import { getCurrentUserFast } from '@/lib/utils/auth-session';

export interface CooldownCheckResult {
  allowed: boolean;
  declinedCount: number;
  remainingAttempts?: number;
  cooldownUntil?: Date;
  cooldownRemainingFormatted?: string;
  requiresConnection?: boolean;
  contactRequestStatus?: 'none' | 'pending' | 'accepted' | 'declined';
  contactRequestId?: string;
  reason?: string;
  code?: string;
  message?: string;
}

interface CooldownCacheEntry {
  result: CooldownCheckResult;
  timestamp: number;
}

const cooldownCache = new Map<string, CooldownCacheEntry>();
const COOLDOWN_CACHE_TTL = 30 * 1000;

export function clearCooldownCache(): void {
  cooldownCache.clear();
}

export function invalidateCooldownCache(targetUserId?: string): void {
  if (!targetUserId) {
    cooldownCache.clear();
    return;
  }
  const suffix = `:${targetUserId}`;
  for (const key of Array.from(cooldownCache.keys())) {
    if (key.endsWith(suffix) || key === targetUserId) {
      cooldownCache.delete(key);
    }
  }
}

/**
 * Sends a connection request to a target user who previously declined or who needs to connect.
 */
export async function sendConnectRequestToUser(
  supabase: SupabaseClient,
  targetUserId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await getCurrentUserFast(supabase);
    if (!user) throw new Error('You must be logged in to send a connection request');
    if (user.id === targetUserId) throw new Error('Cannot connect with yourself');

    const { error } = await supabase
      .from('contact_requests')
      .upsert(
        {
          sender_id: user.id,
          receiver_id: targetUserId,
          status: 'pending',
        },
        { onConflict: 'sender_id,receiver_id' }
      );

    if (error) throw error;
    invalidateCooldownCache(targetUserId);
    return { success: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to send connection request';
    return { success: false, error: message };
  }
}

/**
 * Checks whether the current user is permitted to send a new debt or lending request
 * to the specified counterparty. Cache is strictly scoped by `${currentUserId}:${targetUserId}`.
 */
export async function checkDebtRequestCooldown(
  supabase: SupabaseClient,
  targetUserId: string
): Promise<CooldownCheckResult> {
  if (!targetUserId) return { allowed: true, declinedCount: 0, requiresConnection: false };

  try {
    const user = await getCurrentUserFast(supabase);
    if (!user || user.id === targetUserId) {
      return { allowed: true, declinedCount: 0, requiresConnection: false };
    }

    const cacheKey = `${user.id}:${targetUserId}`;
    const cached = cooldownCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < COOLDOWN_CACHE_TTL) {
      return cached.result;
    }

    const setAndReturn = (result: CooldownCheckResult): CooldownCheckResult => {
      cooldownCache.set(cacheKey, { result, timestamp: Date.now() });
      return result;
    };

    // 1. Try secure RPC function check_can_request_debt
    try {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('check_can_request_debt', {
        p_target_id: targetUserId,
      });

      if (!rpcErr && rpcRes) {
        return setAndReturn({
          allowed: rpcRes.allowed !== false,
          requiresConnection: Boolean(rpcRes.requires_connection),
          contactRequestStatus: rpcRes.contact_request_status || 'none',
          contactRequestId: rpcRes.contact_request_id,
          declinedCount: rpcRes.declined_count || 0,
          reason: rpcRes.reason,
          code: rpcRes.code,
          message: rpcRes.message,
        });
      }
    } catch {}

    // 2. Client query fallback
    const { data: contactRow } = await supabase
      .from('contacts')
      .select('id')
      .eq('owner_id', user.id)
      .eq('contact_id', targetUserId)
      .maybeSingle();

    if (contactRow) {
      return setAndReturn({ allowed: true, declinedCount: 0, requiresConnection: false });
    }

    const { data: activeOrSettled } = await supabase
      .from('debts')
      .select('id')
      .or(
        `and(lender_id.eq.${user.id},borrower_id.eq.${targetUserId}),and(borrower_id.eq.${user.id},lender_id.eq.${targetUserId})`
      )
      .in('status', ['active', 'settled'])
      .limit(1);

    if (activeOrSettled && activeOrSettled.length > 0) {
      return setAndReturn({ allowed: true, declinedCount: 0, requiresConnection: false });
    }

    const { data: declinedDebts } = await supabase
      .from('debts')
      .select('id, created_at')
      .eq('created_by', user.id)
      .or(
        `and(lender_id.eq.${user.id},borrower_id.eq.${targetUserId}),and(borrower_id.eq.${user.id},lender_id.eq.${targetUserId})`
      )
      .eq('status', 'declined')
      .order('created_at', { ascending: false });

    if (declinedDebts && declinedDebts.length > 0) {
      // Check contact_requests bidirectionally
      const { data: reqRows } = await supabase
        .from('contact_requests')
        .select('id, sender_id, receiver_id, status')
        .or(
          `and(sender_id.eq.${user.id},receiver_id.eq.${targetUserId}),and(sender_id.eq.${targetUserId},receiver_id.eq.${user.id})`
        );

      const acceptedReq = reqRows?.find((r) => r.status === 'accepted');
      if (acceptedReq) {
        return setAndReturn({
          allowed: true,
          declinedCount: declinedDebts.length,
          requiresConnection: false,
          contactRequestStatus: 'accepted',
        });
      }

      const outgoingReq = reqRows?.find((r) => r.sender_id === user.id);
      const pendingIncoming = reqRows?.find((r) => r.sender_id === targetUserId && r.status === 'pending');

      if (pendingIncoming) {
        return setAndReturn({
          allowed: false,
          declinedCount: declinedDebts.length,
          requiresConnection: true,
          contactRequestStatus: 'pending',
          contactRequestId: pendingIncoming.id,
          reason: 'connect_pending',
          code: 'ERR_CONNECT_REQUEST_PENDING',
          message: 'This person has already sent you a connection request. Accept it in Notifications to continue.',
        });
      }

      if (outgoingReq?.status === 'pending') {
        return setAndReturn({
          allowed: false,
          declinedCount: declinedDebts.length,
          requiresConnection: true,
          contactRequestStatus: 'pending',
          contactRequestId: outgoingReq.id,
          reason: 'connect_pending',
          code: 'ERR_CONNECT_REQUEST_PENDING',
          message: 'This person declined your previous request. Your connection request is currently pending their approval in Notifications.',
        });
      }

      if (outgoingReq?.status === 'declined') {
        return setAndReturn({
          allowed: false,
          declinedCount: declinedDebts.length,
          requiresConnection: true,
          contactRequestStatus: 'declined',
          contactRequestId: outgoingReq.id,
          reason: 'connect_declined',
          code: 'ERR_CONNECT_REQUEST_DECLINED',
          message: 'This person declined your transaction and declined to connect. To protect user privacy, you cannot send requests to them.',
        });
      }

      return setAndReturn({
        allowed: false,
        declinedCount: declinedDebts.length,
        requiresConnection: true,
        contactRequestStatus: 'none',
        reason: 'must_connect',
        code: 'ERR_MUST_CONNECT_FIRST',
        message: 'This person declined your previous request. To prevent spam, you must send a connection request and be accepted as a contact before sending new transaction requests.',
      });
    }

    return setAndReturn({ allowed: true, declinedCount: 0, requiresConnection: false });
  } catch (err) {
    console.warn('Debt request permission check notice:', err);
    return { allowed: true, declinedCount: 0, requiresConnection: false };
  }
}
