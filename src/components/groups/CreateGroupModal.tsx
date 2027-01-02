'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Avatar } from '@/components/ui/Avatar';
import { useToast } from '@/components/ui/ToastProvider';
import { createClient } from '@/lib/supabase/client';
import { getCurrentUserFast } from '@/lib/utils/auth-session';
import { SUPPORTED_CURRENCIES } from '@/lib/utils/currency';
import { searchMyContacts } from '@/lib/utils/profile-lookup';
import { isMissingMigrationError } from '@/lib/utils/debt-edit-suggestions';
import { triggerHaptic } from '@/lib/utils/haptics';
import type { GroupCategory, Profile } from '@/lib/types/database';

interface CreateGroupModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated?: (groupId: string) => void;
}

const GROUP_CATEGORIES: Array<{
  value: GroupCategory;
  label: string;
  icon: string;
}> = [
  { value: 'project', label: 'Project', icon: 'rocket_launch' },
  { value: 'trip', label: 'Trip', icon: 'flight' },
  { value: 'household', label: 'Household', icon: 'home' },
  { value: 'event', label: 'Event', icon: 'celebration' },
  { value: 'other', label: 'Other', icon: 'workspaces' },
];

export function CreateGroupModal(props: CreateGroupModalProps) {
  if (!props.isOpen) return null;
  return <CreateGroupModalInner {...props} />;
}

