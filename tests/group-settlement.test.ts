import { describe, expect, it } from 'vitest';
import {
  calculateRequiredApprovals,
  computeEqualSplitShares,
  computeGroupMemberBalances,
  getExpenseConsensusProgress,
  simplifyGroupDebts,
} from '@/lib/utils/group-settlement';

const sumValues = (record: Record<string, number>): number =>
  Math.round(Object.values(record).reduce((acc, v) => acc + v, 0) * 100) / 100;

const sumBalances = (balances: Array<{ netBalance: number }>): number =>
  Math.round(balances.reduce((acc, entry) => acc + entry.netBalance, 0) * 100) / 100;

const balanceById = (
  balances: ReturnType<typeof computeGroupMemberBalances>
): Record<string, (typeof balances)[number]> =>
  Object.fromEntries(balances.map((b) => [b.userId, b]));

describe('calculateRequiredApprovals', () => {
  it.each([
    [0, 0],
    [1, 0],
    [2, 1],
    [3, 2],
    [4, 2],
    [5, 3],
    [6, 3],
    [7, 4],
    [10, 5],
  ])('returns %i required approvals for %i members', (memberCount, expected) => {
    expect(calculateRequiredApprovals(memberCount)).toBe(expected);
  });
});

describe('computeEqualSplitShares', () => {
  it('splits ₹100 three ways so shares sum strictly to 100.00', () => {
    const shares = computeEqualSplitShares(100, ['u1', 'u2', 'u3']);

    expect(Object.keys(shares)).toEqual(['u1', 'u2', 'u3']);
    expect(shares.u1).toBe(33.34);
    expect(shares.u2).toBe(33.33);
    expect(shares.u3).toBe(33.33);
    expect(sumValues(shares)).toBe(100);
  });

  it('returns an empty object for an empty participant list or non-positive amount', () => {
    expect(computeEqualSplitShares(100, [])).toEqual({});
    expect(computeEqualSplitShares(0, ['u1', 'u2'])).toEqual({});
    expect(computeEqualSplitShares(-50, ['u1', 'u2'])).toEqual({});
  });

  it('deduplicates participant IDs and handles uneven remainders cleanly', () => {
    expect(computeEqualSplitShares(250.5, ['u1'])).toEqual({ u1: 250.5 });

    const deduped = computeEqualSplitShares(100, ['u1', ' u1 ', 'u2']);
    expect(deduped).toEqual({ u1: 50, u2: 50 });

    const sevenWay = computeEqualSplitShares(10, ['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect(sumValues(sevenWay)).toBe(10);
  });
});

describe('getExpenseConsensusProgress', () => {
  it('ignores spender self-votes (paid_by)', () => {
    const progress = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [{ voter_id: 'u1', vote: 'approve' }],
      3
    );

    expect(progress.approveCount).toBe(0);
    expect(progress.rejectCount).toBe(0);
    expect(progress.requiredApprovals).toBe(2);
    expect(progress.otherMembers).toBe(2);
    expect(progress.isApproved).toBe(false);
    expect(progress.isRejected).toBe(false);
    expect(progress.remainingApprovals).toBe(2);
    expect(progress.progressPct).toBe(0);
  });

  it('deduplicates repeated voter entries keeping the latest vote', () => {
    const progress = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'approve', updated_at: '2026-06-01T10:00:00.000Z' },
        { voter_id: 'u2', vote: 'approve', updated_at: '2026-06-01T10:01:00.000Z' },
        { voter_id: 'u2', vote: 'approve', updated_at: '2026-06-01T10:02:00.000Z' },
      ],
      3
    );

    expect(progress.approveCount).toBe(1);
    expect(progress.rejectCount).toBe(0);
    expect(progress.isApproved).toBe(false);
    expect(progress.isRejected).toBe(false);
    expect(progress.remainingApprovals).toBe(1);
    expect(progress.progressPct).toBe(50);

    // Out-of-order timestamps: later timestamp wins even if earlier in array
    const switched = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'reject', updated_at: '2026-06-01T11:00:00.000Z' },
        { voter_id: 'u2', vote: 'approve', updated_at: '2026-06-01T10:00:00.000Z' },
      ],
      3
    );
    expect(switched.approveCount).toBe(0);
    expect(switched.rejectCount).toBe(1);
    expect(switched.isRejected).toBe(true);
  });

  it('marks approved when approveCount >= requiredApprovals', () => {
    const progress = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'approve' },
        { voter_id: 'u3', vote: 'approve' },
      ],
      3
    );

    expect(progress.approveCount).toBe(2);
    expect(progress.requiredApprovals).toBe(2);
    expect(progress.isApproved).toBe(true);
    expect(progress.isRejected).toBe(false);
    expect(progress.remainingApprovals).toBe(0);
    expect(progress.progressPct).toBe(100);
  });

  it('marks rejected immediately when rejectCount > (otherMembers - requiredApprovals)', () => {
    // 3-member group => otherMembers = 2, requiredApprovals = 2, maxRejectsBeforeReject = 0
    // 1 rejection immediately makes approval impossible
    const threeMemberReject = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [{ voter_id: 'u2', vote: 'reject' }],
      3
    );

    expect(threeMemberReject.approveCount).toBe(0);
    expect(threeMemberReject.rejectCount).toBe(1);
    expect(threeMemberReject.otherMembers).toBe(2);
    expect(threeMemberReject.requiredApprovals).toBe(2);
    expect(threeMemberReject.maxRejectsBeforeReject).toBe(0);
    expect(threeMemberReject.isApproved).toBe(false);
    expect(threeMemberReject.isRejected).toBe(true);
  });

  it('handles 4-member and 5-member partial voting accurately', () => {
    // 4-member group => otherMembers = 3, requiredApprovals = 2, maxRejectsBeforeReject = 1
    const fourPendingAfterOneReject = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'reject' },
        { voter_id: 'u3', vote: 'approve' },
      ],
      4
    );
    expect(fourPendingAfterOneReject.approveCount).toBe(1);
    expect(fourPendingAfterOneReject.rejectCount).toBe(1);
    expect(fourPendingAfterOneReject.maxRejectsBeforeReject).toBe(1);
    expect(fourPendingAfterOneReject.isApproved).toBe(false);
    expect(fourPendingAfterOneReject.isRejected).toBe(false);
    expect(fourPendingAfterOneReject.remainingApprovals).toBe(1);

    const fourApproved = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'reject' },
        { voter_id: 'u3', vote: 'approve' },
        { voter_id: 'u4', vote: 'approve' },
      ],
      4
    );
    expect(fourApproved.isApproved).toBe(true);
    expect(fourApproved.isRejected).toBe(false);

    const fourRejected = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 2, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'reject' },
        { voter_id: 'u3', vote: 'reject' },
      ],
      4
    );
    expect(fourRejected.isApproved).toBe(false);
    expect(fourRejected.isRejected).toBe(true);

    // 5-member group => otherMembers = 4, requiredApprovals = 3, maxRejectsBeforeReject = 1
    const fivePending = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 3, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'approve' },
        { voter_id: 'u3', vote: 'approve' },
        { voter_id: 'u4', vote: 'reject' },
      ],
      5
    );
    expect(fivePending.approveCount).toBe(2);
    expect(fivePending.rejectCount).toBe(1);
    expect(fivePending.maxRejectsBeforeReject).toBe(1);
    expect(fivePending.isApproved).toBe(false);
    expect(fivePending.isRejected).toBe(false);
    expect(fivePending.remainingApprovals).toBe(1);
    expect(fivePending.progressPct).toBe(67);

    const fiveRejected = getExpenseConsensusProgress(
      { paid_by: 'u1', required_approvals: 3, status: 'pending' },
      [
        { voter_id: 'u2', vote: 'approve' },
        { voter_id: 'u3', vote: 'reject' },
        { voter_id: 'u4', vote: 'reject' },
      ],
      5
    );
    expect(fiveRejected.isApproved).toBe(false);
    expect(fiveRejected.isRejected).toBe(true);
  });
});

