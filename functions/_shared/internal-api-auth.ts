function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function getInternalApiSecret(env: Record<string, string | undefined>): string | null {
  const secret =
    env.DEBTSYNC_INTERNAL_API_SECRET?.trim() ||
    env.CRON_SECRET?.trim();
  return secret || null;
}

export function isInternalApiAuthorized(
  request: Request,
  env: Record<string, string | undefined>
): boolean {
  const secret = getInternalApiSecret(env);
  if (!secret) return false;

  const authHeader = request.headers.get('authorization');
  if (authHeader && timingSafeEqualStr(authHeader, `Bearer ${secret}`)) return true;

  const headerSecret = request.headers.get('x-debtsync-internal-secret');
  if (headerSecret && timingSafeEqualStr(headerSecret, secret)) return true;

  return false;
}
