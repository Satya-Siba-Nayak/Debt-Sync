import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import type { Debt, Payment } from '@/lib/types/database';
import {
  SETTLEMENT_TOLERANCE,
  calculateDebtBalance,
  calculatePortfolioAccrualRates,
  isDebtPurgedByAdmin,
  isVerifiedEffectivePayment,
  round2,
} from '@/lib/utils/interest';

const BASE_CREATED_AT = '2026-01-01T00:00:00.000Z';
const ONE_YEAR_LATER = new Date('2027-01-01T00:00:00.000Z');
const DAY_MS = 1000 * 60 * 60 * 24;

function assertCloseTo(actual: number, expected: number, digits = 8): void {
  const tolerance = Math.pow(10, -digits) / 2;
  assert.ok(
    Math.abs(actual - expected) < tolerance,
    `Expected ${actual} to be close to ${expected} (tolerance ${tolerance})`
  );
}

function makeDebt(overrides: Partial<Debt> = {}): Debt {
  return {
    id: 'debt-1',
    created_by: 'lender-1',
    lender_id: 'lender-1',
    borrower_id: 'borrower-1',
    principal: 1000,
    currency: 'INR',
    interest_type: 'none',
    interest_rate: 0,
    compound_freq: 'monthly',
    status: 'active',
    notes: null,
    accepted_at: BASE_CREATED_AT,
    created_at: BASE_CREATED_AT,
    settled_at: null,
    ...overrides,
  };
}

function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'pay-1',
    debt_id: 'debt-1',
    paid_by: 'borrower-1',
    amount: 100,
    currency: 'INR',
    note: null,
    payment_method: 'upi',
    transaction_ref: null,
    is_verified: true,
    verified_at: BASE_CREATED_AT,
    verified_by: 'lender-1',
    created_at: BASE_CREATED_AT,
    ...overrides,
  };
}

afterEach(() => {
  mock.timers.reset();
});

describe('round2', () => {
  it('rounds positive values accurately to 2 decimal places', () => {
    assert.equal(round2(0), 0);
    assert.equal(round2(10.125), 10.13);
    assert.equal(round2(1.005), 1.01);
    assert.equal(round2(33.333333), 33.33);
    assert.equal(round2(99.999), 100);
  });

  it('rounds negative values and propagates NaN safely', () => {
    assert.equal(round2(-5.556), -5.56);
    assert.equal(round2(-12.341), -12.34);
    assert.equal(Number.isNaN(round2(Number.NaN)), true);
  });
});

describe('SETTLEMENT_TOLERANCE', () => {
  it('is 0.01 (one cent / paisa)', () => {
    assert.equal(SETTLEMENT_TOLERANCE, 0.01);
  });
});

describe('isVerifiedEffectivePayment', () => {
  it('returns true for verified non-disputed payments', () => {
    assert.equal(isVerifiedEffectivePayment(makePayment({ is_verified: true, note: null })), true);
    assert.equal(isVerifiedEffectivePayment(makePayment({ is_verified: true, note: 'UPI ref 123' })), true);
  });

  it('returns false for unverified, undefined, or disputed payments', () => {
    assert.equal(isVerifiedEffectivePayment(makePayment({ is_verified: false, note: null })), false);
    assert.equal(isVerifiedEffectivePayment(makePayment({ is_verified: undefined, note: null })), false);
    assert.equal(
      isVerifiedEffectivePayment(makePayment({ is_verified: true, note: '[DISPUTED] Incorrect UTR' })),
      false
    );
  });
});

describe('isDebtPurgedByAdmin', () => {
  it('detects purged debts via status, system UUID, notes marker, or purged party profile', () => {
    assert.equal(isDebtPurgedByAdmin(null), false);
    assert.equal(isDebtPurgedByAdmin(makeDebt()), false);
    assert.equal(isDebtPurgedByAdmin(makeDebt({ status: 'purged' })), true);
    assert.equal(
      isDebtPurgedByAdmin(makeDebt({ lender_id: '00000000-0000-0000-0000-000000000001' })),
      true
    );
    assert.equal(
      isDebtPurgedByAdmin(makeDebt({ notes: '[ADMIN_PURGED: policy violation]' })),
      true
    );
    assert.equal(
      isDebtPurgedByAdmin(makeDebt({ notes: '[TRANSACTION PURGED BY ADMIN: spam]' })),
      true
    );
  });
});

