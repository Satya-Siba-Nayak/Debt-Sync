import { isInternalApiAuthorized } from '../../_shared/internal-api-auth';

interface Env {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  DEBTSYNC_INTERNAL_API_SECRET?: string;
  CRON_SECRET?: string;
}

export const onRequestPost = async (context: { request: Request; env: Env }) => {
  const { request, env } = context;

  if (!isInternalApiAuthorized(request, env as Record<string, string | undefined>)) {
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Unauthorized. Use a scheduled job with DEBTSYNC_INTERNAL_API_SECRET.',
      }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    );
  }

  const supabaseUrl = (env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL || '').trim().replace(/\/$/, '');
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl || !serviceRoleKey) {
    return new Response(
      JSON.stringify({
        success: false,
        error:
          'Due-date reminder job is not configured. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.',
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }

  try {
    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/check_and_send_due_date_reminders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
      body: JSON.stringify({}),
    });

    const data: Record<string, unknown> = await rpcRes.json().catch(() => ({}));
    if (rpcRes.ok && data?.success) {
      return new Response(
        JSON.stringify({
          success: true,
          method: 'rpc',
          ...data,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        success: false,
        method: 'rpc',
        error: (data?.message || data?.error || 'Due-date reminder RPC did not succeed.') as string,
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    console.error('[Cloudflare Reminders] RPC error:', err);
    return new Response(
      JSON.stringify({
        success: false,
        error: 'Due-date reminder job failed unexpectedly.',
      }),
      { status: 503, headers: { 'Content-Type': 'application/json' } }
    );
  }
};
