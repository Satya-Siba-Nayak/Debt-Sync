'use client';

import React, { useState, useEffect, useMemo, useId } from 'react';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import { formatCurrency, SUPPORTED_CURRENCIES, CURRENCY_SYMBOLS } from '@/lib/utils/currency';
import { round2 } from '@/lib/utils/interest';
import { calculateEqualSplit, buildSplitNotes } from '@/lib/utils/split-bills';
import type { SplitBillDetails, SplitBillParticipant } from '@/lib/types/database';
import { resolveContactForDebt, searchMyContacts } from '@/lib/utils/profile-lookup';
import { checkDebtRequestCooldown, invalidateCooldownCache } from '@/lib/utils/debt-cooldown';
import { PhoneInput } from '../ui/PhoneInput';
import { Avatar } from '../ui/Avatar';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { getLedgerCache, invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { useToast } from '@/components/ui/ToastProvider';

const SYSTEM_PURGED_USER_ID = '00000000-0000-0000-0000-000000000001';

export interface SplitPersonOption {
  id: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  avatar_url?: string | null;
}

export interface SplitBillModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSplitCreated?: () => void;
  onSwitchToSingle?: () => void;
}

interface RawProfileJoin {
  id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  is_purged?: boolean;
}

interface RawContactJoin {
  contact_id: string;
  nickname: string | null;
  profile: RawProfileJoin | RawProfileJoin[] | null;
}

interface RawDebtJoin {
  lender_id: string;
  borrower_id: string;
  lender: RawProfileJoin | RawProfileJoin[] | null;
  borrower: RawProfileJoin | RawProfileJoin[] | null;
}

function unwrapProfile(p: RawProfileJoin | RawProfileJoin[] | null | undefined): RawProfileJoin | null {
  if (!p) return null;
  return Array.isArray(p) ? p[0] || null : p;
}

const CATEGORY_SUGGESTIONS = [
  { label: 'Dinner', icon: 'restaurant' },
  { label: 'Drinks', icon: 'local_bar' },
  { label: 'Groceries', icon: 'shopping_cart' },
  { label: 'Trip / Stay', icon: 'flight' },
  { label: 'Cab / Ride', icon: 'local_taxi' },
  { label: 'Rent', icon: 'home' },
  { label: 'Utilities', icon: 'bolt' },
];

export function SplitBillModal(props: SplitBillModalProps) {
  if (!props.isOpen) return null;
  return <SplitBillModalInner {...props} />;
}

