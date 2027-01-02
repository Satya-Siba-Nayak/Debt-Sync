import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import type { Debt, DebtEditSuggestion } from '@/lib/types/database';
import { formatCurrency } from '@/lib/utils/currency';
import { round2 } from '@/lib/utils/interest';
import { getCleanDebtNotes } from '@/lib/utils/split-bills';

type CompoundFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

const VALID_COMPOUND_FREQS = new Set<CompoundFrequency>(['daily', 'weekly', 'monthly', 'yearly']);

function normalizeCompoundFreq(value: string | null | undefined): CompoundFrequency {
  const lowered = (value || '').trim().toLowerCase() as CompoundFrequency;
  return VALID_COMPOUND_FREQS.has(lowered) ? lowered : 'monthly';
}

function normalizeDateKey(value: string | null | undefined): string {
  if (!value) return '';
  const trimmed = value.trim();
  const isoMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return isoMatch ? isoMatch[1] : '';
}

export function formatSuggestionDueDate(value: string | null | undefined): string {
  const dateKey = normalizeDateKey(value);
  if (!dateKey) return 'None';
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return dateKey;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function formatSuggestionInterestLabel(
  interestType: 'none' | 'simple' | 'compound',
  interestRate: number | null | undefined,
  compoundFreq: CompoundFrequency | null | undefined
): string {
  if (interestType === 'none') return '0% (None)';
  const rate = round2(Math.max(0, Number(interestRate) || 0));
  if (interestType === 'compound') {
    const freq = normalizeCompoundFreq(compoundFreq);
    return `${rate}% Compound (${freq})`;
  }
  return `${rate}% Simple APR`;
}

export interface DebtSuggestionDiffItem {
  field: 'amount' | 'currency' | 'interest' | 'dueDate' | 'notes';
  label: string;
  before: string;
  after: string;
}

export function getDebtSuggestionDiffs(
  debt: Debt,
  proposed: {
    principal: number;
    currency: string;
    interestType: 'none' | 'simple' | 'compound';
    interestRate: number;
    compoundFreq: CompoundFrequency | null;
    dueDate: string | null;
    notes: string | null;
  }
): DebtSuggestionDiffItem[] {
  const diffs: DebtSuggestionDiffItem[] = [];
  const currentCurrency = (debt.currency || 'inr').trim().toLowerCase();
  const proposedCurrency = (proposed.currency || 'inr').trim().toLowerCase();
  const currentPrincipal = round2(Number(debt.principal) || 0);
  const proposedPrincipal = round2(Number(proposed.principal) || 0);

  if (currentCurrency !== proposedCurrency) {
    diffs.push({
      field: 'currency',
      label: 'Currency',
      before: currentCurrency.toUpperCase(),
      after: proposedCurrency.toUpperCase(),
    });
  }

  if (Math.abs(currentPrincipal - proposedPrincipal) > 0.004 || currentCurrency !== proposedCurrency) {
    const hasDecimals =
      Math.abs(currentPrincipal % 1) > 0.004 || Math.abs(proposedPrincipal % 1) > 0.004;
    diffs.push({
      field: 'amount',
      label: 'Amount',
      before: formatCurrency(currentPrincipal, currentCurrency, { showDecimals: hasDecimals }),
      after: formatCurrency(proposedPrincipal, proposedCurrency, { showDecimals: hasDecimals }),
    });
  }

  const currentInterestType = debt.interest_type || 'none';
  const currentInterestRate =
    currentInterestType === 'none' ? 0 : round2(Number(debt.interest_rate) || 0);
  const currentCompoundFreq =
    currentInterestType === 'compound' ? normalizeCompoundFreq(debt.compound_freq) : null;

  const nextInterestType = proposed.interestType || 'none';
  const nextInterestRate =
    nextInterestType === 'none' ? 0 : round2(Math.min(100, Math.max(0, Number(proposed.interestRate) || 0)));
  const nextCompoundFreq =
    nextInterestType === 'compound' ? normalizeCompoundFreq(proposed.compoundFreq) : null;

  if (
    currentInterestType !== nextInterestType ||
    Math.abs(currentInterestRate - nextInterestRate) > 0.001 ||
    currentCompoundFreq !== nextCompoundFreq
  ) {
    diffs.push({
      field: 'interest',
      label: 'Interest',
      before: formatSuggestionInterestLabel(currentInterestType, currentInterestRate, currentCompoundFreq),
      after: formatSuggestionInterestLabel(nextInterestType, nextInterestRate, nextCompoundFreq),
    });
  }

  const currentDue = normalizeDateKey(debt.due_date);
  const nextDue = normalizeDateKey(proposed.dueDate);
  if (currentDue !== nextDue) {
    diffs.push({
      field: 'dueDate',
      label: 'Due',
      before: formatSuggestionDueDate(currentDue),
      after: formatSuggestionDueDate(nextDue),
    });
  }

  const currentNote = getCleanDebtNotes(debt.notes).trim();
  const nextNote = getCleanDebtNotes(proposed.notes).trim();
  if (currentNote !== nextNote) {
    diffs.push({
      field: 'notes',
      label: 'Note',
      before: currentNote || 'None',
      after: nextNote || 'None',
    });
  }

  return diffs;
}

export function getSuggestionDiffsFromRecord(
  debt: Debt,
  suggestion: DebtEditSuggestion
): DebtSuggestionDiffItem[] {
  return getDebtSuggestionDiffs(debt, {
    principal: Number(suggestion.proposed_principal) || 0,
    currency: (suggestion.proposed_currency || debt.currency || 'inr').toLowerCase(),
    interestType: suggestion.proposed_interest_type || 'none',
    interestRate: Number(suggestion.proposed_interest_rate) || 0,
    compoundFreq: suggestion.proposed_compound_freq
      ? normalizeCompoundFreq(suggestion.proposed_compound_freq)
      : null,
    dueDate: suggestion.proposed_due_date,
    notes: suggestion.proposed_notes,
  });
}

const MISSING_MIGRATION_CODES = new Set(['42883', 'PGRST202', '42P01', 'PGRST205']);

interface ErrorLike {
  code?: unknown;
  message?: unknown;
  details?: unknown;
}

/**
 * Detects PostgreSQL / PostgREST errors caused by migration 033 not being applied yet.
 */
export function isMissingMigrationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as ErrorLike;
  if (typeof err.code === 'string' && MISSING_MIGRATION_CODES.has(err.code)) {
    return true;
  }
  const msg = `${typeof err.message === 'string' ? err.message : ''} ${
    typeof err.details === 'string' ? err.details : ''
  }`;
  return (
    /does not exist/i.test(msg) ||
    /could not find the function/i.test(msg) ||
    /could not find the table/i.test(msg) ||
    /schema cache/i.test(msg)
  );
}

