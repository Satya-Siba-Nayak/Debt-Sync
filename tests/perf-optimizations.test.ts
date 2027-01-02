import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Debt, DebtEditSuggestion, Payment } from '@/lib/types/database';
import {
  calculateDebtBalance,
  calculatePortfolioAccrualRates,
  getEffectiveDebtStatus,
  groupPaymentsByDebt,
  isDebtOverdue,
  sortDebtsActiveFirst,
} from '@/lib/utils/interest';
import {
  getCleanDebtNotes,
  parseShareMetadata,
  parseSplitDetails,
} from '@/lib/utils/split-bills';
import { formatCurrency } from '@/lib/utils/currency';
import { getSuggestionDiffsFromRecord } from '@/lib/utils/debt-edit-suggestions';

const BASE = '2026-01-01T00:00:00.000Z';

function makeDebt(overrides: Partial<Debt> = {}): Debt {
  return {
    id: 'debt-1',
    created_by: 'lender-1',
    lender_id: 'lender-1',
    borrower_id: 'borrower-1',
    principal: 1000,
    currency: 'inr',
    interest_type: 'none',
    interest_rate: 0,
    compound_freq: 'monthly',
    status: 'active',
    notes: null,
    accepted_at: BASE,
    created_at: BASE,
    settled_at: null,
    due_date: null,
    ...overrides,
  };
}

function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'pay-1',
    debt_id: 'debt-1',
    paid_by: 'borrower-1',
    amount: 200,
    currency: 'inr',
    note: null,
    payment_method: 'upi',
    transaction_ref: null,
    is_verified: true,
    verified_at: BASE,
    verified_by: 'lender-1',
    created_at: BASE,
    ...overrides,
  };
}

describe('groupPaymentsByDebt', () => {
  it('groups payments by debt_id preserving insertion order and handles empty input', () => {
    assert.equal(groupPaymentsByDebt([]).size, 0);
    const payments = [
      makePayment({ id: 'p1', debt_id: 'd1', amount: 100 }),
      makePayment({ id: 'p2', debt_id: 'd2', amount: 50 }),
      makePayment({ id: 'p3', debt_id: 'd1', amount: 250 }),
    ];
    const grouped = groupPaymentsByDebt(payments);
    assert.equal(grouped.size, 2);
    assert.deepEqual(
      grouped.get('d1')?.map((p) => p.id),
      ['p1', 'p3']
    );
    assert.deepEqual(
      grouped.get('d2')?.map((p) => p.id),
      ['p2']
    );
  });
});

describe('getEffectiveDebtStatus & precomputed balance reuse', () => {
  it('matches uncached status calculation for active, cleared, pending, and settled debts', () => {
    const dActive = makeDebt({ id: 'd-active', principal: 1000, status: 'active' });
    const pPartial = [makePayment({ debt_id: 'd-active', amount: 400 })];
    const balPartial = calculateDebtBalance(dActive, pPartial);
    assert.equal(
      getEffectiveDebtStatus(dActive, pPartial, balPartial),
      getEffectiveDebtStatus(dActive, pPartial)
    );
    assert.equal(getEffectiveDebtStatus(dActive, pPartial, balPartial), 'active');

    const pFull = [makePayment({ debt_id: 'd-active', amount: 1000 })];
    const balFull = calculateDebtBalance(dActive, pFull);
    assert.equal(getEffectiveDebtStatus(dActive, pFull, balFull), 'settled');
  });
});

describe('sortDebtsActiveFirst (O(D+P) precomputed equivalence)', () => {
  it('orders overdue active, active, pending, settled, and declined debts identically with array, Map, and precomputed balances', () => {
    const now = new Date('2026-06-15T12:00:00.000Z');
    const debts = [
      makeDebt({ id: 'settled', status: 'settled', created_at: '2026-06-10T00:00:00.000Z' }),
      makeDebt({ id: 'declined', status: 'declined', created_at: '2026-06-12T00:00:00.000Z' }),
      makeDebt({ id: 'pending', status: 'pending', created_at: '2026-06-11T00:00:00.000Z' }),
      makeDebt({
        id: 'active-ok',
        status: 'active',
        due_date: '2026-08-01',
        created_at: '2026-05-01T00:00:00.000Z',
      }),
      makeDebt({
        id: 'active-overdue',
        status: 'active',
        due_date: '2026-05-01',
        created_at: '2026-04-01T00:00:00.000Z',
      }),
      makeDebt({
        id: 'active-cleared',
        status: 'active',
        principal: 500,
        created_at: '2026-06-14T00:00:00.000Z',
      }),
    ];
    const payments = [
      makePayment({ id: 'p-clear', debt_id: 'active-cleared', amount: 500 }),
      makePayment({ id: 'p-part', debt_id: 'active-overdue', amount: 100 }),
    ];

    const grouped = groupPaymentsByDebt(payments);
    const balances = new Map(
      debts.map((d) => [d.id, calculateDebtBalance(d, grouped.get(d.id) || [], now)])
    );

    const byArray = sortDebtsActiveFirst(debts, payments).map((d) => d.id);
    const byMap = sortDebtsActiveFirst(debts, grouped).map((d) => d.id);
    const byPrecomputed = sortDebtsActiveFirst(debts, grouped, balances).map((d) => d.id);

    assert.deepEqual(byMap, byArray);
    assert.deepEqual(byPrecomputed, byArray);
    assert.equal(byArray[0], 'active-overdue');
    assert.equal(byArray[1], 'active-ok');
    assert.equal(byArray[2], 'pending');
    assert.equal(byArray[byArray.length - 1], 'declined');
  });
});

