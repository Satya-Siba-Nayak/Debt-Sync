interface Env {
  ASSETS?: {
    fetch: (request: Request | string) => Promise<Response>;
  };
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
}

const SYSTEM_PURGED_USER_ID = '00000000-0000-0000-0000-000000000001';
const DEFAULT_PUBLIC_SUPABASE_URL = 'https://bqnqtnpeyxruriiwjxbi.supabase.co';
const DEFAULT_PUBLIC_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJxbnF0bnBleXhydXJpaXdqeGJpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkxMjM4NjUsImV4cCI6MjEwNDY5OTg2NX0.TuqQEfoHbQ800oJ9JcjjHaTjUAMZ69BMsUTYQn7U3rU';

const CURRENCY_MAP: Record<string, { symbol: string; locale: string }> = {
  inr: { symbol: '₹', locale: 'en-IN' },
  usd: { symbol: '$', locale: 'en-US' },
  eur: { symbol: '€', locale: 'de-DE' },
  gbp: { symbol: '£', locale: 'en-GB' },
  jpy: { symbol: '¥', locale: 'ja-JP' },
  aud: { symbol: 'A$', locale: 'en-AU' },
  cad: { symbol: 'C$', locale: 'en-CA' },
  sgd: { symbol: 'S$', locale: 'en-SG' },
  aed: { symbol: 'AED ', locale: 'en-AE' },
};

function round2(val: number): number {
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

function formatCurrencyEdge(amount: number, currencyCode = 'inr'): string {
  const code = (currencyCode || 'inr').toLowerCase();
  const cfg = CURRENCY_MAP[code] || CURRENCY_MAP.inr;
  const isZeroDecimal = code === 'jpy';
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  try {
    const formatted = new Intl.NumberFormat(cfg.locale, {
      minimumFractionDigits: isZeroDecimal ? 0 : 2,
      maximumFractionDigits: isZeroDecimal ? 0 : 2,
    }).format(safeAmount);
    return `${cfg.symbol}${formatted}`;
  } catch {
    return `${cfg.symbol}${safeAmount.toFixed(isZeroDecimal ? 0 : 2)}`;
  }
}

function maskEmail(email?: string | null): string {
  if (!email || !email.includes('@')) return 'Participant';
  const [local, domain] = email.trim().split('@');
  if (!local || local.length <= 1) return `${local?.[0] || '*'}***@${domain}`;
  return `${local[0]}***${local.slice(-1)}@${domain}`;
}

function formatSafeDisplayName(name?: string | null, email?: string | null): string {
  const trimmedName = (name || '').trim();
  if (trimmedName) {
    if (trimmedName.includes('@')) return maskEmail(trimmedName);
    return trimmedName;
  }
  if (email && email.includes('@')) {
    return maskEmail(email);
  }
  return 'Participant';
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function findStructuredTagRange(
  text: string,
  tagPrefix: '[SPLIT:' | '[SHARE:'
): { startIdx: number; endIdx: number } | null {
  const startIdx = text.indexOf(tagPrefix);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '[') {
        depth++;
      } else if (ch === ']') {
        depth--;
        if (depth === 0) {
          return { startIdx, endIdx: i };
        }
      }
    }
  }
  return null;
}

interface EdgePayment {
  amount?: number | string | null;
  created_at?: string | null;
  is_verified?: boolean | null;
  note?: string | null;
}

interface SplitMeta {
  title?: string;
  totalAmount?: number;
  participants?: unknown[];
}

interface EdgeDebt {
  id?: string;
  principal?: number | string | null;
  currency?: string | null;
  status?: string | null;
  interest_type?: string | null;
  interest_rate?: number | string | null;
  compound_freq?: string | null;
  created_at?: string | null;
  lender_id?: string | null;
  borrower_id?: string | null;
  lender_name?: string | null;
  lender_email?: string | null;
  borrower_name?: string | null;
  borrower_email?: string | null;
  notes?: string | null;
  split_details?: SplitMeta | string | null;
}

