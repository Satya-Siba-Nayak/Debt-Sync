'use client';

import React, { useState, useEffect, useCallback, useMemo, useSyncExternalStore, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import type { Debt, Payment, PaymentMethod, ActivityLogEntry } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import { calculateDebtBalance, getEffectiveDebtStatus } from '@/lib/utils/interest';
import { Avatar } from '@/components/ui/Avatar';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import {
  parseSplitDetails,
  parseShareMetadata,
  getCleanDebtNotes,
  buildDebtNotesWithMetadata,
  generateShareToken,
  isUserParticipantInDebt,
  TransactionShareMetadata,
} from '@/lib/utils/split-bills';
import { unsubscribeFromPush } from '@/lib/utils/push-notifications';

function maskEmailAddress(email?: string | null): string {
  if (!email || !email.includes('@')) return 'Protected Email';
  const [local, domain] = email.split('@');
  if (local.length <= 1) return `${local[0] || '*'}***@${domain}`;
  return `${local[0]}***${local.slice(-1)}@${domain}`;
}

function formatSafeDisplayName(name?: string | null, fallback = 'A participant'): string {
  if (!name) return fallback;
  return name.includes('@') ? maskEmailAddress(name) : name;
}

function extractShareParams(
  searchParams: URLSearchParams | null,
  includeWindow = false
): {
  debtId: string;
  token: string;
  mode: string;
} {
  let debtId = '';
  let token = '';
  let mode = '';

  const scanParams = (p: URLSearchParams) => {
    if (!debtId) {
      debtId = (
        p.get('id') ||
        p.get('amp;id') ||
        p.get('debt') ||
        p.get('amp;debt') ||
        p.get('debt_id') ||
        p.get('amp;debt_id') ||
        p.get('debtId') ||
        p.get('amp;debtId') ||
        p.get('transaction_id') ||
        p.get('amp;transaction_id') ||
        p.get('transaction') ||
        ''
      ).trim();
    }
    if (!token) {
      token = (
        p.get('token') ||
        p.get('amp;token') ||
        p.get('key') ||
        p.get('amp;key') ||
        ''
      ).trim();
    }
    if (!mode) {
      mode = (p.get('mode') || p.get('amp;mode') || '').trim();
    }
  };

  if (searchParams) {
    scanParams(searchParams);
  }

  // Strictly read URL only (never fall back to sessionStorage — avoids leaking an unrelated previously viewed debt!)
  if (includeWindow && typeof window !== 'undefined') {
    if (window.location.search) {
      try {
        scanParams(new URLSearchParams(window.location.search));
      } catch {}
    }

    if (!debtId || !token || !mode) {
      try {
        const fullHref = decodeURIComponent(window.location.href);
        const urlObj = new URL(fullHref, window.location.origin);
        scanParams(urlObj.searchParams);

        if (!debtId) {
          const idMatch = fullHref.match(
            /(?:[?&#]|(?:&amp;))(?:id|debt|debt_id|debtId|transaction_id)=([0-9a-f-]{36}|[a-zA-Z0-9_-]+)/i
          );
          if (idMatch) debtId = idMatch[1].trim();
        }
        if (!token) {
          const tokenMatch = fullHref.match(/(?:[?&#]|(?:&amp;))(?:token|key)=([a-zA-Z0-9_-]+)/i);
          if (tokenMatch) token = tokenMatch[1].trim();
        }
        if (!mode) {
          const modeMatch = fullHref.match(/(?:[?&#]|(?:&amp;))mode=([a-zA-Z0-9_-]+)/i);
          if (modeMatch) mode = modeMatch[1].trim();
        }
      } catch {}
    }

    if ((!debtId || !token) && window.location.hash) {
      try {
        const rawHash = window.location.hash.replace(/^[#?/]+/, '');
        const hashParams = new URLSearchParams(
          rawHash.includes('?') ? rawHash.split('?')[1] : rawHash
        );
        scanParams(hashParams);
      } catch {}
    }

    if (!debtId) {
      const pathMatch = window.location.pathname.match(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
      );
      if (pathMatch) {
        debtId = pathMatch[0];
      }
    }
  }

  const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!debtId && token && UUID_REGEX.test(token)) {
    debtId = token;
    token = '';
  }

  if (debtId && debtId.includes('&')) {
    const parts = debtId.split('&');
    debtId = parts[0];
    for (const p of parts.slice(1)) {
      if (p.startsWith('token=') && !token) {
        token = p.replace('token=', '');
      }
    }
  }

  return { debtId, token, mode };
}

function parseArbitraryShareInput(input: string): { debtId: string; token: string; mode: string } {
  const clean = input.trim();
  const UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  let debtId = '';
  let token = '';
  let mode = '';

  try {
    if (clean.includes('://') || clean.includes('/share')) {
      const parsedUrl = new URL(
        clean.startsWith('http') ? clean : `https://example.com/${clean.replace(/^\//, '')}`
      );
      debtId = (
        parsedUrl.searchParams.get('id') ||
        parsedUrl.searchParams.get('amp;id') ||
        parsedUrl.searchParams.get('debt') ||
        parsedUrl.searchParams.get('transaction_id') ||
        ''
      ).trim();
      token = (
        parsedUrl.searchParams.get('token') ||
        parsedUrl.searchParams.get('amp;token') ||
        parsedUrl.searchParams.get('key') ||
        ''
      ).trim();
      mode = (parsedUrl.searchParams.get('mode') || '').trim();
    }
  } catch {}

  if (!debtId) {
    const idMatch = clean.match(
      /(?:[?&#]|(?:&amp;))(?:id|debt|debt_id|debtId|transaction_id)=([0-9a-f-]{36}|[a-zA-Z0-9_-]+)/i
    );
    if (idMatch) debtId = idMatch[1].trim();
  }
  if (!token) {
    const tokMatch = clean.match(/(?:[?&#]|(?:&amp;))(?:token|key)=([a-zA-Z0-9_-]+)/i);
    if (tokMatch) token = tokMatch[1].trim();
  }
  if (!debtId) {
    const uuidMatch = clean.match(UUID_REGEX);
    if (uuidMatch) debtId = uuidMatch[0];
  }
  return { debtId, token, mode };
}

function fallbackCopyTextToClipboard(text: string): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.top = '-999999px';
    textArea.style.left = '-999999px';
    textArea.setAttribute('readonly', '');
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch {
    return false;
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    if (navigator?.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  return fallbackCopyTextToClipboard(text);
}

interface ShareUserProfile {
  id: string;
  email: string;
  full_name?: string | null;
  secondary_emails?: string[] | null;
  is_isolated?: boolean | null;
  is_admin?: boolean | null;
  is_super_admin?: boolean | null;
}

interface RealtimeDebtPayload {
  new?: Partial<Debt> | null;
}

const emptySubscribe = () => () => {};

function mapSnapshotPayments(shareMeta: TransactionShareMetadata | null): Payment[] {
  if (!shareMeta?.snapshot?.payments) return [];
  return shareMeta.snapshot.payments.map((p) => ({
    id: p.id,
    debt_id: '',
    paid_by: null,
    amount: p.amount,
    currency: p.currency,
    created_at: p.created_at,
    is_verified: p.is_verified !== false,
    verified_at: p.verified_at || null,
    payment_method: (p.payment_method as PaymentMethod | null) || null,
    transaction_ref: p.transaction_ref || null,
    note: p.note || null,
  }));
}

function mapSnapshotAuditLogs(shareMeta: TransactionShareMetadata | null): ActivityLogEntry[] {
  if (!shareMeta?.snapshot?.auditLog) return [];
  return shareMeta.snapshot.auditLog.map((a) => ({
    id: a.id,
    user_id: null,
    debt_id: null,
    action: a.action,
    created_at: a.created_at,
    details: a.details || {},
  }));
}

function ShareTransactionContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const isClient = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const urlParams = useMemo(
    () => extractShareParams(searchParams, isClient),
    [searchParams, isClient]
  );
  const [paramsOverride, setParamsOverride] = useState<
    Partial<ReturnType<typeof extractShareParams>> | null
  >(null);
  const params = useMemo(
    () => ({ ...urlParams, ...(paramsOverride || {}) }),
    [urlParams, paramsOverride]
  );
  const setParams = useCallback(
    (
      updater:
        | ReturnType<typeof extractShareParams>
        | ((prev: ReturnType<typeof extractShareParams>) => ReturnType<typeof extractShareParams>)
    ) => {
      setParamsOverride((prev) => {
        const current = { ...urlParams, ...(prev || {}) };
        return typeof updater === 'function' ? updater(current) : updater;
      });
    },
    [urlParams]
  );
  const paramsReady = isClient;

  const debtId = params.debtId;
  const mode = params.mode;
  const token = params.token;

  const supabase = useMemo(() => createClient(), []);

  const [loading, setLoading] = useState(true);
  const [debt, setDebt] = useState<Debt | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<ShareUserProfile | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);
  const [shareMeta, setShareMeta] = useState<TransactionShareMetadata | null>(null);
  const [shareLoading, setShareLoading] = useState(false);
  const [copiedType, setCopiedType] = useState<'participant' | 'global' | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<{
    type: 'success' | 'info' | 'error';
    text: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [manualInput, setManualInput] = useState('');

  const loadSharedTransaction = useCallback(
    async (forcedDebtId?: string, forcedToken?: string) => {
      let effectiveDebtId = forcedDebtId || debtId;
      let effectiveToken = forcedToken !== undefined ? forcedToken : token;

      if (!effectiveDebtId) {
        const live = extractShareParams(searchParams, true);
        if (live.debtId) {
          effectiveDebtId = live.debtId;
          effectiveToken = live.token || effectiveToken;
          setParams(live);
        }
      }

      if (!effectiveDebtId && typeof window !== 'undefined') {
        await new Promise((r) => setTimeout(r, 250));
        const liveAgain = extractShareParams(searchParams, true);
        if (liveAgain.debtId) {
          effectiveDebtId = liveAgain.debtId;
          effectiveToken = liveAgain.token || effectiveToken;
          setParams(liveAgain);
        }
      }

      if (!effectiveDebtId && effectiveToken) {
        try {
          const { data: matched } = await supabase
            .from('debts')
            .select('id')
            .ilike('notes', `%"globalToken":"${effectiveToken}"%`)
            .limit(1);
          if (matched && matched.length > 0 && matched[0].id) {
            effectiveDebtId = matched[0].id;
            setParams((prev) => ({ ...prev, debtId: effectiveDebtId }));
          }
        } catch {}
      }

      if (!effectiveDebtId) {
        if (effectiveToken) {
          setError('The public share link you followed has expired or has been rotated by the owner.');
        } else {
          setError('No transaction ID or token was found in this share link.');
        }
        setLoading(false);
        return;
      }

      setLoading(true);
      setError('');

      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        setCurrentUser(user || null);

        if (user) {
          await claimUserProfile(user);
          const { data: pData, error: pErr } = await supabase
            .from('profiles')
            .select('id, email, full_name, secondary_emails, is_isolated, is_admin, is_super_admin')
            .eq('id', user.id)
            .maybeSingle();

          if (!pErr && pData) {
            setUserProfile(pData);
          } else {
            const { data: fallbackProfile } = await supabase
              .from('profiles')
              .select('id, email, full_name, secondary_emails, is_isolated, is_admin')
              .eq('id', user.id)
              .maybeSingle();
            setUserProfile(fallbackProfile);
          }
        }

        let resolvedDebt: Debt | null = null;

        // 1. Direct query when authenticated and permitted by RLS
        if (user) {
          const { data: directDebt } = await supabase
            .from('debts')
            .select(`
              *,
              lender:profiles!debts_lender_id_fkey(id, email, full_name, avatar_url),
              borrower:profiles!debts_borrower_id_fkey(id, email, full_name, avatar_url)
            `)
            .eq('id', effectiveDebtId)
            .maybeSingle();

          if (directDebt) {
            resolvedDebt = directDebt;
          }
        }

        // 2. SECURITY DEFINER RPC passing p_share_token (fallback to 1-arg ONLY on PGRST202 before migration 032)
        if (!resolvedDebt) {
          try {
            let rpcRes = await supabase.rpc('get_debt_for_acceptance', {
              p_debt_id: effectiveDebtId,
              p_share_token: effectiveToken || null,
            });
            if (rpcRes.error && (rpcRes.error.code === 'PGRST202' || rpcRes.error.code === '42883')) {
              rpcRes = await supabase.rpc('get_debt_for_acceptance', {
                p_debt_id: effectiveDebtId,
              });
            }

            if (!rpcRes.error && rpcRes.data && rpcRes.data.length > 0) {
              const d = rpcRes.data[0];
              resolvedDebt = {
                ...d,
                lender: {
                  id: d.lender_id,
                  full_name: d.lender_name,
                  email: d.lender_email,
                  avatar_url: d.lender_avatar,
                },
                borrower: {
                  id: d.borrower_id,
                  full_name: d.borrower_name,
                  email: d.borrower_email,
                  avatar_url: d.borrower_avatar,
                },
              };
            }
          } catch {}
        }

        // 3. Anonymous REST RPC fallback (guards against stale browser session tokens)
        if (!resolvedDebt) {
          try {
            const supabaseUrl =
              process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
              'https://bqnqtnpeyxruriiwjxbi.supabase.co';
            const supabaseAnonKey =
              process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
              'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJxbnF0bnBleXhydXJpaXdqeGJpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODkxMjM4NjUsImV4cCI6MjEwNDY5OTg2NX0.TuqQEfoHbQ800oJ9JcjjHaTjUAMZ69BMsUTYQn7U3rU';

            let anonRes = await fetch(`${supabaseUrl}/rest/v1/rpc/get_debt_for_acceptance`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                apikey: supabaseAnonKey,
                Authorization: `Bearer ${supabaseAnonKey}`,
              },
              body: JSON.stringify({
                p_debt_id: effectiveDebtId,
                p_share_token: effectiveToken || null,
              }),
            });

            if (anonRes.status === 404) {
              anonRes = await fetch(`${supabaseUrl}/rest/v1/rpc/get_debt_for_acceptance`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  apikey: supabaseAnonKey,
                  Authorization: `Bearer ${supabaseAnonKey}`,
                },
                body: JSON.stringify({ p_debt_id: effectiveDebtId }),
              });
            }

            if (anonRes.ok) {
              const rows = await anonRes.json();
              if (Array.isArray(rows) && rows.length > 0) {
                const d = rows[0];
                resolvedDebt = {
                  ...d,
                  lender: {
                    id: d.lender_id,
                    full_name: d.lender_name,
                    email: d.lender_email,
                    avatar_url: d.lender_avatar,
                  },
                  borrower: {
                    id: d.borrower_id,
                    full_name: d.borrower_name,
                    email: d.borrower_email,
                    avatar_url: d.borrower_avatar,
                  },
                };
              }
            }
          } catch {}
        }

        if (!resolvedDebt) {
          if (!user && (!effectiveToken || mode === 'participants')) {
            setError('');
            setDebt(null);
            setLoading(false);
            return;
          }
          setError(
            effectiveToken
              ? 'This public share link is disabled, expired, or has been rotated.'
              : 'Transaction record not found or has been removed.'
          );
          setLoading(false);
          return;
        }

        const parsedShare = parseShareMetadata(resolvedDebt);
        setShareMeta(parsedShare);

        let resolvedPayments: Payment[] = [];
        let resolvedLogs: ActivityLogEntry[] = [];

        if (user) {
          const [payRes, logRes] = await Promise.all([
            supabase
              .from('payments')
              .select('*')
              .eq('debt_id', effectiveDebtId)
              .order('created_at', { ascending: false }),
            supabase
              .from('activity_log')
              .select('*')
              .eq('debt_id', effectiveDebtId)
              .order('created_at', { ascending: false })
              .limit(25),
          ]);

          if (payRes.data && payRes.data.length > 0) resolvedPayments = payRes.data;
          if (logRes.data && logRes.data.length > 0) resolvedLogs = logRes.data;
        }

        if (resolvedPayments.length === 0) {
          resolvedPayments = mapSnapshotPayments(parsedShare);
        }
        if (resolvedLogs.length === 0) {
          resolvedLogs = mapSnapshotAuditLogs(parsedShare);
        }

        if (!resolvedDebt.counterparty_notes && parsedShare?.snapshot?.counterpartyNotes) {
          resolvedDebt.counterparty_notes = parsedShare.snapshot.counterpartyNotes;
        }

        setDebt(resolvedDebt);
        setPayments(resolvedPayments);
        setActivityLogs(resolvedLogs);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to load shared transaction.');
      } finally {
        setLoading(false);
      }
    },
    [debtId, token, mode, supabase, searchParams, setParams]
  );

  useEffect(() => {
    if (!paramsReady) return;
    const timer = setTimeout(() => {
      void loadSharedTransaction();
    }, 0);
    return () => clearTimeout(timer);
  }, [paramsReady, loadSharedTransaction]);

  // Real-time subscription: updates debt, shareMeta, AND refreshes snapshot payments/activityLogs
  useEffect(() => {
    if (!debtId) return;
    const channel = supabase
      .channel(`shared_debt_live_${debtId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'debts',
          filter: `id=eq.${debtId}`,
        },
        (payload: RealtimeDebtPayload) => {
          if (payload.new) {
            const nextDebt = payload.new;
            const nextShare = parseShareMetadata(nextDebt.notes || null);
            setDebt((prev) => (prev ? { ...prev, ...nextDebt } : prev));
            setShareMeta(nextShare);
            if (nextShare?.snapshot) {
              if (Array.isArray(nextShare.snapshot.payments)) {
                setPayments(mapSnapshotPayments(nextShare));
              }
              if (Array.isArray(nextShare.snapshot.auditLog)) {
                setActivityLogs(mapSnapshotAuditLogs(nextShare));
              }
            }
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [debtId, supabase]);

  // Synchronize document title at top-level
  useEffect(() => {
    if (!debt) return;
    try {
      const debtCurrency = debt.currency || 'inr';
      const calc = calculateDebtBalance(debt, payments);
      const isPurged =
        debt.status === 'purged' ||
        debt.lender_id === '00000000-0000-0000-0000-000000000001' ||
        debt.borrower_id === '00000000-0000-0000-0000-000000000001' ||
        (typeof debt.notes === 'string' &&
          (debt.notes.includes('[TRANSACTION PURGED BY ADMIN') ||
            debt.notes.includes('[ADMIN_PURGED:'))) ||
        Boolean(debt.lender?.is_purged) ||
        Boolean(debt.borrower?.is_purged);

      const formattedAmt = formatCurrency(debt.principal, debtCurrency);
      let statusText = 'Agreement';
      if (isPurged) statusText = 'Admin Purged';
      else if (debt.status === 'settled' || calc.currentBalance <= 0) statusText = 'Settled';
      else if (debt.status === 'pending') statusText = 'Pending';
      else if (debt.status === 'active') statusText = 'Active';
      document.title = `${formattedAmt} • ${statusText} — DebtSync`;
    } catch {}
  }, [debt, payments]);

  const isAdminViewer = Boolean(userProfile?.is_admin || userProfile?.is_super_admin);

  const isParticipant = Boolean(
    debt &&
      currentUser &&
      (isAdminViewer ||
        isUserParticipantInDebt(debt, currentUser, userProfile?.secondary_emails || []).isParticipant)
  );

  const isDirectParty = Boolean(
    debt &&
      currentUser &&
      (debt.lender_id === currentUser.id ||
        debt.borrower_id === currentUser.id ||
        debt.created_by === currentUser.id ||
        (debt.lender?.email &&
          currentUser.email &&
          debt.lender.email.toLowerCase() === currentUser.email.toLowerCase()) ||
        (debt.borrower?.email &&
          currentUser.email &&
          debt.borrower.email.toLowerCase() === currentUser.email.toLowerCase()))
  );

  const isGlobalAccessValid = Boolean(
    debt &&
      debt.status !== 'declined' &&
      shareMeta?.globalEnabled === true &&
      Boolean(token) &&
      (!shareMeta.globalToken || token === shareMeta.globalToken)
  );

  const isOutdatedToken = Boolean(
    token && shareMeta?.globalToken && token !== shareMeta.globalToken
  );

  const canViewTransaction = isParticipant || isGlobalAccessValid;

  const handleToggleGlobalShare = async (action: 'enable' | 'disable' | 'regenerate') => {
    if (!debt || !currentUser || !isDirectParty) return;
    setShareLoading(true);
    setFeedbackMessage(null);

    try {
      if (userProfile?.is_isolated && action !== 'disable') {
        throw new Error('Your account is currently restricted from creating public share links.');
      }

      const actorName =
        userProfile?.full_name ||
        currentUser.user_metadata?.full_name ||
        currentUser.email ||
        'A participant';
      const nowIso = new Date().toISOString();
      const debtCurrency = debt.currency || 'inr';

      let nextShareMeta: TransactionShareMetadata;
      if (action === 'enable' || action === 'regenerate') {
        const newToken = generateShareToken('gsh');
        nextShareMeta = {
          globalEnabled: true,
          globalToken: newToken,
          enabledBy: currentUser.id,
          enabledByName: actorName,
          enabledAt: nowIso,
          disabledBy: null,
          disabledByName: null,
          disabledAt: null,
          dismissedAlertBy: [currentUser.id],
          snapshot: {
            updatedAt: nowIso,
            counterpartyNotes: null,
            dueDate: debt.due_date || null,
            settledAt: debt.settled_at || null,
            payments: payments.slice(0, 15).map((p) => ({
              id: p.id,
              amount: Number(p.amount) || 0,
              currency: p.currency || debtCurrency,
              created_at: p.created_at,
              is_verified: p.is_verified !== false,
              verified_at: p.verified_at || null,
              payment_method: p.payment_method || null,
              transaction_ref: p.transaction_ref || null,
              note: null,
            })),
            auditLog: [
              {
                id: `share_${Date.now()}`,
                action: action === 'enable' ? 'global_share_enabled' : 'global_share_regenerated',
                created_at: nowIso,
                details: {
                  by_user_id: currentUser.id,
                  by_name: actorName,
                  actorName,
                },
              },
              ...activityLogs.slice(0, 12).map((a) => ({
                id: a.id,
                action: a.action,
                created_at: a.created_at,
                details: a.details || {},
              })),
            ],
          },
        };
      } else {
        nextShareMeta = {
          globalEnabled: false,
          globalToken: null,
          enabledBy: shareMeta?.enabledBy || null,
          enabledByName: shareMeta?.enabledByName || null,
          enabledAt: shareMeta?.enabledAt || null,
          disabledBy: currentUser.id,
          disabledByName: actorName,
          disabledAt: nowIso,
          dismissedAlertBy: [],
        };
      }

      const updatedNotes = buildDebtNotesWithMetadata(debt, {
        shareMetadata: nextShareMeta,
      });

      const { error: updateError } = await supabase
        .from('debts')
        .update({
          notes: updatedNotes,
          updated_at: nowIso,
        })
        .eq('id', debt.id);

      if (updateError) throw updateError;

      await supabase.from('activity_log').insert({
        user_id: currentUser.id,
        debt_id: debt.id,
        action:
          action === 'enable'
            ? 'global_share_enabled'
            : action === 'regenerate'
            ? 'global_share_regenerated'
            : 'global_share_disabled',
        details: {
          by_user_id: currentUser.id,
          by_name: actorName,
          actorName,
          note:
            action === 'enable'
              ? `Global public link enabled by ${actorName}.`
              : action === 'regenerate'
              ? `Global public link rotated by ${actorName}.`
              : `Global public link turned off by ${actorName}.`,
        },
      });

      setDebt((prev) => (prev ? { ...prev, notes: updatedNotes, updated_at: nowIso } : prev));
      setShareMeta(nextShareMeta);

      if (action === 'disable') {
        setFeedbackMessage({
          type: 'info',
          text: 'Global public link has been turned OFF. Public visitors can no longer view this record.',
        });
        setParams((prev) => ({ ...prev, token: '', mode: 'participants' }));
        router.replace(`/share?id=${debt.id}&mode=participants`);
      } else {
        const origin =
          typeof window !== 'undefined' && window.location.origin
            ? window.location.origin
            : 'https://debt-sync.satya-nayak.dev';
        const newGlobalUrl = `${origin}/share?id=${debt.id}&token=${nextShareMeta.globalToken}`;
        const copied = await copyTextToClipboard(newGlobalUrl);
        if (copied) {
          setCopiedType('global');
          setTimeout(() => setCopiedType(null), 2500);
        }
        setFeedbackMessage({
          type: 'success',
          text:
            action === 'enable'
              ? 'Public link enabled and copied to clipboard!'
              : 'Public link rotated! Previous public links are now inactive.',
        });
        setParams((prev) => ({ ...prev, token: nextShareMeta.globalToken || '', mode: '' }));
        router.replace(`/share?id=${debt.id}&token=${nextShareMeta.globalToken}`);
      }
    } catch (err: unknown) {
      setFeedbackMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not update sharing settings.',
      });
    } finally {
      setShareLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3">
          <div className="w-7 h-7 rounded-full border-2 border-[var(--primary)] border-t-transparent animate-spin" />
          <div className="text-sm text-[var(--on-surface-variant)]">
            Verifying transaction link &amp; access permissions...
          </div>
        </div>
      </div>
    );
  }

  const currentRelativeUrl = `/share?id=${encodeURIComponent(debtId)}${
    mode ? `&mode=${encodeURIComponent(mode)}` : ''
  }${token ? `&token=${encodeURIComponent(token)}` : ''}`;

  if (error || (!debt && (currentUser || (token && mode !== 'participants')))) {
    return (
      <div className="min-h-screen bg-[var(--surface)] flex flex-col">
        <header className="w-full px-4 md:px-8 py-4 border-b border-[var(--outline-variant)]/20 flex items-center justify-between">
          <BrandLogo size="sm" showTagline={false} href="/" />
          <ThemeToggle compact />
        </header>
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="bg-[var(--surface-container-lowest)] p-7 sm:p-8 rounded-2xl border border-[var(--outline-variant)]/30 max-w-md w-full text-center shadow-xl space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center mx-auto text-red-500">
              <span className="material-symbols-outlined text-2xl">error</span>
            </div>
            <h1 className="font-heading text-lg font-bold text-[var(--on-surface)]">
              {error?.includes('No transaction ID')
                ? 'Missing Transaction ID'
                : error?.includes('expired or has been rotated')
                ? 'Link Expired or Rotated'
                : 'Transaction Not Found'}
            </h1>
            <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
              {error?.includes('No transaction ID')
                ? 'No transaction ID or token was found in this link. Make sure the complete URL was copied.'
                : error || 'This transaction link is invalid or the record has been deleted.'}
            </p>
            {error?.includes('No transaction ID') && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!manualInput.trim()) return;
                  const parsed = parseArbitraryShareInput(manualInput.trim());
                  if (parsed.debtId) {
                    setParams(parsed);
                    loadSharedTransaction(parsed.debtId, parsed.token);
                  }
                }}
                className="pt-1 text-left space-y-2"
              >
                <label
                  htmlFor="manual-share-link"
                  className="text-xs font-medium text-[var(--on-surface-variant)] block text-center"
                >
                  Paste a share link or transaction ID
                </label>
                <div className="flex gap-2">
                  <input
                    id="manual-share-link"
                    type="text"
                    value={manualInput}
                    onChange={(e) => setManualInput(e.target.value)}
                    placeholder="https://.../share?id=... or UUID"
                    className="flex-1 min-w-0 bg-[var(--surface-container)] border border-[var(--outline-variant)]/40 rounded-xl px-3 py-2.5 min-h-[44px] text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--on-surface-variant)]/60 focus:outline-none focus:border-[var(--primary)]"
                  />
                  <button
                    type="submit"
                    className="px-4 min-h-[44px] bg-[var(--primary)] text-[var(--on-primary)] rounded-xl text-sm font-bold shrink-0 cursor-pointer hover:opacity-90 transition-opacity"
                  >
                    Open
                  </button>
                </div>
              </form>
            )}
            <div className="pt-2 flex flex-col sm:flex-row gap-2.5 justify-center">
              <Link
                href="/transactions"
                rel="nofollow"
                className="px-5 py-2.5 bg-[var(--primary)] text-[var(--on-primary)] rounded-xl text-sm font-bold inline-flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <span className="material-symbols-outlined text-[16px]">receipt_long</span>
                <span>View Transactions</span>
              </Link>
              <Link
                href="/dash"
                rel="nofollow"
                className="px-5 py-2.5 border border-[var(--outline-variant)]/40 text-[var(--on-surface)] rounded-xl text-sm font-semibold hover:bg-[var(--surface-container)] inline-flex items-center justify-center min-h-[44px]"
              >
                Go to Dashboard
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Verification gate when viewer is neither a participant/admin nor holds a valid public token
  if (!canViewTransaction || !debt) {
    const wasGlobalLinkAttempt = Boolean(token && mode !== 'participants');
    const safeDisabledBy = formatSafeDisplayName(shareMeta?.disabledByName, '');
    const disabledByInfo = safeDisabledBy
      ? `Public sharing was turned off by ${safeDisabledBy}.`
      : 'Public sharing is currently turned OFF for this transaction.';

    return (
      <div className="min-h-screen bg-[var(--surface)] flex flex-col">
        <header className="w-full px-4 md:px-8 py-4 border-b border-[var(--outline-variant)]/20 flex items-center justify-between">
          <BrandLogo size="sm" showTagline={false} href="/" />
          <ThemeToggle compact />
        </header>
        <div className="flex-1 flex items-center justify-center p-4 md:p-6">
          <div className="w-full max-w-md bg-[var(--surface-container-lowest)] rounded-2xl p-6 md:p-8 border border-[var(--outline-variant)]/30 shadow-xl text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-[var(--primary)]/10 border border-[var(--primary)]/20 flex items-center justify-center mx-auto text-[var(--primary)]">
              <span className="material-symbols-outlined text-3xl">
                {isOutdatedToken ? 'update_disabled' : wasGlobalLinkAttempt ? 'link_off' : 'lock'}
              </span>
            </div>

            <div className="space-y-2">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[var(--surface-container-high)] text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]">
                <span className="material-symbols-outlined text-[13px]">verified_user</span>
                <span>
                  {isOutdatedToken
                    ? 'Link Rotated'
                    : wasGlobalLinkAttempt
                    ? 'Public Link Inactive'
                    : 'Participants-Only Link'}
                </span>
              </div>
              <h1 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                {isOutdatedToken
                  ? 'Public Link Rotated or Expired'
                  : wasGlobalLinkAttempt
                  ? 'Public Link Disabled or Expired'
                  : 'Participant Verification Required'}
              </h1>
              <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
                {isOutdatedToken
                  ? 'This link uses an older token that was replaced. If you are a member of this transaction, sign in below to view it.'
                  : wasGlobalLinkAttempt
                  ? `${disabledByInfo} Only participating members (Lender, Borrower, or Split Bill members) can open it.`
                  : 'This link is private and can only be opened by participating members of the agreement.'}
              </p>
            </div>

            {currentUser ? (
              <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-left space-y-1">
                <div className="text-xs font-bold text-red-700 dark:text-red-400 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px]">gpp_maybe</span>
                  <span>Signed-in account is not a participant</span>
                </div>
                <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
                  You are signed in as <strong className="text-[var(--on-surface)]">{currentUser.email}</strong>, which is not listed on this transaction.
                </p>
              </div>
            ) : null}

            <div className="space-y-2.5 pt-1">
              {!currentUser ? (
                <Link
                  href={`/login?next=${encodeURIComponent(currentRelativeUrl)}`}
                  className="w-full py-3 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-95 shadow-md transition-all flex items-center justify-center gap-2 min-h-[44px]"
                >
                  <span className="material-symbols-outlined text-[18px]">login</span>
                  <span>Sign In as Participant</span>
                </Link>
              ) : (
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    type="button"
                    onClick={async () => {
                      await unsubscribeFromPush().catch(() => {});
                      await supabase.auth.signOut();
                      router.push(`/login?next=${encodeURIComponent(currentRelativeUrl)}`);
                    }}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-95 transition-all cursor-pointer min-h-[44px]"
                  >
                    Switch Account
                  </button>
                  <Link
                    href="/dash"
                    rel="nofollow"
                    className="flex-1 py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-sm font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] flex items-center justify-center min-h-[44px]"
                  >
                    Dashboard
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Authorized View (Participant/Admin OR Active Public Link)
  const calc = calculateDebtBalance(debt, payments);
  const effectiveStatus = getEffectiveDebtStatus(debt, payments);
  const debtCurrency = debt.currency || 'inr';
  const splitDetails = parseSplitDetails(debt);
  const cleanCreatorNote = getCleanDebtNotes(debt.notes);

  const isPurged =
    debt.status === 'purged' ||
    debt.lender_id === '00000000-0000-0000-0000-000000000001' ||
    debt.borrower_id === '00000000-0000-0000-0000-000000000001' ||
    (typeof debt.notes === 'string' &&
      (debt.notes.includes('[TRANSACTION PURGED BY ADMIN') ||
        debt.notes.includes('[ADMIN_PURGED:'))) ||
    Boolean(debt.lender?.is_purged) ||
    Boolean(debt.borrower?.is_purged);

  const formatPartyName = (name?: string | null, email?: string | null, fallback = 'Participant') => {
    if (name) {
      if (!isParticipant && name.includes('@')) return maskEmailAddress(name);
      return name;
    }
    if (email) {
      return isParticipant ? email : maskEmailAddress(email);
    }
    return fallback;
  };

  const lenderName =
    debt.lender_id === '00000000-0000-0000-0000-000000000001'
      ? 'Purged Account'
      : formatPartyName(debt.lender?.full_name, debt.lender?.email, 'Lender');

  const borrowerName =
    debt.borrower_id === '00000000-0000-0000-0000-000000000001'
      ? 'Purged Account'
      : formatPartyName(debt.borrower?.full_name, debt.borrower?.email, 'Borrower');

  const lenderEmailDisplay =
    debt.lender_id === '00000000-0000-0000-0000-000000000001'
      ? 'purged-account@debtsync.local'
      : isParticipant
      ? debt.lender?.email
      : maskEmailAddress(debt.lender?.email);

  const borrowerEmailDisplay =
    debt.borrower_id === '00000000-0000-0000-0000-000000000001'
      ? 'purged-account@debtsync.local'
      : isParticipant
      ? debt.borrower?.email
      : maskEmailAddress(debt.borrower?.email);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://debt-sync.satya-nayak.dev';
  const participantShareUrl = `${origin}/share?id=${debt.id}&mode=participants`;
  const activeGlobalToken =
    shareMeta?.globalToken || (isGlobalAccessValid ? token : null);
  const globalShareUrl =
    shareMeta?.globalEnabled && activeGlobalToken
      ? `${origin}/share?id=${debt.id}&token=${activeGlobalToken}`
      : '';

  const copyLink = async (url: string, type: 'participant' | 'global') => {
    const copied = await copyTextToClipboard(url);
    if (copied) {
      setCopiedType(type);
      setTimeout(() => setCopiedType(null), 2500);
    }
  };

  // Preserve mobile share sheet invariant: ALWAYS append \n${url} inside text
  const handleNativeShare = async (url: string, type: 'participant' | 'global') => {
    if (!url) return;
    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        const formattedAmt = formatCurrency(debt.principal, debtCurrency);
        const shareTitle = splitDetails
          ? `DebtSync Split Bill: ${splitDetails.title} (${formattedAmt})`
          : `DebtSync Agreement (${formattedAmt} • ${isPurged ? 'Admin Purged' : debt.status})`;
        const shareText =
          type === 'participant'
            ? `View our transaction record on DebtSync (Restricted to participating members):\n${url}`
            : `View this shared transaction record on DebtSync (${formattedAmt} • ${isPurged ? 'Admin Purged' : debt.status}):\n${url}`;

        await navigator.share({
          title: shareTitle,
          text: shareText,
          url,
        });
        return;
      } catch {}
    }
    copyLink(url, type);
  };

  return (
    <div className="min-h-screen bg-[var(--surface)] text-[var(--on-surface)] flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 backdrop-blur-xl bg-[var(--surface)]/85 border-b border-[var(--outline-variant)]/20 px-4 md:px-8 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <BrandLogo size="sm" showTagline={false} href="/" />
          <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/30 text-[11px] font-semibold text-[var(--on-surface-variant)]">
            <span className="material-symbols-outlined text-[14px] text-[var(--primary)]">
              receipt_long
            </span>
            <span>Shared Receipt</span>
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {currentUser ? (
            <Link
              href={`/transactions?debt=${debt.id}`}
              className="px-3.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 transition-all flex items-center gap-1.5 min-h-[44px]"
            >
              <span className="material-symbols-outlined text-[16px]">open_in_new</span>
              <span>Open in App</span>
            </Link>
          ) : (
            <Link
              href={`/login?next=${encodeURIComponent(currentRelativeUrl)}`}
              className="px-3.5 rounded-xl border border-[var(--primary)]/40 text-[var(--primary)] hover:bg-[var(--primary)]/10 text-xs font-bold transition-all flex items-center gap-1.5 min-h-[44px]"
            >
              <span className="material-symbols-outlined text-[16px]">login</span>
              <span>Sign In</span>
            </Link>
          )}
          <ThemeToggle compact />
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 w-full max-w-3xl mx-auto p-4 md:p-8 space-y-6">
        {/* Outdated Token Warning for Participant */}
        {isParticipant && isOutdatedToken && shareMeta?.globalEnabled && shareMeta?.globalToken && (
          <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-3 text-[var(--on-surface)]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-amber-500 text-[20px] shrink-0 mt-0.5">
                  info
                </span>
                <div>
                  <h2 className="font-heading font-bold text-sm text-amber-700 dark:text-amber-400">
                    Older rotated link token
                  </h2>
                  <p className="text-xs text-[var(--on-surface-variant)] mt-0.5 leading-relaxed">
                    You can view this record as a verified participant, but token{' '}
                    <code className="font-mono bg-[var(--surface-container-high)] px-1 py-0.5 rounded text-[11px]">
                      {token}
                    </code>{' '}
                    was replaced for public viewers.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => copyLink(globalShareUrl, 'global')}
                className="px-3.5 rounded-xl bg-amber-500 text-black text-xs font-bold hover:bg-amber-400 flex items-center justify-center gap-1.5 cursor-pointer min-h-[44px] shrink-0 transition-colors"
              >
                <span className="material-symbols-outlined text-[15px]">
                  {copiedType === 'global' ? 'check' : 'content_copy'}
                </span>
                <span>{copiedType === 'global' ? 'Copied!' : 'Copy Active Link'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Access Mode & Privacy Banner */}
        {isParticipant ? (
          <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <span className="material-symbols-outlined text-emerald-500 text-[20px] shrink-0 mt-0.5">
                  verified_user
                </span>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-heading font-bold text-sm text-[var(--on-surface)]">
                      {isAdminViewer && !isDirectParty ? 'Admin Audit View' : 'Verified Participant View'}
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                      {isDirectParty ? 'Direct Party' : isAdminViewer ? 'Admin' : 'Split Member'}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                    Signed in as <strong>{currentUser?.email}</strong>. Full unmasked ledger details visible.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                <button
                  type="button"
                  onClick={() => copyLink(participantShareUrl, 'participant')}
                  className="px-3 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] text-xs font-bold text-[var(--on-surface)] flex items-center gap-1.5 cursor-pointer min-h-[44px]"
                >
                  <span className="material-symbols-outlined text-[16px]">
                    {copiedType === 'participant' ? 'check' : 'group'}
                  </span>
                  <span>{copiedType === 'participant' ? 'Copied!' : 'Copy Participant Link'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleNativeShare(participantShareUrl, 'participant')}
                  aria-label="Share participant link"
                  className="w-11 h-11 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] text-[var(--on-surface)] transition-colors cursor-pointer flex items-center justify-center"
                  title="Share participant link"
                >
                  <span className="material-symbols-outlined text-[18px]">ios_share</span>
                </button>
              </div>
            </div>

            {/* Public Link Controls */}
            {shareMeta?.globalEnabled ? (
              <div className="p-3 rounded-xl bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2">
                  <span className="material-symbols-outlined text-[var(--on-surface-variant)] text-[18px] shrink-0 mt-0.5">
                    public
                  </span>
                  <div>
                    <div className="font-heading font-bold text-xs text-[var(--on-surface)] flex items-center gap-1.5">
                      <span>Public Link Enabled</span>
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 text-[var(--on-surface-variant)]">
                        Read-Only
                      </span>
                    </div>
                    <p className="text-xs text-[var(--on-surface-variant)]">
                      Enabled by <strong>{formatSafeDisplayName(shareMeta.enabledByName)}</strong>. Emails are masked and notes hidden for public viewers.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {globalShareUrl && (
                    <>
                      <button
                        type="button"
                        onClick={() => copyLink(globalShareUrl, 'global')}
                        className="px-3 rounded-xl bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/40 text-[var(--on-surface)] text-xs font-bold hover:bg-[var(--surface-container-highest)] cursor-pointer min-h-[44px] flex items-center gap-1.5"
                      >
                        <span className="material-symbols-outlined text-[15px]">
                          {copiedType === 'global' ? 'check' : 'content_copy'}
                        </span>
                        <span>{copiedType === 'global' ? 'Copied!' : 'Copy Public Link'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNativeShare(globalShareUrl, 'global')}
                        aria-label="Share public link"
                        className="w-11 h-11 rounded-xl border border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container-highest)] text-[var(--on-surface)] transition-colors cursor-pointer flex items-center justify-center"
                        title="Share public link"
                      >
                        <span className="material-symbols-outlined text-[18px]">ios_share</span>
                      </button>
                    </>
                  )}
                  {isDirectParty && (
                    <button
                      type="button"
                      onClick={() => handleToggleGlobalShare('disable')}
                      disabled={shareLoading}
                      className="px-3.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-700 dark:text-red-400 hover:bg-red-500/25 text-xs font-bold cursor-pointer disabled:opacity-50 min-h-[44px]"
                    >
                      {shareLoading ? 'Disabling...' : 'Turn Off'}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              isDirectParty &&
              debt.status !== 'declined' && (
                <div className="pt-2 border-t border-[var(--outline-variant)]/15 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span className="text-xs text-[var(--on-surface-variant)] flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-[16px]">lock</span>
                    <span>Public sharing is OFF (participants only)</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleToggleGlobalShare('enable')}
                    disabled={shareLoading}
                    className="px-3.5 rounded-xl border border-[var(--outline-variant)]/40 text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 self-start sm:self-auto min-h-[44px]"
                  >
                    <span className="material-symbols-outlined text-[15px]">public</span>
                    <span>{shareLoading ? 'Enabling...' : 'Enable Public Link'}</span>
                  </button>
                </div>
              )
            )}

            {feedbackMessage && (
              <div
                className={`p-3 rounded-xl text-xs font-medium ${
                  feedbackMessage.type === 'success'
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
                    : feedbackMessage.type === 'error'
                    ? 'bg-red-500/10 text-[var(--error)] border border-red-500/20'
                    : 'bg-[var(--surface-container)] text-[var(--on-surface-variant)] border border-[var(--outline-variant)]/30'
                }`}
              >
                {feedbackMessage.text}
              </div>
            )}
          </div>
        ) : (
          <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="material-symbols-outlined text-[var(--on-surface-variant)] text-[18px] shrink-0 mt-0.5">
                public
              </span>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-heading font-bold text-sm text-[var(--on-surface)]">
                    Shared Transaction Summary
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[var(--surface-container-high)] border border-[var(--outline-variant)]/25 text-[var(--on-surface-variant)]">
                    Public • Read-Only
                  </span>
                </div>
                <p className="text-xs text-[var(--on-surface-variant)] mt-0.5">
                  Shared by <strong>{formatSafeDisplayName(shareMeta?.enabledByName)}</strong>. Emails are masked and private notes hidden.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0 self-start sm:self-center flex-wrap">
              {globalShareUrl && (
                <button
                  type="button"
                  onClick={() => handleNativeShare(globalShareUrl, 'global')}
                  className="px-3.5 rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/40 text-xs font-bold text-[var(--on-surface)] hover:bg-[var(--surface-container)] min-h-[44px] flex items-center gap-1.5 cursor-pointer"
                  title="Share receipt link"
                >
                  <span className="material-symbols-outlined text-[16px]">share</span>
                  <span>Share</span>
                </button>
              )}
              <Link
                href={`/login?next=${encodeURIComponent(currentRelativeUrl)}`}
                className="px-3.5 rounded-xl bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/40 text-xs font-bold text-[var(--on-surface)] hover:bg-[var(--surface-container)] min-h-[44px] flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                  manage_accounts
                </span>
                <span>Participant Sign In</span>
              </Link>
            </div>
          </div>
        )}

        {/* Administrative Purge Notification Banner */}
        {isPurged && (
          <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="material-symbols-outlined text-red-500 text-[22px] mt-0.5 shrink-0">
                admin_panel_settings
              </span>
              <div>
                <div className="font-heading font-bold text-sm text-red-700 dark:text-red-400 flex items-center gap-2">
                  <span>Admin Purged</span>
                </div>
                <p className="text-xs text-red-700/90 dark:text-red-300/90 mt-1 leading-relaxed">
                  This transaction was purged by an administrator following account termination. Contact{' '}
                  <a
                    href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${debt.id}`}
                    className="font-bold underline hover:opacity-80"
                  >
                    support@satya-nayak.dev
                  </a>{' '}
                  for questions.
                </p>
              </div>
            </div>
            <a
              href={`mailto:support@satya-nayak.dev?subject=Support%20Inquiry%20-%20Purged%20Transaction%20${debt.id}`}
              className="px-3.5 rounded-xl border border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300 text-xs font-bold hover:bg-red-500/25 transition-colors shrink-0 flex items-center gap-1.5 self-start sm:self-center min-h-[44px]"
            >
              <span className="material-symbols-outlined text-[15px]">mail</span>
              <span>Contact Support</span>
            </a>
          </div>
        )}

        {/* Main Transaction Card */}
        <div className="bg-[var(--surface-container-lowest)] rounded-2xl border border-[var(--outline-variant)]/30 shadow-xl p-5 md:p-7 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[var(--outline-variant)]/20">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-[var(--on-surface-variant)] font-semibold">
                Shared Agreement &amp; Receipt
              </div>
              <h1 className="font-heading text-lg md:text-xl font-bold text-[var(--on-surface)] mt-0.5">
                {splitDetails ? `Split Bill: ${splitDetails.title}` : 'Peer-to-Peer Agreement'}
              </h1>
            </div>
            <span
              className={`px-3 py-1 rounded-full text-xs font-bold capitalize ${
                isPurged
                  ? 'bg-red-500/15 text-red-700 dark:text-red-400 border border-red-500/30'
                  : effectiveStatus === 'active'
                  ? 'bg-[var(--primary)]/12 text-[var(--primary)]'
                  : effectiveStatus === 'pending'
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : effectiveStatus === 'settled'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-red-500/15 text-red-700 dark:text-red-400'
              }`}
            >
              {isPurged ? 'Admin Purged' : effectiveStatus}
            </span>
          </div>

          {/* Parties */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20">
            <div className="flex items-center gap-3">
              <Avatar src={debt.lender?.avatar_url} name={lenderName} size="md" />
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-wider text-[var(--primary)] font-bold">
                  Lender
                </div>
                <div className="font-heading font-bold text-sm text-[var(--on-surface)] truncate">
                  {lenderName}
                </div>
                <div className="text-xs text-[var(--on-surface-variant)] truncate">
                  {lenderEmailDisplay}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 sm:border-l border-[var(--outline-variant)]/20 sm:pl-4">
              <Avatar src={debt.borrower?.avatar_url} name={borrowerName} size="md" />
              <div className="min-w-0">
                <div className="text-[11px] uppercase tracking-wider text-amber-600 dark:text-amber-400 font-bold">
                  Borrower
                </div>
                <div className="font-heading font-bold text-sm text-[var(--on-surface)] truncate">
                  {borrowerName}
                </div>
                <div className="text-xs text-[var(--on-surface-variant)] truncate">
                  {borrowerEmailDisplay}
                </div>
              </div>
            </div>
          </div>

          {/* Financial Figures */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-[var(--surface-container)]">
              <div className="text-[11px] font-semibold uppercase text-[var(--on-surface-variant)]">
                Principal
              </div>
              <div className="font-numeric-ticker text-base font-bold text-[var(--on-surface)] mt-1">
                {formatCurrency(debt.principal, debtCurrency)}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--surface-container)]">
              <div className="text-[11px] font-semibold uppercase text-[var(--on-surface-variant)]">
                Interest
              </div>
              <div className="font-numeric-ticker text-base font-bold text-[var(--secondary)] mt-1">
                +{formatCurrency(calc.totalAccruedInterest, debtCurrency)}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--surface-container)]">
              <div className="text-[11px] font-semibold uppercase text-[var(--on-surface-variant)]">
                Verified Paid
              </div>
              <div className="font-numeric-ticker text-base font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                -{formatCurrency(calc.totalPaid, debtCurrency)}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[var(--primary)]/10 border border-[var(--primary)]/25">
              <div className="text-[11px] uppercase text-[var(--primary)] font-bold">
                Remaining
              </div>
              <div className="font-numeric-ticker text-base font-bold text-[var(--primary)] mt-1">
                {isPurged ? (
                  <span className="text-red-500 line-through text-sm font-sans">Purged</span>
                ) : debt.status === 'declined' ? (
                  <span className="text-red-500 line-through text-sm font-sans">Void</span>
                ) : (
                  formatCurrency(calc.currentBalance, debtCurrency)
                )}
              </div>
            </div>
          </div>

          {/* Terms Metadata */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--on-surface-variant)] px-1">
            <div>
              Terms:{' '}
              <strong className="text-[var(--on-surface)]">
                {debt.interest_type === 'none'
                  ? '0% Interest-Free'
                  : `${debt.interest_rate}% ${debt.interest_type} (${debt.compound_freq || 'monthly'})`}
              </strong>
            </div>
            <div>
              Created:{' '}
              <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                {new Date(debt.created_at).toLocaleDateString('en-IN', {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </strong>
            </div>
            {debt.due_date && (
              <div>
                Due:{' '}
                <strong className="font-mono tabular-nums text-[var(--on-surface)]">
                  {new Date(debt.due_date).toLocaleDateString('en-IN', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                </strong>
              </div>
            )}
          </div>

          {/* Split Bill Breakdown */}
          {splitDetails && (
            <div className="p-4 rounded-xl bg-[var(--primary)]/5 border border-[var(--primary)]/20 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-9 h-9 rounded-lg bg-[var(--primary)]/15 flex items-center justify-center text-[var(--primary)]">
                    <span className="material-symbols-outlined text-[18px]">call_split</span>
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-heading font-bold text-sm text-[var(--on-surface)]">
                        {splitDetails.title}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-bold uppercase">
                        {splitDetails.splitMode === 'equal' ? 'Equal Split' : 'Custom Split'}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--on-surface-variant)]">
                      Split across {splitDetails.participants.length} people
                    </div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase font-semibold text-[var(--on-surface-variant)]">
                    Total Bill
                  </div>
                  <div className="font-numeric-ticker text-sm font-bold text-[var(--primary)]">
                    {formatCurrency(splitDetails.totalAmount, splitDetails.currency || debtCurrency)}
                  </div>
                </div>
              </div>

              {splitDetails.participants.length > 0 && (
                <div className="pt-2 border-t border-[var(--outline-variant)]/15 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--on-surface-variant)]">
                    Participants ({splitDetails.participants.length})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {splitDetails.participants.map((part, idx) => {
                      const partNameDisplay =
                        !isParticipant && part.name?.includes('@')
                          ? maskEmailAddress(part.name)
                          : part.name;
                      return (
                        <div
                          key={`${part.userId}-${idx}`}
                          className="flex items-center justify-between px-3 py-2 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/20 text-xs"
                        >
                          <div className="flex items-center gap-1.5 truncate pr-2">
                            <span className="material-symbols-outlined text-[14px] text-[var(--primary)]">
                              {part.isPayer ? 'stars' : 'person'}
                            </span>
                            <span className="font-medium text-[var(--on-surface)] truncate">
                              {partNameDisplay} {part.isPayer ? '(Payer)' : ''}
                            </span>
                          </div>
                          <span className="font-numeric-ticker font-bold text-[var(--primary)] shrink-0">
                            {formatCurrency(part.shareAmount, splitDetails.currency || debtCurrency)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Agreement Notes (Participants / Admin only) */}
          {isParticipant && (
            <div className="space-y-3">
              <h2 className="font-heading font-bold text-sm text-[var(--on-surface)]">
                Agreement Notes
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20">
                  <div className="text-[11px] uppercase text-[var(--primary)] font-bold mb-1">
                    Creator&apos;s Note
                  </div>
                  <p className="text-xs text-[var(--on-surface)] whitespace-pre-wrap leading-relaxed">
                    {cleanCreatorNote || (
                      <span className="italic text-[var(--on-surface-variant)]">No note added.</span>
                    )}
                  </p>
                </div>

                <div className="p-3.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20">
                  <div className="text-[11px] uppercase text-[var(--secondary)] font-bold mb-1">
                    Counterparty&apos;s Note
                  </div>
                  <p className="text-xs text-[var(--on-surface)] whitespace-pre-wrap leading-relaxed">
                    {debt.counterparty_notes || (
                      <span className="italic text-[var(--on-surface-variant)]">No note added.</span>
                    )}
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Repayment History */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-heading font-bold text-sm text-[var(--on-surface)]">
                Repayment History
              </h2>
              <span className="text-xs text-[var(--on-surface-variant)]">
                {payments.length} record(s)
              </span>
            </div>

            {payments.length === 0 ? (
              <div className="p-4 rounded-xl border border-[var(--outline-variant)]/20 text-center text-xs text-[var(--on-surface-variant)]">
                No repayments recorded yet.
              </div>
            ) : (
              <div className="space-y-2">
                {payments.map((p) => {
                  const isVerified = p.is_verified !== false;
                  const cleanPaymentNote = getCleanDebtNotes(p.note);
                  return (
                    <div
                      key={p.id}
                      className="p-3.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-numeric-ticker font-bold text-sm text-[var(--on-surface)]">
                            {formatCurrency(p.amount, debtCurrency)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              isVerified
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                                : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {isVerified ? 'Verified' : 'Pending'}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--on-surface-variant)]">
                          Paid on{' '}
                          <span className="font-mono tabular-nums">
                            {new Date(p.created_at).toLocaleString()}
                          </span>
                        </div>
                        {isParticipant && cleanPaymentNote && (
                          <p className="text-xs text-[var(--on-surface)] italic">
                            &ldquo;{cleanPaymentNote}&rdquo;
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Chronological Audit Trail */}
          <div className="space-y-3">
            <h2 className="font-heading font-bold text-sm text-[var(--on-surface)]">
              Activity Timeline
            </h2>

            {activityLogs.length === 0 ? (
              <div className="p-4 rounded-xl border border-[var(--outline-variant)]/20 text-center text-xs text-[var(--on-surface-variant)]">
                No activity events logged yet.
              </div>
            ) : (
              <div className="relative pl-6 space-y-4 before:content-[''] before:absolute before:left-2 before:top-2 before:bottom-2 before:w-0.5 before:bg-[var(--outline-variant)]/30">
                {activityLogs.map((log) => {
                  let dotColor = 'bg-[var(--outline)]';
                  let title = log.action;
                  const rawActor =
                    typeof log.details?.actorName === 'string'
                      ? log.details.actorName
                      : typeof log.details?.by_name === 'string'
                        ? log.details.by_name
                        : 'Participant';
                  const actor = !isParticipant ? formatSafeDisplayName(rawActor) : rawActor;
                  const logNote = typeof log.details?.note === 'string' ? log.details.note : '';

                  if (log.action === 'payment_made') {
                    dotColor = 'bg-[var(--secondary)]';
                    title = 'Payment Recorded';
                  } else if (log.action === 'repayment_reported') {
                    dotColor = 'bg-amber-500';
                    title = 'Repayment Reported';
                  } else if (log.action === 'payment_verified') {
                    dotColor = 'bg-emerald-500';
                    title = 'Repayment Verified by Lender';
                  } else if (log.action === 'payment_disputed') {
                    dotColor = 'bg-red-500';
                    title = 'Repayment Disputed';
                  } else if (log.action === 'creator_note_updated') {
                    dotColor = 'bg-[var(--primary)]';
                    title = 'Creator Note Updated';
                  } else if (log.action === 'counterparty_note_updated') {
                    dotColor = 'bg-[var(--secondary)]';
                    title = 'Counterparty Note Updated';
                  } else if (log.action === 'debt_created') {
                    dotColor = 'bg-[var(--primary)]';
                    title = 'Agreement Created';
                  } else if (log.action === 'debt_pending_edited') {
                    dotColor = 'bg-amber-500';
                    title = 'Pending Agreement Edited';
                  } else if (log.action === 'debt_accepted') {
                    dotColor = 'bg-emerald-500';
                    title = 'Agreement Accepted';
                  } else if (log.action === 'debt_declined') {
                    dotColor = 'bg-red-500';
                    title = 'Agreement Declined';
                  } else if (log.action === 'debt_settled') {
                    dotColor = 'bg-emerald-500';
                    title = 'Agreement Settled';
                  } else if (log.action === 'global_share_enabled') {
                    dotColor = 'bg-[var(--outline)]';
                    title = `Public Link Enabled by ${actor}`;
                  } else if (log.action === 'global_share_disabled') {
                    dotColor = 'bg-[var(--outline)]';
                    title = `Public Link Disabled by ${actor}`;
                  } else if (log.action === 'global_share_regenerated') {
                    dotColor = 'bg-[var(--outline)]';
                    title = `Public Link Rotated by ${actor}`;
                  }

                  return (
                    <div key={log.id} className="relative">
                      <div
                        className={`absolute -left-[23px] top-1 w-2.5 h-2.5 rounded-full ${dotColor} ring-4 ring-[var(--surface-container-lowest)]`}
                      />
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                        <div className="font-heading font-semibold text-xs text-[var(--on-surface)]">
                          {title}
                        </div>
                        <div className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)]">
                          {new Date(log.created_at).toLocaleString()}
                        </div>
                      </div>
                      {isParticipant && logNote && (
                        <p className="text-xs text-[var(--on-surface-variant)] mt-0.5 leading-relaxed">
                          {logNote}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

export default function ShareTransactionPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--surface)] flex items-center justify-center">
          <div className="text-sm text-[var(--on-surface-variant)]">
            Loading shared receipt...
          </div>
        </div>
      }
    >
      <ShareTransactionContent />
    </Suspense>
  );
}