function SplitBillModalInner({
  isOpen,
  onClose,
  onSplitCreated,
  onSwitchToSingle,
}: SplitBillModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const idPrefix = useId();

  const [currentUser, setCurrentUser] = useState<{
    id: string;
    name: string;
    email: string;
    avatar_url?: string | null;
  } | null>(null);
  const [isCurrentUserIsolated, setIsCurrentUserIsolated] = useState(false);

  // Form inputs — start empty with hero amount input
  const [title, setTitle] = useState('');
  const [totalAmountStr, setTotalAmountStr] = useState('');
  const [totalAmount, setTotalAmount] = useState<number>(0);
  const [currency, setCurrency] = useState('inr');
  const [includeSelf, setIncludeSelf] = useState(true);
  const [transactionDate, setTransactionDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');

  // Optional interest accordion
  const [isInterestOpen, setIsInterestOpen] = useState(false);
  const [interestType, setInterestType] = useState<'none' | 'simple' | 'compound'>('none');
  const [interestRateStr, setInterestRateStr] = useState<string>('0.00');
  const [interestRate, setInterestRate] = useState<number>(0);
  const [compoundFreq, setCompoundFreq] = useState<'daily' | 'weekly' | 'monthly' | 'yearly'>('monthly');

  // Participants (own contacts & private shadows only)
  const [contacts, setContacts] = useState<SplitPersonOption[]>([]);
  const [selectedParticipants, setSelectedParticipants] = useState<SplitPersonOption[]>([]);
  const [personSearch, setPersonSearch] = useState('');
  const [searchState, setSearchState] = useState<{
    key: string;
    results: SplitPersonOption[];
  }>({ key: '', results: [] });

  // Inline Add New Friend (Email OR Phone)
  const [isAddingNewPerson, setIsAddingNewPerson] = useState(false);
  const [newPersonName, setNewPersonName] = useState('');
  const [newPersonEmail, setNewPersonEmail] = useState('');
  const [newPersonPhone, setNewPersonPhone] = useState('');
  const [defaultCountryCode, setDefaultCountryCode] = useState('+91');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const resetForm = () => {
    setTitle('');
    setTotalAmountStr('');
    setTotalAmount(0);
    setIncludeSelf(true);
    setTransactionDate(new Date().toISOString().split('T')[0]);
    setDueDate('');
    setNotes('');
    setSelectedParticipants([]);
    setPersonSearch('');
    setSearchState({ key: '', results: [] });
    setIsAddingNewPerson(false);
    setNewPersonName('');
    setNewPersonEmail('');
    setNewPersonPhone('');
    setIsInterestOpen(false);
    setInterestType('none');
    setInterestRate(0);
    setInterestRateStr('0.00');
    setCompoundFreq('monthly');
    setError('');
  };

  // Load initial user and own contacts on open
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    async function loadData() {
      try {
        const user = await getCurrentUserFast(supabase);
        if (!user || cancelled) return;

        setCurrentUser({
          id: user.id,
          name: user.user_metadata?.full_name || user.email || 'You',
          email: user.email || '',
          avatar_url: user.user_metadata?.avatar_url || null,
        });

        let resolvedType: 'none' | 'simple' | 'compound' = 'none';
        let resolvedRate = 0;
        let resolvedFreq: 'daily' | 'weekly' | 'monthly' | 'yearly' = 'monthly';

        if (typeof window !== 'undefined') {
          const localType = localStorage.getItem('debtsync_default_interest_type') as
            | 'none'
            | 'simple'
            | 'compound'
            | null;
          const localRate = localStorage.getItem('debtsync_default_interest_rate');
          const localFreq = localStorage.getItem('debtsync_default_compound_freq') as
            | 'daily'
            | 'weekly'
            | 'monthly'
            | 'yearly'
            | null;
          const localCode = localStorage.getItem('debtsync_default_country_code');
          if (localCode) setDefaultCountryCode(localCode);
          if (localType) {
            resolvedType = localType;
            const parsed = localRate ? parseFloat(localRate) : 0;
            resolvedRate = localType !== 'none' && !isNaN(parsed) ? Math.min(500, Math.max(0, parsed)) : 0;
            if (localFreq) resolvedFreq = localFreq;
          }
        }

        try {
          const { data: settings } = await supabase
            .from('user_settings')
            .select(
              'default_currency, default_country_code, default_interest_type, default_interest_rate, default_compound_freq'
            )
            .eq('user_id', user.id)
            .maybeSingle();

          if (!cancelled && settings) {
            if (settings.default_currency) setCurrency(settings.default_currency);
            if (settings.default_country_code) setDefaultCountryCode(settings.default_country_code);
            if (settings.default_interest_type) {
              resolvedType = settings.default_interest_type as 'none' | 'simple' | 'compound';
              const parsed = Number(settings.default_interest_rate);
              resolvedRate =
                resolvedType !== 'none' && !isNaN(parsed) ? Math.min(500, Math.max(0, parsed)) : 0;
            }
            if (settings.default_compound_freq) {
              resolvedFreq = settings.default_compound_freq as
                | 'daily'
                | 'weekly'
                | 'monthly'
                | 'yearly';
            }
          }
        } catch {}

        if (!cancelled) {
          setInterestType(resolvedType);
          setInterestRate(resolvedRate);
          setInterestRateStr(resolvedRate > 0 ? resolvedRate.toFixed(2) : '0.00');
          setCompoundFreq(resolvedFreq);
          setIsInterestOpen(resolvedType !== 'none' && resolvedRate > 0);
        }

        const { data: profile } = await supabase
          .from('profiles')
          .select('is_isolated')
          .eq('id', user.id)
          .maybeSingle();
        if (!cancelled) setIsCurrentUserIsolated(Boolean(profile?.is_isolated));

        const peopleMap = new Map<string, SplitPersonOption>();
        const cached = getLedgerCache();
        if (cached?.people) {
          for (const p of cached.people) {
            if (!p.id || p.id === SYSTEM_PURGED_USER_ID || p.id === user.id) continue;
            peopleMap.set(p.id, {
              id: p.id,
              name: p.name,
              email: p.email,
              phone: p.phone,
              avatar_url: p.avatarUrl,
            });
          }
        }

        const [contactsRes, debtsRes] = await Promise.all([
          supabase
            .from('contacts')
            .select(`
              contact_id, nickname,
              profile:profiles!contacts_contact_id_fkey(id, email, full_name, phone, avatar_url, is_purged)
            `)
            .eq('owner_id', user.id),
          supabase
            .from('debts')
            .select(`
              lender_id, borrower_id,
              lender:profiles!debts_lender_id_fkey(id, email, full_name, phone, avatar_url, is_purged),
              borrower:profiles!debts_borrower_id_fkey(id, email, full_name, phone, avatar_url, is_purged)
            `)
            .or(`lender_id.eq.${user.id},borrower_id.eq.${user.id}`)
            .neq('status', 'declined'),
        ]);

        for (const c of (contactsRes.data || []) as unknown as RawContactJoin[]) {
          const prof = unwrapProfile(c.profile);
          if (prof && c.contact_id !== SYSTEM_PURGED_USER_ID && !prof.is_purged) {
            peopleMap.set(c.contact_id, {
              id: c.contact_id,
              name: c.nickname || prof.full_name || prof.email,
              email: prof.email,
              phone: prof.phone,
              avatar_url: prof.avatar_url,
            });
          }
        }

        for (const d of (debtsRes.data || []) as unknown as RawDebtJoin[]) {
          const isLender = d.lender_id === user.id;
          const other = unwrapProfile(isLender ? d.borrower : d.lender);
          if (
            other &&
            other.id !== user.id &&
            other.id !== SYSTEM_PURGED_USER_ID &&
            !other.is_purged &&
            !peopleMap.has(other.id)
          ) {
            peopleMap.set(other.id, {
              id: other.id,
              name: other.full_name || other.email,
              email: other.email,
              phone: other.phone,
              avatar_url: other.avatar_url,
            });
          }
        }

        if (!cancelled) setContacts(Array.from(peopleMap.values()));
      } catch (err) {
        console.error('Error loading split bill data:', err);
      }
    }

    loadData();
    return () => {
      cancelled = true;
    };
  }, [isOpen, supabase]);

  const trimmedSearchTerm = personSearch.trim();
  const searchKey =
    currentUser?.id && trimmedSearchTerm.length >= 2
      ? `${currentUser.id}:${trimmedSearchTerm.toLowerCase()}`
      : '';
  const extraSearchResults =
    searchKey && searchState.key === searchKey ? searchState.results : [];
  const isSearchingContacts = Boolean(searchKey && searchState.key !== searchKey);

  // Privacy-safe search strictly across caller's own contacts & private placeholders
  useEffect(() => {
    if (!searchKey || !currentUser?.id) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const results = await searchMyContacts(currentUser.id, trimmedSearchTerm, 6);
        const existingIds = new Set([
          ...contacts.map((c) => c.id),
          ...selectedParticipants.map((p) => p.id),
          currentUser.id,
          SYSTEM_PURGED_USER_ID,
        ]);
        const mapped: SplitPersonOption[] = results
          .filter((p) => !p.is_purged && !existingIds.has(p.id))
          .map((p) => ({
            id: p.id,
            name: p.full_name || p.email,
            email: p.email,
            phone: p.phone,
            avatar_url: p.avatar_url,
          }));
        if (!cancelled) setSearchState({ key: searchKey, results: mapped });
      } catch (err) {
        console.warn('Contact search notice:', err);
        if (!cancelled) setSearchState({ key: searchKey, results: [] });
      }
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchKey, trimmedSearchTerm, currentUser?.id, contacts, selectedParticipants]);

  const handleAmountChange = (val: string) => {
    const cleaned = val.replace(/[^\d.]/g, '');
    const parts = cleaned.split('.');
    let sanitized = parts.length > 2 ? `${parts[0]}.${parts.slice(1).join('')}` : cleaned;
    if (parts.length === 2 && parts[1].length > 2) {
      sanitized = `${parts[0]}.${parts[1].slice(0, 2)}`;
    }
    sanitized = sanitized.replace(/^0+(?=\d)/, '');
    setTotalAmountStr(sanitized);
    setTotalAmount(Math.max(0, parseFloat(sanitized) || 0));
  };

  const handleInterestRateChange = (val: string) => {
    const sanitized = val.replace(/^0+(?=\d)/, '');
    setInterestRateStr(sanitized);
    const parsed = parseFloat(sanitized);
    if (isNaN(parsed) || parsed < 0) {
      setInterestRate(0);
    } else {
      setInterestRate(Math.min(500, round2(parsed)));
    }
  };

  const handleToggleParticipant = (person: SplitPersonOption) => {
    setSelectedParticipants((prev) => {
      const exists = prev.some((p) => p.id === person.id);
      if (exists) return prev.filter((p) => p.id !== person.id);
      return [...prev, person];
    });
    setPersonSearch('');
  };

  const handleRemoveParticipant = (personId: string) => {
    setSelectedParticipants((prev) => prev.filter((p) => p.id !== personId));
  };

  const handleAddNewPersonSubmit = async () => {
    const cleanName = newPersonName.trim();
    const cleanEmail = newPersonEmail.trim().toLowerCase();
    const cleanPhone = newPersonPhone.trim();
    const phoneDigits = cleanPhone.replace(/[^\d]/g, '');

    if (!cleanName) {
      setError('Please enter your friend’s name.');
      return;
    }
    if (!cleanEmail && phoneDigits.length < 7) {
      setError('Please provide either a valid email address or a phone number.');
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }
    if (cleanPhone && phoneDigits.length < 7) {
      setError('Please enter a valid phone number.');
      return;
    }

    try {
      setLoading(true);
      setError('');

      const resolved = await resolveContactForDebt({
        fullName: cleanName,
        email: cleanEmail || undefined,
        phone: cleanPhone || undefined,
      });

      const newPerson: SplitPersonOption = {
        id: resolved.profileId,
        name: resolved.displayName || cleanName,
        email: cleanEmail || null,
        phone: cleanPhone || null,
      };

      setContacts((prev) => [newPerson, ...prev.filter((p) => p.id !== resolved.profileId)]);
      setSelectedParticipants((prev) => [...prev.filter((p) => p.id !== resolved.profileId), newPerson]);

      setNewPersonName('');
      setNewPersonEmail('');
      setNewPersonPhone('');
      setIsAddingNewPerson(false);
      setPersonSearch('');
      toast.success(`Added ${newPerson.name} to split.`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to add new friend.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const totalCount = selectedParticipants.length + (includeSelf ? 1 : 0);
  const shares = useMemo(() => {
    if (totalCount <= 0 || totalAmount <= 0) return [];
    return calculateEqualSplit(totalAmount, totalCount);
  }, [totalAmount, totalCount]);

  const myShare = includeSelf ? shares[0] || 0 : 0;
  const participantShares = useMemo(() => {
    const startIndex = includeSelf ? 1 : 0;
    return selectedParticipants.map((p, idx) => ({
      ...p,
      shareAmount: shares[startIndex + idx] || 0,
    }));
  }, [selectedParticipants, shares, includeSelf]);

  const totalOwedToMe = round2(participantShares.reduce((s, p) => s + p.shareAmount, 0));

  const filteredContacts = useMemo(() => {
    const q = personSearch.trim().toLowerCase();
    if (!q) return [];
    const existingIds = new Set(selectedParticipants.map((p) => p.id));
    return contacts.filter(
      (c) =>
        !existingIds.has(c.id) &&
        ((c.name && c.name.toLowerCase().includes(q)) ||
          (c.email && c.email.toLowerCase().includes(q)) ||
          (c.phone && c.phone.includes(q)))
    );
  }, [contacts, personSearch, selectedParticipants]);

  const quickPickContacts = useMemo(() => {
    const selectedIds = new Set(selectedParticipants.map((p) => p.id));
    return contacts.filter((c) => !selectedIds.has(c.id)).slice(0, 5);
  }, [contacts, selectedParticipants]);

  const handleClose = () => {
    resetForm();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (isCurrentUserIsolated) {
      setError('Your account is currently restricted. Creating transactions is disabled.');
      return;
    }

    const numericTotal = round2(totalAmount);
    if (!Number.isFinite(numericTotal) || numericTotal <= 0) {
      setError('Please enter a valid bill amount greater than zero.');
      return;
    }

    if (!title.trim()) {
      setError('Please enter a title for this expense (e.g. Dinner, Groceries).');
      return;
    }

    if (selectedParticipants.length === 0) {
      setError('Please add at least one friend to split the bill with.');
      return;
    }

    if (!includeSelf && selectedParticipants.length < 2) {
      setError('When not including yourself, add at least two friends to split the bill.');
      return;
    }

    setLoading(true);

    try {
      const user = await getCurrentUserFast(supabase);
      if (!user) throw new Error('Your session expired. Please sign in again.');

      for (const p of selectedParticipants) {
        const cooldownCheck = await checkDebtRequestCooldown(supabase, p.id);
        if (!cooldownCheck.allowed) {
          throw new Error(
            `Cannot split bill with ${p.name}: ${cooldownCheck.message || 'Please connect first.'}`
          );
        }
      }

      const groupId = crypto.randomUUID();
      const originationDate = transactionDate ? new Date(`${transactionDate}T12:00:00Z`) : new Date();
      const dueDateIso = dueDate ? `${dueDate}T12:00:00Z` : null;
      const clampedRate =
        interestType === 'none' ? null : round2(Math.min(500, Math.max(0, Number(interestRate) || 0)));

      // Minimize PII inside split_details JSON (omit raw email/phone)
      const fullParticipantsList: SplitBillParticipant[] = [];
      const sharePct = totalCount > 0 ? round2(100 / totalCount) : 0;

      if (includeSelf) {
        fullParticipantsList.push({
          userId: user.id,
          name: currentUser?.name || 'Organizer',
          avatarUrl: currentUser?.avatar_url || null,
          isPayer: true,
          shareAmount: myShare,
          percentage: sharePct,
          status: 'settled',
        });
      }

      for (const p of participantShares) {
        fullParticipantsList.push({
          userId: p.id,
          name: p.name,
          avatarUrl: p.avatar_url || null,
          isPayer: false,
          shareAmount: p.shareAmount,
          percentage: sharePct,
          status: 'pending',
        });
      }

      const splitDetails: SplitBillDetails = {
        groupId,
        title: title.trim(),
        totalAmount: numericTotal,
        currency,
        splitMode: 'equal',
        payerId: user.id,
        payerName: currentUser?.name || 'Organizer',
        includePayerInSplit: includeSelf,
        participants: fullParticipantsList,
        notes: notes.trim() || null,
        createdAt: originationDate.toISOString(),
        interestType,
        interestRate: clampedRate,
        compoundFreq: interestType === 'compound' ? compoundFreq : null,
        dueDate: dueDateIso,
      };

      const encodedNotes = buildSplitNotes(splitDetails, notes);

      for (const p of participantShares) {
        let debtCreated = false;
        const cleanUserNote = notes.trim() || null;
        const debtId = crypto.randomUUID();
        const debtPayload = {
          id: debtId,
          created_by: user.id,
          lender_id: user.id,
          borrower_id: p.id,
          principal: p.shareAmount,
          currency,
          interest_type: interestType,
          interest_rate: clampedRate,
          compound_freq: interestType === 'compound' ? compoundFreq : null,
          due_date: dueDateIso,
          status: 'pending' as const,
          notes: cleanUserNote,
          created_at: originationDate.toISOString(),
        };

        try {
          const { error: insertErr } = await supabase.from('debts').insert({
            ...debtPayload,
            split_group_id: groupId,
            split_details: splitDetails,
          });
          if (!insertErr) debtCreated = true;
        } catch {}

        if (!debtCreated) {
          const { error: fallbackErr } = await supabase.from('debts').insert({
            ...debtPayload,
            notes: encodedNotes,
          });
          if (fallbackErr) throw fallbackErr;
        }

        invalidateCooldownCache(p.id);
      }

      await supabase.from('activity_log').insert({
        user_id: user.id,
        action: 'debt_split_created',
        details: {
          groupId,
          title: title.trim(),
          totalAmount: numericTotal,
          currency,
          includeSelf,
          totalParticipants: totalCount,
          participantCount: selectedParticipants.length,
          totalOwedToYou: totalOwedToMe,
          interestType,
          interestRate: clampedRate,
          compoundFreq: interestType === 'compound' ? compoundFreq : null,
          dueDate: dueDate || null,
          participants: fullParticipantsList.map((pt) => ({
            id: pt.userId,
            name: pt.name,
            share: pt.shareAmount,
            isPayer: pt.isPayer,
          })),
        },
      });

      invalidateLedgerCache();
      toast.success(
        `Split bill sent to ${selectedParticipants.length} ${
          selectedParticipants.length === 1 ? 'person' : 'people'
        }!`
      );
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      resetForm();
      onSplitCreated?.();
      onClose();
    } catch (err: unknown) {
      console.error('Error creating split bill:', err);
      const msg = err instanceof Error ? err.message : 'Failed to create split bill.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const currencySymbol = CURRENCY_SYMBOLS[currency.toLowerCase()] || currency.toUpperCase();
  const peopleLabel = `${totalCount} ${totalCount === 1 ? 'person' : 'people'}`;
  const selectedLabel = `${selectedParticipants.length} ${
    selectedParticipants.length === 1 ? 'person' : 'people'
  }`;

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Split a Bill"
      subtitle="Divide an expense evenly across friends with exact rounding"
      maxWidth="max-w-2xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5 font-sans">
        {/* Mode Switcher */}
        <div className="flex bg-[var(--surface-container-low)] p-1 rounded-xl border border-[var(--outline-variant)]/25">
          <button
            type="button"
            onClick={() => {
              resetForm();
              onSwitchToSingle?.();
            }}
            className="flex-1 min-h-[40px] py-2 px-3 rounded-lg text-xs font-medium text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] transition-all flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">person</span>
            <span>One-on-One</span>
          </button>
          <button
            type="button"
            className="flex-1 min-h-[40px] py-2 px-3 rounded-lg text-xs font-semibold bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs transition-all flex items-center justify-center gap-1.5"
          >
            <span className="material-symbols-outlined text-[16px]">call_split</span>
            <span>Split a Bill</span>
          </button>
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-[var(--error)] text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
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
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-600 dark:text-red-400 text-xs flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">security</span>
            <span>Your account is currently restricted. Creating new transactions is disabled.</span>
          </div>
        )}

        {/* Hero Bill Amount & Currency */}
        <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`${idPrefix}-total-amount`}
              className="text-xs font-semibold text-[var(--on-surface-variant)]"
            >
              Total Bill Amount <span className="text-[var(--error)]">*</span>
            </label>
            <label htmlFor={`${idPrefix}-currency`} className="sr-only">
              Currency
            </label>
            <select
              id={`${idPrefix}-currency`}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-xs font-mono font-semibold uppercase outline-none focus:border-[var(--primary)] cursor-pointer"
            >
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code.toUpperCase()} ({c.symbol})
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-baseline gap-2">
            <span className="font-mono text-2xl sm:text-3xl font-bold text-[var(--on-surface-variant)] select-none">
              {currencySymbol.trim()}
            </span>
            <input
              id={`${idPrefix}-total-amount`}
              type="text"
              inputMode="decimal"
              required
              value={totalAmountStr}
              onChange={(e) => handleAmountChange(e.target.value)}
              placeholder="0.00"
              className="amount-hero-input w-full bg-transparent text-[var(--on-surface)] font-mono tabular-nums text-4xl sm:text-5xl font-bold outline-none placeholder:text-[var(--outline)]/50"
            />
          </div>
        </div>

        {/* Expense Title & Quick Category Chips */}
        <div>
          <label
            htmlFor={`${idPrefix}-title`}
            className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1.5"
          >
            What was this for? <span className="text-[var(--error)]">*</span>
          </label>
          <input
            id={`${idPrefix}-title`}
            type="text"
            required
            placeholder="e.g. Dinner, Goa Airbnb, Groceries"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)] focus:ring-1 focus:ring-[var(--primary)]/30 transition-all"
          />

          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            {CATEGORY_SUGGESTIONS.map((cat) => (
              <button
                key={cat.label}
                type="button"
                onClick={() => setTitle(cat.label)}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-all flex items-center gap-1 cursor-pointer ${
                  title === cat.label
                    ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                    : 'bg-[var(--surface-container-low)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/25 hover:border-[var(--outline-variant)]'
                }`}
              >
                <span className="material-symbols-outlined text-[14px]">{cat.icon}</span>
                <span>{cat.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Include Self Accessible Switch */}
        <div className="p-3.5 rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-[var(--primary)]/12 text-[var(--primary)] flex items-center justify-center shrink-0">
              <span className="material-symbols-outlined text-[20px]">person_check</span>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[var(--on-surface)]">Include myself in the split</p>
              <p className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">
                {includeSelf
                  ? `Split evenly across ${peopleLabel}`
                  : selectedParticipants.length > 0
                  ? `Split 100% among ${selectedLabel}`
                  : 'You paid on behalf of others'}
              </p>
            </div>
          </div>

          <label className="relative inline-flex items-center cursor-pointer shrink-0">
            <input
              type="checkbox"
              role="switch"
              aria-checked={includeSelf}
              aria-label="Include myself in the split calculation"
              checked={includeSelf}
              onChange={(e) => setIncludeSelf(e.target.checked)}
              className="sr-only peer"
            />
            <div className="w-11 h-6 bg-[var(--outline-variant)] rounded-full peer peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--primary)] peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[var(--surface-container-low)] peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--primary)]" />
          </label>
        </div>

        {/* Split Breakdown Card */}
        {totalAmount > 0 && totalCount > 0 && (
          <div className="p-4 rounded-xl border border-[var(--primary)]/25 bg-[var(--primary)]/5 space-y-3">
            <div className="flex justify-between items-center text-xs flex-wrap gap-2">
              <span className="font-semibold text-[var(--on-surface)] flex items-center gap-1.5">
                <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">calculate</span>
                <span>Breakdown ({peopleLabel})</span>
              </span>
              <div className="flex items-center gap-2">
                {interestType !== 'none' && interestRate > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono tabular-nums font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30">
                    +{interestRate}% {interestType} APR
                  </span>
                )}
                <span className="text-[var(--primary)] font-mono tabular-nums font-bold">
                  {formatCurrency(totalAmount, currency, { showDecimals: true })} Total
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
              <div className="bg-[var(--surface-container-lowest)] p-2.5 rounded-lg border border-[var(--outline-variant)]/20">
                <span className="text-[11px] text-[var(--on-surface-variant)] block">Each Share</span>
                <span className="font-mono tabular-nums font-bold text-sm text-[var(--on-surface)]">
                  {formatCurrency(shares[0] || 0, currency, { showDecimals: true })}
                </span>
              </div>

              {includeSelf && (
                <div className="bg-[var(--surface-container-lowest)] p-2.5 rounded-lg border border-[var(--outline-variant)]/20">
                  <span className="text-[11px] text-[var(--on-surface-variant)] block">Your Share</span>
                  <span className="font-mono tabular-nums font-bold text-sm text-emerald-700 dark:text-emerald-400">
                    {formatCurrency(myShare, currency, { showDecimals: true })}
                  </span>
                </div>
              )}

              <div className="bg-[var(--surface-container-lowest)] p-2.5 rounded-lg border border-[var(--outline-variant)]/20 col-span-2 sm:col-span-1">
                <span className="text-[11px] text-[var(--on-surface-variant)] block">Owed to You</span>
                <span className="font-mono tabular-nums font-bold text-sm text-[var(--primary)]">
                  {formatCurrency(totalOwedToMe, currency, { showDecimals: true })}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Participants Section */}
        <div>
          <div className="flex justify-between items-center mb-2 gap-2">
            <label
              htmlFor={`${idPrefix}-search-friends`}
              className="text-xs font-semibold text-[var(--on-surface-variant)]"
            >
              Friends in this Split ({selectedParticipants.length}){' '}
              <span className="text-[var(--error)]">*</span>
            </label>
            <span className="text-[11px] text-[var(--on-surface-variant)] font-mono tabular-nums">
              {selectedParticipants.length === 0
                ? ''
                : `${selectedLabel} owe ${formatCurrency(totalOwedToMe, currency, { showDecimals: true })}`}
            </span>
          </div>

          <div className="space-y-2 mb-3">
            {includeSelf && (
              <div className="p-2.5 rounded-xl border border-[var(--primary)]/30 bg-[var(--primary)]/10 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar name={currentUser?.name || 'You'} src={currentUser?.avatar_url} size="sm" />
                  <div className="min-w-0">
                    <p className="font-semibold text-xs text-[var(--on-surface)] truncate">
                      {currentUser?.name || 'You'}{' '}
                      <span className="font-normal text-[var(--on-surface-variant)]">(Paid)</span>
                    </p>
                    <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                      Share:{' '}
                      <span className="font-mono tabular-nums">
                        {formatCurrency(myShare, currency, { showDecimals: true })}
                      </span>
                    </p>
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 shrink-0">
                  Paid
                </span>
              </div>
            )}

            {participantShares.map((p) => (
              <div
                key={p.id}
                className="p-2.5 rounded-xl border border-[var(--outline-variant)]/25 bg-[var(--surface-container-low)] flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Avatar name={p.name} src={p.avatar_url} size="sm" />
                  <div className="min-w-0">
                    <p className="font-semibold text-xs text-[var(--on-surface)] truncate">{p.name}</p>
                    <p className="text-[11px] text-[var(--on-surface-variant)] truncate">
                      {p.email && !p.email.endsWith('@phone.debtsync.local')
                        ? p.email
                        : p.phone || 'Contact'}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right">
                    <span className="font-mono tabular-nums text-xs font-bold text-[var(--on-surface)] block">
                      {formatCurrency(p.shareAmount, currency, { showDecimals: true })}
                    </span>
                    <span className="text-[10px] text-amber-700 dark:text-amber-400 block">Owes you</span>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleRemoveParticipant(p.id)}
                    aria-label={`Remove ${p.name}`}
                    className="w-9 h-9 rounded-lg text-[var(--on-surface-variant)] hover:text-[var(--error)] hover:bg-[var(--surface-container)] flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[18px]">close</span>
                  </button>
                </div>
              </div>
            ))}
          </div>

          {quickPickContacts.length > 0 && !isAddingNewPerson && (
            <div className="mb-3">
              <span className="text-[11px] text-[var(--on-surface-variant)] block mb-1.5">
                Quick add:
              </span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {quickPickContacts.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => handleToggleParticipant(c)}
                    className="px-2.5 py-1.5 rounded-full text-xs font-medium bg-[var(--surface-container-low)] hover:bg-[var(--surface-container)] border border-[var(--outline-variant)]/30 text-[var(--on-surface)] transition-all flex items-center gap-1 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[14px] text-[var(--primary)]">add</span>
                    <span className="truncate max-w-[120px]">{c.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isAddingNewPerson ? (
            <div className="space-y-2">
              <div className="relative">
                <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-[var(--on-surface-variant)]">
                  search
                </span>
                <input
                  id={`${idPrefix}-search-friends`}
                  type="text"
                  placeholder="Search your contacts..."
                  value={personSearch}
                  onChange={(e) => setPersonSearch(e.target.value)}
                  className="w-full pl-9 pr-9 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-base md:text-sm text-[var(--on-surface)] outline-none focus:border-[var(--primary)]"
                />
                {isSearchingContacts && (
                  <span className="material-symbols-outlined absolute right-3 top-1/2 -translate-y-1/2 text-[16px] text-[var(--primary)] animate-spin">
                    progress_activity
                  </span>
                )}
              </div>

              {personSearch.trim().length > 0 && (
                <div className="max-h-48 overflow-y-auto overscroll-contain modal-scroll-container rounded-xl border border-[var(--outline-variant)]/20 p-1.5 bg-[var(--surface-container-low)] space-y-1">
                  {filteredContacts.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleToggleParticipant(p)}
                      className="w-full min-h-[44px] text-left p-2 rounded-lg hover:bg-[var(--surface)] transition-colors flex items-center justify-between cursor-pointer"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar name={p.name} src={p.avatar_url} size="sm" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[var(--on-surface)] truncate">{p.name}</p>
                          <p className="text-[11px] text-[var(--on-surface-variant)] truncate">
                            {p.email && !p.email.endsWith('@phone.debtsync.local')
                              ? p.email
                              : p.phone || 'Contact'}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-[var(--primary)] shrink-0 ml-2">+ Add</span>
                    </button>
                  ))}

                  {extraSearchResults.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleToggleParticipant(p)}
                      className="w-full min-h-[44px] text-left p-2 rounded-lg hover:bg-[var(--surface)] transition-colors flex items-center justify-between cursor-pointer border-t border-[var(--outline-variant)]/10"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Avatar name={p.name} src={p.avatar_url} size="sm" />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[var(--on-surface)] truncate">{p.name}</p>
                          <p className="text-[11px] text-[var(--on-surface-variant)] truncate">
                            {p.email && !p.email.endsWith('@phone.debtsync.local')
                              ? p.email
                              : p.phone || 'Contact'}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-[var(--primary)] shrink-0 ml-2">+ Add</span>
                    </button>
                  ))}

                  {filteredContacts.length === 0 &&
                    extraSearchResults.length === 0 &&
                    !isSearchingContacts && (
                      <div className="p-3 text-center text-xs text-[var(--on-surface-variant)]">
                        No matching contacts saved yet. Add them below.
                      </div>
                    )}
                </div>
              )}

              <button
                type="button"
                onClick={() => setIsAddingNewPerson(true)}
                className="w-full min-h-[44px] py-2 px-3 rounded-xl border border-dashed border-[var(--outline-variant)]/60 text-[var(--primary)] hover:bg-[var(--primary)]/5 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">person_add</span>
                <span>+ Add New Friend (Email or Phone)</span>
              </button>
            </div>
          ) : (
            <div className="p-4 bg-[var(--surface-container-low)] rounded-xl border border-[var(--primary)]/30 space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-xs font-semibold text-[var(--on-surface)] flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                    person_add
                  </span>
                  <span>Add New Friend</span>
                </span>
                <button
                  type="button"
                  onClick={() => setIsAddingNewPerson(false)}
                  className="text-xs text-[var(--on-surface-variant)] hover:text-[var(--on-surface)] cursor-pointer font-medium"
                >
                  Cancel
                </button>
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
                  placeholder="e.g. Alex Rivera"
                  value={newPersonName}
                  onChange={(e) => setNewPersonName(e.target.value)}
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
                  placeholder="alex@example.com"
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

              <button
                type="button"
                onClick={handleAddNewPersonSubmit}
                disabled={loading}
                className="w-full min-h-[44px] py-2 px-3 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-semibold hover:opacity-95 transition-all cursor-pointer shadow-xs disabled:opacity-50"
              >
                Save &amp; Add to Split
              </button>
            </div>
          )}
        </div>

        {/* Dates (Due date always visible even at 0% interest!) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor={`${idPrefix}-expense-date`}
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1"
            >
              Expense Date
            </label>
            <input
              id={`${idPrefix}-expense-date`}
              type="date"
              value={transactionDate}
              onChange={(e) => setTransactionDate(e.target.value)}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm font-mono tabular-nums outline-none focus:border-[var(--primary)]"
            />
          </div>

          <div>
            <label
              htmlFor={`${idPrefix}-due-date`}
              className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1"
            >
              Due Date <span className="font-normal text-[var(--outline)]">(optional)</span>
            </label>
            <input
              id={`${idPrefix}-due-date`}
              type="date"
              min={transactionDate}
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm font-mono tabular-nums outline-none focus:border-[var(--primary)]"
            />
          </div>
        </div>

        {/* Optional Note */}
        <div>
          <label
            htmlFor={`${idPrefix}-notes`}
            className="block text-xs font-semibold text-[var(--on-surface-variant)] mb-1"
          >
            Notes <span className="font-normal text-[var(--outline)]">(optional)</span>
          </label>
          <input
            id={`${idPrefix}-notes`}
            type="text"
            placeholder="e.g. Includes tip, paid via UPI"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full px-3.5 py-2.5 min-h-[44px] rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
          />
        </div>

        {/* Collapsible Optional Interest Accordion */}
        <div className="rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)] overflow-hidden">
          <button
            type="button"
            onClick={() => setIsInterestOpen((o) => !o)}
            aria-expanded={isInterestOpen}
            className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between gap-2 text-left cursor-pointer hover:bg-[var(--surface-container)] transition-colors"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span className="material-symbols-outlined text-[18px] text-[var(--primary)]">percent</span>
              <span className="text-xs font-semibold text-[var(--on-surface)] truncate">
                Add Interest Terms (Optional)
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-mono tabular-nums text-[var(--on-surface-variant)]">
                {interestType === 'none'
                  ? '0%'
                  : `${interestRate}% ${interestType === 'simple' ? 'Simple' : 'Compound'}`}
              </span>
              <span className="material-symbols-outlined text-[18px] text-[var(--outline)]">
                {isInterestOpen ? 'expand_less' : 'expand_more'}
              </span>
            </div>
          </button>

          {isInterestOpen && (
            <div className="px-4 pb-4 pt-2 border-t border-[var(--outline-variant)]/20 space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setInterestType('none')}
                  className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                    interestType === 'none'
                      ? 'border-[var(--primary)] bg-[var(--primary-container)]/15 ring-1 ring-[var(--primary)]'
                      : 'border-[var(--outline-variant)]/30 hover:border-[var(--outline-variant)] bg-[var(--surface)]'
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
                      ? 'border-[var(--primary)] bg-[var(--primary-container)]/15 ring-1 ring-[var(--primary)]'
                      : 'border-[var(--outline-variant)]/30 hover:border-[var(--outline-variant)] bg-[var(--surface)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--on-surface)]">Simple</div>
                  <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">Linear APR</div>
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
                      ? 'border-[var(--primary)] bg-[var(--primary-container)]/15 ring-1 ring-[var(--primary)]'
                      : 'border-[var(--outline-variant)]/30 hover:border-[var(--outline-variant)] bg-[var(--surface)]'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--on-surface)]">Compound</div>
                  <div className="text-[11px] text-[var(--on-surface-variant)] mt-0.5">Exponential</div>
                </button>
              </div>

              {interestType !== 'none' && (
                <div className="space-y-3 pt-1">
                  <div className="flex justify-between items-center gap-3">
                    <label
                      htmlFor={`${idPrefix}-apr`}
                      className="text-xs font-medium text-[var(--on-surface-variant)]"
                    >
                      Annual Interest Rate (APR)
                    </label>

                    <div className="relative w-24">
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
                        className="w-full px-2.5 py-1.5 min-h-[40px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] font-mono tabular-nums text-base md:text-sm font-bold text-right pr-6 outline-none focus:border-[var(--primary)]"
                      />
                      <span className="absolute right-2 top-1/2 -translate-y-1/2 font-mono text-xs font-bold text-[var(--primary)] pointer-events-none">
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
                        className={`px-2.5 py-1 rounded-md font-mono tabular-nums text-xs border transition-colors cursor-pointer ${
                          interestRate === preset
                            ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] font-bold'
                            : 'border-[var(--outline-variant)]/40 hover:bg-[var(--surface-container)] text-[var(--on-surface-variant)]'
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
                        className="block text-xs font-medium text-[var(--on-surface-variant)] mb-1"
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
                        className="w-full px-3 py-2 min-h-[44px] rounded-lg border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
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

        {/* Action Buttons */}
        <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--outline-variant)]/20">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface-variant)] hover:bg-[var(--surface-container)] transition-colors cursor-pointer"
          >
            Cancel
          </button>

          <button
            type="submit"
            disabled={
              loading ||
              isCurrentUserIsolated ||
              selectedParticipants.length === 0 ||
              totalAmount <= 0
            }
            className="min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 active:scale-[0.98] transition-all shadow-md disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center gap-1.5"
          >
            {loading ? (
              <>
                <span className="material-symbols-outlined text-[16px] animate-spin">
                  progress_activity
                </span>
                <span>Sending Requests...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[16px]">call_split</span>
                <span>
                  Split {formatCurrency(totalAmount, currency, { showDecimals: true })} ({peopleLabel})
                </span>
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
