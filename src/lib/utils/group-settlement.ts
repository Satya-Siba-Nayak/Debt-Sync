import type { GroupExpense, GroupExpenseVote, GroupSettlement } from '../types/database';

function toCents(amount: number): number {
  const num = Number(amount);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + (num >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100);
}

function fromCents(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

export interface ExpenseConsensusProgress {
  approveCount: number;
  rejectCount: number;
  requiredApprovals: number;
  otherMembers: number;
  maxRejectsBeforeReject: number;
  isApproved: boolean;
  isRejected: boolean;
  remainingApprovals: number;
  progressPct: number;
}

export interface GroupMemberBalance {
  userId: string;
  totalPaid: number;
  totalShare: number;
  settlementsPaid: number;
  settlementsReceived: number;
  netBalance: number;
}

export interface SimplifiedGroupTransfer {
  fromUserId: string;
  toUserId: string;
  amount: number;
}

/**
 * Consensus approval threshold matching SQL `public.group_required_approvals`:
 * - <= 1 member  -> 0 approvals (auto-approved)
 * - 2 members    -> 1 approval
 * - >= 3 members -> min(n - 1, max(2, floor((n - 1) / 2) + 1))
 */
export function calculateRequiredApprovals(memberCount: number): number {
  const n = Math.floor(Number(memberCount) || 0);
  if (n <= 1) return 0;
  if (n === 2) return 1;
  return Math.min(n - 1, Math.max(2, Math.floor((n - 1) / 2) + 1));
}

/**
 * Distributes an amount equally across unique participant IDs in integer cents,
 * assigning any remainder pennies deterministically to the first participants.
 */
export function computeEqualSplitShares(
  amount: number,
  participantIds: string[]
): Record<string, number> {
  const uniqueIds = Array.from(
    new Set(participantIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))
  );

  if (uniqueIds.length === 0) return {};

  const totalCents = toCents(amount);
  if (totalCents <= 0) return {};

  const baseCents = Math.floor(totalCents / uniqueIds.length);
  const remainderCents = totalCents - baseCents * uniqueIds.length;

  const shares: Record<string, number> = {};
  for (let i = 0; i < uniqueIds.length; i++) {
    const shareCents = baseCents + (i < remainderCents ? 1 : 0);
    shares[uniqueIds[i]] = fromCents(shareCents);
  }
  return shares;
}

/**
 * Computes live consensus progress for a group expense, excluding the spender's vote
 * and deduplicating votes per voter (keeping the most recent vote).
 */
export function getExpenseConsensusProgress(
  expense: Pick<GroupExpense, 'paid_by' | 'required_approvals' | 'status'>,
  votes: Array<
    Pick<GroupExpenseVote, 'voter_id' | 'vote'> & {
      updated_at?: string;
      created_at?: string;
    }
  >,
  memberCount: number
): ExpenseConsensusProgress {
  const latestByVoter = new Map<
    string,
    { vote: GroupExpenseVote['vote']; ts: number }
  >();

  for (const entry of votes) {
    if (!entry.voter_id || entry.voter_id === expense.paid_by) continue;
    const rawTs = entry.updated_at || entry.created_at;
    const parsedTs = rawTs ? Date.parse(rawTs) : Number.NaN;
    const existing = latestByVoter.get(entry.voter_id);

    if (!existing) {
      latestByVoter.set(entry.voter_id, {
        vote: entry.vote,
        ts: Number.isFinite(parsedTs) ? parsedTs : -1,
      });
    } else if (Number.isFinite(parsedTs) && existing.ts >= 0) {
      if (parsedTs >= existing.ts) {
        latestByVoter.set(entry.voter_id, { vote: entry.vote, ts: parsedTs });
      }
    } else {
      latestByVoter.set(entry.voter_id, {
        vote: entry.vote,
        ts: Number.isFinite(parsedTs) ? parsedTs : existing.ts,
      });
    }
  }

  let approveCount = 0;
  let rejectCount = 0;
  for (const { vote } of latestByVoter.values()) {
    if (vote === 'approve') approveCount++;
    else if (vote === 'reject') rejectCount++;
  }

  const otherMembers = Math.max(0, Math.floor(Number(memberCount) || 0) - 1);
  const rawRequired = Math.max(0, Math.floor(Number(expense.required_approvals) || 0));
  const requiredApprovals =
    otherMembers === 0
      ? 0
      : rawRequired === 0
        ? 0
        : Math.min(Math.max(1, rawRequired), otherMembers);

  const maxRejectsBeforeReject = Math.max(0, otherMembers - requiredApprovals);

  const isApproved =
    expense.status === 'approved' ||
    (expense.status === 'pending' &&
      (requiredApprovals === 0 || approveCount >= requiredApprovals));

  const isRejected =
    expense.status === 'rejected' ||
    (expense.status === 'pending' &&
      !isApproved &&
      rejectCount > maxRejectsBeforeReject);

  const remainingApprovals = isApproved
    ? 0
    : Math.max(0, requiredApprovals - approveCount);

  const progressPct =
    requiredApprovals === 0
      ? 100
      : Math.min(100, Math.round((approveCount / requiredApprovals) * 100));

  return {
    approveCount,
    rejectCount,
    requiredApprovals,
    otherMembers,
    maxRejectsBeforeReject,
    isApproved,
    isRejected,
    remainingApprovals,
    progressPct,
  };
}

