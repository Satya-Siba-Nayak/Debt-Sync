'use client';

import React, { useState, useEffect, useId, useMemo } from 'react';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import { formatCurrency, SUPPORTED_CURRENCIES, CURRENCY_SYMBOLS } from '@/lib/utils/currency';
import { projectDebtGrowth, round2, calculateDebtBalance, isDebtPurgedByAdmin } from '@/lib/utils/interest';
import { resolveContactForDebt, searchMyContacts } from '@/lib/utils/profile-lookup';
import {
  checkDebtRequestCooldown,
  sendConnectRequestToUser,
  invalidateCooldownCache,
  type CooldownCheckResult,
} from '@/lib/utils/debt-cooldown';
import { PhoneInput } from '../ui/PhoneInput';
import { Avatar } from '../ui/Avatar';
import {
  calculateTrustScore,
  fetchBatchServerTrustScores,
  getCachedServerTrustScore,
} from '@/lib/utils/trust-score';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { getLedgerCache, invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { useToast } from '@/components/ui/ToastProvider';
import type { Debt, Payment } from '@/lib/types/database';

const SYSTEM_PURGED_USER_ID = '00000000-0000-0000-0000-000000000001';

export interface PersonOption {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  avatar_url?: string | null;
  isShadow?: boolean;
  trustScore?: number;
  trustRating?: string;
}

export interface RecordDebtModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDebtCreated?: () => void;
  preselectedContactId?: string;
  preselectedPerson?: PersonOption | null;
  onSwitchToSplit?: () => void;
}

interface RawProfileJoin {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  is_shadow?: boolean;
  is_purged?: boolean;
  is_isolated?: boolean;
  is_verified?: boolean;
}

interface RawContactJoin {
  contact_id: string;
  nickname: string | null;
  profile: RawProfileJoin | RawProfileJoin[] | null;
}

interface RawDebtJoin {
  id: string;
  status: Debt['status'];
  principal: number;
  due_date: string | null;
  settled_at: string | null;
  created_by: string | null;
  notes: string | null;
  lender_id: string;
  borrower_id: string;
  lender: RawProfileJoin | RawProfileJoin[] | null;
  borrower: RawProfileJoin | RawProfileJoin[] | null;
}

// Module-level hot caches for instant frame-0 rendering (purged on sign-out)
let cachedPeopleList: PersonOption[] = [];
let cachedPeopleTimestamp = 0;
let cachedIsolationStatus: { userId: string; isIsolated: boolean; timestamp: number } | null = null;
const ownContactSearchCache = new Map<string, PersonOption[]>();

function resetPeopleCacheTimestamp() {
  cachedPeopleTimestamp = 0;
}

if (typeof window !== 'undefined') {
  window.addEventListener('debtsync:clear_memory_caches', () => {
    cachedPeopleList = [];
    cachedPeopleTimestamp = 0;
    cachedIsolationStatus = null;
    ownContactSearchCache.clear();
  });
}

function unwrapProfile(p: RawProfileJoin | RawProfileJoin[] | null | undefined): RawProfileJoin | null {
  if (!p) return null;
  return Array.isArray(p) ? p[0] || null : p;
}

function getInitialPeople(preselected?: PersonOption | null): PersonOption[] {
  const map = new Map<string, PersonOption>();
  if (preselected) {
    const srv = getCachedServerTrustScore(preselected.id);
    map.set(preselected.id, {
      ...preselected,
      trustScore: srv ? srv.score : preselected.trustScore,
      trustRating: srv ? srv.rating : preselected.trustRating,
    });
  }
  if (cachedPeopleList.length > 0) {
    for (const p of cachedPeopleList) {
      if (!map.has(p.id)) {
        const srv = getCachedServerTrustScore(p.id);
        map.set(p.id, {
          ...p,
          trustScore: srv ? srv.score : p.trustScore,
          trustRating: srv ? srv.rating : p.trustRating,
        });
      }
    }
  } else {
    const ledger = getLedgerCache();
    if (ledger?.people && ledger.people.length > 0) {
      for (const p of ledger.people) {
        if (!p.id || p.id === SYSTEM_PURGED_USER_ID || map.has(p.id)) continue;
        const srv = getCachedServerTrustScore(p.id);
        map.set(p.id, {
          id: p.id,
          name: p.name || p.full_name || p.email || 'Friend',
          email: p.email || '',
          phone: p.phone || null,
          avatar_url: p.avatarUrl || p.avatar_url || null,
          trustScore: srv ? srv.score : p.trustScore,
          trustRating: srv ? srv.rating : p.trustRating,
        });
      }
    }
  }
  return Array.from(map.values());
}

export function RecordDebtModal({
  isOpen,
  onClose,
  onDebtCreated,
  preselectedContactId,
  preselectedPerson,
  onSwitchToSplit,
}: RecordDebtModalProps) {
  if (!isOpen) return null;

  return (
    <RecordDebtModalContent
      key={preselectedPerson?.id ?? preselectedContactId ?? 'new'}
      onClose={onClose}
      onDebtCreated={onDebtCreated}
      preselectedContactId={preselectedContactId}
      preselectedPerson={preselectedPerson}
      onSwitchToSplit={onSwitchToSplit}
    />
  );
}

