'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Avatar } from '@/components/ui/Avatar';
import { useToast } from '@/components/ui/ToastProvider';
import { createClient } from '@/lib/supabase/client';
import { CURRENCY_SYMBOLS, formatCurrency } from '@/lib/utils/currency';
import {
  calculateRequiredApprovals,
  computeEqualSplitShares,
} from '@/lib/utils/group-settlement';
import {
  deleteGroupReceiptImage,
  uploadGroupReceiptImage,
} from '@/lib/utils/group-receipt-storage';
import { isMissingMigrationError } from '@/lib/utils/debt-edit-suggestions';
import { triggerHaptic } from '@/lib/utils/haptics';
import type { Group, GroupMember, GroupSplitMode } from '@/lib/types/database';

interface AddGroupExpenseModalProps {
  isOpen: boolean;
  onClose: () => void;
  group: Group;
  members: GroupMember[];
  currentUserId: string;
  onCreated?: () => void;
}

interface ReceiptItem {
  id: string;
  previewUrl: string;
  uploadedUrl: string | null;
  uploading: boolean;
  error: string | null;
}

const EXPENSE_CATEGORIES = [
  { value: 'general', label: 'General', icon: 'receipt_long' },
  { value: 'food', label: 'Food', icon: 'restaurant' },
  { value: 'travel', label: 'Travel', icon: 'directions_car' },
  { value: 'lodging', label: 'Lodging', icon: 'hotel' },
  { value: 'supplies', label: 'Supplies', icon: 'inventory_2' },
  { value: 'software', label: 'Software', icon: 'terminal' },
  { value: 'utilities', label: 'Utilities', icon: 'bolt' },
  { value: 'other', label: 'Other', icon: 'category' },
] as const;

const MAX_RECEIPTS = 4;

