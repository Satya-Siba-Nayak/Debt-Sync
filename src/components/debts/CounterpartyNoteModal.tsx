'use client';

import React, { useState, useEffect, useId, useMemo } from 'react';
import { Modal } from '../ui/Modal';
import { createClient } from '@/lib/supabase/client';
import type { Debt } from '@/lib/types/database';
import { getCleanDebtNotes, buildDebtNotesWithMetadata } from '@/lib/utils/split-bills';
import { invalidateLedgerCache } from '@/lib/stores/ledger-store';
import { useToast } from '@/components/ui/ToastProvider';

interface CounterpartyNoteModalProps {
  isOpen: boolean;
  onClose: () => void;
  debt: Debt;
  currentUserId: string;
  onNoteUpdated?: () => void;
}

export function CounterpartyNoteModal({
  isOpen,
  onClose,
  debt,
  currentUserId,
  onNoteUpdated,
}: CounterpartyNoteModalProps) {
  const supabase = useMemo(() => createClient(), []);
  const { toast } = useToast();
  const idPrefix = useId();
  const isCreator = debt.created_by === currentUserId;

  const [creatorNote, setCreatorNote] = useState(() => getCleanDebtNotes(debt.notes));
  const [counterpartyNote, setCounterpartyNote] = useState(debt.counterparty_notes || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const prevIsOpenRef = React.useRef(false);
  const prevDebtIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      prevIsOpenRef.current = false;
      return;
    }

    const isJustOpening = !prevIsOpenRef.current;
    const isDifferentDebt = prevDebtIdRef.current !== debt.id;

    if (isJustOpening || isDifferentDebt) {
      setCreatorNote(getCleanDebtNotes(debt.notes));
      setCounterpartyNote(debt.counterparty_notes || '');
      setError('');
      prevDebtIdRef.current = debt.id;
    }

    prevIsOpenRef.current = true;
  }, [debt.id, debt.notes, debt.counterparty_notes, isOpen]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const updates: Partial<Debt> = {};
      if (isCreator) {
        const encodedNotes = buildDebtNotesWithMetadata(debt, {
          userNote: creatorNote.trim(),
        });
        updates.notes = encodedNotes || null;
      } else {
        updates.counterparty_notes = counterpartyNote.trim() || null;
      }

      const { error: updateError } = await supabase
        .from('debts')
        .update(updates)
        .eq('id', debt.id);

      if (updateError) throw updateError;

      await supabase.from('activity_log').insert({
        user_id: currentUserId,
        debt_id: debt.id,
        action: isCreator ? 'creator_note_updated' : 'counterparty_note_updated',
        details: {
          note_type: isCreator ? 'creator' : 'counterparty',
          content: isCreator ? creatorNote.trim() : counterpartyNote.trim(),
        },
      });

      invalidateLedgerCache();
      toast.success('Note saved.');
      window.dispatchEvent(new CustomEvent('debtsync:refresh'));
      onNoteUpdated?.();
      onClose();
    } catch (err: unknown) {
      console.error('Error updating note:', err);
      const msg = err instanceof Error ? err.message : 'Failed to update note';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Transaction Notes"
      subtitle="Shared two-sided notes visible to both friends"
      maxWidth="max-w-lg"
    >
      <form onSubmit={handleSave} className="space-y-4 font-sans">
        {error && (
          <div className="p-3 rounded-xl bg-red-500/10 text-[var(--error)] text-xs border border-[var(--error)]/25">
            {error}
          </div>
        )}

        {/* Side 1: Creator Note */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label
              htmlFor={`${idPrefix}-creator-note`}
              className="text-xs font-semibold text-[var(--on-surface-variant)] flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px] text-[var(--primary)]">
                edit_note
              </span>
              <span>Creator&apos;s Note</span>
              {isCreator && (
                <span className="text-[10px] font-semibold text-[var(--primary)] bg-[var(--primary)]/10 px-1.5 py-0.5 rounded">
                  You
                </span>
              )}
            </label>
          </div>

          {isCreator ? (
            <textarea
              id={`${idPrefix}-creator-note`}
              value={creatorNote}
              onChange={(e) => setCreatorNote(e.target.value)}
              rows={3}
              placeholder="e.g. Dinner split, textbook loan, shared cab..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--primary)]"
            />
          ) : (
            <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 text-xs text-[var(--on-surface)] italic">
              {getCleanDebtNotes(debt.notes) ? (
                <>&ldquo;{getCleanDebtNotes(debt.notes)}&rdquo;</>
              ) : (
                <span className="text-[var(--outline)] not-italic">No note added by creator.</span>
              )}
            </div>
          )}
        </div>

        {/* Side 2: Counterparty Note */}
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label
              htmlFor={`${idPrefix}-counterparty-note`}
              className="text-xs font-semibold text-[var(--on-surface-variant)] flex items-center gap-1.5"
            >
              <span className="material-symbols-outlined text-[16px] text-[var(--secondary)]">
                quick_reference_all
              </span>
              <span>Friend&apos;s Note</span>
              {!isCreator && (
                <span className="text-[10px] font-semibold text-[var(--secondary)] bg-[var(--secondary)]/10 px-1.5 py-0.5 rounded">
                  You
                </span>
              )}
            </label>
          </div>

          {!isCreator ? (
            <textarea
              id={`${idPrefix}-counterparty-note`}
              value={counterpartyNote}
              onChange={(e) => setCounterpartyNote(e.target.value)}
              rows={3}
              placeholder="e.g. Paid via UPI ref #849102, half settled..."
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--outline-variant)]/40 bg-[var(--surface)] text-[var(--on-surface)] text-base md:text-sm outline-none focus:border-[var(--secondary)]"
            />
          ) : (
            <div className="p-3 rounded-xl bg-[var(--surface-container-low)] border border-[var(--outline-variant)]/20 text-xs text-[var(--on-surface)] italic">
              {debt.counterparty_notes ? (
                <>&ldquo;{debt.counterparty_notes}&rdquo;</>
              ) : (
                <span className="text-[var(--outline)] not-italic">
                  No note added by your friend yet.
                </span>
              )}
            </div>
          )}
        </div>

        <div className="pt-3 border-t border-[var(--outline-variant)]/20 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl border border-[var(--outline-variant)]/40 text-xs font-semibold text-[var(--on-surface)] hover:bg-[var(--surface-container)] cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={loading}
            className="flex-1 min-h-[44px] py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--on-primary)] text-xs font-bold hover:opacity-95 disabled:opacity-50 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">save</span>
            <span>{loading ? 'Saving...' : 'Save Note'}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