function RecordDebtModalContent({
  onClose,
  onDebtCreated,
  preselectedContactId,
  preselectedPerson,
  onSwitchToSplit,
}: Omit<RecordDebtModalProps, 'isOpen'>) {
  const isOpen = true;
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const idPrefix = useId();

  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  // People selection & search (strictly caller's own contacts & own private shadows)
  const [people, setPeople] = useState<PersonOption[]>(() => getInitialPeople(preselectedPerson));
  const [selectedPersonId, setSelectedPersonId] = useState<string>(
    () => preselectedContactId || (preselectedPerson ? preselectedPerson.id : '')
  );
  const [personSearch, setPersonSearch] = useState('');
  const [searchState, setSearchState] = useState<{
    key: string;
    results: PersonOption[];
  }>({ key: '', results: [] });

  // Inline "Add New Friend" state (Email OR Phone)
  const [isAddingNewPerson, setIsAddingNewPerson] = useState(false);
  const [newPersonName, setNewPersonName] = useState('');
  const [newPersonEmail, setNewPersonEmail] = useState('');
  const [newPersonPhone, setNewPersonPhone] = useState('');
  const [defaultCountryCode, setDefaultCountryCode] = useState('+91');

  // Cooldown & isolation state
  const [cooldown, setCooldown] = useState<CooldownCheckResult | null>(null);
  const [checkingCooldown, setCheckingCooldown] = useState(false);
  const [isSendingConnectRequest, setIsSendingConnectRequest] = useState(false);
  const [connectSuccessMessage, setConnectSuccessMessage] = useState('');
  const [isCurrentUserIsolated, setIsCurrentUserIsolated] = useState(false);

  // Monetary & loan fields — start empty with big hero input
  const [principalStr, setPrincipalStr] = useState<string>('');
  const [principal, setPrincipal] = useState<number>(0);
  const [currency, setCurrency] = useState('inr');
  const [direction, setDirection] = useState<'lent' | 'borrowed'>('lent');

  // Interest accordion (collapsed by default when interestType === 'none')
  const [interestType, setInterestType] = useState<'none' | 'simple' | 'compound'>('none');
  const [interestRateStr, setInterestRateStr] = useState<string>('0.00');
  const [interestRate, setInterestRate] = useState<number>(0);
  const [compoundFreq, setCompoundFreq] = useState<'daily' | 'weekly' | 'monthly' | 'yearly'>('monthly');
  const [isTermsOpen, setIsTermsOpen] = useState(false);

  // Dates & notes
  const [transactionDate, setTransactionDate] = useState<string>(() => new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const resetFormFields = () => {
    setPrincipalStr('');
    setPrincipal(0);
    setDirection('lent');
    setTransactionDate(new Date().toISOString().split('T')[0]);
    setDueDate('');
    setNotes('');
    setNewPersonName('');
    setNewPersonEmail('');
    setNewPersonPhone('');
    setIsAddingNewPerson(false);
    setPersonSearch('');
    setSearchState({ key: '', results: [] });
    setError('');
    setConnectSuccessMessage('');
  };

  // Verify anti-harassment cooldown when selected contact changes
  useEffect(() => {
    let cancelled = false;
    async function verifyCooldown() {
      const targetId = selectedPersonId;
      setConnectSuccessMessage('');
      if (!targetId || isAddingNewPerson) {
        setCooldown(null);
        return;
      }
      setCheckingCooldown(true);
      try {
        const res = await checkDebtRequestCooldown(supabase, targetId);
        if (!cancelled) setCooldown(res);
      } catch (err) {
        console.error('Failed to verify debt request cooldown:', err);
      } finally {
        if (!cancelled) setCheckingCooldown(false);
      }
    }

    if (isOpen) {
      verifyCooldown();
    }
    return () => {
      cancelled = true;
    };
  }, [selectedPersonId, isAddingNewPerson, isOpen, supabase]);

  // Load contacts, settings, and isolation status
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    async function loadContacts() {
      const user = await getCurrentUserFast(supabase);
      if (!user || cancelled) return;
      setCurrentUserId(user.id);

      // Apply local defaults first for instant responsiveness
      let resolvedInterestType: 'none' | 'simple' | 'compound' = 'none';
      let resolvedInterestRate = 0;
      let resolvedCompoundFreq: 'daily' | 'weekly' | 'monthly' | 'yearly' = 'monthly';

      if (typeof window !== 'undefined') {
        const savedCode = localStorage.getItem('debtsync_default_country_code');
        if (savedCode) setDefaultCountryCode(savedCode);

        const savedType = localStorage.getItem('debtsync_default_interest_type') as
          | 'none'
          | 'simple'
          | 'compound'
          | null;
        const savedRate = localStorage.getItem('debtsync_default_interest_rate');
        const savedFreq = localStorage.getItem('debtsync_default_compound_freq') as
          | 'daily'
          | 'weekly'
          | 'monthly'
          | 'yearly'
          | null;

        if (savedType) {
          resolvedInterestType = savedType;
          const r = savedRate ? parseFloat(savedRate) : 0;
          resolvedInterestRate = savedType !== 'none' && !isNaN(r) ? Math.min(500, Math.max(0, r)) : 0;
          if (savedFreq) resolvedCompoundFreq = savedFreq;
        }
      }

      // Fetch authoritative user_settings
      try {
        const { data: userSettings } = await supabase
          .from('user_settings')
          .select(
            'default_currency, default_country_code, default_interest_type, default_interest_rate, default_compound_freq'
          )
          .eq('user_id', user.id)
          .maybeSingle();

        if (!cancelled && userSettings) {
          if (userSettings.default_currency) setCurrency(userSettings.default_currency);
          if (userSettings.default_country_code) setDefaultCountryCode(userSettings.default_country_code);
          if (userSettings.default_interest_type) {
            resolvedInterestType = userSettings.default_interest_type as 'none' | 'simple' | 'compound';
            const r = Number(userSettings.default_interest_rate);
            resolvedInterestRate =
              resolvedInterestType !== 'none' && !isNaN(r) ? Math.min(500, Math.max(0, r)) : 0;
          }
          if (userSettings.default_compound_freq) {
            resolvedCompoundFreq = userSettings.default_compound_freq as
              | 'daily'
              | 'weekly'
              | 'monthly'
              | 'yearly';
          }
        }
      } catch {}

      if (!cancelled) {
        setInterestType(resolvedInterestType);
        setInterestRate(resolvedInterestRate);
        setInterestRateStr(resolvedInterestRate > 0 ? resolvedInterestRate.toFixed(2) : '0.00');
        setCompoundFreq(resolvedCompoundFreq);
        setIsTermsOpen(resolvedInterestType !== 'none' && resolvedInterestRate > 0);
      }

      // Check cached isolation status (60s TTL)
      if (
        cachedIsolationStatus &&
        cachedIsolationStatus.userId === user.id &&
        Date.now() - cachedIsolationStatus.timestamp < 60_000
      ) {
        if (!cancelled) setIsCurrentUserIsolated(cachedIsolationStatus.isIsolated);
      } else {
        const { data: myProf } = await supabase
          .from('profiles')
          .select('is_isolated')
          .eq('id', user.id)
          .maybeSingle();
        const isolated = Boolean(myProf?.is_isolated);
        cachedIsolationStatus = { userId: user.id, isIsolated: isolated, timestamp: Date.now() };
        if (!cancelled) setIsCurrentUserIsolated(isolated);
      }

      // Keep fresh cache within 30s
      if (cachedPeopleList.length > 0 && Date.now() - cachedPeopleTimestamp < 30_000) {
        return;
      }

      const peopleMap = new Map<string, PersonOption>();
      const profileFlagsMap = new Map<string, { isIsolated?: boolean; isVerified?: boolean }>();

      const [contactDataRes, debtDataRes] = await Promise.all([
        supabase
          .from('contacts')
          .select(`
            contact_id, nickname,
            profile:profiles!contacts_contact_id_fkey(id, email, full_name, phone, avatar_url, is_shadow, is_purged, is_isolated, is_verified)
          `)
          .eq('owner_id', user.id),
        supabase
          .from('debts')
          .select(`
            id, status, principal, due_date, settled_at, created_by, notes,
            lender_id, borrower_id,
            lender:profiles!debts_lender_id_fkey(id, email, full_name, phone, avatar_url, is_shadow, is_purged, is_isolated, is_verified),
            borrower:profiles!debts_borrower_id_fkey(id, email, full_name, phone, avatar_url, is_shadow, is_purged, is_isolated, is_verified)
          `)
          .or(`lender_id.eq.${user.id},borrower_id.eq.${user.id}`)
          .neq('status', 'declined'),
      ]);

      const contactData = (contactDataRes.data || []) as unknown as RawContactJoin[];
      const debtData = (debtDataRes.data || []) as unknown as RawDebtJoin[];

      for (const c of contactData) {
        const prof = unwrapProfile(c.profile);
        if (prof && c.contact_id !== SYSTEM_PURGED_USER_ID && !prof.is_purged) {
          profileFlagsMap.set(c.contact_id, {
            isIsolated: Boolean(prof.is_isolated),
            isVerified: Boolean(prof.is_verified),
          });
          peopleMap.set(c.contact_id, {
            id: c.contact_id,
            name: c.nickname || prof.full_name || prof.email,
            email: prof.email,
            phone: prof.phone,
            avatar_url: prof.avatar_url,
            isShadow: Boolean(prof.is_shadow),
          });
        }
      }

      for (const d of debtData) {
        if (d.status === 'purged' || isDebtPurgedByAdmin({ status: d.status, lender_id: d.lender_id, borrower_id: d.borrower_id, notes: d.notes })) {
          continue;
        }
        const isLender = d.lender_id === user.id;
        const otherParty = unwrapProfile(isLender ? d.borrower : d.lender);
        if (
          otherParty &&
          otherParty.id !== SYSTEM_PURGED_USER_ID &&
          otherParty.id !== user.id &&
          !otherParty.is_purged
        ) {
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
              avatar_url: otherParty.avatar_url,
              isShadow: Boolean(otherParty.is_shadow),
            });
          }
        }
      }

      if (preselectedPerson && !peopleMap.has(preselectedPerson.id)) {
        peopleMap.set(preselectedPerson.id, preselectedPerson);
      } else if (preselectedContactId && !peopleMap.has(preselectedContactId)) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('id, email, full_name, phone, avatar_url, is_shadow, is_isolated, is_verified')
          .eq('id', preselectedContactId)
          .maybeSingle();

        if (profile && profile.id !== SYSTEM_PURGED_USER_ID) {
          profileFlagsMap.set(profile.id, {
            isIsolated: Boolean(profile.is_isolated),
            isVerified: Boolean(profile.is_verified),
          });
          peopleMap.set(profile.id, {
            id: profile.id,
            name: profile.full_name || profile.email,
            email: profile.email,
            phone: profile.phone,
            avatar_url: profile.avatar_url,
            isShadow: Boolean(profile.is_shadow),
          });
        }
      }

      const peopleList = Array.from(peopleMap.values());
      const cachedPayments: Payment[] = (getLedgerCache()?.payments as Payment[]) || [];
      const debtRowsForTrust = debtData as unknown as Debt[];

      for (const p of peopleList) {
        const cachedSrv = getCachedServerTrustScore(p.id);
        if (cachedSrv) {
          p.trustScore = cachedSrv.score;
          p.trustRating = cachedSrv.rating;
        } else {
          const pDebts = debtRowsForTrust.filter((d) => d.lender_id === p.id || d.borrower_id === p.id);
          const pDebtIds = new Set(pDebts.map((d) => d.id));
          const pPayments = cachedPayments.filter((pm) => pDebtIds.has(pm.debt_id));
          const trust = calculateTrustScore(pDebts, pPayments, p.id, profileFlagsMap.get(p.id));
          p.trustScore = trust.score;
          p.trustRating = trust.rating;
        }
      }

      if (peopleList.length > 0) {
        const batchScores = await fetchBatchServerTrustScores(
          supabase,
          peopleList.map((p) => p.id),
          debtRowsForTrust,
          cachedPayments
        );
        for (const p of peopleList) {
          if (batchScores[p.id]) {
            p.trustScore = batchScores[p.id].score;
            p.trustRating = batchScores[p.id].rating;
          }
        }
      }

      cachedPeopleList = peopleList;
      cachedPeopleTimestamp = Date.now();

      if (!cancelled) {
        setPeople((prev) => {
          const map = new Map<string, PersonOption>();
          for (const p of peopleList) map.set(p.id, p);
          for (const p of prev) {
            if (!map.has(p.id)) map.set(p.id, p);
          }
          return Array.from(map.values());
        });

        if (preselectedPerson) {
          setSelectedPersonId(preselectedPerson.id);
        } else if (preselectedContactId) {
          setSelectedPersonId(preselectedContactId);
        }
      }
    }

    loadContacts();
    return () => {
      cancelled = true;
    };
  }, [isOpen, preselectedContactId, preselectedPerson, supabase]);

  const trimmedSearchTerm = personSearch.trim();
  const searchCacheKey =
    currentUserId && trimmedSearchTerm.length >= 2
      ? `${currentUserId}:${trimmedSearchTerm.toLowerCase()}`
      : '';
  const cachedSearchResults = searchCacheKey ? ownContactSearchCache.get(searchCacheKey) : undefined;
  const extraSearchResults = !searchCacheKey
    ? []
    : cachedSearchResults ?? (searchState.key === searchCacheKey ? searchState.results : []);
  const isSearchingContacts = Boolean(
    searchCacheKey && !cachedSearchResults && searchState.key !== searchCacheKey
  );

  // Privacy-safe search strictly across caller's own contacts & own private shadows
  useEffect(() => {
    if (!searchCacheKey || cachedSearchResults || !currentUserId) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const found = await searchMyContacts(currentUserId, trimmedSearchTerm, 6);
        const mapped: PersonOption[] = [];
        for (const p of found) {
          if (p.id === SYSTEM_PURGED_USER_ID || p.is_purged) continue;
          if (!people.some((existing) => existing.id === p.id)) {
            const cachedSrv = getCachedServerTrustScore(p.id);
            mapped.push({
              id: p.id,
              name: p.full_name || p.email,
              email: p.email,
              phone: p.phone,
              avatar_url: p.avatar_url,
              isShadow: Boolean(p.is_shadow),
              trustScore: cachedSrv ? cachedSrv.score : undefined,
              trustRating: cachedSrv ? cachedSrv.rating : undefined,
            });
          }
        }
        ownContactSearchCache.set(searchCacheKey, mapped);
        if (!cancelled) setSearchState({ key: searchCacheKey, results: mapped });
      } catch (err) {
        console.warn('Personal contact search notice:', err);
        if (!cancelled) setSearchState({ key: searchCacheKey, results: [] });
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchCacheKey, cachedSearchResults, currentUserId, trimmedSearchTerm, people]);

  const handleSendConnectRequest = async () => {
    if (!selectedPersonId) return;
    setIsSendingConnectRequest(true);
    setError('');
    try {
      const res = await sendConnectRequestToUser(supabase, selectedPersonId);
      if (!res.success) {
        throw new Error(res.error || 'Failed to send connection request');
      }
      setConnectSuccessMessage(
        'Connection request sent! Once they accept in Notifications, you can record transactions together.'
      );
      toast.success('Connection request sent.');
      invalidateCooldownCache(selectedPersonId);
      const updated = await checkDebtRequestCooldown(supabase, selectedPersonId);
      setCooldown(updated);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to send connection request';
      setError(msg);
    } finally {
      setIsSendingConnectRequest(false);
    }
  };

  const handlePrincipalChange = (val: string) => {
    const cleaned = val.replace(/[^\d.]/g, '');
    const parts = cleaned.split('.');
    let sanitized = parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    if (parts.length === 2 && parts[1].length > 2) {
      sanitized = `${parts[0]}.${parts[1].slice(0, 2)}`;
    }
    sanitized = sanitized.replace(/^0+(?=\d)/, '');
    setPrincipalStr(sanitized);
    setPrincipal(Math.max(0, parseFloat(sanitized) || 0));
  };

  const handleInterestRateChange = (val: string) => {
    const sanitized = val.replace(/^0+(?=\d)/, '');
    setInterestRateStr(sanitized);
    const num = parseFloat(sanitized);
    if (isNaN(num) || num < 0) {
      setInterestRate(0);
    } else {
      setInterestRate(Math.min(500, Math.round((num + Number.EPSILON) * 100) / 100));
    }
  };

  const filteredPeople = useMemo(() => {
    const s = personSearch.trim().toLowerCase();
    if (!s) return people;
    return people.filter(
      (p) =>
        p.name?.toLowerCase().includes(s) ||
        p.email?.toLowerCase().includes(s) ||
        p.phone?.includes(s)
    );
  }, [people, personSearch]);

  const selectedPerson = selectedPersonId
    ? people.find((p) => p.id === selectedPersonId) ||
      extraSearchResults.find((p) => p.id === selectedPersonId) ||
      (preselectedPerson && preselectedPerson.id === selectedPersonId ? preselectedPerson : undefined)
    : undefined;

  const effectiveRate = interestType === 'none' ? 0 : Number(interestRate) || 0;
  const projection = useMemo(
    () => projectDebtGrowth(Number(principal) || 0, interestType, effectiveRate, compoundFreq, 12),
    [principal, interestType, effectiveRate, compoundFreq]
  );
  const finalProjection = projection[projection.length - 1] || { total: principal, interest: 0 };

  const now = new Date();
  const originationDate = transactionDate ? new Date(`${transactionDate}T12:00:00Z`) : now;
  const daysElapsed = Math.max(
    0,
    Math.floor((now.getTime() - originationDate.getTime()) / (1000 * 60 * 60 * 24))
  );

  const backdatedDebtMock: Debt = {
    id: 'preview',
    created_by: currentUserId,
    lender_id: currentUserId || '',
    borrower_id: selectedPersonId || '',
    principal: round2(Number(principal) || 0),
    currency,
    interest_type: interestType,
    interest_rate: interestType === 'none' ? null : round2(effectiveRate),
    compound_freq: interestType === 'compound' ? compoundFreq : null,
    status: 'active',
    notes: null,
    accepted_at: originationDate.toISOString(),
    created_at: originationDate.toISOString(),
    settled_at: null,
  };
  const backdatedCalc = calculateDebtBalance(backdatedDebtMock, [], now);

  const currencySymbol = CURRENCY_SYMBOLS[currency.toLowerCase()] || currency.toUpperCase();

  const renderTrustBadge = (score?: number, rating?: string, compact = false) => {
    if (score === undefined) return null;
    const isNew = score === -1;
    return (
      <span
        className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums font-semibold border shrink-0 ${
          isNew
            ? 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/30'
            : 'bg-[var(--surface-container-high)] text-[var(--primary)] border-[var(--outline-variant)]/25'
        }`}
        title={isNew ? 'New contact — no history yet' : `Trust Score: ${score} (${rating || 'Good'})`}
      >
        <span className="material-symbols-outlined text-[11px]">
          {isNew ? 'fiber_new' : 'verified_user'}
        </span>
        <span className={compact ? 'font-sans' : ''}>{isNew ? 'New' : score}</span>
      </span>
    );
  };

  const handleClose = () => {
    resetFormFields();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) throw new Error('You must be signed in to record a transaction.');

      if (isCurrentUserIsolated) {
        throw new Error('Your account is currently restricted. Recording new transactions is disabled.');
      }

      const numericPrincipal = round2(Number(principal));
      if (!Number.isFinite(numericPrincipal) || numericPrincipal <= 0) {
        throw new Error('Please enter a valid amount greater than zero.');
      }

      let targetUserId = selectedPersonId || '';

      if (isAddingNewPerson) {
        const cleanName = newPersonName.trim();
        const cleanEmail = newPersonEmail.trim().toLowerCase();
        const cleanPhone = newPersonPhone.trim();
        const phoneDigits = cleanPhone.replace(/[^\d]/g, '');

        if (!cleanName) {
          throw new Error('Please enter your friend’s name.');
        }
        if (!cleanEmail && phoneDigits.length < 7) {
          throw new Error('Please provide either a valid email address or a phone number.');
        }
        if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          throw new Error('Please enter a valid email address.');
        }
        if (cleanPhone && phoneDigits.length < 7) {
          throw new Error('Please enter a valid phone number.');
        }

        const resolved = await resolveContactForDebt({
          fullName: cleanName,
          email: cleanEmail || undefined,
          phone: cleanPhone || undefined,
        });
        targetUserId = resolved.profileId;
        ownContactSearchCache.clear();
      }

      if (!targetUserId) {
        throw new Error('Please select a friend or add a new contact.');
      }

      const cooldownCheck = await checkDebtRequestCooldown(supabase, targetUserId);
      if (!cooldownCheck.allowed) {
        throw new Error(
          cooldownCheck.message ||
            'This contact previously declined your request. Please connect with them before sending a new request.'
        );
      }

      const lenderId = direction === 'lent' ? user.id : targetUserId;
      const borrowerId = direction === 'lent' ? targetUserId : user.id;
      const clampedRate =
        interestType === 'none' ? null : round2(Math.min(500, Math.max(0, Number(interestRate) || 0)));

      const { data: debt, error: debtError } = await supabase
        .from('debts')
        .insert({
          created_by: user.id,
          lender_id: lenderId,
          borrower_id: borrowerId,
          principal: numericPrincipal,
          currency,
          interest_type: interestType,
          interest_rate: clampedRate,
          compound_freq: interestType === 'compound' ? compoundFreq : null,
          status: 'pending',
          due_date: dueDate ? `${dueDate}T12:00:00Z` : null,
          created_at: originationDate.toISOString(),
          notes: notes.trim() || null,
        })
        .select('id')
        .single();

      if (debtError || !debt) throw debtError || new Error('Failed to create transaction.');

      await supabase.from('activity_log').insert({
        user_id: user.id,
        debt_id: debt.id,
        action: 'debt_created',
        details: {
          principal: numericPrincipal,
          currency,
          direction,
          interest_type: interestType,
          interest_rate: clampedRate ?? 0,
        },
      });

      invalidateCooldownCache(targetUserId);
      invalidateLedgerCache();
      resetPeopleCacheTimestamp();
      toast.success('Transaction request sent!');
      resetFormFields();
      onDebtCreated?.();
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to record transaction.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="New Transaction"
      subtitle="Record money you lent or borrowed with a friend"
      maxWidth="max-w-3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5 font-sans">
        {/* Mode Switcher: Single vs Split Bill */}
        <div className="flex bg-[var(--surface-container-low)] p-1 rounded-xl border border-[var(--outline-variant)]/25">
          <button
            type="button"
            className="flex-1 min-h-[40px] py-2 px-3 rounded-lg text-xs font-semibold bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs transition-all flex items-center justify-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[16px]">person</span>
            <span>One-on-One</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (onSwitchToSplit) {
                onSwitchToSplit();
              } else {
                window.dispatchEvent(new CustomEvent('debtsync:open_split_modal'));
                handleClose();
              }
            }}
            className="flex-1 min-h-[40px] py-2 px-3 rounded-lg text-xs font-medium text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] transition-all flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">call_split</span>
            <span>Split a Bill</span>
          </button>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 text-[var(--error)] text-xs border border-[var(--error)]/25 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div className="flex items-start gap-2">
              <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5">error</span>
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent('debtsync:open_bug_report', {
                    detail: { error, category: 'bug' },
                  })
                );
              }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--error)] hover:underline cursor-pointer shrink-0 self-end sm:self-auto bg-red-500/10 px-2.5 py-1.5 rounded-lg"
            >
              <span className="material-symbols-outlined text-[14px]">warning</span>
              <span>Report Issue</span>
            </button>
          </div>
        )}

        {isCurrentUserIsolated && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="material-symbols-outlined text-[18px]">security</span>
              <span>Account Restricted</span>
            </div>
            <p className="text-xs leading-relaxed">
              Your account is currently placed in security review. Recording new transactions is temporarily disabled.
            </p>
          </div>
        )}

        {connectSuccessMessage && (
          <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-400 space-y-1">
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="material-symbols-outlined text-[18px]">check_circle</span>
              <span>Connection Request Sent</span>
            </div>
            <p className="text-xs leading-relaxed">{connectSuccessMessage}</p>
          </div>
        )}

        {cooldown && !cooldown.allowed && (
          <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="material-symbols-outlined text-[18px]">
                {cooldown.requiresConnection
                  ? cooldown.contactRequestStatus === 'pending'
                    ? 'hourglass_top'
                    : cooldown.contactRequestStatus === 'declined'
                    ? 'block'
                    : 'person_add'
                  : 'lock_clock'}
              </span>
              <span>
                {cooldown.requiresConnection
                  ? cooldown.contactRequestStatus === 'pending'
                    ? 'Connection Request Pending'
                    : cooldown.contactRequestStatus === 'declined'
                    ? 'Connection Restricted'
                    : 'Connect First to Transact'
                  : 'Request Cooldown Active'}
              </span>
            </div>
            <p className="text-xs leading-relaxed">
              {cooldown.message ||
                'This contact previously declined your request. Please connect with them before sending a new proposal.'}
            </p>
            {cooldown.requiresConnection &&
              (!cooldown.contactRequestStatus || cooldown.contactRequestStatus === 'none') && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={handleSendConnectRequest}
                    disabled={isSendingConnectRequest}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-amber-600 text-white dark:bg-amber-500 dark:text-black text-xs font-bold hover:opacity-90 active:scale-95 transition-all flex items-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">
                      {isSendingConnectRequest ? 'sync' : 'person_add'}
                    </span>
                    <span>
                      {isSendingConnectRequest ? 'Sending Request...' : 'Send Connection Request'}
                    </span>
                  </button>
                </div>
              )}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Left Inputs Column */}
          <div className="lg:col-span-7 space-y-5">
            {/* Hero Amount Input + Currency */}
            <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`${idPrefix}-amount`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)]"
                >
                  Amount
                </label>
                <div className="flex items-center gap-1.5">
                  <label htmlFor={`${idPrefix}-currency`} className="sr-only">
                    Currency
                  </label>
                  <select
                    id={`${idPrefix}-currency`}
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-xs font-mono font-semibold uppercase outline-none focus:border-[var(--primary)] cursor-pointer"
                  >
                    {SUPPORTED_CURRENCIES.map((curr) => (
                      <option key={curr.code} value={curr.code}>
                        {curr.code.toUpperCase()} ({curr.symbol})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-baseline gap-2">
                <span className="font-mono text-2xl sm:text-3xl font-bold text-[var(--on-surface-variant)] select-none">
                  {currencySymbol.trim()}
                </span>
                <input
                  id={`${idPrefix}-amount`}
                  type="text"
                  inputMode="decimal"
                  value={principalStr}
                  placeholder="0.00"
                  onChange={(e) => handlePrincipalChange(e.target.value)}
                  required
                  className="amount-hero-input w-full bg-transparent text-[var(--on-surface)] font-mono tabular-nums text-4xl sm:text-5xl font-bold outline-none placeholder:text-[var(--outline)]/50"
                />
              </div>

              {/* Direction Toggle */}
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--surface-container)] rounded-xl">
                <button
                  type="button"
                  onClick={() => setDirection('lent')}
                  className={`min-h-[40px] py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    direction === 'lent'
                      ? 'bg-[var(--surface-container-lowest)] text-emerald-700 dark:text-emerald-400 shadow-xs'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">arrow_upward</span>
                  <span>I Lent Money</span>
                </button>

                <button
                  type="button"
                  onClick={() => setDirection('borrowed')}
                  className={`min-h-[40px] py-2 px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                    direction === 'borrowed'
                      ? 'bg-[var(--surface-container-lowest)] text-[var(--error)] shadow-xs'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">arrow_downward</span>
                  <span>I Borrowed</span>
                </button>
              </div>
            </div>

            {/* Friend / Contact Selection */}
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <label
                  htmlFor={isAddingNewPerson ? `${idPrefix}-new-name` : `${idPrefix}-friend-search`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)]"
                >
                  Friend / Contact
                </label>
                {!isAddingNewPerson ? (
                  <button
                    type="button"
                    onClick={() => {
                      setIsAddingNewPerson(true);
                      setSelectedPersonId('');
                      const trimmed = personSearch.trim();
                      if (trimmed.includes('@')) {
                        setNewPersonEmail(trimmed);
                      } else if (/^\+?[\d\s-]{6,}$/.test(trimmed)) {
                        setNewPersonPhone(trimmed);
                      } else if (trimmed) {
                        setNewPersonName(trimmed);
                      }
                    }}
                    className="text-xs text-[var(--primary)] font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">person_add</span>
                    <span>+ Add New Friend</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsAddingNewPerson(false)}
                    className="text-xs text-[var(--primary)] font-semibold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[15px]">arrow_back</span>
                    <span>Choose Existing</span>
                  </button>
                )}
              </div>

              {isAddingNewPerson ? (
                <div className="space-y-3 p-4 bg-[var(--surface-container-low)] rounded-xl border border-[var(--outline-variant)]/30">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[var(--on-surface)] pb-2 border-b border-[var(--outline-variant)]/15">
                    <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                      person_add
                    </span>
                    <span>Add New Friend</span>
                  </div>

                  <div>
                    <label
                      htmlFor={`${idPrefix}-new-name`}
                      className="block text-xs font-medium text-[var(--on-surface-variant)] mb-1"
                    >
                      Name <span className="text-[var(--error)]">*</span>
                    </label>
                    <input
                      id={`${idPrefix}-new-name`}
                      type="text"
                      placeholder="e.g. Sarah Jenkins"
                      value={newPersonName}
                      onChange={(e) => setNewPersonName(e.target.value)}
                      required
                      className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`${idPrefix}-new-email`}
                      className="block text-xs font-medium text-[var(--on-surface-variant)] mb-1"
                    >
                      Email Address{' '}
                      <span className="text-[var(--outline)] font-normal">(email or phone required)</span>
                    </label>
                    <input
                      id={`${idPrefix}-new-email`}
                      type="email"
                      placeholder="e.g. sarah@example.com"
                      value={newPersonEmail}
                      onChange={(e) => setNewPersonEmail(e.target.value)}
                      className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor={`${idPrefix}-new-phone`}
                      className="block text-xs font-medium text-[var(--on-surface-variant)] mb-1"
                    >
                      Phone Number{' '}
                      <span className="text-[var(--outline)] font-normal">(email or phone required)</span>
                    </label>
                    <PhoneInput
                      id={`${idPrefix}-new-phone`}
                      value={newPersonPhone}
                      onChange={setNewPersonPhone}
                      defaultCountryCode={defaultCountryCode}
                      placeholder="Optional if email provided"
                    />
                  </div>

                  <p className="text-xs text-[var(--on-surface-variant)] leading-relaxed bg-[var(--surface)] p-2.5 rounded-lg border border-[var(--outline-variant)]/20">
                    Provide an email address, a phone number, or both. Your friend can view and accept once they join DebtSync.
                  </p>
                </div>
              ) : selectedPerson ? (
                <div className="p-3 bg-[var(--surface-container-low)] rounded-xl border border-[var(--primary)]/35 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <Avatar name={selectedPerson.name} src={selectedPerson.avatar_url} size="md" />
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-[var(--on-surface)] flex items-center gap-1.5 truncate">
                        <span className="truncate">{selectedPerson.name}</span>
                        {renderTrustBadge(selectedPerson.trustScore, selectedPerson.trustRating, selectedPerson.trustScore === -1)}
                      </div>
                      <div className="text-xs text-[var(--on-surface-variant)] truncate">
                        {selectedPerson.email && !selectedPerson.email.endsWith('@phone.debtsync.local')
                          ? selectedPerson.email
                          : selectedPerson.phone || 'Contact'}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPersonId('');
                      setPersonSearch('');
                    }}
                    className="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-lg bg-[var(--surface)] text-[var(--primary)] border border-[var(--outline-variant)]/35 hover:bg-[var(--surface-container-high)] shrink-0 cursor-pointer"
                  >
                    Change
                  </button>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="relative">
                    <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)]">
                      search
                    </span>
                    <input
                      id={`${idPrefix}-friend-search`}
                      type="text"
                      placeholder="Search your contacts..."
                      value={personSearch}
                      onChange={(e) => setPersonSearch(e.target.value)}
                      className="w-full pl-9 pr-9 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-base md:text-sm text-[var(--on-surface)] outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/30"
                    />
                    {isSearchingContacts && (
                      <span className="material-symbols-outlined absolute right-3 top-1/2 -translate-y-1/2 text-[16px] text-[var(--primary)] animate-spin">
                        progress_activity
                      </span>
                    )}
                  </div>

                  <div className="max-h-48 overflow-y-auto overscroll-contain modal-scroll-container space-y-1 rounded-xl border border-[var(--outline-variant)]/20 p-1.5 bg-[var(--surface-container-low)]">
                    {filteredPeople.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setSelectedPersonId(p.id);
                          setPersonSearch('');
                        }}
                        className="w-full min-h-[44px] text-left p-2 rounded-lg hover:bg-[var(--surface)] transition-colors flex items-center justify-between group cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Avatar name={p.name} src={p.avatar_url} size="sm" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--on-surface)] truncate">
                              {p.name}
                            </div>
                            <div className="text-[11px] text-[var(--on-surface-variant)] truncate">
                              {p.email && !p.email.endsWith('@phone.debtsync.local')
                                ? p.email
                                : p.phone || 'Contact'}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 ml-2">
                          {renderTrustBadge(p.trustScore, p.trustRating, p.trustScore === -1)}
                          <span className="text-xs font-medium text-[var(--outline)] group-hover:text-[var(--primary)]">
                            Select
                          </span>
                        </div>
                      </button>
                    ))}

                    {extraSearchResults.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setPeople((prev) => [...prev, p]);
                          setSelectedPersonId(p.id);
                          setPersonSearch('');
                        }}
                        className="w-full min-h-[44px] text-left p-2 rounded-lg hover:bg-[var(--surface)] transition-colors flex items-center justify-between group cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Avatar name={p.name} src={p.avatar_url} size="sm" />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[var(--on-surface)] truncate">
                              {p.name}
                            </div>
                            <div className="text-[11px] text-[var(--on-surface-variant)] truncate">
                              {p.email && !p.email.endsWith('@phone.debtsync.local')
                                ? p.email
                                : p.phone || 'Contact'}
                            </div>
                          </div>
                        </div>
                        <span className="text-xs font-semibold text-[var(--primary)]">Select</span>
                      </button>
                    ))}

                    {filteredPeople.length === 0 && extraSearchResults.length === 0 && (
                      <div className="p-3 text-center space-y-2.5">
                        <p className="text-xs text-[var(--on-surface-variant)]">
                          {personSearch.trim().length >= 2
                            ? `No saved contact matches "${personSearch.trim()}".`
                            : 'No contacts saved yet.'}
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            setIsAddingNewPerson(true);
                            const trimmed = personSearch.trim();
                            if (trimmed.includes('@')) {
                              setNewPersonEmail(trimmed);
                            } else if (/^\+?[\d\s-]{6,}$/.test(trimmed)) {
                              setNewPersonPhone(trimmed);
                            } else if (trimmed) {
                              setNewPersonName(trimmed);
                            }
                          }}
                          className="min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-95 shadow-xs cursor-pointer"
                        >
                          <span className="material-symbols-outlined text-[15px]">person_add</span>
                          <span>Add New Friend</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Dates */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex justify-between items-center mb-1.5">
                  <label
                    htmlFor={`${idPrefix}-txn-date`}
                    className="text-xs font-semibold text-[var(--on-surface-variant)]"
                  >
                    Transaction Date
                  </label>
                  {daysElapsed > 0 && (
                    <span className="font-mono tabular-nums text-[10px] font-semibold text-[var(--secondary)] px-1.5 py-0.5 rounded bg-[var(--secondary)]/10">
                      {daysElapsed}d ago
                    </span>
                  )}
                </div>
                <input
                  id={`${idPrefix}-txn-date`}
                  type="date"
                  value={transactionDate}
                  max={new Date().toISOString().split('T')[0]}
                  onChange={(e) => setTransactionDate(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] font-mono tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor={`${idPrefix}-due-date`}
                  className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
                >
                  Due Date <span className="font-normal text-[var(--outline)]">(optional)</span>
                </label>
                <input
                  id={`${idPrefix}-due-date`}
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] font-mono tabular-nums"
                />
              </div>
            </div>

            {/* Notes */}
            <div>
              <label
                htmlFor={`${idPrefix}-notes`}
                className="text-xs font-semibold text-[var(--on-surface-variant)] block mb-1.5"
              >
                Notes <span className="font-normal text-[var(--outline)]">(optional)</span>
              </label>
              <textarea
                id={`${idPrefix}-notes`}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={2}
                placeholder="e.g. Semester fee advance, shared cab, dinner"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
              />
            </div>

            {/* Collapsible Interest / Loan Terms Accordion */}
            <div className="rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] overflow-hidden">
              <button
                type="button"
                onClick={() => setIsTermsOpen((o) => !o)}
                aria-expanded={isTermsOpen}
                className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-[var(--surface-container)] transition-colors"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">
                    percent
                  </span>
                  <span className="text-xs font-semibold text-[var(--on-surface)] truncate">
                    Loan Terms &amp; Interest (Optional)
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-mono tabular-nums text-[var(--on-surface-variant)]">
                    {interestType === 'none'
                      ? '0%'
                      : `${interestRate}% ${interestType === 'simple' ? 'Simple' : 'Compound'}`}
                  </span>
                  <span className="material-symbols-outlined text-[18px] text-[var(--outline)]">
                    {isTermsOpen ? 'expand_less' : 'expand_more'}
                  </span>
                </div>
              </button>

              {isTermsOpen && (
                <div className="px-4 pb-4 pt-2 border-t border-[var(--outline-variant)]/20 space-y-4">
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setInterestType('none')}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        interestType === 'none'
                          ? 'border-[var(--primary)] bg-[var(--primary-container)]/10 ring-1 ring-[var(--primary)]'
                          : 'border-[var(--outline-variant)]/30 bg-[var(--surface)] hover:border-[var(--outline-variant)]'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[var(--on-surface)]">None</div>
                      <div className="text-[11px] font-mono tabular-nums text-[var(--on-surface-variant)] mt-0.5">
                        0% APR
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setInterestType('simple');
                        if (interestRate === 0) {
                          setInterestRate(5);
                          setInterestRateStr('5.00');
                        }
                      }}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        interestType === 'simple'
                          ? 'border-[var(--primary)] bg-[var(--primary-container)]/10 ring-1 ring-[var(--primary)]'
                          : 'border-[var(--outline-variant)]/30 bg-[var(--surface)] hover:border-[var(--outline-variant)]'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[var(--on-surface)]">Simple</div>
                      <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">
                        Linear APR
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setInterestType('compound');
                        if (interestRate === 0) {
                          setInterestRate(5);
                          setInterestRateStr('5.00');
                        }
                      }}
                      className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                        interestType === 'compound'
                          ? 'border-[var(--primary)] bg-[var(--primary-container)]/10 ring-1 ring-[var(--primary)]'
                          : 'border-[var(--outline-variant)]/30 bg-[var(--surface)] hover:border-[var(--outline-variant)]'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[var(--on-surface)]">Compound</div>
                      <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">
                        Exponential
                      </div>
                    </button>
                  </div>

                  {interestType !== 'none' && (
                    <div className="space-y-3">
                      <div className="flex justify-between items-center gap-3">
                        <label
                          htmlFor={`${idPrefix}-apr`}
                          className="text-xs font-medium text-[var(--on-surface-variant)]"
                        >
                          Annual Interest Rate (APR)
                        </label>
                        <div className="relative w-28">
                          <input
                            id={`${idPrefix}-apr`}
                            type="number"
                            min="0"
                            max="500"
                            step="0.01"
                            value={interestRateStr}
                            placeholder="0.00"
                            onChange={(e) => handleInterestRateChange(e.target.value)}
                            onFocus={(e) => e.target.select()}
                            className="w-full px-3 py-1.5 min-h-[40px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-sm font-bold text-right pr-7 outline-none focus:border-[var(--primary)]"
                          />
                          <span className="absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-xs font-bold text-[var(--primary)] pointer-events-none">
                            %
                          </span>
                        </div>
                      </div>

                      <input
                        type="range"
                        aria-label="Annual Interest Rate slider"
                        min="0"
                        max="100"
                        step="0.25"
                        value={Math.min(100, Math.max(0, interestRate))}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setInterestRate(val);
                          setInterestRateStr(val.toFixed(2));
                        }}
                        className="w-full accent-[var(--primary)] cursor-pointer"
                      />

                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-[var(--outline)] mr-1">Presets:</span>
                        {[5, 10, 15, 24, 36].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setInterestRate(preset);
                              setInterestRateStr(preset.toFixed(2));
                            }}
                            className={`px-2.5 py-1 rounded-md font-mono tabular-nums text-xs transition-all cursor-pointer ${
                              interestRate === preset
                                ? 'bg-[var(--primary)] text-[var(--on-primary)] font-bold shadow-xs'
                                : 'bg-[var(--surface-container-high)] text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                            }`}
                          >
                            {preset}%
                          </button>
                        ))}
                      </div>

                      {interestType === 'compound' && (
                        <div>
                          <label
                            htmlFor={`${idPrefix}-compound-freq`}
                            className="text-xs font-medium text-[var(--on-surface-variant)] block mb-1"
                          >
                            Compounding Frequency
                          </label>
                          <select
                            id={`${idPrefix}-compound-freq`}
                            value={compoundFreq}
                            onChange={(e) =>
                              setCompoundFreq(
                                e.target.value as 'daily' | 'weekly' | 'monthly' | 'yearly'
                              )
                            }
                            className="w-full px-3 py-2 min-h-[44px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none"
                          >
                            <option value="daily">Daily</option>
                            <option value="weekly">Weekly</option>
                            <option value="monthly">Monthly</option>
                            <option value="yearly">Yearly</option>
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Summary & Submit Column */}
          <div className="lg:col-span-5 flex flex-col justify-between p-5 bg-[var(--surface-container-low)] rounded-2xl border border-[var(--outline-variant)]/25">
            <div>
              <div className="text-xs font-semibold text-[var(--on-surface-variant)]">
                12-Month Summary
              </div>
              <div className="font-mono tabular-nums text-2xl font-bold text-[var(--primary)] mt-1">
                {formatCurrency(finalProjection.total, currency, { showDecimals: true })}
              </div>

              {daysElapsed > 0 && principal > 0 && (
                <div className="my-3 p-3 rounded-xl bg-[var(--surface-container-high)]/80 border border-[var(--secondary)]/25 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-[var(--on-surface-variant)]">Elapsed</span>
                    <span className="font-mono tabular-nums font-semibold text-[var(--secondary)]">
                      {daysElapsed} day{daysElapsed === 1 ? '' : 's'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[var(--on-surface-variant)]">Accrued so far</span>
                    <span className="font-mono tabular-nums font-semibold text-[var(--on-surface)]">
                      {formatCurrency(backdatedCalc.totalAccruedInterest, currency, {
                        showDecimals: true,
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between pt-1.5 border-t border-[var(--outline-variant)]/20">
                    <span className="font-semibold text-[var(--on-surface)]">Current Balance</span>
                    <span className="font-mono tabular-nums font-bold text-[var(--primary)]">
                      {formatCurrency(backdatedCalc.currentBalance, currency, {
                        showDecimals: true,
                      })}
                    </span>
                  </div>
                </div>
              )}

              <div className="h-24 w-full my-4 flex items-end gap-1 pt-3 pb-1 border-b border-[var(--outline-variant)]/20">
                {projection.map((pt, idx) => {
                  const maxVal = finalProjection.total || 1;
                  const heightPercent =
                    principal > 0 ? Math.max(15, (pt.total / maxVal) * 100) : 12;
                  return (
                    <div
                      key={idx}
                      className={`flex-1 rounded-t transition-all ${
                        principal > 0
                          ? 'bg-[var(--primary)]/70 hover:bg-[var(--primary)]'
                          : 'bg-[var(--outline-variant)]/40'
                      }`}
                      style={{ height: `${heightPercent}%` }}
                      title={`Month ${pt.month}: ${formatCurrency(pt.total, currency, {
                        showDecimals: true,
                      })}`}
                    />
                  );
                })}
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex justify-between text-[var(--on-surface-variant)]">
                  <span>Principal</span>
                  <span className="font-mono tabular-nums font-semibold text-[var(--on-surface)]">
                    {formatCurrency(principal, currency, { showDecimals: true })}
                  </span>
                </div>
                <div className="flex justify-between text-[var(--on-surface-variant)]">
                  <span>Estimated Interest</span>
                  <span className="font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                    +{formatCurrency(finalProjection.interest, currency, { showDecimals: true })}
                  </span>
                </div>
                <div className="flex justify-between text-[var(--on-surface-variant)] pt-2 border-t border-[var(--outline-variant)]/20">
                  <span>Direction</span>
                  <span className="font-semibold text-[var(--on-surface)]">
                    {direction === 'lent' ? 'They owe you' : 'You owe them'}
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-6 pt-4 border-t border-[var(--outline-variant)]/20">
              <button
                type="submit"
                disabled={
                  loading ||
                  checkingCooldown ||
                  isCurrentUserIsolated ||
                  Boolean(cooldown && !cooldown.allowed)
                }
                className="w-full min-h-[48px] py-3 px-4 bg-[var(--primary)] text-[var(--on-primary)] rounded-xl font-semibold text-sm hover:opacity-95 active:scale-[0.98] transition-all flex items-center justify-center gap-2 shadow-md disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {cooldown && !cooldown.allowed ? 'lock' : 'send'}
                </span>
                <span>
                  {loading
                    ? 'Sending...'
                    : checkingCooldown
                    ? 'Checking...'
                    : cooldown && !cooldown.allowed
                    ? cooldown.requiresConnection
                      ? cooldown.contactRequestStatus === 'pending'
                        ? 'Connection Pending'
                        : cooldown.contactRequestStatus === 'declined'
                        ? 'Connection Declined'
                        : 'Connect First'
                      : 'Request Restricted'
                    : 'Send Request'}
                </span>
              </button>
              <p className="text-[11px] text-[var(--on-surface-variant)] text-center mt-2">
                Your friend will be notified to review and accept these terms.
              </p>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}