describe('computeGroupMemberBalances', () => {
  it('ignores pending and rejected expenses and unverified settlements', () => {
    const memberIds = ['a', 'b', 'c'];
    const expenses = [
      {
        paid_by: 'a',
        amount: 300,
        status: 'pending' as const,
        split_shares: { a: 100, b: 100, c: 100 },
      },
      {
        paid_by: 'b',
        amount: 600,
        status: 'rejected' as const,
        split_shares: { a: 200, b: 200, c: 200 },
      },
    ];
    const settlements = [
      {
        from_user_id: 'b',
        to_user_id: 'a',
        amount: 100,
        is_verified: false,
      },
    ];

    const balances = computeGroupMemberBalances(memberIds, expenses, settlements);
    expect(sumBalances(balances)).toBe(0);
    for (const entry of balances) {
      expect(entry.netBalance).toBe(0);
      expect(entry.totalPaid).toBe(0);
      expect(entry.totalShare).toBe(0);
      expect(entry.settlementsPaid).toBe(0);
      expect(entry.settlementsReceived).toBe(0);
    }
  });

  it('handles multi-expense exact/equal splits plus verified partial settlements with zero-sum invariant', () => {
    const memberIds = ['a', 'b', 'c'];
    const expenses = [
      {
        paid_by: 'a',
        amount: 100,
        status: 'approved' as const,
        split_shares: computeEqualSplitShares(100, ['a', 'b', 'c']), // 33.34, 33.33, 33.33
      },
      {
        paid_by: 'b',
        amount: 200,
        status: 'approved' as const,
        split_shares: { a: 50, b: 50, c: 100 },
      },
    ];
    const settlements = [
      {
        from_user_id: 'c',
        to_user_id: 'b',
        amount: 50,
        is_verified: true,
      },
      {
        from_user_id: 'c',
        to_user_id: 'a',
        amount: 999,
        is_verified: false,
      },
    ];

    const balances = computeGroupMemberBalances(memberIds, expenses, settlements);
    const byId = balanceById(balances);

    // a: +100 - 33.34 - 50 = +16.66
    // b: -33.33 + 200 - 50 - 50 (received settlement) = +66.67
    // c: -33.33 - 100 + 50 (paid settlement) = -83.33
    expect(byId.a).toEqual({
      userId: 'a',
      totalPaid: 100,
      totalShare: 83.34,
      settlementsPaid: 0,
      settlementsReceived: 0,
      netBalance: 16.66,
    });
    expect(byId.b).toEqual({
      userId: 'b',
      totalPaid: 200,
      totalShare: 83.33,
      settlementsPaid: 0,
      settlementsReceived: 50,
      netBalance: 66.67,
    });
    expect(byId.c).toEqual({
      userId: 'c',
      totalPaid: 0,
      totalShare: 133.33,
      settlementsPaid: 50,
      settlementsReceived: 0,
      netBalance: -83.33,
    });
    expect(sumBalances(balances)).toBe(0);
  });
});

