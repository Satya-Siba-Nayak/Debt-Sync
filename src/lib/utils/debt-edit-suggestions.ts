import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import type { DebtEditSuggestion } from '@/lib/types/database';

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