export interface SuggestDebtEditParams {
  debtId: string;
  principal: number;
  currency: string;
  interestType: 'none' | 'simple' | 'compound';
  interestRate: number;
  compoundFreq: 'daily' | 'weekly' | 'monthly' | 'yearly' | null;
  dueDate: string | null;
  notes: string | null;
  reason?: string | null;
}

export interface SuggestDebtEditResult {
  success: boolean;
  suggestion?: DebtEditSuggestion;
  error?: string;
  migrationMissing?: boolean;
}

export interface RespondDebtEditSuggestionResult {
  success: boolean;
  decision?: 'accepted' | 'rejected';
  debtId?: string;
  suggestionId?: string;
  error?: string;
  migrationMissing?: boolean;
}

export interface FetchPendingSuggestionsResult {
  suggestionsByDebt: Record<string, DebtEditSuggestion>;
  migrationMissing: boolean;
  error?: string;
}

function getClient(client?: SupabaseClient): SupabaseClient {
  return client ?? createClient();
}

export async function suggestDebtEdit(
  params: SuggestDebtEditParams,
  client?: SupabaseClient
): Promise<SuggestDebtEditResult> {
  try {
    const supabase = getClient(client);
    const { data, error } = await supabase.rpc('suggest_debt_edit', {
      p_debt_id: params.debtId,
      p_principal: params.principal,
      p_currency: (params.currency || 'inr').trim().toLowerCase(),
      p_interest_type: params.interestType,
      p_interest_rate: params.interestRate,
      p_compound_freq: params.compoundFreq,
      p_due_date: params.dueDate,
      p_notes: params.notes,
      p_reason: params.reason ?? null,
    });

    if (error) {
      if (isMissingMigrationError(error)) {
        return {
          success: false,
          migrationMissing: true,
          error: 'Edit suggestions are not enabled yet on this database.',
        };
      }
      return { success: false, error: error.message || 'Failed to submit edit suggestion.' };
    }

    const payload = data as {
      success?: boolean;
      suggestion?: DebtEditSuggestion;
      error?: string;
    } | null;

    if (!payload?.success) {
      return {
        success: false,
        error: payload?.error || 'Failed to submit edit suggestion.',
      };
    }

    return { success: true, suggestion: payload.suggestion };
  } catch (err) {
    if (isMissingMigrationError(err)) {
      return {
        success: false,
        migrationMissing: true,
        error: 'Edit suggestions are not enabled yet on this database.',
      };
    }
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to submit edit suggestion.',
    };
  }
}

