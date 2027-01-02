'use client';

import React, { useState, useEffect, useRef, useMemo, useSyncExternalStore, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import type { Debt, DebtEditSuggestion } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import { calculateDebtBalance } from '@/lib/utils/interest';
import { Avatar } from '@/components/ui/Avatar';
import { BrandLogo } from '@/components/ui/BrandLogo';
import { ThemeToggle } from '@/components/ui/ThemeToggle';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { respondToDebtAgreement } from '@/lib/utils/debt-acceptance';
import { unsubscribeFromPush } from '@/lib/utils/push-notifications';
import { parseSplitDetails, getCleanDebtNotes, isUserParticipantInDebt } from '@/lib/utils/split-bills';
import { isMissingMigrationError } from '@/lib/utils/debt-edit-suggestions';
import { triggerHaptic } from '@/lib/utils/haptics';

const SuggestDebtEditModal = dynamic(
  () => import('@/components/debts/SuggestDebtEditModal').then((m) => m.SuggestDebtEditModal),
  { ssr: false }
);

function extractAcceptDebtId(searchParams: URLSearchParams | null, includeWindow = false): string {
  let id = '';

  const scan = (params: URLSearchParams) => {
    if (!id) {
      id = (
        params.get('token') ||
        params.get('amp;token') ||
        params.get('id') ||
        params.get('amp;id') ||
        params.get('debt') ||
        params.get('amp;debt') ||
        params.get('debt_id') ||
        params.get('amp;debt_id') ||
        params.get('debtId') ||
        params.get('amp;debtId') ||
        ''
      ).trim();
    }
  };

  if (searchParams) {
    scan(searchParams);
  }

  if (includeWindow && !id && typeof window !== 'undefined') {
    if (window.location.search) {
      try {
        scan(new URLSearchParams(window.location.search));
      } catch {}
    }

    if (!id) {
      try {
        const fullHref = decodeURIComponent(window.location.href);
        const urlObj = new URL(fullHref, window.location.origin);
        scan(urlObj.searchParams);

        if (!id) {
          const match = fullHref.match(
            /(?:[?&#]|(?:&amp;))(?:token|id|debt|debt_id|debtId)=([0-9a-f-]{36}|[a-zA-Z0-9_-]+)/i
          );
          if (match) id = match[1].trim();
        }
      } catch {}
    }

    if (!id && window.location.hash) {
      try {
        const hashParams = new URLSearchParams(window.location.hash.replace(/^[#?]+/, ''));
        scan(hashParams);
      } catch {}
    }

    if (!id) {
      const match = window.location.pathname.match(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
      );
      if (match) id = match[0];
    }
  }

  return id;
}

function AcceptHeader() {
  return (
    <header className="w-full px-4 md:px-8 py-3.5 border-b border-[var(--outline-variant)]/20 flex items-center justify-between bg-[var(--surface)]/90 backdrop-blur-md">
      <BrandLogo size="sm" showTagline={false} href="/" />
      <ThemeToggle compact />
    </header>
  );
}

const emptySubscribe = () => () => {};

function AcceptDebtContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  // Resolve window fallback only after hydration without setState in useEffect
  const isClient = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const debtId = useMemo(
    () => extractAcceptDebtId(searchParams, isClient),
    [searchParams, isClient]
  );
  const paramsReady = isClient;

  const [nowMs] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [debt, setDebt] = useState<Debt | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [secondaryEmails, setSecondaryEmails] = useState<string[]>([]);
  const [isAdminUser, setIsAdminUser] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [myLatestSuggestion, setMyLatestSuggestion] = useState<DebtEditSuggestion | null>(null);
  const [isSuggestEditOpen, setIsSuggestEditOpen] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const redirectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (redirectTimerRef.current) {
        clearTimeout(redirectTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!paramsReady) return;

    async function loadDebt() {
      if (!debtId) {
        setError('No agreement token or ID was provided in this link.');
        setLoading(false);
        return;
      }

      setLoading(true);
      setError('');
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        setCurrentUser(user);

        if (user) {
          await claimUserProfile(user);
          const { data: profileRow } = await supabase
            .from('profiles')
            .select('secondary_emails, is_admin, is_super_admin')
            .eq('id', user.id)
            .maybeSingle();
          if (profileRow) {
            setSecondaryEmails(profileRow.secondary_emails || []);
            setIsAdminUser(Boolean(profileRow.is_admin || profileRow.is_super_admin));
          }
        }

        let loadedDebt: Debt | null = null;

        // 1. Try secure RPC (supports unauthenticated preview & handles optional p_share_token gracefully)
        try {
          let rpcRes = await supabase.rpc('get_debt_for_acceptance', {
            p_debt_id: debtId,
            p_share_token: null,
          });
          if (
            rpcRes.error &&
            (rpcRes.error.code === 'PGRST202' ||
              rpcRes.error.code === '42883' ||
              rpcRes.error.code === '42703')
          ) {
            rpcRes = await supabase.rpc('get_debt_for_acceptance', {
              p_debt_id: debtId,
            });
          }

          if (!rpcRes.error && rpcRes.data && rpcRes.data.length > 0) {
            const d = rpcRes.data[0];
            loadedDebt = {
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

        if (!loadedDebt) {
          // 2. Direct table query fallback (authenticated)
          const { data, error: debtError } = await supabase
            .from('debts')
            .select(`
              *,
              lender:profiles!debts_lender_id_fkey(id, email, full_name, avatar_url),
              borrower:profiles!debts_borrower_id_fkey(id, email, full_name, avatar_url)
            `)
            .eq('id', debtId)
            .single();

          if (debtError) {
            if (!user) {
              setError('');
            } else {
              throw debtError;
            }
          } else {
            loadedDebt = data;
          }
        }

        if (loadedDebt) {
          setDebt(loadedDebt);
        }

        // Load latest edit suggestion status for logged-in user on pending debt (graceful if migration 033 missing)
        if (user && loadedDebt && loadedDebt.status === 'pending') {
          try {
            const { data: sugRows, error: sugErr } = await supabase
              .from('debt_edit_suggestions')
              .select('*')
              .eq('debt_id', loadedDebt.id)
              .eq('suggested_by', user.id)
              .order('created_at', { ascending: false })
              .limit(1);
            if (sugErr) {
              if (isMissingMigrationError(sugErr)) {
                setMyLatestSuggestion(null);
              }
            } else {
              setMyLatestSuggestion(
                ((sugRows ?? [])[0] as DebtEditSuggestion | undefined) || null
              );
            }
          } catch {
            setMyLatestSuggestion(null);
          }
        } else {
          setMyLatestSuggestion(null);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Could not load agreement details.');
      } finally {
        setLoading(false);
      }
    }

    loadDebt();
  }, [paramsReady, debtId, supabase, reloadTick]);

  const nextParam = encodeURIComponent(`/accept?token=${debtId}`);

  const handleDecision = async (decision: 'active' | 'declined') => {
    if (!debt) return;
    setActionLoading(true);
    setError('');
    setMessage('');

    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.push(`/login?next=${nextParam}`);
        return;
      }

      await claimUserProfile(user);
      await respondToDebtAgreement(supabase, debt.id, decision);

      setMessage(
        decision === 'active'
          ? 'Agreement accepted! Redirecting to your dashboard...'
          : 'Agreement declined. Redirecting...'
      );

      redirectTimerRef.current = setTimeout(() => {
        router.push('/dash');
      }, 1500);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[var(--surface)] flex flex-col">
        <AcceptHeader />
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="text-sm text-[var(--on-surface-variant)] flex items-center gap-2.5">
            <div className="w-5 h-5 rounded-full border-2 border-[var(--primary)] border-t-transparent animate-spin" />
            <span>Loading agreement details...</span>
          </div>
        </div>
      </div>
    );
  }

  if (error || (!debt && currentUser)) {
    return (
      <div className="min-h-screen bg-[var(--surface)] flex flex-col">
        <AcceptHeader />
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="bg-[var(--surface-container-lowest)] p-8 rounded-2xl border border-[var(--outline-variant)]/30 max-w-md w-full text-center shadow-xl space-y-4">
            <span className="material-symbols-outlined text-4xl text-[var(--error)]">
              error_outline
            </span>
            <h1 className="font-heading text-lg font-bold text-[var(--on-surface)]">
              Agreement Not Found
            </h1>
            <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
              {error || 'This agreement could not be loaded or may have been removed.'}
            </p>
            <Link
              href="/dash"
              rel="nofollow"
              className="inline-flex items-center justify-center min-h-[44px] px-5 bg-[var(--primary)] text-[var(--on-primary)] rounded-xl text-sm font-bold hover:opacity-90 transition-opacity"
            >
              Go to Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Unauthenticated gate with BOTH Sign In + Create Free Account CTAs and friendly preview
  if (!currentUser) {
    const isBorrowerCreator = Boolean(debt?.created_by && debt.created_by === debt.borrower_id);
    const previewParty = debt ? (isBorrowerCreator ? debt.borrower : debt.lender) : null;
    const rawPreviewName = previewParty?.full_name || '';
    const previewCreatorName = rawPreviewName && !rawPreviewName.includes('@') ? rawPreviewName : 'A friend';

    return (
      <div className="min-h-screen bg-[var(--surface)] flex flex-col">
        <AcceptHeader />
        <div className="flex-1 flex items-center justify-center p-4 md:p-6">
          <div className="w-full max-w-md bg-[var(--surface-container-lowest)] rounded-2xl p-6 md:p-8 border border-[var(--outline-variant)]/35 shadow-xl text-center space-y-5">
            {debt ? (
              <div className="space-y-3">
                <Avatar
                  src={previewParty?.avatar_url}
                  name={previewCreatorName}
                  size="lg"
                  className="mx-auto shadow-sm"
                />
                <div>
                  <h1 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                    Review Shared Agreement
                  </h1>
                  <p className="text-sm text-[var(--on-surface-variant)] mt-1">
                    <strong className="text-[var(--on-surface)]">{previewCreatorName}</strong> shared a{' '}
                    <strong className="font-numeric-ticker text-[var(--primary)]">
                      {formatCurrency(debt.principal, debt.currency || 'inr')}
                    </strong>{' '}
                    record with you.
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="w-12 h-12 rounded-2xl bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center mx-auto">
                  <span className="material-symbols-outlined text-2xl">handshake</span>
                </div>
                <h1 className="font-heading text-xl font-bold text-[var(--on-surface)]">
                  Sign In to Review Agreement
                </h1>
              </div>
            )}

            <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed">
              Sign in or create a free DebtSync account with your participating email address to view full details and accept or decline.
            </p>

            <div className="space-y-2.5 pt-1">
              <Link
                href={`/login?next=${nextParam}`}
                className="w-full min-h-[44px] inline-flex items-center justify-center py-3 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-95 shadow-md transition-all"
              >
                Sign In to Review &amp; Accept
              </Link>
              <Link
                href={`/signup?next=${nextParam}`}
                className="w-full min-h-[44px] inline-flex items-center justify-center py-3 px-4 rounded-xl border border-[var(--outline-variant)]/45 text-[var(--on-surface)] text-sm font-semibold hover:bg-[var(--surface-container)] transition-colors"
              >
                Create Free Account
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!debt) return null;

  const isParticipant =
    isAdminUser || isUserParticipantInDebt(debt, currentUser, secondaryEmails).isParticipant;

  if (!isParticipant) {
    return (
      <div className="min-h-screen bg-[var(--surface)] flex flex-col">
        <AcceptHeader />
        <div className="flex-1 flex items-center justify-center p-4 md:p-6">
          <div className="w-full max-w-md bg-[var(--surface-container-lowest)] rounded-2xl p-6 md:p-8 border border-[var(--outline-variant)]/30 shadow-xl text-center space-y-4">
            <span className="material-symbols-outlined text-4xl text-[var(--error)]">lock</span>
            <h1 className="font-heading text-xl font-bold text-[var(--on-surface)]">
              Participant Access Only
            </h1>
            <p className="text-sm text-[var(--on-surface-variant)] leading-relaxed">
              You are signed in as <strong className="text-[var(--on-surface)]">{currentUser.email}</strong>, which is not a participating party on this agreement.
            </p>
            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              <button
                type="button"
                onClick={async () => {
                  await unsubscribeFromPush().catch(() => {});
                  await supabase.auth.signOut();
                  router.push(`/login?next=${nextParam}`);
                }}
                className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-95 cursor-pointer"
              >
                Switch Account
              </button>
              <Link
                href="/dash"
                rel="nofollow"
                className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-[var(--on-surface)] text-sm font-semibold hover:bg-[var(--surface-container)] flex items-center justify-center"
              >
                Dashboard
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const isBorrowerCreator = Boolean(debt.created_by && debt.created_by === debt.borrower_id);
  const creatorParty = isBorrowerCreator ? debt.borrower : debt.lender;
  const creatorName = creatorParty?.full_name || creatorParty?.email || 'Counterparty';
  const isCurrentUserCreator = Boolean(
    currentUser && debt.created_by && debt.created_by === currentUser.id
  );
  const daysAgo = Math.max(
    0,
    Math.floor((nowMs - new Date(debt.created_at).getTime()) / (1000 * 60 * 60 * 24))
  );
  const split = parseSplitDetails(debt);
  const cleanNote = getCleanDebtNotes(debt.notes);
  const accruedCalc =
    daysAgo > 0 && debt.interest_type !== 'none' ? calculateDebtBalance(debt, []) : null;

  return (
    <div className="min-h-screen bg-[var(--surface)] flex flex-col">
      <AcceptHeader />
      <div className="flex-1 flex items-center justify-center p-4 md:p-6">
        <div className="w-full max-w-lg bg-[var(--surface-container-lowest)] rounded-2xl p-6 md:p-8 border border-[var(--outline-variant)]/35 shadow-xl">
          <div className="text-center mb-6">
            <Avatar
              src={creatorParty?.avatar_url}
              name={creatorName}
              size="lg"
              className="mx-auto mb-3 shadow-md"
            />
            <h1 className="font-heading text-xl md:text-2xl font-bold text-[var(--on-surface)]">
              Review Agreement
            </h1>
            <p className="text-sm text-[var(--on-surface-variant)] mt-1">
              {isCurrentUserCreator ? (
                <span>You recorded this agreement and are waiting for confirmation.</span>
              ) : (
                <span>
                  <strong className="text-[var(--on-surface)]">{creatorName}</strong> recorded a shared agreement with you.
                </span>
              )}
            </p>
          </div>

          {message && (
            <div className="mb-5 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-sm text-center font-medium">
              {message}
            </div>
          )}

          <div className="p-5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/25 space-y-4 mb-6">
            <div className="flex justify-between items-baseline gap-2">
              <span className="text-xs uppercase tracking-wider text-[var(--on-surface-variant)] font-semibold">
                Principal Amount
              </span>
              <span className="font-numeric-ticker text-2xl font-bold text-[var(--primary)]">
                {formatCurrency(debt.principal, debt.currency || 'inr')}
              </span>
            </div>

            <div className="space-y-2.5 text-sm pt-3 border-t border-[var(--outline-variant)]/15">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--on-surface-variant)]">Interest Type</span>
                <span className="font-semibold text-[var(--on-surface)]">
                  {debt.interest_type === 'none'
                    ? '0% (Interest-Free)'
                    : debt.interest_type === 'simple'
                    ? 'Simple APR'
                    : `Compound (${debt.compound_freq || 'monthly'})`}
                </span>
              </div>

              {debt.interest_type !== 'none' && (
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--on-surface-variant)]">Annual Rate (APR)</span>
                  <span className="font-numeric-ticker font-bold text-[var(--secondary)]">
                    {debt.interest_rate}%
                  </span>
                </div>
              )}

              <div className="flex justify-between items-center gap-2">
                <span className="text-[var(--on-surface-variant)]">Start Date</span>
                <span className="text-[var(--on-surface)] flex items-center gap-1.5 font-semibold">
                  <span className="font-mono tabular-nums text-xs">
                    {new Date(debt.created_at).toLocaleDateString()}
                  </span>
                  {daysAgo > 0 && (
                    <span className="text-[11px] font-bold text-[var(--secondary)] px-1.5 py-0.5 rounded bg-[var(--secondary)]/10 border border-[var(--secondary)]/20">
                      {daysAgo}d ago
                    </span>
                  )}
                </span>
              </div>

              {accruedCalc && accruedCalc.totalAccruedInterest > 0 && (
                <>
                  <div className="flex justify-between text-[var(--secondary)] font-semibold">
                    <span>Accrued Interest ({daysAgo}d)</span>
                    <span className="font-numeric-ticker">
                      +{formatCurrency(accruedCalc.totalAccruedInterest, debt.currency || 'inr')}
                    </span>
                  </div>
                  <div className="flex justify-between text-[var(--primary)] font-bold pt-2 border-t border-[var(--outline-variant)]/15">
                    <span>Current Balance</span>
                    <span className="font-numeric-ticker">
                      {formatCurrency(accruedCalc.currentBalance, debt.currency || 'inr')}
                    </span>
                  </div>
                </>
              )}

              {(split || cleanNote) && (
                <div className="pt-2 border-t border-[var(--outline-variant)]/15 space-y-2">
                  {split && (
                    <div className="flex justify-between items-center gap-2">
                      <span className="text-[var(--on-surface-variant)]">Split Expense</span>
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--primary)]/12 text-[var(--primary)] border border-[var(--primary)]/25 text-xs font-semibold">
                        <span className="material-symbols-outlined text-[13px]">call_split</span>
                        <span>{split.title}</span>
                      </span>
                    </div>
                  )}
                  {cleanNote && (
                    <div>
                      <span className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1">
                        Notes / Terms
                      </span>
                      <p className="text-[var(--on-surface)] italic leading-relaxed">{cleanNote}</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {debt.status !== 'pending' ? (
            <div className="text-center space-y-3">
              <p className="text-sm text-[var(--on-surface-variant)]">
                This agreement is already marked as{' '}
                <strong className="capitalize text-[var(--on-surface)]">{debt.status}</strong>.
              </p>
              <Link
                href="/dash"
                rel="nofollow"
                className="w-full min-h-[44px] inline-flex items-center justify-center py-2.5 px-4 rounded-xl bg-[var(--surface-container)] text-[var(--on-surface)] text-sm font-semibold hover:bg-[var(--surface-container-high)]"
              >
                Go to Dashboard
              </Link>
            </div>
          ) : isCurrentUserCreator ? (
            <div className="text-center space-y-3">
              <p className="text-sm text-[var(--on-surface-variant)]">
                Waiting for the other person to confirm. You can edit or cancel this pending request from your dashboard.
              </p>
              <Link
                href="/dash"
                rel="nofollow"
                className="w-full min-h-[44px] inline-flex items-center justify-center py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-95 shadow-md"
              >
                View on Dashboard
              </Link>
            </div>
          ) : (
            <div className="space-y-3">
              {myLatestSuggestion?.status === 'pending' && (
                <div className="p-3 rounded-xl bg-amber-500/12 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs font-medium flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] shrink-0">schedule</span>
                  <span>Edit suggestion sent — awaiting {creatorName}&apos;s review.</span>
                </div>
              )}
              {myLatestSuggestion?.status === 'accepted' && (
                <div className="p-3 rounded-xl bg-emerald-500/12 border border-emerald-500/30 text-emerald-800 dark:text-emerald-300 text-xs font-medium flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] shrink-0">check_circle</span>
                  <span>Your suggested edit was accepted — review the updated terms above and accept below.</span>
                </div>
              )}
              {myLatestSuggestion?.status === 'rejected' && (
                <div className="p-3 rounded-xl bg-rose-500/12 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-medium flex items-center gap-2">
                  <span className="material-symbols-outlined text-[18px] shrink-0">cancel</span>
                  <span>Your suggested edit was declined. You can revise it or accept/decline as-is.</span>
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2.5">
                <button
                  type="button"
                  onClick={() => handleDecision('declined')}
                  disabled={actionLoading}
                  className="flex-1 min-h-[44px] py-3 px-4 rounded-xl border border-[var(--error)]/35 text-[var(--error)] text-sm font-bold hover:bg-[var(--error)]/10 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  Decline
                </button>
                <button
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setIsSuggestEditOpen(true);
                  }}
                  disabled={actionLoading}
                  className="flex-1 min-h-[44px] py-3 px-4 rounded-xl border border-[var(--primary)]/40 bg-[var(--primary)]/8 text-[var(--primary)] text-sm font-bold hover:bg-[var(--primary)]/15 transition-colors disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-[18px]">edit_note</span>
                  <span>{myLatestSuggestion?.status === 'pending' ? 'Revise Edit' : 'Suggest Edit'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDecision('active')}
                  disabled={actionLoading}
                  className="flex-1 min-h-[44px] py-3 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-sm font-bold hover:opacity-95 shadow-md transition-all disabled:opacity-50 cursor-pointer"
                >
                  {actionLoading ? 'Saving...' : 'Accept Agreement'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {isSuggestEditOpen && (
        <SuggestDebtEditModal
          isOpen={isSuggestEditOpen}
          debt={debt}
          onClose={() => setIsSuggestEditOpen(false)}
          onSubmitted={() => {
            setReloadTick((t) => t + 1);
          }}
        />
      )}
    </div>
  );
}

export default function AcceptDebtPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[var(--surface)]" />}>
      <AcceptDebtContent />
    </Suspense>
  );
}
