'use client';

import React, { useState, useEffect, useCallback, useMemo, useDeferredValue, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Debt, Payment, Profile } from '@/lib/types/database';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  round2,
  SETTLEMENT_TOLERANCE,
} from '@/lib/utils/interest';
import { formatMultiCurrencySummary } from '@/lib/utils/currency';
import { PersonCard, PersonSummary } from '@/components/directory/PersonCard';
import { isSameEmail } from '@/lib/utils/email-normalize';
import { claimUserProfile } from '@/lib/utils/claim-profile';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import {
  ensureRealtimeManager,
  fetchLedgerShared,
  fetchUserSettingsShared,
  getContactsCache,
  getMemoryLedgerCache,
  hydrateLedgerFromSession,
  isContactsCacheFresh,
  setContactsCache,
  setLedgerCache,
} from '@/lib/stores/ledger-store';
import { SkeletonDirectoryGrid } from '@/components/ui/Skeleton';
import {
  calculateTrustScore,
  fetchBatchServerTrustScores,
  getCachedServerTrustScore,
} from '@/lib/utils/trust-score';
import { getCleanDebtNotes, parseSplitDetails } from '@/lib/utils/split-bills';
import { connectViaInviteToken } from '@/lib/utils/profile-lookup';
import { useToast } from '@/components/ui/ToastProvider';
import { triggerHaptic } from '@/lib/utils/haptics';

type SortOption = 'recent' | 'alpha_asc' | 'alpha_desc' | 'balance_desc' | 'trust_score';

interface ContactJoinRow {
  contact_id: string;
  nickname: string | null;
  created_at?: string | null;
  profile: (Profile & { is_purged?: boolean; is_isolated?: boolean; is_verified?: boolean }) | null;
}

const SYSTEM_PURGED_ID = '00000000-0000-0000-0000-000000000001';