function CreateGroupModalInner({
  isOpen,
  onClose,
  onCreated,
}: CreateGroupModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();

  const [name, setName] = useState('');
  const [category, setCategory] = useState<GroupCategory>('project');
  const [description, setDescription] = useState('');
  const [currency, setCurrency] = useState('inr');

  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [allContacts, setAllContacts] = useState<Profile[]>([]);
  const [filteredContacts, setFilteredContacts] = useState<Profile[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;

    async function hydrate() {
      setLoadingContacts(true);
      setErrorMsg(null);
      try {
        const user = await getCurrentUserFast(supabase);
        if (cancelled || !user) return;
        setCurrentUserId(user.id);

        // Pre-load user's default currency if set
        try {
          const { data: settingsRow } = await supabase
            .from('user_settings')
            .select('default_currency')
            .eq('user_id', user.id)
            .maybeSingle();
          if (!cancelled && settingsRow?.default_currency) {
            setCurrency(String(settingsRow.default_currency).toLowerCase());
          }
        } catch {}

        // Contacts-only query scoped strictly to caller's owned contacts
        const { data: contactRows, error: contactsErr } = await supabase
          .from('contacts')
          .select(`
            nickname,
            profile:profiles!contacts_contact_id_fkey(
              id, full_name, email, phone, avatar_url, is_shadow, is_purged, is_verified, upi_id, created_at
            )
          `)
          .eq('owner_id', user.id);

        if (!cancelled && !contactsErr && Array.isArray(contactRows)) {
          const seen = new Set<string>();
          const list: Profile[] = [];
          for (const row of contactRows) {
            const rawProf = (
              row as { profile?: Profile | Profile[] | null }
            ).profile;
            const prof = Array.isArray(rawProf) ? rawProf[0] : rawProf;
            if (
              prof &&
              prof.id &&
              prof.id !== user.id &&
              !prof.is_purged &&
              !seen.has(prof.id)
            ) {
              seen.add(prof.id);
              list.push(prof);
            }
          }
          list.sort((a, b) =>
            (a.full_name || a.email || '').localeCompare(
              b.full_name || b.email || ''
            )
          );
          setAllContacts(list);
          setFilteredContacts(list);
        }
      } catch (err) {
        if (!cancelled) {
          console.warn('Unable to load contacts for group creation:', err);
        }
      } finally {
        if (!cancelled) setLoadingContacts(false);
      }
    }

    hydrate();
    return () => {
      cancelled = true;
    };
  }, [isOpen, supabase]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = contactSearch.trim();
    if (!trimmed) {
      let active = true;
      queueMicrotask(() => {
        if (active) setFilteredContacts(allContacts);
      });
      return () => {
        active = false;
      };
    }

    if (!currentUserId) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const results = await searchMyContacts(currentUserId, trimmed, 20);
      if (!cancelled) {
        setFilteredContacts(results.filter((p) => !p.is_purged));
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [contactSearch, currentUserId, allContacts, isOpen]);

  const handleClose = () => {
    if (submitting) return;
    setName('');
    setCategory('project');
    setDescription('');
    setContactSearch('');
    setSelectedIds([]);
    setErrorMsg(null);
    onClose();
  };

  const toggleMember = (profileId: string) => {
    triggerHaptic('light');
    setSelectedIds((prev) =>
      prev.includes(profileId)
        ? prev.filter((id) => id !== profileId)
        : [...prev, profileId]
    );
  };

  const selectedProfiles = useMemo(() => {
    const map = new Map<string, Profile>();
    for (const p of allContacts) map.set(p.id, p);
    for (const p of filteredContacts) map.set(p.id, p);
    return selectedIds.map((id) => map.get(id)).filter((p): p is Profile => Boolean(p));
  }, [allContacts, filteredContacts, selectedIds]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg('Please enter a group or project name.');
      return;
    }
    if (trimmedName.length > 80) {
      setErrorMsg('Group name must be 80 characters or fewer.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    triggerHaptic('medium');

    try {
      const { data, error } = await supabase.rpc('create_group', {
        p_name: trimmedName,
        p_description: description.trim() || null,
        p_category: category,
        p_currency: currency.toLowerCase(),
        p_member_ids: selectedIds,
      });

      if (error) {
        if (isMissingMigrationError(error)) {
          const msg =
            'Groups feature is warming up — database update is pending.';
          setErrorMsg(msg);
          toast.warning(msg);
          return;
        }
        throw new Error(error.message || 'Could not create group.');
      }

      const payload = data as {
        success?: boolean;
        error?: string;
        group?: { id?: string; name?: string };
      } | null;

      if (!payload?.success || !payload.group?.id) {
        throw new Error(payload?.error || 'Could not create group.');
      }

      toast.success(`Created "${payload.group.name || trimmedName}"`);
      const createdId = payload.group.id;

      setName('');
      setCategory('project');
      setDescription('');
      setContactSearch('');
      setSelectedIds([]);
      setErrorMsg(null);

      onClose();
      onCreated?.(createdId);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to create group.';
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="New Group or Project"
      subtitle="Track shared spending with majority (>50%) approval and simplified settle-up."
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-xs font-medium text-red-700 dark:text-red-300 flex items-start gap-2">
            <span className="material-symbols-outlined text-[18px] shrink-0">
              error
            </span>
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Group Name */}
        <div className="space-y-1.5">
          <label
            htmlFor="group-name-input"
            className="block text-xs font-semibold text-[var(--on-surface)]"
          >
            Group Name <span className="text-[var(--error)]">*</span>
          </label>
          <input
            id="group-name-input"
            type="text"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g., Goa Trip 2027, Startup MVP, Flat 4B"
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
          />
        </div>

        {/* Category Pills */}
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-[var(--on-surface)]">
            Category
          </span>
          <div className="flex flex-wrap gap-2">
            {GROUP_CATEGORIES.map((cat) => {
              const active = category === cat.value;
              return (
                <button
                  key={cat.value}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setCategory(cat.value);
                  }}
                  className={`min-h-[40px] px-3.5 py-2 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 native-tap ${
                    active
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)] shadow-xs'
                      : 'bg-[var(--surface-container-low)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/35 hover:bg-[var(--surface-container-high)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[16px]">
                    {cat.icon}
                  </span>
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Currency Selector */}
        <div className="space-y-1.5">
          <label
            htmlFor="group-currency-select"
            className="block text-xs font-semibold text-[var(--on-surface)]"
          >
            Default Currency
          </label>
          <select
            id="group-currency-select"
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toLowerCase())}
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
          >
            {SUPPORTED_CURRENCIES.map((cur) => (
              <option key={cur.code} value={cur.code}>
                {cur.symbol} — {cur.name} ({cur.code.toUpperCase()})
              </option>
            ))}
          </select>
        </div>

        {/* Description */}
        <div className="space-y-1.5">
          <label
            htmlFor="group-desc-input"
            className="block text-xs font-semibold text-[var(--on-surface)]"
          >
            Description{' '}
            <span className="text-[var(--on-surface-variant)] font-normal">
              (optional)
            </span>
          </label>
          <textarea
            id="group-desc-input"
            rows={2}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Shared goals, trip dates, or expense guidelines..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)] resize-none"
          />
        </div>

        {/* Contacts-Only Multi-Select */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="group-contact-search"
              className="text-xs font-semibold text-[var(--on-surface)]"
            >
              Add Teammates from Contacts{' '}
              <span className="text-[var(--on-surface-variant)] font-normal">
                ({selectedIds.length} selected)
              </span>
            </label>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--outline)]">
              Contacts Only
            </span>
          </div>

          {selectedProfiles.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {selectedProfiles.map((prof) => (
                <button
                  key={prof.id}
                  type="button"
                  onClick={() => toggleMember(prof.id)}
                  className="inline-flex items-center gap-1.5 pl-1 pr-2 py-1 rounded-full bg-[var(--primary)]/12 border border-[var(--primary)]/30 text-xs font-semibold text-[var(--primary)] cursor-pointer hover:bg-[var(--primary)]/20 transition-colors"
                >
                  <Avatar src={prof.avatar_url} name={prof.full_name} size="xs" />
                  <span className="max-w-[120px] truncate">
                    {prof.full_name || prof.email}
                  </span>
                  <span className="material-symbols-outlined text-[14px]">
                    close
                  </span>
                </button>
              ))}
            </div>
          )}

          <div className="relative">
            <span className="material-symbols-outlined text-[18px] text-[var(--outline)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none">
              search
            </span>
            <input
              id="group-contact-search"
              type="text"
              value={contactSearch}
              onChange={(e) => setContactSearch(e.target.value)}
              placeholder="Filter your saved contacts..."
              className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
            />
          </div>

          <div className="max-h-44 overflow-y-auto overscroll-contain rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)]/50 divide-y divide-[var(--outline-variant)]/20">
            {loadingContacts ? (
              <div className="p-4 text-center text-xs text-[var(--on-surface-variant)]">
                Loading your contacts...
              </div>
            ) : filteredContacts.length === 0 ? (
              <div className="p-4 text-center text-xs text-[var(--on-surface-variant)]">
                {allContacts.length === 0
                  ? 'No saved contacts yet. Create the group now and share the invite link!'
                  : 'No contacts match your search.'}
              </div>
            ) : (
              filteredContacts.map((person) => {
                const isSelected = selectedIds.includes(person.id);
                return (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => toggleMember(person.id)}
                    className={`w-full min-h-[48px] px-3 py-2 flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[var(--primary)]/10'
                        : 'hover:bg-[var(--surface-container-high)]/60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar
                        src={person.avatar_url}
                        name={person.full_name}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--on-surface)] truncate">
                          {person.full_name || 'Contact'}
                        </p>
                        <p className="text-xs text-[var(--on-surface-variant)] truncate">
                          {person.email || person.phone || 'Saved contact'}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`w-6 h-6 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                        isSelected
                          ? 'bg-[var(--primary)] border-[var(--primary)] text-[var(--on-primary)]'
                          : 'border-[var(--outline-variant)] bg-[var(--surface-container-lowest)]'
                      }`}
                    >
                      {isSelected && (
                        <span className="material-symbols-outlined text-[15px]">
                          check
                        </span>
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
          <p className="text-[11px] text-[var(--on-surface-variant)]">
            You can also invite teammates anytime using the group&apos;s shareable link or QR code.
          </p>
        </div>

        {/* Actions */}
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-2 border-t border-[var(--outline-variant)]/20">
          <button
            type="button"
            onClick={handleClose}
            disabled={submitting}
            className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl border border-[var(--outline-variant)]/50 bg-[var(--surface-container-lowest)] hover:bg-[var(--surface-container)] text-sm font-semibold text-[var(--on-surface)] transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || !name.trim()}
            className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] hover:opacity-90 text-[var(--on-primary)] text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50 active:scale-[0.98] native-tap"
          >
            {submitting ? (
              <>
                <span className="material-symbols-outlined text-[18px] animate-spin">
                  progress_activity
                </span>
                <span>Creating...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[18px]">
                  group_add
                </span>
                <span>Create Group</span>
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