describe('calculateDebtBalance', () => {
  it('calculates interest-free active debts with partial verified payments', () => {
    const debt = makeDebt({ principal: 1000, interest_type: 'none', interest_rate: 0 });
    const payments = [
      makePayment({ id: 'p1', amount: 250.5, created_at: '2026-03-01T00:00:00.000Z' }),
      makePayment({ id: 'p2', amount: 149.5, created_at: '2026-04-01T00:00:00.000Z' }),
    ];

    const res = calculateDebtBalance(debt, payments, ONE_YEAR_LATER);
    assert.equal(res.principal, 1000);
    assert.equal(res.totalPaid, 400);
    assert.equal(res.totalAccruedInterest, 0);
    assert.equal(res.rawAccruedInterest, 0);
    assert.equal(res.currentBalance, 600);
  });

  it('calculates simple interest over a full year and half year', () => {
    const debt = makeDebt({
      principal: 1000,
      interest_type: 'simple',
      interest_rate: 10,
      compound_freq: 'monthly',
    });

    const fullYear = calculateDebtBalance(debt, [], ONE_YEAR_LATER);
    assert.equal(fullYear.totalAccruedInterest, 100);
    assert.equal(fullYear.currentBalance, 1100);

    const halfYearDate = new Date(new Date(BASE_CREATED_AT).getTime() + 182.5 * DAY_MS);
    const halfYear = calculateDebtBalance(debt, [], halfYearDate);
    assert.equal(halfYear.totalAccruedInterest, 50);
    assert.equal(halfYear.currentBalance, 1050);
  });

  it('applies declining-balance segments chronologically for partial verified payments', () => {
    const debt = makeDebt({
      principal: 1000,
      interest_type: 'simple',
      interest_rate: 10,
    });
    const midYearIso = new Date(new Date(BASE_CREATED_AT).getTime() + 182.5 * DAY_MS).toISOString();
    const payments = [makePayment({ id: 'p1', amount: 500, created_at: midYearIso })];

    const res = calculateDebtBalance(debt, payments, ONE_YEAR_LATER);
    // Segment 1: 1000 * 1.05 = 1050 (interest 50) -> minus 500 = 550
    // Segment 2: 550 * 1.05 = 577.5 (interest 27.5) -> total interest 77.5
    assert.equal(res.totalPaid, 500);
    assert.equal(res.totalAccruedInterest, 77.5);
    assert.equal(res.currentBalance, 577.5);
  });

  it('calculates compound interest for daily, weekly, monthly, and yearly frequencies', () => {
    const frequencies = [
      { freq: 'daily' as const, n: 365 },
      { freq: 'weekly' as const, n: 52 },
      { freq: 'monthly' as const, n: 12 },
      { freq: 'yearly' as const, n: 1 },
    ];

    for (const { freq, n } of frequencies) {
      const debt = makeDebt({
        principal: 1000,
        interest_type: 'compound',
        interest_rate: 12,
        compound_freq: freq,
      });

      const res = calculateDebtBalance(debt, [], ONE_YEAR_LATER);
      const expectedTotal = round2(1000 * Math.pow(1 + 0.12 / n, n));
      const expectedInterest = round2(expectedTotal - 1000);

      assert.equal(res.currentBalance, expectedTotal);
      assert.equal(res.totalAccruedInterest, expectedInterest);
    }

    // Null compound_freq defaults to monthly compounding
    const defaultDebt = makeDebt({
      principal: 1000,
      interest_type: 'compound',
      interest_rate: 12,
      compound_freq: null,
    });
    const expectedMonthly = round2(1000 * Math.pow(1 + 0.12 / 12, 12));
    assert.equal(calculateDebtBalance(defaultDebt, [], ONE_YEAR_LATER).currentBalance, expectedMonthly);
  });

  it('ignores unverified pending payments and disputed payments when reducing balance', () => {
    const debt = makeDebt({
      principal: 1000,
      interest_type: 'simple',
      interest_rate: 10,
    });

    const payments: Array<Payment & { status?: string }> = [
      makePayment({
        id: 'pending-1',
        amount: 200,
        is_verified: false,
        verified_at: null,
        note: 'Waiting for lender check',
        created_at: '2026-06-01T00:00:00.000Z',
      }),
      makePayment({
        id: 'disputed-1',
        amount: 150,
        is_verified: true,
        note: '[DISPUTED] Wrong receipt',
        created_at: '2026-06-01T00:00:00.000Z',
      }),
      makePayment({
        id: 'disputed-2',
        amount: 50,
        is_verified: false,
        verified_at: '2026-06-02T00:00:00.000Z',
        note: 'Rejected by lender',
        created_at: '2026-06-01T00:00:00.000Z',
      }),
    ];

    const res = calculateDebtBalance(debt, payments, ONE_YEAR_LATER);
    assert.equal(res.totalPaid, 0);
    assert.equal(res.pendingVerificationPaid, 200);
    assert.equal(res.disputedPaid, 200);
    assert.equal(res.totalAccruedInterest, 100);
    assert.equal(res.currentBalance, 1100);
  });

  it('clamps overpayments and sub-cent balances to strictly zero', () => {
    const debt = makeDebt({ principal: 500, interest_type: 'none', interest_rate: 0 });

    const overpaid = calculateDebtBalance(
      debt,
      [makePayment({ amount: 650, created_at: BASE_CREATED_AT })],
      ONE_YEAR_LATER
    );
    assert.equal(overpaid.totalPaid, 650);
    assert.equal(overpaid.currentBalance, 0);

    const dustLeft = calculateDebtBalance(
      debt,
      [makePayment({ amount: 499.99, created_at: BASE_CREATED_AT })],
      ONE_YEAR_LATER
    );
    assert.equal(dustLeft.currentBalance, 0);
  });

  it('returns settled status balances frozen at 0 with interest paid derived from excess over principal', () => {
    const debt = makeDebt({
      principal: 1000,
      interest_type: 'compound',
      interest_rate: 15,
      status: 'settled',
      settled_at: '2026-06-01T00:00:00.000Z',
    });

    const res = calculateDebtBalance(
      debt,
      [makePayment({ amount: 1125.5, created_at: '2026-06-01T00:00:00.000Z' })],
      new Date('2030-01-01T00:00:00.000Z')
    );

    assert.equal(res.currentBalance, 0);
    assert.equal(res.totalPaid, 1125.5);
    assert.equal(res.totalAccruedInterest, 125.5);
    assert.equal(res.rawAccruedInterest, 125.5);
  });

  it('handles pending, declined, purged, zero/negative/NaN principal, and past/future dates safely', () => {
    const pendingDebt = makeDebt({
      status: 'pending',
      principal: 1000,
      interest_type: 'compound',
      interest_rate: 20,
    });
    const pendingRes = calculateDebtBalance(pendingDebt, [], ONE_YEAR_LATER);
    assert.equal(pendingRes.totalAccruedInterest, 0);
    assert.equal(pendingRes.currentBalance, 1000);

    const declinedDebt = makeDebt({ status: 'declined', principal: 1000, interest_rate: 20 });
    assert.equal(calculateDebtBalance(declinedDebt, [], ONE_YEAR_LATER).currentBalance, 0);

    const purgedDebt = makeDebt({ status: 'purged', principal: 1000, interest_rate: 20 });
    assert.equal(calculateDebtBalance(purgedDebt, [], ONE_YEAR_LATER).currentBalance, 0);

    const zeroDebt = makeDebt({ principal: 0, interest_type: 'compound', interest_rate: 15 });
    const zeroRes = calculateDebtBalance(zeroDebt, [], ONE_YEAR_LATER);
    assert.equal(zeroRes.principal, 0);
    assert.equal(zeroRes.totalAccruedInterest, 0);
    assert.equal(zeroRes.currentBalance, 0);

    const nanDebt = makeDebt({
      principal: Number.NaN,
      interest_type: 'simple',
      interest_rate: Number.NaN,
    });
    const nanRes = calculateDebtBalance(nanDebt, [], ONE_YEAR_LATER);
    assert.equal(nanRes.principal, 0);
    assert.equal(nanRes.totalAccruedInterest, 0);
    assert.equal(nanRes.currentBalance, 0);

    const negativeDebt = makeDebt({
      principal: -500,
      interest_type: 'simple',
      interest_rate: 10,
    });
    const negRes = calculateDebtBalance(negativeDebt, [], ONE_YEAR_LATER);
    assert.equal(negRes.totalAccruedInterest, 0);
    assert.equal(negRes.currentBalance, 0);

    // asOfDate in the past relative to created_at produces 0 accrual
    const pastDate = new Date('2025-01-01T00:00:00.000Z');
    const activeDebt = makeDebt({
      principal: 1000,
      interest_type: 'simple',
      interest_rate: 10,
      created_at: BASE_CREATED_AT,
    });
    const pastRes = calculateDebtBalance(activeDebt, [], pastDate);
    assert.equal(pastRes.totalAccruedInterest, 0);
    assert.equal(pastRes.currentBalance, 1000);

    // asOfDate 2 years in the future accrues 2 years simple interest
    const futureRes = calculateDebtBalance(activeDebt, [], new Date('2028-01-01T00:00:00.000Z'));
    assert.equal(futureRes.totalAccruedInterest, 200);
    assert.equal(futureRes.currentBalance, 1200);
  });
});

