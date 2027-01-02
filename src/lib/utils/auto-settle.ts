import { SupabaseClient } from '@supabase/supabase-js';
import { Debt, Payment } from '@/lib/types/database';
import { calculateDebtBalance, groupPaymentsByDebt, SETTLEMENT_TOLERANCE } from './interest';

/**
 * Detects any active debts whose verified payments have cleared the balance (<= 0.01),
 * updates them to 'settled' via the server RPC first (avoiding duplicate updates and
 * duplicate activity_log entries), and only falls back to client updates for remaining IDs.
 */
export async function autoSettleClearedDebts(
  supabase: SupabaseClient,
  debts: Debt[],
  payments: Payment[]
): Promise<string[]> {
  if (!debts || debts.length === 0) return [];

  const paymentsByDebt = groupPaymentsByDebt(payments || []);
  const candidateIds: string[] = [];
  const nowMs = Date.now();
  for (let i = 0; i < debts.length; i++) {
    const d = debts[i];
    if (d.status === 'active') {
      const dPayments = paymentsByDebt.get(d.id) ?? [];
      const calc = calculateDebtBalance(d, dPayments, nowMs);
      if (calc.currentBalance <= SETTLEMENT_TOLERANCE) {
        candidateIds.push(d.id);
      }
    }
  }

  if (candidateIds.length === 0) return [];

  const settledByRpc = new Set<string>();
  const nowIso = new Date().toISOString();

  try {
    // 1. Prefer server RPC (uses unified declining-balance math and scopes to auth.uid())
    let rpcSucceeded = false;
    try {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('auto_settle_cleared_debts');
      if (!rpcErr && rpcData?.success) {
        rpcSucceeded = true;
        if (Array.isArray(rpcData.settled_debt_ids)) {
          for (const id of rpcData.settled_debt_ids) {
            if (typeof id === 'string') settledByRpc.add(id);
          }
        }
      }
    } catch {}

    // 2. If RPC succeeded, return without issuing duplicate updates or duplicate activity logs
    if (rpcSucceeded) {
      return candidateIds.filter((id) => settledByRpc.has(id));
    }

    // 3. Fallback only if RPC is unavailable: update unsettled candidates and log once
    const { data: updatedRows, error: updErr } = await supabase
      .from('debts')
      .update({
        status: 'settled',
        settled_at: nowIso,
        updated_at: nowIso,
      })
      .in('id', candidateIds)
      .eq('status', 'active')
      .select('id');

    if (updErr) {
      console.warn('Auto-settle update warning:', updErr.message);
      return [];
    }

    const actuallySettledIds = (updatedRows || []).map((r: { id: string }) => r.id);
    if (actuallySettledIds.length > 0) {
      const { data: authData } = await supabase.auth.getUser();
      const userId = authData?.user?.id;
      if (userId) {
        for (const debtId of actuallySettledIds) {
          try {
            await supabase.from('activity_log').insert({
              user_id: userId,
              debt_id: debtId,
              action: 'debt_settled',
              details: {
                reason: 'Zero balance remaining - automatically settled in full',
                settled_at: nowIso,
              },
            });
          } catch {}
        }
      }
    }

    return actuallySettledIds;
  } catch (err) {
    console.warn('Auto-settle background sync warning:', err);
    return Array.from(settledByRpc);
  }
}