/**
 * Computes net integer-cent balances per group member using ONLY approved expenses
 * and verified settlements.
 *
 * Positive netBalance means the group owes this member money.
 * Negative netBalance means this member owes the group money.
 */
export function computeGroupMemberBalances(
  memberIds: string[],
  expenses: Array<Pick<GroupExpense, 'paid_by' | 'amount' | 'split_shares' | 'status'>>,
  settlements: Array<
    Pick<GroupSettlement, 'from_user_id' | 'to_user_id' | 'amount' | 'is_verified'>
  >
): GroupMemberBalance[] {
  interface MutableCents {
    totalPaidCents: number;
    totalShareCents: number;
    settlementsPaidCents: number;
    settlementsReceivedCents: number;
  }

  const acc = new Map<string, MutableCents>();
  const ensure = (userId: string): MutableCents => {
    let entry = acc.get(userId);
    if (!entry) {
      entry = {
        totalPaidCents: 0,
        totalShareCents: 0,
        settlementsPaidCents: 0,
        settlementsReceivedCents: 0,
      };
      acc.set(userId, entry);
    }
    return entry;
  };

  for (const id of memberIds) {
    if (typeof id === 'string' && id.trim()) {
      ensure(id.trim());
    }
  }

  for (const expense of expenses) {
    if (expense.status !== 'approved') continue;
    const paidCents = toCents(expense.amount);
    if (paidCents > 0 && expense.paid_by) {
      ensure(expense.paid_by).totalPaidCents += paidCents;
    }

    const shares = expense.split_shares;
    if (shares && typeof shares === 'object') {
      for (const [uid, rawShare] of Object.entries(shares)) {
        const shareCents = toCents(Number(rawShare));
        if (shareCents > 0 && uid) {
          ensure(uid).totalShareCents += shareCents;
        }
      }
    }
  }

  for (const settlement of settlements) {
    if (!settlement.is_verified) continue;
    const amountCents = toCents(settlement.amount);
    if (amountCents <= 0) continue;
    if (settlement.from_user_id) {
      ensure(settlement.from_user_id).settlementsPaidCents += amountCents;
    }
    if (settlement.to_user_id) {
      ensure(settlement.to_user_id).settlementsReceivedCents += amountCents;
    }
  }

  const result: GroupMemberBalance[] = [];
  for (const [userId, m] of acc.entries()) {
    const netCents =
      m.totalPaidCents -
      m.totalShareCents +
      m.settlementsPaidCents -
      m.settlementsReceivedCents;

    result.push({
      userId,
      totalPaid: fromCents(m.totalPaidCents),
      totalShare: fromCents(m.totalShareCents),
      settlementsPaid: fromCents(m.settlementsPaidCents),
      settlementsReceived: fromCents(m.settlementsReceivedCents),
      netBalance: fromCents(netCents),
    });
  }

  return result;
}

/**
 * Greedy minimum-transfer simplification operating purely in integer cents.
 * Ignores 0-cent residuals and returns transfers sorted descending by amount.
 */
export function simplifyGroupDebts(
  balances: Array<{ userId: string; netBalance: number }>
): SimplifiedGroupTransfer[] {
  const creditors: Array<{ userId: string; cents: number }> = [];
  const debtors: Array<{ userId: string; cents: number }> = [];

  for (const entry of balances) {
    const cents = toCents(entry.netBalance);
    if (cents > 0) {
      creditors.push({ userId: entry.userId, cents });
    } else if (cents < 0) {
      debtors.push({ userId: entry.userId, cents: -cents });
    }
  }

  const byAmountDesc = (
    a: { userId: string; cents: number },
    b: { userId: string; cents: number }
  ) => b.cents - a.cents || a.userId.localeCompare(b.userId);

  const transfers: SimplifiedGroupTransfer[] = [];

  while (creditors.length > 0 && debtors.length > 0) {
    creditors.sort(byAmountDesc);
    debtors.sort(byAmountDesc);

    const creditor = creditors[0];
    const debtor = debtors[0];
    const transferCents = Math.min(creditor.cents, debtor.cents);

    if (transferCents <= 0) break;

    transfers.push({
      fromUserId: debtor.userId,
      toUserId: creditor.userId,
      amount: fromCents(transferCents),
    });

    creditor.cents -= transferCents;
    debtor.cents -= transferCents;

    if (creditor.cents === 0) creditors.shift();
    if (debtor.cents === 0) debtors.shift();
  }

  transfers.sort(
    (a, b) =>
      b.amount - a.amount ||
      a.fromUserId.localeCompare(b.fromUserId) ||
      a.toUserId.localeCompare(b.toUserId)
  );

  return transfers;
}