describe('calculatePortfolioAccrualRates with Map input', () => {
  it('returns identical rates for Payment[] and pre-grouped Map', () => {
    const now = new Date('2026-06-01T00:00:00.000Z');
    const debts = [
      makeDebt({
        id: 'd1',
        lender_id: 'me',
        borrower_id: 'them',
        principal: 10000,
        interest_type: 'simple',
        interest_rate: 12,
      }),
      makeDebt({
        id: 'd2',
        lender_id: 'other',
        borrower_id: 'me',
        principal: 5000,
        interest_type: 'compound',
        interest_rate: 10,
        compound_freq: 'monthly',
      }),
    ];
    const payments = [makePayment({ debt_id: 'd1', amount: 2000 })];
    const grouped = groupPaymentsByDebt(payments);
    const rArr = calculatePortfolioAccrualRates(debts, payments, 'me', now);
    const rMap = calculatePortfolioAccrualRates(debts, grouped, 'me', now);
    assert.deepEqual(rMap, rArr);
    assert.ok(rMap.dailyInterestGrowth > 0);
    assert.ok(rMap.borrowingDailyInterestGrowth > 0);
  });
});

describe('isDebtOverdue with precomputed midnight timestamp', () => {
  it('produces consistent results when passed todayMidnightMs', () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const ms = today.getTime();
    assert.equal(isDebtOverdue('2020-01-01', 'active', 100, ms), isDebtOverdue('2020-01-01', 'active', 100));
    assert.equal(isDebtOverdue('2099-01-01', 'active', 100, ms), false);
    assert.equal(isDebtOverdue('2020-01-01', 'settled', 0, ms), false);
  });
});

describe('split-bills LRU caching & mutation isolation', () => {
  it('caches parsed metadata without exposing shared mutable objects and evicts safely past 500 entries', () => {
    const raw =
      'Dinner [SPLIT:{"groupId":"grp-1","title":"Goa Dinner","totalAmount":3000,"perPersonAmount":1000,"participants":3}] [SHARE:{"globalToken":"gsh_abc123","enabled":true}]';
    const first = parseSplitDetails({ notes: raw });
    assert.ok(first);
    assert.equal(first.totalAmount, 3000);
    (first as { totalAmount: number }).totalAmount = 99999;

    const second = parseSplitDetails({ notes: raw });
    assert.ok(second);
    assert.equal(second.totalAmount, 3000);

    const share1 = parseShareMetadata(raw);
    assert.equal(share1?.globalToken, 'gsh_abc123');
    if (share1) share1.globalToken = 'mutated';
    assert.equal(parseShareMetadata(raw)?.globalToken, 'gsh_abc123');

    assert.equal(getCleanDebtNotes(raw), 'Dinner');
    assert.equal(getCleanDebtNotes(raw), 'Dinner');

    // Fill past 500-entry LRU bound
    for (let i = 0; i < 550; i++) {
      assert.equal(getCleanDebtNotes(`Note ${i} [SHARE:{"globalToken":"tok_${i}","enabled":true}]`), `Note ${i}`);
    }
    assert.equal(getCleanDebtNotes(raw), 'Dinner');
  });
});

describe('currency Intl.NumberFormat cache parity', () => {
  it('formats INR Indian grouping, negative signs before symbol, and zero-decimal currencies', () => {
    assert.equal(formatCurrency(123456.78, 'inr', { showDecimals: true }), '₹1,23,456.78');
    assert.equal(formatCurrency(123456.78, 'inr', { showDecimals: true }), '₹1,23,456.78');
    assert.equal(formatCurrency(-500, 'inr'), '-₹500');
    assert.equal(formatCurrency(1500.75, 'jpy', { showDecimals: true }), '¥1,501');
    assert.equal(formatCurrency(2500.5, 'usd', { showDecimals: true }), '$2,500.50');
  });
});

describe('debt-edit-suggestions pure diff helper', () => {
  it('computes field diffs without importing any modal component', () => {
    const debt = makeDebt({ principal: 1000, currency: 'inr', notes: 'Original note' });
    const suggestion: DebtEditSuggestion = {
      id: 'sug-1',
      debt_id: debt.id,
      suggested_by: 'borrower-1',
      proposed_principal: 1200,
      proposed_currency: 'inr',
      proposed_interest_type: 'none',
      proposed_interest_rate: 0,
      proposed_compound_freq: 'monthly',
      proposed_due_date: null,
      proposed_notes: 'Updated note',
      reason: 'Included taxi fare',
      status: 'pending',
      responded_by: null,
      responded_at: null,
      created_at: BASE,
    };
    const diffs = getSuggestionDiffsFromRecord(debt, suggestion);
    assert.ok(diffs.some((d) => d.field === 'amount' && d.label === 'Amount'));
    assert.ok(diffs.some((d) => d.field === 'notes' && d.label === 'Note'));
  });
});