describe('calculatePortfolioAccrualRates', () => {
  it('computes lending and borrowing daily/monthly rates and excludes inactive or purged debts', () => {
    const fixedNow = new Date('2026-06-01T00:00:00.000Z');
    mock.timers.enable({ apis: ['Date'], now: fixedNow.getTime() });

    const nowIso = fixedNow.toISOString();
    const debts: Debt[] = [
      // Lending active: 1000 @ 12% => 120/yr => 10/mo
      makeDebt({
        id: 'lend-1',
        lender_id: 'me',
        borrower_id: 'other-1',
        principal: 1000,
        interest_type: 'simple',
        interest_rate: 12,
        status: 'active',
        created_at: nowIso,
      }),
      // Borrowing active: 2000 @ 18% => 360/yr => 30/mo
      makeDebt({
        id: 'borrow-1',
        lender_id: 'other-2',
        borrower_id: 'me',
        principal: 2000,
        interest_type: 'compound',
        interest_rate: 18,
        status: 'active',
        created_at: nowIso,
      }),
      // Self-loan counts as lending: 500 @ 12% => 60/yr => 5/mo
      makeDebt({
        id: 'self-1',
        lender_id: 'me',
        borrower_id: 'me',
        principal: 500,
        interest_type: 'simple',
        interest_rate: 12,
        status: 'active',
        created_at: nowIso,
      }),
      // Excluded: pending, declined, settled, purged, interest-free, fully paid active
      makeDebt({
        id: 'pending-1',
        lender_id: 'me',
        borrower_id: 'other-1',
        principal: 5000,
        interest_type: 'simple',
        interest_rate: 20,
        status: 'pending',
        created_at: nowIso,
      }),
      makeDebt({
        id: 'settled-1',
        lender_id: 'me',
        borrower_id: 'other-1',
        principal: 5000,
        interest_type: 'simple',
        interest_rate: 20,
        status: 'settled',
        created_at: nowIso,
      }),
      makeDebt({
        id: 'purged-1',
        lender_id: 'me',
        borrower_id: 'other-1',
        principal: 5000,
        interest_type: 'simple',
        interest_rate: 20,
        status: 'purged',
        created_at: nowIso,
      }),
      makeDebt({
        id: 'none-1',
        lender_id: 'me',
        borrower_id: 'other-1',
        principal: 5000,
        interest_type: 'none',
        interest_rate: 20,
        status: 'active',
        created_at: nowIso,
      }),
      makeDebt({
        id: 'paid-1',
        lender_id: 'me',
        borrower_id: 'other-1',
        principal: 1000,
        interest_type: 'simple',
        interest_rate: 24,
        status: 'active',
        created_at: nowIso,
      }),
    ];

    const payments: Payment[] = [
      makePayment({
        id: 'p-paid',
        debt_id: 'paid-1',
        amount: 1000,
        is_verified: true,
        created_at: nowIso,
      }),
    ];

    const rates = calculatePortfolioAccrualRates(debts, payments, 'me');
    assertCloseTo(rates.dailyInterestGrowth, 180 / 365, 8);
    assertCloseTo(rates.monthlyInterestGrowth, 15, 8);
    assertCloseTo(rates.borrowingDailyInterestGrowth, 360 / 365, 8);
    assertCloseTo(rates.borrowingMonthlyInterestGrowth, 30, 8);
  });
});