describe('simplifyGroupDebts', () => {
  it('collapses a 3-way chain A -> B -> C into a single transfer A -> C', () => {
    const transfers = simplifyGroupDebts([
      { userId: 'a', netBalance: -100 },
      { userId: 'b', netBalance: 0 },
      { userId: 'c', netBalance: 100 },
    ]);

    expect(transfers).toEqual([{ fromUserId: 'a', toUserId: 'c', amount: 100 }]);
  });

  it('produces minimal transfers for a 4-person complex trip that zero out every balance', () => {
    const memberIds = ['a', 'b', 'c', 'd'];
    const expenses = [
      {
        paid_by: 'a',
        amount: 1200,
        status: 'approved' as const,
        split_shares: { a: 300, b: 300, c: 300, d: 300 },
      },
      {
        paid_by: 'b',
        amount: 400,
        status: 'approved' as const,
        split_shares: { a: 100, b: 100, c: 100, d: 100 },
      },
      {
        paid_by: 'c',
        amount: 200,
        status: 'approved' as const,
        split_shares: { a: 0, b: 50, c: 50, d: 100 },
      },
    ];
    // Net balances: a = +800, b = -50, c = -250, d = -500
    const balances = computeGroupMemberBalances(memberIds, expenses, []);
    expect(sumBalances(balances)).toBe(0);

    const transfers = simplifyGroupDebts(balances);
    expect(transfers.length).toBeLessThanOrEqual(3);
    expect(transfers).toEqual([
      { fromUserId: 'd', toUserId: 'a', amount: 500 },
      { fromUserId: 'c', toUserId: 'a', amount: 250 },
      { fromUserId: 'b', toUserId: 'a', amount: 50 },
    ]);

    const remaining: Record<string, number> = Object.fromEntries(
      balances.map((b) => [b.userId, b.netBalance])
    );
    for (const t of transfers) {
      expect(t.amount).toBeGreaterThan(0);
      remaining[t.fromUserId] = Math.round((remaining[t.fromUserId] + t.amount) * 100) / 100;
      remaining[t.toUserId] = Math.round((remaining[t.toUserId] - t.amount) * 100) / 100;
    }

    for (const id of memberIds) {
      expect(remaining[id]).toBe(0);
    }
  });

  it('returns empty array when already settled or only sub-cent floating noise exists', () => {
    expect(
      simplifyGroupDebts([
        { userId: 'a', netBalance: 0 },
        { userId: 'b', netBalance: 0 },
        { userId: 'c', netBalance: 0 },
      ])
    ).toEqual([]);
    expect(simplifyGroupDebts([])).toEqual([]);
    expect(
      simplifyGroupDebts([
        { userId: 'a', netBalance: 0.004 },
        { userId: 'b', netBalance: -0.004 },
        { userId: 'c', netBalance: 0.001 },
        { userId: 'd', netBalance: -0.001 },
      ])
    ).toEqual([]);
  });
});