function parseTagJson<T = Record<string, unknown>>(notes: string | null | undefined, prefix: '[SPLIT:' | '[SHARE:'): T | null {
  if (!notes || typeof notes !== 'string' || !notes.includes(prefix)) return null;
  try {
    const range = findStructuredTagRange(notes, prefix);
    if (!range) return null;
    const jsonStr = notes.slice(range.startIdx + prefix.length, range.endIdx);
    const parsed: unknown = JSON.parse(jsonStr);
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function computeSnapshotBalance(debt: EdgeDebt, payments: EdgePayment[] = []) {
  const principal = round2(Number(debt.principal) || 0);
  const verifiedPayments = payments
    .filter(
      (p) =>
        p &&
        p.is_verified === true &&
        !(typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
    )
    .sort((a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime());

  const totalPaid = round2(
    verifiedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0)
  );

  const isPurged =
    debt.status === 'purged' ||
    debt.lender_id === SYSTEM_PURGED_USER_ID ||
    debt.borrower_id === SYSTEM_PURGED_USER_ID ||
    (typeof debt.notes === 'string' &&
      (debt.notes.includes('[TRANSACTION PURGED BY ADMIN') ||
        debt.notes.includes('[ADMIN_PURGED:')));

  if (debt.status === 'declined' || isPurged) {
    return { principal, totalAccruedInterest: 0, totalPaid, currentBalance: 0, isPurged };
  }

  if (debt.status === 'settled') {
    const interestPaid = Math.max(0, round2(totalPaid - principal));
    return {
      principal,
      totalAccruedInterest: interestPaid,
      totalPaid,
      currentBalance: 0,
      isPurged: false,
    };
  }

  const rate = Number(debt.interest_rate) || 0;
  if (debt.status === 'pending' || !debt.interest_type || debt.interest_type === 'none' || rate <= 0) {
    let currentBalance = Math.max(0, round2(principal - totalPaid));
    if (currentBalance <= 0.01) currentBalance = 0;
    return {
      principal,
      totalAccruedInterest: 0,
      totalPaid,
      currentBalance,
      isPurged: false,
    };
  }

  // Declining-balance accrual matching src/lib/utils/interest.ts & SQL calculate_debt_obligation
  const annualRate = rate / 100;
  const freq = debt.compound_freq || 'monthly';
  const n = freq === 'daily' ? 365 : freq === 'weekly' ? 52 : freq === 'yearly' ? 1 : 12;
  const nowMs = Date.now();
  let cursorMs = new Date(debt.created_at || nowMs).getTime();
  let balance = principal;
  let rawInterestTotal = 0;

  for (const p of verifiedPayments) {
    const pMs = Math.max(cursorMs, Math.min(nowMs, new Date(p.created_at || cursorMs).getTime()));
    const segDays = Math.max(0, (pMs - cursorMs) / (1000 * 60 * 60 * 24));
    if (balance > 0 && segDays > 0) {
      const t = segDays / 365;
      const before = balance;
      balance =
        debt.interest_type === 'simple'
          ? balance * (1 + annualRate * t)
          : balance * Math.pow(1 + annualRate / n, n * t);
      rawInterestTotal += Math.max(0, balance - before);
    }
    cursorMs = pMs;
    balance = Math.max(0, balance - (Number(p.amount) || 0));
  }

  const finalDays = Math.max(0, (nowMs - cursorMs) / (1000 * 60 * 60 * 24));
  if (balance > 0 && finalDays > 0) {
    const t = finalDays / 365;
    const before = balance;
    balance =
      debt.interest_type === 'simple'
        ? balance * (1 + annualRate * t)
        : balance * Math.pow(1 + annualRate / n, n * t);
    rawInterestTotal += Math.max(0, balance - before);
  }

  const roundedInterest = round2(Math.max(0, rawInterestTotal));
  const effectiveInterest = roundedInterest >= 0.01 ? roundedInterest : 0;
  let currentBalance = Math.max(0, round2(balance));
  if (currentBalance <= 0.01) currentBalance = 0;

  return {
    principal,
    totalAccruedInterest: effectiveInterest,
    totalPaid,
    currentBalance,
    isPurged: false,
  };
}

function injectPreviewMetaTags(
  html: string,
  meta: {
    title: string;
    description: string;
    url: string;
    imageUrl: string;
    themeColor: string;
    siteName: string;
  }
): string {
  const safeTitle = escapeHtml(meta.title);
  const safeDesc = escapeHtml(meta.description);
  const safeUrl = escapeHtml(meta.url);
  const safeImage = escapeHtml(meta.imageUrl);
  const safeSiteName = escapeHtml(meta.siteName);
  const safeTheme = escapeHtml(meta.themeColor);

  // Strip default static OpenGraph, Twitter, description, and title tags so crawlers read the injected ones first
  let updated = html
    .replace(/<title>[\s\S]*?<\/title>/gi, '')
    .replace(/<meta\s+[^>]*name=["']description["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*property=["']og:[^"']+["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*name=["']twitter:[^"']+["'][^>]*>/gi, '')
    .replace(/<meta\s+[^>]*name=["']theme-color["'][^>]*>/gi, '');

  const previewTags = [
    `<title>${safeTitle}</title>`,
    `<meta name="description" content="${safeDesc}" />`,
    `<meta name="theme-color" content="${safeTheme}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${safeSiteName}" />`,
    `<meta property="og:title" content="${safeTitle}" />`,
    `<meta property="og:description" content="${safeDesc}" />`,
    `<meta property="og:url" content="${safeUrl}" />`,
    `<meta property="og:image" content="${safeImage}" />`,
    `<meta property="og:image:secure_url" content="${safeImage}" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="DebtSync Ledger Preview" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${safeTitle}" />`,
    `<meta name="twitter:description" content="${safeDesc}" />`,
    `<meta name="twitter:image" content="${safeImage}" />`,
  ].join('\n    ');

  if (updated.includes('<head>')) {
    updated = updated.replace('<head>', `<head>\n    ${previewTags}`);
  } else if (updated.includes('<head ')) {
    updated = updated.replace(/<head([^>]*)>/i, `<head$1>\n    ${previewTags}`);
  } else {
    updated = `${previewTags}\n${updated}`;
  }

  return updated;
}

const CRAWLER_UA_RE =
  /WhatsApp|facebookexternalhit|Facebot|Twitterbot|Discordbot|Slackbot|TelegramBot|LinkedInBot|Googlebot|bingbot|Applebot|iMessage|Embedly|SkypeUriPreview|Pinterest|redditbot|vkShare|DuckDuckBot/i;

const EDGE_PREVIEW_CACHE_TTL_SEC = 30;

interface CachedPreviewMeta {
  title: string;
  description: string;
  themeColor: string;
  siteName: string;
}

function getDefaultEdgeCache(): Cache | null {
  try {
    const cfCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
    return cfCaches?.default ?? null;
  } catch {
    return null;
  }
}

function buildSecurityHeaders(sourceHeaders?: Headers): Headers {
  const headers = new Headers();
  if (sourceHeaders) {
    // Copy safe headers from baseResponse avoiding immutable header errors
    for (const [key, value] of sourceHeaders.entries()) {
      const k = key.toLowerCase();
      if (k !== 'content-encoding' && k !== 'content-length' && k !== 'etag' && k !== 'location') {
        headers.set(key, value);
      }
    }
  }
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  return headers;
}

async function fetchShareAsset(
  url: URL,
  request: Request,
  env: Env,
  next: () => Promise<Response>
): Promise<Response> {
  if (!env.ASSETS) {
    return next();
  }
  const assetRes = await env.ASSETS.fetch(new Request(`${url.origin}/share.html`, { method: request.method }));
  if (assetRes.ok) {
    return assetRes;
  }
  return env.ASSETS.fetch(request);
}

async function fetchCrawlerPreviewMeta(
  url: URL,
  debtId: string,
  token: string,
  supabaseUrl: string,
  supabaseAnonKey: string
): Promise<CachedPreviewMeta> {
  const fallbackTimeoutMeta: CachedPreviewMeta = {
    title: 'Shared Transaction Summary — DebtSync',
    description:
      'Open this link to view the live debt amount, settlement status, and verified audit trail on DebtSync.',
    themeColor: '#6366f1',
    siteName: 'DebtSync • Peer-to-Peer Ledger',
  };

  const edgeCache = getDefaultEdgeCache();
  const cacheKey = new Request(
    `${url.origin}/__edge_share_preview__?id=${encodeURIComponent(debtId)}&token=${encodeURIComponent(token)}`
  );

  if (edgeCache) {
    try {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        const parsed: unknown = await cached.json();
        if (
          parsed &&
          typeof parsed === 'object' &&
          'title' in parsed &&
          'description' in parsed &&
          'themeColor' in parsed &&
          'siteName' in parsed
        ) {
          return parsed as CachedPreviewMeta;
        }
      }
    } catch {}
  }

  let controller: AbortController | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    controller = new AbortController();
    timeoutId = setTimeout(() => controller?.abort(), 2200);

    const rpcRes = await fetch(`${supabaseUrl}/rest/v1/rpc/get_debt_for_acceptance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
      },
      body: JSON.stringify({ p_debt_id: debtId, p_share_token: token }),
      signal: controller.signal,
    });

    if (timeoutId) clearTimeout(timeoutId);

    if (!rpcRes.ok) {
      return fallbackTimeoutMeta;
    }

    const rows: unknown = await rpcRes.json();
    const debt: EdgeDebt | null =
      Array.isArray(rows) && rows.length > 0 && typeof rows[0] === 'object' && rows[0] !== null
        ? (rows[0] as EdgeDebt)
        : null;

    let result: CachedPreviewMeta;
    if (!debt) {
      result = {
        title: '🔒 Shared Link Unavailable — DebtSync',
        description: 'This shared transaction record does not exist, was disabled, or the link token has rotated.',
        themeColor: '#64748b',
        siteName: 'DebtSync • Peer-to-Peer Ledger',
      };
    } else {
      const shareMeta = parseTagJson<{
        globalEnabled?: boolean;
        globalToken?: string | null;
        snapshot?: { payments?: EdgePayment[] };
      }>(debt.notes, '[SHARE:');

      const isGlobalValid = Boolean(
        debt.status !== 'declined' &&
          shareMeta?.globalEnabled === true &&
          (!shareMeta.globalToken || shareMeta.globalToken === token)
      );

      if (!isGlobalValid) {
        const isRotatedOrExpired = Boolean(token && shareMeta?.globalToken && shareMeta.globalToken !== token);
        result = {
          title: isRotatedOrExpired
            ? '🔒 Public Link Expired or Rotated — DebtSync'
            : '🔒 Public Link Disabled — DebtSync',
          description: isRotatedOrExpired
            ? 'This public link contains an expired or previously rotated token. Participating members can log in on DebtSync to view the active agreement.'
            : 'Global public sharing is turned off for this transaction. Only participating members can view it.',
          themeColor: '#64748b',
          siteName: 'DebtSync • Access Restricted',
        };
      } else {
        const nativeSplit: SplitMeta | null =
          debt.split_details && typeof debt.split_details === 'object'
            ? debt.split_details
            : typeof debt.split_details === 'string'
            ? (() => {
                try {
                  const parsed: unknown = JSON.parse(debt.split_details);
                  return parsed && typeof parsed === 'object' ? (parsed as SplitMeta) : null;
                } catch {
                  return null;
                }
              })()
            : null;
        const splitMeta =
          nativeSplit ||
          parseTagJson<SplitMeta>(debt.notes, '[SPLIT:');

        const snapshotPayments = Array.isArray(shareMeta?.snapshot?.payments)
          ? shareMeta.snapshot!.payments!
          : [];

        const calc = computeSnapshotBalance(debt, snapshotPayments);
        const currency = debt.currency || 'inr';
        const formattedPrincipal = formatCurrencyEdge(calc.principal, currency);
        const formattedBalance = formatCurrencyEdge(calc.currentBalance, currency);

        const lenderDisplay =
          debt.lender_id === SYSTEM_PURGED_USER_ID
            ? 'Purged Account'
            : formatSafeDisplayName(debt.lender_name, debt.lender_email);
        const borrowerDisplay =
          debt.borrower_id === SYSTEM_PURGED_USER_ID
            ? 'Purged Account'
            : formatSafeDisplayName(debt.borrower_name, debt.borrower_email);

        const splitPrefix = splitMeta?.title ? `[Split: ${splitMeta.title}] ` : '';
        const interestTag =
          debt.interest_type && debt.interest_type !== 'none' && Number(debt.interest_rate) > 0
            ? ` • ${debt.interest_rate}% ${debt.interest_type}`
            : '';
        const paidTag =
          calc.totalPaid > 0
            ? ` • Paid: ${formatCurrencyEdge(calc.totalPaid, currency)}`
            : '';

        if (calc.isPurged) {
          result = {
            title: `${formattedPrincipal} • 🛡️ Purged by Admin — DebtSync`,
            description: `${splitPrefix}${lenderDisplay} → ${borrowerDisplay} • (Transaction purged by admin) • Support: support@satya-nayak.dev`,
            themeColor: '#ef4444',
            siteName: 'DebtSync • Purged Ledger Record',
          };
        } else if (debt.status === 'settled' || calc.currentBalance <= 0) {
          result = {
            title: `${formattedPrincipal} • 🟢 Settled — DebtSync`,
            description: `${splitPrefix}${lenderDisplay} → ${borrowerDisplay} • Balance: ${formatCurrencyEdge(0, currency)} (Fully Settled) • Verified Read-Only Ledger`,
            themeColor: '#10b981',
            siteName: 'DebtSync • Settled Agreement',
          };
        } else if (debt.status === 'pending') {
          result = {
            title: `${formattedPrincipal} • ⏳ Pending Acceptance — DebtSync`,
            description: `${splitPrefix}${lenderDisplay} → ${borrowerDisplay} • Principal: ${formattedPrincipal}${interestTag} • Awaiting Counterparty Acceptance`,
            themeColor: '#f59e0b',
            siteName: 'DebtSync • Pending Agreement',
          };
        } else {
          const amountHeadline =
            Math.abs(calc.currentBalance - calc.principal) >= 0.01
              ? `${formattedBalance} Due (of ${formattedPrincipal})`
              : formattedPrincipal;
          result = {
            title: `${amountHeadline} • ⚡ Active — DebtSync`,
            description: `${splitPrefix}${lenderDisplay} → ${borrowerDisplay} • Remaining: ${formattedBalance}${paidTag}${interestTag} • Public Read-Only Ledger`,
            themeColor: '#6366f1',
            siteName: 'DebtSync • Active Agreement',
          };
        }
      }
    }

    if (edgeCache) {
      try {
        await edgeCache.put(
          cacheKey,
          new Response(JSON.stringify(result), {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': `public, max-age=${EDGE_PREVIEW_CACHE_TTL_SEC}`,
            },
          })
        );
      } catch {}
    }

    return result;
  } catch {
    if (timeoutId) clearTimeout(timeoutId);
    return fallbackTimeoutMeta;
  }
}

export const onRequest = async (context: {
  request: Request;
  env: Env;
  next: () => Promise<Response>;
}) => {
  const { request, env } = context;

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return context.next();
  }

  try {
    const url = new URL(request.url);
    const isCrawler = CRAWLER_UA_RE.test(request.headers.get('user-agent') || '');

    // Extract debtId with support for standard query params, amp-escaped params, and aliases
    let debtId = (
      url.searchParams.get('id') ||
      url.searchParams.get('amp;id') ||
      url.searchParams.get('debt') ||
      url.searchParams.get('amp;debt') ||
      url.searchParams.get('debt_id') ||
      url.searchParams.get('amp;debt_id') ||
      url.searchParams.get('debtId') ||
      url.searchParams.get('amp;debtId') ||
      url.searchParams.get('transaction_id') ||
      url.searchParams.get('amp;transaction_id') ||
      url.searchParams.get('transaction') ||
      ''
    ).trim();

    // Extract token with support for standard query params and amp-escaped params
    let token = (
      url.searchParams.get('token') ||
      url.searchParams.get('amp;token') ||
      url.searchParams.get('key') ||
      url.searchParams.get('amp;key') ||
      ''
    ).trim();

    const mode = (
      url.searchParams.get('mode') ||
      url.searchParams.get('amp;mode') ||
      ''
    ).trim();

    // Fallback: search regex across raw url search & href
    if (!debtId || !token) {
      try {
        const rawSearch = decodeURIComponent(url.search || '');
        if (!debtId) {
          const idMatch = rawSearch.match(/(?:[?&]|(?:&amp;))(?:id|debt|debt_id|debtId|transaction_id)=([0-9a-f-]{36}|[a-zA-Z0-9_-]+)/i);
          if (idMatch) debtId = idMatch[1].trim();
        }
        if (!token) {
          const tokMatch = rawSearch.match(/(?:[?&]|(?:&amp;))(?:token|key)=([a-zA-Z0-9_-]+)/i);
          if (tokMatch) token = tokMatch[1].trim();
        }
      } catch {}
    }

    // If token is a UUID and debtId is empty, token was passed as the debt ID
    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!debtId && UUID_REGEX.test(token)) {
      debtId = token;
      token = '';
    }

    // Also check pathname and full URL href for UUID fallback: e.g. /share/uuid or ?<uuid>
    const pathMatch = url.pathname.match(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    );
    if (!debtId && pathMatch) {
      debtId = pathMatch[0];
    }
    if (!debtId) {
      const anyHrefUuid = url.href.match(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
      );
      if (anyHrefUuid) {
        debtId = anyHrefUuid[0];
      }
    }

    // If debtId was omitted but a public token is provided, lookup the debt by globalToken for crawlers only
    if (!debtId && token && isCrawler && request.method === 'GET') {
      try {
        const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || DEFAULT_PUBLIC_SUPABASE_URL;
        const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || DEFAULT_PUBLIC_SUPABASE_ANON_KEY;
        const res = await fetch(
          `${supabaseUrl}/rest/v1/debts?notes=ilike.*%22globalToken%22%3A%22${encodeURIComponent(token)}%22*&select=id&limit=1`,
          {
            headers: {
              apikey: supabaseAnonKey,
              Authorization: `Bearer ${supabaseAnonKey}`,
            },
          }
        );
        if (res.ok) {
          const list: unknown = await res.json();
          if (
            Array.isArray(list) &&
            list.length > 0 &&
            typeof list[0] === 'object' &&
            list[0] !== null &&
            'id' in list[0]
          ) {
            const firstId = (list[0] as { id?: unknown }).id;
            if (typeof firstId === 'string' && firstId) {
              debtId = firstId;
            }
          }
        }
      } catch {}
    }

    // If request arrived at pathname /share/<uuid>, 302 redirect to canonical /share?id=<uuid>
    // so Next.js static client router receives the canonical query route
    if (pathMatch && url.pathname.startsWith('/share/')) {
      const sp = new URLSearchParams(url.search);
      sp.set('id', pathMatch[0]);
      if (token && !sp.has('token')) {
        sp.set('token', token);
      }
      return Response.redirect(`${url.origin}/share?${sp.toString()}`, 302);
    }

    const ogImageUrl = `${url.origin}/screenshots/dashboard-desktop.png`;

    // Handle HEAD cleanly without running HTML rewriting or blocking RPC
    if (request.method === 'HEAD') {
      let headRes: Response;
      try {
        headRes = await fetchShareAsset(url, request, env, context.next);
      } catch {
        return context.next();
      }
      const headContentType = headRes.headers.get('content-type') || '';
      if (!headContentType.includes('text/html')) {
        return headRes;
      }
      return new Response(null, {
        status: headRes.status || 200,
        headers: buildSecurityHeaders(headRes.headers),
      });
    }

    const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || DEFAULT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || DEFAULT_PUBLIC_SUPABASE_ANON_KEY;
    const shouldFetchPreview = Boolean(
      isCrawler && debtId && token && mode !== 'participants' && supabaseUrl && supabaseAnonKey
    );

    // Fetch static /share.html asset (1 attempt, fallback to request only if non-200)
    // concurrently with the crawler-only Supabase RPC when applicable.
    let baseResponse: Response;
    let previewMetaPromise: Promise<CachedPreviewMeta> | null = null;
    try {
      if (shouldFetchPreview) {
        previewMetaPromise = fetchCrawlerPreviewMeta(url, debtId, token, supabaseUrl, supabaseAnonKey);
        const [assetResponse] = await Promise.all([
          fetchShareAsset(url, request, env, context.next),
          previewMetaPromise,
        ]);
        baseResponse = assetResponse;
      } else {
        baseResponse = await fetchShareAsset(url, request, env, context.next);
      }
    } catch {
      return context.next();
    }

    const contentType = baseResponse.headers.get('content-type') || '';
    if (!contentType.includes('text/html')) {
      return baseResponse;
    }

    const rawHtml = await baseResponse.text();

    // Default preview (when no ID is provided or non-crawler request)
    let previewTitle = 'Shared Transaction Ledger — DebtSync';
    let previewDescription =
      'Peer-to-peer ledger record with verified repayment tracking and cryptographic audit history.';
    let themeColor = '#6366f1';
    let siteName = 'DebtSync • Peer-to-Peer Ledger';

    if (!debtId || !token || mode === 'participants') {
      // Participants-Only Private Link or missing token: Never expose amounts, split titles, or status in previews
      previewTitle = debtId
        ? '🔒 Protected Ledger Agreement — DebtSync'
        : 'Shared Transaction Ledger — DebtSync';
      previewDescription = debtId
        ? 'Private peer-to-peer transaction link. Restricted to verified participating members.'
        : 'Peer-to-peer ledger record with verified repayment tracking and cryptographic audit history.';
      themeColor = '#6366f1';
      siteName = debtId ? 'DebtSync • Participants-Only Ledger' : siteName;
    } else if (previewMetaPromise) {
      const resolvedMeta = await previewMetaPromise;
      previewTitle = resolvedMeta.title;
      previewDescription = resolvedMeta.description;
      themeColor = resolvedMeta.themeColor;
      siteName = resolvedMeta.siteName;
    }

    const queryParts: string[] = [];
    if (debtId) queryParts.push(`id=${encodeURIComponent(debtId)}`);
    if (token) queryParts.push(`token=${encodeURIComponent(token)}`);
    if (mode) queryParts.push(`mode=${encodeURIComponent(mode)}`);
    const cleanShareUrl = queryParts.length > 0
      ? `${url.origin}/share?${queryParts.join('&')}`
      : `${url.origin}/share`;

    const enrichedHtml = injectPreviewMetaTags(rawHtml, {
      title: previewTitle,
      description: previewDescription,
      url: cleanShareUrl,
      imageUrl: ogImageUrl,
      themeColor,
      siteName,
    });

    const headers = buildSecurityHeaders(baseResponse.headers);

    return new Response(enrichedHtml, {
      status: 200,
      headers,
    });
  } catch {
    // If anything fails in edge function, fall back directly to static asset so the page always renders!
    return context.next();
  }
};