function getTodayDateString(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toCents(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.round((val + (val >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100);
}

export function AddGroupExpenseModal(props: AddGroupExpenseModalProps) {
  if (!props.isOpen) return null;
  return <AddGroupExpenseModalInner {...props} />;
}

function AddGroupExpenseModalInner({
  isOpen,
  onClose,
  group,
  members,
  currentUserId,
  onCreated,
}: AddGroupExpenseModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const receiptItemsRef = useRef<ReceiptItem[]>([]);
  const savedRef = useRef(false);

  const [title, setTitle] = useState('');
  const [amountInput, setAmountInput] = useState('');
  const [category, setCategory] = useState<string>('general');
  const [splitMode, setSplitMode] = useState<GroupSplitMode>('equal_all');
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [exactSharesInput, setExactSharesInput] = useState<Record<string, string>>({});
  const [expenseDate, setExpenseDate] = useState<string>(() => getTodayDateString());
  const [notes, setNotes] = useState('');
  const [receipts, setReceipts] = useState<ReceiptItem[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const memberIds = useMemo(() => members.map((m) => m.user_id), [members]);
  const currencyCode = (group.currency || 'inr').toLowerCase();
  const currencySymbol = CURRENCY_SYMBOLS[currencyCode] || `${currencyCode.toUpperCase()} `;

  useEffect(() => {
    receiptItemsRef.current = receipts;
  }, [receipts]);

  // Reset form fresh when modal opens
  useEffect(() => {
    if (!isOpen) return;
    savedRef.current = false;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setTitle('');
      setAmountInput('');
      setCategory('general');
      setSplitMode('equal_all');
      setSelectedMemberIds(members.map((m) => m.user_id));
      const initialExact: Record<string, string> = {};
      for (const m of members) initialExact[m.user_id] = '';
      setExactSharesInput(initialExact);
      setExpenseDate(getTodayDateString());
      setNotes('');
      setReceipts([]);
      setErrorMsg(null);
    });
    return () => {
      active = false;
    };
  }, [isOpen, members]);

  // Clean up object URLs on unmount
  useEffect(() => {
    return () => {
      for (const item of receiptItemsRef.current) {
        if (item.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      }
    };
  }, []);

  const parsedAmount = useMemo(() => {
    const cleaned = amountInput.replace(/,/g, '').trim();
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }, [amountInput]);

  const totalCents = useMemo(() => toCents(parsedAmount), [parsedAmount]);

  const effectiveEqualShares = useMemo(() => {
    if (totalCents <= 0) return {};
    const participants =
      splitMode === 'equal_all' ? memberIds : selectedMemberIds;
    return computeEqualSplitShares(totalCents / 100, participants);
  }, [splitMode, memberIds, selectedMemberIds, totalCents]);

  const exactComputation = useMemo(() => {
    const shares: Record<string, number> = {};
    let allocatedCents = 0;
    for (const uid of memberIds) {
      const raw = (exactSharesInput[uid] || '').replace(/,/g, '').trim();
      const val = raw === '' ? 0 : Number(raw);
      if (Number.isFinite(val) && val > 0) {
        const cents = toCents(val);
        allocatedCents += cents;
        shares[uid] = cents / 100;
      }
    }
    return {
      shares,
      allocatedCents,
      remainingCents: totalCents - allocatedCents,
    };
  }, [memberIds, exactSharesInput, totalCents]);

  const requiredApprovals = calculateRequiredApprovals(members.length);
  const otherMembersCount = Math.max(0, members.length - 1);
  const isUploadingAny = receipts.some((r) => r.uploading);

  const cleanupUnsavedReceipts = async () => {
    const current = receiptItemsRef.current;
    for (const item of current) {
      if (item.previewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(item.previewUrl);
      }
      if (!savedRef.current && item.uploadedUrl) {
        void deleteGroupReceiptImage(item.uploadedUrl);
      }
    }
  };

  const handleClose = () => {
    if (submitting) return;
    void cleanupUnsavedReceipts();
    setReceipts([]);
    onClose();
  };

  const toggleParticipant = (userId: string) => {
    triggerHaptic('light');
    setSelectedMemberIds((prev) =>
      prev.includes(userId)
        ? prev.filter((id) => id !== userId)
        : [...prev, userId]
    );
  };

  const handleDistributeEquallyToExact = () => {
    if (totalCents <= 0 || memberIds.length === 0) return;
    triggerHaptic('light');
    const equal = computeEqualSplitShares(totalCents / 100, memberIds);
    const next: Record<string, string> = {};
    for (const uid of memberIds) {
      next[uid] = equal[uid] !== undefined ? equal[uid].toFixed(2) : '';
    }
    setExactSharesInput(next);
  };

  const handleAutoFillRemainder = (targetUserId: string) => {
    triggerHaptic('light');
    const currentRaw = (exactSharesInput[targetUserId] || '').replace(/,/g, '').trim();
    const currentVal = currentRaw === '' ? 0 : Number(currentRaw);
    const currentCents = Number.isFinite(currentVal) && currentVal > 0 ? toCents(currentVal) : 0;
    const nextCents = Math.max(0, currentCents + exactComputation.remainingCents);
    setExactSharesInput((prev) => ({
      ...prev,
      [targetUserId]: nextCents > 0 ? (nextCents / 100).toFixed(2) : '',
    }));
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const remainingSlots = MAX_RECEIPTS - receipts.length;
    if (remainingSlots <= 0) {
      toast.warning(`Maximum ${MAX_RECEIPTS} receipt images allowed.`);
      e.target.value = '';
      return;
    }

    const picked = Array.from(fileList).slice(0, remainingSlots);
    if (fileList.length > remainingSlots) {
      toast.info(`Only the first ${remainingSlots} photo(s) were added (max ${MAX_RECEIPTS}).`);
    }
    e.target.value = '';

    for (const file of picked) {
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
      const previewUrl = URL.createObjectURL(file);

      setReceipts((prev) => [
        ...prev,
        { id, previewUrl, uploadedUrl: null, uploading: true, error: null },
      ]);

      try {
        const publicUrl = await uploadGroupReceiptImage(
          group.id,
          currentUserId,
          file
        );
        setReceipts((prev) =>
          prev.map((item) =>
            item.id === id
              ? { ...item, uploadedUrl: publicUrl, uploading: false, error: null }
              : item
          )
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Receipt upload failed.';
        toast.error(msg);
        setReceipts((prev) =>
          prev.map((item) =>
            item.id === id
              ? { ...item, uploading: false, error: msg }
              : item
          )
        );
      }
    }
  };

  const handleRemoveReceipt = (item: ReceiptItem) => {
    triggerHaptic('light');
    if (item.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(item.previewUrl);
    }
    if (item.uploadedUrl) {
      void deleteGroupReceiptImage(item.uploadedUrl);
    }
    setReceipts((prev) => prev.filter((r) => r.id !== item.id));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setErrorMsg('Please enter an expense title.');
      return;
    }
    if (totalCents <= 0) {
      setErrorMsg('Please enter a valid expense amount greater than zero.');
      return;
    }
    if (isUploadingAny) {
      setErrorMsg('Please wait for receipt uploads to finish.');
      return;
    }

    let splitShares: Record<string, number> = {};
    if (splitMode === 'equal_all') {
      splitShares = effectiveEqualShares;
    } else if (splitMode === 'equal_selected') {
      if (selectedMemberIds.length === 0) {
        setErrorMsg('Select at least one group member to split with.');
        return;
      }
      splitShares = effectiveEqualShares;
    } else {
      if (Object.keys(exactComputation.shares).length === 0) {
        setErrorMsg('Enter exact share amounts for at least one member.');
        return;
      }
      if (Math.abs(exactComputation.remainingCents) > 0) {
        setErrorMsg(
          `Exact shares must equal ${formatCurrency(totalCents / 100, currencyCode, { showDecimals: true })}. Remaining: ${formatCurrency(exactComputation.remainingCents / 100, currencyCode, { showDecimals: true })}.`
        );
        return;
      }
      splitShares = exactComputation.shares;
    }

    const uploadedUrls = receipts
      .map((r) => r.uploadedUrl)
      .filter((u): u is string => Boolean(u));

    setSubmitting(true);
    setErrorMsg(null);
    triggerHaptic('medium');

    try {
      const { data, error } = await supabase.rpc('create_group_expense', {
        p_group_id: group.id,
        p_title: trimmedTitle,
        p_amount: Number((totalCents / 100).toFixed(2)),
        p_currency: currencyCode,
        p_category: category,
        p_split_mode: splitMode,
        p_split_shares: splitShares,
        p_expense_date: expenseDate || getTodayDateString(),
        p_notes: notes.trim() || null,
        p_receipt_urls: uploadedUrls,
      });

      if (error) {
        if (isMissingMigrationError(error)) {
          throw new Error('Groups feature is warming up — database update is pending.');
        }
        throw new Error(error.message || 'Failed to add expense.');
      }

      const payload = data as {
        success?: boolean;
        error?: string;
        expense?: { status?: string };
      } | null;

      if (!payload?.success) {
        throw new Error(payload?.error || 'Failed to add expense.');
      }

      savedRef.current = true;
      for (const item of receiptItemsRef.current) {
        if (item.previewUrl.startsWith('blob:')) {
          URL.revokeObjectURL(item.previewUrl);
        }
      }

      if (payload.expense?.status === 'approved') {
        toast.success('Expense logged and auto-approved!');
      } else {
        toast.success(
          `Expense submitted for ${requiredApprovals} teammate approval${requiredApprovals === 1 ? '' : 's'}.`
        );
      }

      onClose();
      onCreated?.();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Could not log group expense.';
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
      title="Add Group Expense"
      subtitle={`Paid by you in ${group.name} (${currencyCode.toUpperCase()})`}
      maxWidth="max-w-xl"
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

        {/* Consensus Approval Callout */}
        <div
          className={`p-3.5 rounded-2xl border flex items-start gap-3 ${
            requiredApprovals === 0
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 dark:text-emerald-200'
              : 'bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200'
          }`}
        >
          <span className="material-symbols-outlined text-[20px] shrink-0 mt-0.5">
            {requiredApprovals === 0 ? 'verified' : 'how_to_vote'}
          </span>
          <div className="text-xs leading-relaxed">
            {requiredApprovals === 0 ? (
              <p>
                <span className="font-bold">Solo group auto-approval:</span>{' '}
                Since you are currently the only member, this expense counts
                immediately toward group totals.
              </p>
            ) : (
              <p>
                <span className="font-bold">Consensus voting:</span> Requires{' '}
                <span className="font-mono font-bold">
                  {requiredApprovals} of {otherMembersCount}
                </span>{' '}
                teammate{otherMembersCount === 1 ? '' : 's'} (&gt;50%) to approve
                before this counts toward balances.
              </p>
            )}
          </div>
        </div>

        {/* Hero Amount Input */}
        <div className="p-4 rounded-2xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/35 space-y-1.5">
          <label
            htmlFor="group-expense-amount"
            className="block text-[11px] font-bold uppercase tracking-wider text-[var(--on-surface-variant)]"
          >
            Total Expense Amount ({currencyCode.toUpperCase()})
          </label>
          <div className="flex items-center gap-2">
            <span className="font-mono text-2xl sm:text-3xl font-bold text-[var(--primary)] shrink-0">
              {currencySymbol}
            </span>
            <input
              id="group-expense-amount"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              required
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              placeholder="0.00"
              className="amount-hero-input w-full bg-transparent font-mono text-3xl sm:text-4xl font-bold text-[var(--on-surface)] placeholder:text-[var(--outline)]/50 focus:outline-none"
            />
          </div>
        </div>

        {/* Title & Date */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2 space-y-1.5">
            <label
              htmlFor="group-expense-title"
              className="block text-xs font-semibold text-[var(--on-surface)]"
            >
              Expense Title <span className="text-[var(--error)]">*</span>
            </label>
            <input
              id="group-expense-title"
              type="text"
              required
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g., Airbnb booking, Server hosting, Dinner"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
            />
          </div>
          <div className="space-y-1.5">
            <label
              htmlFor="group-expense-date"
              className="block text-xs font-semibold text-[var(--on-surface)]"
            >
              Expense Date
            </label>
            <input
              id="group-expense-date"
              type="date"
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="w-full min-h-[44px] px-3 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 font-mono text-base md:text-sm text-[var(--on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)]"
            />
          </div>
        </div>

        {/* Category Chips */}
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-[var(--on-surface)]">
            Category
          </span>
          <div className="flex flex-wrap gap-1.5">
            {EXPENSE_CATEGORIES.map((cat) => {
              const active = category === cat.value;
              return (
                <button
                  key={cat.value}
                  type="button"
                  onClick={() => {
                    triggerHaptic('light');
                    setCategory(cat.value);
                  }}
                  className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 native-tap ${
                    active
                      ? 'bg-[var(--primary)] text-[var(--on-primary)] border-[var(--primary)]'
                      : 'bg-[var(--surface-container-low)] text-[var(--on-surface-variant)] border-[var(--outline-variant)]/35 hover:bg-[var(--surface-container-high)]'
                  }`}
                >
                  <span className="material-symbols-outlined text-[15px]">
                    {cat.icon}
                  </span>
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Split Mode Tabs */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--on-surface)]">
              Split Method
            </span>
            {splitMode === 'exact' && (
              <div className="flex items-center gap-2">
                <span
                  className={`font-mono text-xs font-bold px-2 py-0.5 rounded-lg border ${
                    totalCents > 0 && exactComputation.remainingCents === 0
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : exactComputation.remainingCents < 0
                        ? 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30'
                        : 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30'
                  }`}
                >
                  {exactComputation.remainingCents === 0 && totalCents > 0
                    ? 'Remaining: ' + formatCurrency(0, currencyCode, { showDecimals: true }) + ' ✓'
                    : exactComputation.remainingCents < 0
                      ? 'Over: ' + formatCurrency(Math.abs(exactComputation.remainingCents) / 100, currencyCode, { showDecimals: true })
                      : 'Remaining: ' + formatCurrency(exactComputation.remainingCents / 100, currencyCode, { showDecimals: true })}
                </span>
                {totalCents > 0 && (
                  <button
                    type="button"
                    onClick={handleDistributeEquallyToExact}
                    className="text-[11px] font-bold text-[var(--primary)] hover:underline cursor-pointer"
                  >
                    Split Evenly
                  </button>
                )}
              </div>
            )}
          </div>

          <div
            className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/30"
            role="tablist"
            aria-label="Split mode"
          >
            {(
              [
                { id: 'equal_all', label: 'Equal All' },
                { id: 'equal_selected', label: 'Equal Selected' },
                { id: 'exact', label: 'Exact Shares' },
              ] as Array<{ id: GroupSplitMode; label: string }>
            ).map((tab) => {
              const active = splitMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    triggerHaptic('light');
                    setSplitMode(tab.id);
                  }}
                  className={`min-h-[40px] px-2 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    active
                      ? 'bg-[var(--surface-container-lowest)] text-[var(--primary)] shadow-xs border border-[var(--outline-variant)]/25'
                      : 'text-[var(--on-surface-variant)] hover:text-[var(--on-surface)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Participant Shares List */}
          <div className="rounded-xl border border-[var(--outline-variant)]/30 bg-[var(--surface-container-low)]/40 divide-y divide-[var(--outline-variant)]/20 max-h-56 overflow-y-auto overscroll-contain">
            {members.map((member) => {
              const displayName =
                member.user_id === currentUserId
                  ? `${member.profile?.full_name || 'You'} (You)`
                  : member.profile?.full_name || member.profile?.email || 'Member';
              const isChecked =
                splitMode === 'equal_all' ||
                selectedMemberIds.includes(member.user_id);
              const shareAmount =
                splitMode === 'exact'
                  ? exactComputation.shares[member.user_id] ?? 0
                  : effectiveEqualShares[member.user_id] ?? 0;

              return (
                <div
                  key={member.user_id}
                  className="px-3 py-2.5 flex items-center justify-between gap-2.5 min-h-[50px]"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {splitMode === 'equal_selected' && (
                      <button
                        type="button"
                        onClick={() => toggleParticipant(member.user_id)}
                        aria-label={`Include ${displayName}`}
                        className={`w-6 h-6 rounded-md border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                          isChecked
                            ? 'bg-[var(--primary)] border-[var(--primary)] text-[var(--on-primary)]'
                            : 'bg-[var(--surface-container-lowest)] border-[var(--outline-variant)]'
                        }`}
                      >
                        {isChecked && (
                          <span className="material-symbols-outlined text-[15px]">
                            check
                          </span>
                        )}
                      </button>
                    )}
                    <Avatar
                      src={member.profile?.avatar_url}
                      name={member.profile?.full_name || 'Member'}
                      size="sm"
                    />
                    <span className="text-sm font-medium text-[var(--on-surface)] truncate">
                      {displayName}
                    </span>
                  </div>

                  {splitMode === 'exact' ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {totalCents > 0 && exactComputation.remainingCents !== 0 && (
                        <button
                          type="button"
                          onClick={() => handleAutoFillRemainder(member.user_id)}
                          title="Assign remaining balance to this member"
                          className="px-2 py-1 rounded-lg bg-[var(--surface-container-high)] hover:bg-[var(--primary)]/15 text-[10px] font-bold text-[var(--primary)] cursor-pointer transition-colors"
                        >
                          Fill
                        </button>
                      )}
                      <div className="relative w-28">
                        <span className="font-mono text-xs text-[var(--on-surface-variant)] absolute left-2.5 top-1/2 -translate-y-1/2">
                          {currencySymbol}
                        </span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.01"
                          min="0"
                          aria-label={`Share for ${displayName}`}
                          value={exactSharesInput[member.user_id] ?? ''}
                          onChange={(e) =>
                            setExactSharesInput((prev) => ({
                              ...prev,
                              [member.user_id]: e.target.value,
                            }))
                          }
                          placeholder="0.00"
                          className="w-full min-h-[40px] pl-6 pr-2 py-1.5 rounded-lg bg-[var(--surface-container-lowest)] border border-[var(--outline-variant)]/40 font-mono text-base md:text-sm text-right text-[var(--on-surface)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35"
                        />
                      </div>
                    </div>
                  ) : (
                    <span
                      className={`font-mono text-sm font-semibold shrink-0 ${
                        isChecked && shareAmount > 0
                          ? 'text-[var(--on-surface)]'
                          : 'text-[var(--outline)]'
                      }`}
                    >
                      {formatCurrency(shareAmount, currencyCode, {
                        showDecimals: true,
                      })}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Multi-Photo Receipt Uploader */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--on-surface)]">
              Receipts / Proof Photos{' '}
              <span className="text-[var(--on-surface-variant)] font-normal">
                ({receipts.length}/{MAX_RECEIPTS})
              </span>
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={receipts.length >= MAX_RECEIPTS}
              className="min-h-[36px] px-3 py-1.5 rounded-xl bg-[var(--primary)]/10 hover:bg-[var(--primary)]/20 text-[var(--primary)] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40"
            >
              <span className="material-symbols-outlined text-[16px]">
                add_a_photo
              </span>
              <span>Attach Photo</span>
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={handleFileChange}
            className="hidden"
          />

          {receipts.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {receipts.map((item) => (
                <div
                  key={item.id}
                  className="relative aspect-square rounded-xl overflow-hidden border border-[var(--outline-variant)]/40 bg-[var(--surface-container-low)]"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={item.previewUrl}
                    alt="Receipt preview"
                    className="w-full h-full object-cover"
                  />
                  {item.uploading && (
                    <div className="absolute inset-0 bg-black/55 flex flex-col items-center justify-center text-white gap-1">
                      <span className="material-symbols-outlined text-[22px] animate-spin">
                        progress_activity
                      </span>
                      <span className="text-[10px] font-semibold">Uploading</span>
                    </div>
                  )}
                  {item.error && (
                    <div className="absolute inset-0 bg-red-900/75 p-2 flex flex-col items-center justify-center text-white text-center">
                      <span className="material-symbols-outlined text-[20px]">
                        error
                      </span>
                      <span className="text-[10px] font-semibold mt-0.5 line-clamp-2">
                        Failed
                      </span>
                    </div>
                  )}
                  {item.uploadedUrl && !item.uploading && (
                    <span className="absolute bottom-1.5 left-1.5 w-5 h-5 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow">
                      <span className="material-symbols-outlined text-[13px]">
                        check
                      </span>
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => handleRemoveReceipt(item)}
                    aria-label="Remove receipt photo"
                    className="absolute top-1 right-1 w-8 h-8 rounded-full bg-black/70 hover:bg-black/90 text-white flex items-center justify-center cursor-pointer transition-colors"
                  >
                    <span className="material-symbols-outlined text-[16px]">
                      close
                    </span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Notes */}
        <div className="space-y-1.5">
          <label
            htmlFor="group-expense-notes"
            className="block text-xs font-semibold text-[var(--on-surface)]"
          >
            Notes{' '}
            <span className="text-[var(--on-surface-variant)] font-normal">
              (optional)
            </span>
          </label>
          <textarea
            id="group-expense-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Vendor details, invoice number, or context for teammates..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/40 text-base md:text-sm text-[var(--on-surface)] placeholder:text-[var(--outline)] focus:outline-none focus:ring-2 focus:ring-[var(--primary)]/35 focus:border-[var(--primary)] resize-none"
          />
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
            disabled={submitting || isUploadingAny || totalCents <= 0 || !title.trim()}
            className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-xl bg-[var(--primary)] hover:opacity-90 text-[var(--on-primary)] text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50 active:scale-[0.98] native-tap"
          >
            {submitting ? (
              <>
                <span className="material-symbols-outlined text-[18px] animate-spin">
                  progress_activity
                </span>
                <span>Submitting...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[18px]">
                  receipt_long
                </span>
                <span>
                  {requiredApprovals === 0
                    ? 'Log Expense'
                    : 'Submit for Approval'}
                </span>
              </>
            )}
          </button>
        </div>
      </form>
    </Modal>
  );
}