function PeopleDirectoryContent() {
  const supabase = useMemo(() => createClient(), []);
  const searchParams = useSearchParams();
  const { toast } = useToast();

  const [initialCache] = useState(() => getMemoryLedgerCache());
  const [loading, setLoading] = useState(!initialCache?.people);
  const [currency, setCurrency] = useState(initialCache?.currency || 'inr');
  const [people, setPeople] = useState<PersonSummary[]>(initialCache?.people || []);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [filterTab, setFilterTab] = useState<'all' | 'active' | 'settled'>('all');
  const [sortBy, setSortBy] = useState<SortOption>('recent');

  // Invite token acceptance state (?invite=<token>)
  const urlInviteToken = searchParams?.get('invite')?.trim() || null;
  const [dismissedInviteToken, setDismissedInviteToken] = useState<string | null>(null);
  const pendingInviteToken =
    urlInviteToken && urlInviteToken !== dismissedInviteToken ? urlInviteToken : null;
  const setPendingInviteToken = (next: string | null) => {
    if (next === null && urlInviteToken) {
      setDismissedInviteToken(urlInviteToken);
    }
  };
  const [acceptingInvite, setAcceptingInvite] = useState(false);

  const stripInviteParamFromUrl = () => {
    if (typeof window === 'undefined') return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('invite');
      window.history.replaceState({}, '', url.pathname + (url.search || ''));
    } catch {}
  };

  const fetchDirectoryData = useCallback(
    async (options?: { maxAgeMs?: number; forceContacts?: boolean }) => {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user) return;
        ensureRealtimeManager(supabase, user.id);

        const sharedOpts = options?.maxAgeMs !== undefined ? { maxAgeMs: options.maxAgeMs } : undefined;
        const shouldUseCachedContacts =
          !options?.forceContacts &&
          options?.maxAgeMs !== 0 &&
          isContactsCacheFresh(user.id);
        const cachedContacts = shouldUseCachedContacts
          ? getContactsCache<ContactJoinRow>(user.id)
          : null;

        // Parallelize profile claim, user settings, contacts, and shared ledger fetch
        const [, settingsData, contactRows, ledgerData] = await Promise.all([
          claimUserProfile(user),
          fetchUserSettingsShared(supabase, user.id, sharedOpts).catch(() => ({
            default_currency: 'inr',
          })),
          cachedContacts
            ? Promise.resolve(cachedContacts.data)
            : supabase
                .from('contacts')
                .select(`
                  contact_id, nickname, created_at,
                  profile:profiles!contacts_contact_id_fkey(id, email, full_name, phone, upi_id, is_shadow, is_purged, is_isolated, is_verified, secondary_emails, avatar_url)
                `)
                .eq('owner_id', user.id)
                .then((res: { data: unknown[] | null }) => {
                  const rows = (res.data as unknown as ContactJoinRow[] | null) || [];
                  setContactsCache(user.id, rows);
                  return rows;
                }),
          fetchLedgerShared(supabase, user.id, sharedOpts),
        ]);

        const activeCurrency = (settingsData?.default_currency || ledgerData.currency || 'inr').toLowerCase();
        setCurrency(activeCurrency);

        const allDebts: Debt[] = ledgerData.debts;
        const allPayments: Payment[] = ledgerData.payments;
        const paymentsByDebt = ledgerData.paymentsByDebt ?? groupPaymentsByDebt(allPayments);

        // Collect all unique counterparty IDs upfront so batch trust RPC starts in parallel with aggregation
        const candidatePersonIds = new Set<string>();
        for (let i = 0; i < contactRows.length; i++) {
          const c = contactRows[i];
          const prof = Array.isArray(c.profile) ? c.profile[0] : c.profile;
          if (prof && c.contact_id !== SYSTEM_PURGED_ID && !Boolean(prof.is_purged)) {
            candidatePersonIds.add(c.contact_id);
          }
        }
        for (let i = 0; i < allDebts.length; i++) {
          const d = allDebts[i];
          if (d.status === 'declined' || isDebtPurgedByAdmin(d)) continue;
          const otherParty = d.lender_id === user.id ? d.borrower : d.lender;
          if (otherParty && otherParty.id !== SYSTEM_PURGED_ID && !Boolean(otherParty.is_purged)) {
            candidatePersonIds.add(otherParty.id);
          }
        }
        const candidateIdList = Array.from(candidatePersonIds);
        const batchScoresPromise =
          candidateIdList.length > 0
            ? fetchBatchServerTrustScores(supabase, candidateIdList, allDebts, allPayments)
            : Promise.resolve({} as Record<string, { score: number; rating: string }>);

        const peopleMap = new Map<string, PersonSummary>();
        const profileFlagsMap = new Map<string, { isIsolated?: boolean; isVerified?: boolean }>();
        const debtsByPerson = new Map<string, Debt[]>();
        const emptyPayments: Payment[] = [];
        const nowMs = Date.now();

        for (const c of contactRows) {
          const prof = Array.isArray(c.profile) ? c.profile[0] : c.profile;
          if (!prof || c.contact_id === SYSTEM_PURGED_ID || Boolean(prof.is_purged)) {
            continue;
          }
          profileFlagsMap.set(c.contact_id, {
            isIsolated: Boolean(prof.is_isolated),
            isVerified: Boolean(prof.is_verified),
          });
          const contactCreated = c.created_at ? new Date(c.created_at).getTime() : 0;
          peopleMap.set(c.contact_id, {
            id: c.contact_id,
            name: c.nickname || prof.full_name || prof.email,
            email: prof.email,
            phone: prof.phone,
            avatarUrl: prof.avatar_url || null,
            upiId: prof.upi_id || null,
            secondaryEmails: prof.secondary_emails || [],
            netBalance: 0,
            lentAmount: 0,
            owedAmount: 0,
            historicalVolume: 0,
            balancesByCurrency: {},
            status: prof.is_shadow ? 'pending' : 'settled',
            isShadow: prof.is_shadow,
            notes: [],
            lastInteractionAt: contactCreated,
          });
        }

        for (const d of allDebts) {
          if (d.status === 'declined' || isDebtPurgedByAdmin(d)) {
            continue;
          }

          const isLender = d.lender_id === user.id;
          const otherParty = isLender ? d.borrower : d.lender;
          if (!otherParty || otherParty.id === SYSTEM_PURGED_ID || Boolean(otherParty.is_purged)) {
            continue;
          }

          let pDebts = debtsByPerson.get(otherParty.id);
          if (!pDebts) {
            pDebts = [];
            debtsByPerson.set(otherParty.id, pDebts);
          }
          pDebts.push(d);

          if (!profileFlagsMap.has(otherParty.id)) {
            profileFlagsMap.set(otherParty.id, {
              isIsolated: Boolean(otherParty.is_isolated),
              isVerified: Boolean(otherParty.is_verified),
            });
          }

          if (!peopleMap.has(otherParty.id)) {
            peopleMap.set(otherParty.id, {
              id: otherParty.id,
              name: otherParty.full_name || otherParty.email,
              email: otherParty.email,
              phone: otherParty.phone,
              avatarUrl: otherParty.avatar_url || null,
              upiId: otherParty.upi_id || null,
              secondaryEmails: otherParty.secondary_emails || [],
              netBalance: 0,
              lentAmount: 0,
              owedAmount: 0,
              historicalVolume: 0,
              pendingNetBalance: 0,
              pendingBalancesByCurrency: {},
              balancesByCurrency: {},
              status: otherParty.is_shadow ? 'pending' : 'settled',
              isShadow: otherParty.is_shadow,
              notes: [],
              lastInteractionAt: 0,
            });
          }

          const person = peopleMap.get(otherParty.id)!;
          if (!person.upiId && otherParty.upi_id) {
            person.upiId = otherParty.upi_id;
          }

          const debtCreatedTime = d.created_at ? new Date(d.created_at).getTime() : 0;
          const debtAcceptedTime = d.accepted_at ? new Date(d.accepted_at).getTime() : 0;
          const debtSettledTime = d.settled_at ? new Date(d.settled_at).getTime() : 0;
          const maxDebtTime = Math.max(debtCreatedTime, debtAcceptedTime, debtSettledTime);
          if (maxDebtTime > (person.lastInteractionAt || 0)) {
            person.lastInteractionAt = maxDebtTime;
          }

          const splitInfo = parseSplitDetails(d);
          const cleanNote = getCleanDebtNotes(d.notes);
          const searchableNote = splitInfo?.title
            ? cleanNote
              ? `Split: ${splitInfo.title} - ${cleanNote}`
              : `Split: ${splitInfo.title}`
            : cleanNote;
          if (searchableNote && !person.notes?.includes(searchableNote)) {
            person.notes = person.notes ? [...person.notes, searchableNote] : [searchableNote];
          }
          if (d.counterparty_notes && !person.notes?.includes(d.counterparty_notes)) {
            person.notes = person.notes ? [...person.notes, d.counterparty_notes] : [d.counterparty_notes];
          }

          const debtPayments = paymentsByDebt.get(d.id) ?? emptyPayments;
          for (const pm of debtPayments) {
            const pmTime = pm.created_at ? new Date(pm.created_at).getTime() : 0;
            if (pmTime > (person.lastInteractionAt || 0)) {
              person.lastInteractionAt = pmTime;
            }
          }

          // Accumulate historical lifetime volume across ALL non-declined/non-purged agreements
          const debtCode = (d.currency || activeCurrency).toLowerCase();
          if (debtCode === activeCurrency) {
            person.historicalVolume = round2((person.historicalVolume || 0) + (Number(d.principal) || 0));
          } else if (!person.historicalVolume) {
            person.historicalVolume = round2(Number(d.principal) || 0);
          }

          const calc = calculateDebtBalance(d, debtPayments, nowMs);

          if ((d.status === 'active' || d.status === 'disputed') && calc.currentBalance > SETTLEMENT_TOLERANCE) {
            person.status = 'active';
          } else if (d.status === 'pending' && person.status !== 'active') {
            person.status = 'pending';
          }

          if (d.status === 'active' || d.status === 'disputed') {
            const balMap = person.balancesByCurrency || {};
            if (isLender) {
              balMap[debtCode] = round2((balMap[debtCode] || 0) + calc.currentBalance);
              if (debtCode === activeCurrency) {
                person.lentAmount = round2(person.lentAmount + calc.currentBalance);
                person.netBalance = round2(person.netBalance + calc.currentBalance);
              }
            } else {
              balMap[debtCode] = round2((balMap[debtCode] || 0) - calc.currentBalance);
              if (debtCode === activeCurrency) {
                person.owedAmount = round2(person.owedAmount + calc.currentBalance);
                person.netBalance = round2(person.netBalance - calc.currentBalance);
              }
            }
            person.balancesByCurrency = balMap;
          } else if (d.status === 'pending') {
            const pendingMap = person.pendingBalancesByCurrency || {};
            const pendingPrincipal = round2(Number(d.principal) || 0);
            const signedPending = isLender ? pendingPrincipal : -pendingPrincipal;
            pendingMap[debtCode] = round2((pendingMap[debtCode] || 0) + signedPending);
            person.pendingBalancesByCurrency = pendingMap;
            if (debtCode === activeCurrency) {
              person.pendingNetBalance = round2((person.pendingNetBalance || 0) + signedPending);
            }
          }
        }

        const updatedPeople = Array.from(peopleMap.values());
        for (const p of updatedPeople) {
          const cachedSrv = getCachedServerTrustScore(p.id);
          if (cachedSrv) {
            p.trustScore = cachedSrv.score;
            p.trustRating = cachedSrv.rating;
          } else {
            const personDebts = debtsByPerson.get(p.id) ?? [];
            const personPayments: Payment[] = [];
            for (let i = 0; i < personDebts.length; i++) {
              const dp = paymentsByDebt.get(personDebts[i].id);
              if (dp && dp.length > 0) {
                for (let j = 0; j < dp.length; j++) personPayments.push(dp[j]);
              }
            }
            const trust = calculateTrustScore(
              personDebts,
              personPayments,
              p.id,
              profileFlagsMap.get(p.id)
            );
            p.trustScore = trust.score;
            p.trustRating = trust.rating;
          }
        }
        setPeople(updatedPeople);

        if (candidateIdList.length > 0) {
          const batchScores = await batchScoresPromise;
          const serverSyncedPeople = updatedPeople.map((p) => {
            const srv = batchScores[p.id];
            if (srv && (srv.score !== p.trustScore || srv.rating !== p.trustRating)) {
              return {
                ...p,
                trustScore: srv.score,
                trustRating: srv.rating,
              };
            }
            return p;
          });
          setPeople(serverSyncedPeople);

          setLedgerCache({
            userId: user.id,
            debts: allDebts,
            payments: allPayments,
            paymentsByDebt,
            people: serverSyncedPeople,
            currency: activeCurrency,
            timestamp: Date.now(),
          });
        } else {
          setLedgerCache({
            userId: user.id,
            debts: allDebts,
            payments: allPayments,
            paymentsByDebt,
            people: updatedPeople,
            currency: activeCurrency,
            timestamp: Date.now(),
          });
        }
      } catch (err) {
        console.error('Error loading directory:', err);
      } finally {
        setLoading(false);
      }
    },
    [supabase]
  );

  useEffect(() => {
    const initTimer = setTimeout(() => {
      if (!initialCache?.people) {
        const hydrated = hydrateLedgerFromSession();
        if (hydrated?.people) {
          setPeople(hydrated.people as PersonSummary[]);
          setCurrency(hydrated.currency);
          setLoading(false);
        }
      }
      void fetchDirectoryData();
    }, 0);

    const handleRefresh = () => {
      void fetchDirectoryData({ maxAgeMs: 0, forceContacts: true });
    };
    const handleRtLedger = () => {
      void fetchDirectoryData();
    };
    const handleRtContacts = () => {
      void fetchDirectoryData({ forceContacts: true });
    };

    window.addEventListener('debtsync:refresh', handleRefresh);
    window.addEventListener('debtsync:rt_ledger', handleRtLedger);
    window.addEventListener('debtsync:rt_contacts', handleRtContacts);

    return () => {
      clearTimeout(initTimer);
      window.removeEventListener('debtsync:refresh', handleRefresh);
      window.removeEventListener('debtsync:rt_ledger', handleRtLedger);
      window.removeEventListener('debtsync:rt_contacts', handleRtContacts);
    };
  }, [fetchDirectoryData, initialCache]);

  const handleConfirmInvite = async () => {
    if (!pendingInviteToken || acceptingInvite) return;
    setAcceptingInvite(true);
    try {
      const res = await connectViaInviteToken(pendingInviteToken);
      if (res.success) {
        toast.success(
          res.profile?.full_name
            ? `Connected with ${res.profile.full_name}!`
            : 'Successfully connected via invite link!'
        );
        setPendingInviteToken(null);
        stripInviteParamFromUrl();
        await fetchDirectoryData({ maxAgeMs: 0, forceContacts: true });
      } else {
        toast.error(res.error || 'Could not accept invite link.');
        setPendingInviteToken(null);
        stripInviteParamFromUrl();
      }
    } catch {
      toast.error('Failed to process invite link.');
    } finally {
      setAcceptingInvite(false);
    }
  };

  const handleDismissInvite = () => {
    setPendingInviteToken(null);
    stripInviteParamFromUrl();
  };

  // Multi-currency aggregate stats
  const { totalContacts, activeDebtsCount, settledContactsCount, owedToYouSummary, youOweSummary } =
    useMemo(() => {
      const lentTotals: Record<string, number> = {};
      const owedTotals: Record<string, number> = {};
      let activeCount = 0;
      let settledCount = 0;

      for (const p of people) {
        if (p.status === 'active') activeCount += 1;
        if (p.status === 'settled') settledCount += 1;

        if (p.balancesByCurrency) {
          for (const [code, val] of Object.entries(p.balancesByCurrency)) {
            if (val > SETTLEMENT_TOLERANCE) {
              lentTotals[code] = round2((lentTotals[code] || 0) + val);
            } else if (val < -SETTLEMENT_TOLERANCE) {
              owedTotals[code] = round2((owedTotals[code] || 0) + Math.abs(val));
            }
          }
        } else {
          if (p.netBalance > 0) {
            lentTotals[currency] = round2((lentTotals[currency] || 0) + p.netBalance);
          } else if (p.netBalance < 0) {
            owedTotals[currency] = round2((owedTotals[currency] || 0) + Math.abs(p.netBalance));
          }
        }
      }

      return {
        totalContacts: people.length,
        activeDebtsCount: activeCount,
        settledContactsCount: settledCount,
        owedToYouSummary: formatMultiCurrencySummary(lentTotals, currency, true),
        youOweSummary: formatMultiCurrencySummary(owedTotals, currency, true),
      };
    }, [people, currency]);

  const filteredPeople = useMemo(() => {
    const q = deferredSearchQuery.toLowerCase().trim();
    const qDigits = q ? q.replace(/[^\d]/g, '') : '';
    const matchingNotes = q ? new Map<string, string>() : null;

    const matched = people.filter((p) => {
      if (filterTab === 'active' && p.status !== 'active') return false;
      if (filterTab === 'settled' && p.status !== 'settled') return false;
      if (!q) return true;

      const foundNote = p.notes?.find((n) => n.toLowerCase().includes(q));
      if (foundNote && matchingNotes) {
        matchingNotes.set(p.id, foundNote);
      }

      const phoneDigits = p.phone ? p.phone.replace(/[^\d]/g, '') : '';
      const phoneMatches = Boolean(
        (p.phone && p.phone.toLowerCase().includes(q)) ||
          (qDigits.length >= 3 &&
            (phoneDigits.includes(qDigits) ||
              qDigits.includes(phoneDigits) ||
              (qDigits.length >= 10 &&
                phoneDigits.length >= 10 &&
                qDigits.slice(-10) === phoneDigits.slice(-10))))
      );
      const emailMatches = Boolean(
        (p.email && p.email.toLowerCase().includes(q)) ||
          (q.includes('@') && p.email && isSameEmail(p.email, q))
      );
      const secondaryMatches = Boolean(
        p.secondaryEmails &&
          p.secondaryEmails.some(
            (sec) =>
              (sec && sec.toLowerCase().includes(q)) || (q.includes('@') && sec && isSameEmail(sec, q))
          )
      );
      return (
        (p.name || '').toLowerCase().includes(q) ||
        emailMatches ||
        secondaryMatches ||
        phoneMatches ||
        Boolean(foundNote)
      );
    });

    matched.sort((a, b) => {
      if (sortBy === 'recent') {
        const timeA = a.lastInteractionAt || 0;
        const timeB = b.lastInteractionAt || 0;
        if (timeA !== timeB) return timeB - timeA;
        return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
      }
      if (sortBy === 'alpha_asc') {
        return (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
      }
      if (sortBy === 'alpha_desc') {
        return (b.name || '').localeCompare(a.name || '', undefined, { sensitivity: 'base' });
      }
      if (sortBy === 'balance_desc') {
        return Math.abs(b.netBalance) - Math.abs(a.netBalance);
      }
      if (sortBy === 'trust_score') {
        return (b.trustScore ?? -1) - (a.trustScore ?? -1);
      }
      return 0;
    });

    // Preserve stable PersonSummary object references; only attach matchingNote when a note actually matched
    if (!matchingNotes || matchingNotes.size === 0) return matched;
    return matched.map((p) => {
      const note = matchingNotes.get(p.id);
      return note && note !== p.matchingNote ? { ...p, matchingNote: note } : p;
    });
  }, [people, deferredSearchQuery, filterTab, sortBy]);

  const openAddPersonModal = useCallback(() => {
    window.dispatchEvent(new CustomEvent('debtsync:open_add_person'));
  }, []);

  const openRecordDebtForPerson = useCallback(
    (id: string) => {
      const p = people.find((item) => item.id === id);
      window.dispatchEvent(
        new CustomEvent('debtsync:open_record_modal', {
          detail: {
            contactId: id,
            person: p
              ? {
                  id: p.id,
                  name: p.name,
                  email: p.email,
                  phone: p.phone,
                  avatar_url: p.avatarUrl,
                  trustScore: p.trustScore,
                  trustRating: p.trustRating,
                  isShadow: p.isShadow,
                }
              : null,
          },
        })
      );
    },
    [people]
  );

  return (
    <div className="page-enter space-y-5 md:space-y-6">
      {/* Screen-reader / compact controls bar (TopBar already displays desktop H1) */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-xs sm:text-sm text-[var(--on-surface-variant)]">
          Manage your private contacts, trust scores, and bilateral ledgers
        </p>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <button
            type="button"
            onClick={openAddPersonModal}
            className="min-h-[44px] sm:min-h-[40px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 active:scale-[0.98] transition-all shadow-sm flex items-center gap-1.5 cursor-pointer native-tap"
          >
            <span className="material-symbols-outlined text-[18px]">person_add</span>
            <span>Add or Invite</span>
          </button>
        </div>
      </div>

      {/* Personal Invite Token Confirmation Banner */}
      {pendingInviteToken && (
        <section className="p-4 sm:p-5 rounded-2xl bg-[var(--primary)]/10 border border-[var(--primary)]/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-in fade-in duration-200">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[var(--primary)]/20 text-[var(--primary)] flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[22px]">handshake</span>
            </div>
            <div>
              <h2 className="font-heading font-bold text-sm text-[var(--on-surface)]">
                Accept Contact Invite?
              </h2>
              <p className="text-xs text-[var(--on-surface-variant)] mt-0.5 leading-relaxed">
                You opened a personal DebtSync invite link. Confirm to add this friend directly to your contacts directory.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
            <button
              type="button"
              onClick={handleDismissInvite}
              disabled={acceptingInvite}
              className="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface-container-lowest)] text-xs font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
            >
              Not Now
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmInvite()}
              disabled={acceptingInvite}
              className="min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">
                {acceptingInvite ? 'hourglass_top' : 'check_circle'}
              </span>
              <span>{acceptingInvite ? 'Connecting...' : 'Connect'}</span>
            </button>
          </div>
        </section>
      )}

      {/* Top Stats Bento Row */}
      <section className="grid grid-cols-2 md:grid-cols-4 gap-3.5 md:gap-4">
        <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-5 border border-[var(--outline-variant)]/30">
          <span className="text-xs text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
            Contacts
          </span>
          <div className="font-heading tabular-nums text-2xl md:text-[1.75rem] font-bold text-[var(--on-surface)] mt-1">
            {totalContacts}
          </div>
        </div>

        <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-5 border border-[var(--outline-variant)]/30">
          <span className="text-xs text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
            Active Ledgers
          </span>
          <div className="font-heading tabular-nums text-2xl md:text-[1.75rem] font-bold text-[var(--on-surface)] mt-1">
            {activeDebtsCount}
          </div>
        </div>

        <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-5 border border-[var(--outline-variant)]/30">
          <span className="text-xs text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
            They Owe You
          </span>
          <div className="font-heading tabular-nums text-xl md:text-2xl font-bold text-[var(--secondary)] mt-1 break-words">
            {owedToYouSummary.primary}
          </div>
          {owedToYouSummary.secondary.length > 0 && (
            <div className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)] mt-0.5">
              +{owedToYouSummary.secondary.join(', ')}
            </div>
          )}
        </div>

        <div className="bg-[var(--surface-container-lowest)] rounded-2xl p-4 sm:p-5 border border-[var(--outline-variant)]/30">
          <span className="text-xs text-[var(--on-surface-variant)] uppercase tracking-wider font-semibold">
            You Owe
          </span>
          <div className="font-heading tabular-nums text-xl md:text-2xl font-bold text-[var(--error)] mt-1 break-words">
            {youOweSummary.primary}
          </div>
          {youOweSummary.secondary.length > 0 && (
            <div className="font-mono tabular-nums text-[11px] text-[var(--on-surface-variant)] mt-0.5">
              +{youOweSummary.secondary.join(', ')}
            </div>
          )}
        </div>
      </section>

      {/* Search, Sort & Tabs Toolbar */}
      <section className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Tabs */}
          <div className="flex bg-[var(--surface-container)] p-1 rounded-xl border border-[var(--outline-variant)]/20">
            {([
              { id: 'all', label: 'All', count: totalContacts },
              { id: 'active', label: 'Active', count: activeDebtsCount },
              { id: 'settled', label: 'Settled', count: settledContactsCount },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  triggerHaptic('light');
                  setFilterTab(tab.id);
                }}
                className={`min-h-[38px] sm:min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1.5 active:scale-[0.98] native-tap ${
                  filterTab === tab.id
                    ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-sm'
                    : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                }`}
              >
                <span>{tab.label}</span>
                <span className="font-mono tabular-nums text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--surface-container-high)]/70 leading-none">
                  {tab.count}
                </span>
              </button>
            ))}
          </div>

          {/* Sort Dropdown */}
          <div className="relative">
            <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[17px] text-[var(--primary)] pointer-events-none">
              swap_vert
            </span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortOption)}
              className="pl-8 pr-8 py-2 rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-lowest)] text-base md:text-xs font-semibold text-[var(--on-surface)] outline-none focus:border-[var(--primary)] cursor-pointer shadow-2xs appearance-none min-h-[44px] md:min-h-[40px]"
              aria-label="Sort contacts"
            >
              <option value="recent">Recently Interacted</option>
              <option value="alpha_asc">Name (A → Z)</option>
              <option value="alpha_desc">Name (Z → A)</option>
              <option value="balance_desc">Highest Balance</option>
              <option value="trust_score">Trust Score</option>
            </select>
            <span className="material-symbols-outlined absolute right-2 top-1/2 -translate-y-1/2 text-[16px] text-[var(--outline)] pointer-events-none">
              expand_more
            </span>
          </div>
        </div>

        {/* Search Input with Clear Button */}
        <div className="relative flex-1 max-w-md">
          <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-[20px] text-[var(--outline)] pointer-events-none">
            search
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search names, emails, or phone..."
            aria-label="Search contacts"
            className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-lowest)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] shadow-sm min-h-[44px] md:min-h-[40px]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          )}
        </div>
      </section>

      {/* Cards Grid */}
      {loading && people.length === 0 ? (
        <SkeletonDirectoryGrid cards={6} />
      ) : (
        <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 md:gap-6">
          {filteredPeople.map((person) => (
            <PersonCard
              key={person.id}
              person={person}
              currency={currency}
              onRecordDebt={openRecordDebtForPerson}
            />
          ))}

          {/* Add New Person Dashed Card */}
          <button
            type="button"
            onClick={openAddPersonModal}
            className="rounded-2xl border-2 border-dashed border-[var(--outline-variant)]/50 hover:border-[var(--primary)] p-8 flex flex-col items-center justify-center text-center cursor-pointer group transition-colors min-h-[240px] bg-[var(--surface-container-lowest)]/50 hover:bg-[var(--surface-container-low)]"
          >
            <div className="w-12 h-12 rounded-full bg-[var(--surface-container)] group-hover:bg-[var(--primary)]/15 text-[var(--on-surface-variant)] group-hover:text-[var(--primary)] flex items-center justify-center mb-3 transition-colors">
              <span className="material-symbols-outlined text-2xl">person_add</span>
            </div>
            <div className="font-heading font-bold text-base text-[var(--on-surface)]">
              Add or Invite Person
            </div>
            <p className="text-xs text-[var(--on-surface-variant)] mt-1 max-w-[220px]">
              Add by name with email or phone, or share your personal QR invite link
            </p>
          </button>
        </section>
      )}
    </div>
  );
}

export default function PeopleDirectoryPage() {
  return (
    <Suspense fallback={<SkeletonDirectoryGrid cards={6} />}>
      <PeopleDirectoryContent />
    </Suspense>
  );
}