export async function respondToDebtEditSuggestion(
  suggestionId: string,
  decision: 'accepted' | 'rejected',
  client?: SupabaseClient
): Promise<RespondDebtEditSuggestionResult> {
  try {
    const supabase = getClient(client);
    const { data, error } = await supabase.rpc('respond_to_debt_edit_suggestion', {
      p_suggestion_id: suggestionId,
      p_decision: decision,
    });

    if (error) {
      if (isMissingMigrationError(error)) {
        return {
          success: false,
          migrationMissing: true,
          error: 'Edit suggestions are not enabled yet on this database.',
        };
      }
      return { success: false, error: error.message || 'Failed to respond to edit suggestion.' };
    }

    const payload = data as {
      success?: boolean;
      decision?: 'accepted' | 'rejected';
      debt_id?: string;
      suggestion_id?: string;
      error?: string;
    } | null;

    if (!payload?.success) {
      return {
        success: false,
        error: payload?.error || 'Failed to respond to edit suggestion.',
      };
    }

    return {
      success: true,
      decision: payload.decision ?? decision,
      debtId: payload.debt_id,
      suggestionId: payload.suggestion_id ?? suggestionId,
    };
  } catch (err) {
    if (isMissingMigrationError(err)) {
      return {
        success: false,
        migrationMissing: true,
        error: 'Edit suggestions are not enabled yet on this database.',
      };
    }
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Failed to respond to edit suggestion.',
    };
  }
}

export async function fetchPendingSuggestionsForDebts(
  debtIds: string[],
  client?: SupabaseClient
): Promise<FetchPendingSuggestionsResult> {
  const uniqueIds = Array.from(
    new Set(debtIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))
  );

  if (uniqueIds.length === 0) {
    return { suggestionsByDebt: {}, migrationMissing: false };
  }

  try {
    const supabase = getClient(client);
    const { data, error } = await supabase
      .from('debt_edit_suggestions')
      .select('*')
      .in('debt_id', uniqueIds)
      .eq('status', 'pending')
      .order('created_at', { ascending: false });

    if (error) {
      if (isMissingMigrationError(error)) {
        return { suggestionsByDebt: {}, migrationMissing: true };
      }
      return {
        suggestionsByDebt: {},
        migrationMissing: false,
        error: error.message || 'Failed to fetch pending suggestions.',
      };
    }

    const suggestionsByDebt: Record<string, DebtEditSuggestion> = {};
    for (const row of (data ?? []) as DebtEditSuggestion[]) {
      if (row.debt_id && !suggestionsByDebt[row.debt_id]) {
        suggestionsByDebt[row.debt_id] = row;
      }
    }

    return { suggestionsByDebt, migrationMissing: false };
  } catch (err) {
    if (isMissingMigrationError(err)) {
      return { suggestionsByDebt: {}, migrationMissing: true };
    }
    return {
      suggestionsByDebt: {},
      migrationMissing: false,
      error: err instanceof Error ? err.message : 'Failed to fetch pending suggestions.',
    };
  }
}
