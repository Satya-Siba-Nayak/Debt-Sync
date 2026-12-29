import { createClient } from '@/lib/supabase/client';
import { ERROR_CODES, formatErrorWithCode } from '@/lib/constants/error-codes';

export type RateLimitAction = 'signup' | 'magic_link' | 'password_reset';

export interface RateLimitResult {
  allowed: boolean;
  message?: string;
  code?: string;
  reason?: string;
}

export interface AccountStatusResult {
  status: 'primary' | 'secondary' | 'shadow' | 'not_found' | 'invalid';
  primary_email?: string;
  message?: string;
  code?: string;
}

export function getClientSessionId(): string {
  if (typeof window === 'undefined') return 'server_session';
  try {
    let id = localStorage.getItem('debtsync_client_session_id');
    if (!id || id.length < 8) {
      id = crypto.randomUUID();
      localStorage.setItem('debtsync_client_session_id', id);
    }
    return id;
  } catch {
    return 'fallback_session';
  }
}

function checkClientTimestamps(action: RateLimitAction): { allowed: boolean; message?: string; code?: string } {
  if (typeof window === 'undefined') return { allowed: true };

  try {
    const now = Date.now();
    const storageKey =
      action === 'signup' ? 'debtsync_local_signups' : 'debtsync_local_emails';

    const raw = localStorage.getItem(storageKey);
    const timestamps: number[] = raw ? JSON.parse(raw) : [];

    if (action === 'signup') {
      const valid = timestamps.filter((t) => now - t < 24 * 60 * 60 * 1000);
      const last1h = valid.filter((t) => now - t < 60 * 60 * 1000);

      if (last1h.length >= 3) {
        const code = ERROR_CODES.AUTH_RATE_LIMIT_SESSION_1H;
        return {
          allowed: false,
          code,
          message: formatErrorWithCode(
            'Too many accounts created from this browser session. Maximum 3 accounts per hour allowed. Please try again later.',
            code
          ),
        };
      }
      if (valid.length >= 5) {
        const code = ERROR_CODES.AUTH_RATE_LIMIT_SESSION_24H;
        return {
          allowed: false,
          code,
          message: formatErrorWithCode(
            'Daily account creation limit reached for this browser session (max 5/day). Please try again tomorrow.',
            code
          ),
        };
      }
    } else {
      const valid = timestamps.filter((t) => now - t < 6 * 60 * 60 * 1000);
      if (valid.length >= 5) {
        const code = ERROR_CODES.AUTH_RATE_LIMIT_EMAIL_6H;
        return {
          allowed: false,
          code,
          message: formatErrorWithCode(
            'Rate limit reached: Maximum 5 security emails allowed every 6 hours. Please check your inbox or try again later.',
            code
          ),
        };
      }
    }

    return { allowed: true };
  } catch {
    return { allowed: true };
  }
}

function recordClientTimestamp(action: RateLimitAction) {
  if (typeof window === 'undefined') return;
  try {
    const now = Date.now();
    const storageKey =
      action === 'signup' ? 'debtsync_local_signups' : 'debtsync_local_emails';

    const raw = localStorage.getItem(storageKey);
    const timestamps: number[] = raw ? JSON.parse(raw) : [];
    timestamps.push(now);

    const maxAge = action === 'signup' ? 24 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
    const filtered = timestamps.filter((t) => now - t < maxAge);
    localStorage.setItem(storageKey, JSON.stringify(filtered));
  } catch {}
}

/**
 * Checks client session cache first, then validates directly against Supabase RPC.
 * Sends empty string for `p_ip_address` (never a shared literal like `'client-direct'`).
 */
export async function checkAuthRateLimit(
  action: RateLimitAction,
  identifier?: string
): Promise<RateLimitResult> {
  const localCheck = checkClientTimestamps(action);
  if (!localCheck.allowed) {
    return {
      allowed: false,
      message: localCheck.message,
      code: localCheck.code,
    };
  }

  try {
    const clientSessionId = getClientSessionId();
    const supabase = createClient();

    const { data, error } = await supabase.rpc('check_and_record_rate_limit', {
      p_action: action,
      p_identifier: identifier ? identifier.trim().toLowerCase() : null,
      p_ip_address: '',
      p_session_id: clientSessionId,
    });

    if (error) {
      recordClientTimestamp(action);
      return { allowed: true };
    }

    if (data && data.allowed === false) {
      const reason = String(data.reason || 'rate_limit');
      const code =
        reason === 'session_hourly_limit'
          ? ERROR_CODES.AUTH_RATE_LIMIT_SESSION_1H
          : reason === 'session_daily_limit'
          ? ERROR_CODES.AUTH_RATE_LIMIT_SESSION_24H
          : reason === 'email_target_limit' || reason === 'session_email_limit'
          ? ERROR_CODES.AUTH_RATE_LIMIT_EMAIL_6H
          : reason === 'ip_daily_limit' || reason === 'ip_email_limit'
          ? ERROR_CODES.AUTH_RATE_LIMIT_IP_24H
          : ERROR_CODES.AUTH_RATE_LIMIT_GENERIC;

      return {
        allowed: false,
        code,
        message: formatErrorWithCode(
          data.message || 'Rate limit reached. Please wait a while before trying again.',
          code
        ),
        reason,
      };
    }

    recordClientTimestamp(action);
    return { allowed: true };
  } catch (err) {
    console.warn('Rate limit direct check notice (failing open):', err);
    recordClientTimestamp(action);
    return { allowed: true };
  }
}

/**
 * Verify account status strictly via `check_account_status_for_login` RPC.
 * Never performs a direct client-side table scan of `profiles`.
 */
export async function checkAccountStatusForLogin(
  identifier: string
): Promise<AccountStatusResult> {
  const clean = identifier.trim().toLowerCase();
  if (!clean || !clean.includes('@')) {
    return { status: 'invalid', message: 'Please enter a valid email address.' };
  }

  const supabase = createClient();

  try {
    const { data, error } = await supabase.rpc('check_account_status_for_login', {
      p_identifier: clean,
    });

    if (!error && data && data.status) {
      const resData = data as AccountStatusResult;
      if (resData.status === 'not_found') {
        resData.code = ERROR_CODES.AUTH_ACCOUNT_NOT_FOUND;
        resData.message = formatErrorWithCode(
          resData.message || 'No account found with this email address.',
          resData.code
        );
      } else if (resData.status === 'secondary') {
        resData.code = ERROR_CODES.AUTH_MAGIC_LINK_USE_PRIMARY;
        resData.message = formatErrorWithCode(
          resData.message || 'Please use your primary email address for magic links.',
          resData.code
        );
      } else if (resData.status === 'shadow') {
        resData.code = ERROR_CODES.AUTH_SHADOW_SETUP_PENDING;
        resData.message = formatErrorWithCode(
          resData.message || 'If you have not created an account yet, please sign up using this email.',
          resData.code
        );
      }
      return resData;
    }
  } catch (err) {
    console.warn('Account status check notice:', err);
  }

  // Fail open without probing the profiles table directly
  return { status: 'primary' };
}
