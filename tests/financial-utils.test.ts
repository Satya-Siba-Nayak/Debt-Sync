import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Debt, SplitBillDetails } from '@/lib/types/database';
import {
  SUPPORTED_CURRENCIES,
  formatCurrency,
  formatMultiCurrencySummary,
} from '@/lib/utils/currency';
import {
  type TransactionShareMetadata,
  buildDebtNotesWithMetadata,
  getCleanDebtNotes,
  parseShareMetadata,
  parseSplitDetails,
} from '@/lib/utils/split-bills';
import { generateUPILink, isValidUPIId } from '@/lib/utils/upi-link';

const SAMPLE_SPLIT: SplitBillDetails = {
  groupId: 'grp-trip-01',
  title: 'Goa Dinner [Day 1]',
  totalAmount: 3000,
  currency: 'inr',
  splitMode: 'equal',
  payerId: 'u1',
  payerName: 'Aarav',
  includePayerInSplit: true,
  participants: [
    { userId: 'u1', name: 'Aarav', isPayer: true, shareAmount: 1000 },
    { userId: 'u2', name: 'Meera', isPayer: false, shareAmount: 1000 },
    { userId: 'u3', name: 'Kabir', isPayer: false, shareAmount: 1000 },
  ],
  createdAt: '2026-05-10T12:00:00.000Z',
};

const SAMPLE_SHARE: TransactionShareMetadata = {
  globalEnabled: true,
  globalToken: 'gsh_abc123def456xyz789',
  enabledBy: 'u1',
  enabledByName: 'Aarav',
  enabledAt: '2026-05-10T12:05:00.000Z',
  snapshot: {
    dueDate: '2026-06-01',
    payments: [
      {
        id: 'pay-1',
        amount: 250,
        currency: 'inr',
        created_at: '2026-05-12T10:00:00.000Z',
        is_verified: true,
      },
    ],
    auditLog: [
      {
        id: 'log-1',
        action: 'created',
        created_at: '2026-05-10T12:00:00.000Z',
      },
    ],
  },
};

describe('currency utilities', () => {
  it('exposes SUPPORTED_CURRENCIES with unique lowercase codes, names, and symbols', () => {
    assert.ok(SUPPORTED_CURRENCIES.length >= 9);
    const codes = SUPPORTED_CURRENCIES.map((c) => c.code);
    for (const code of ['inr', 'usd', 'eur', 'gbp', 'jpy', 'cad', 'aud', 'sgd', 'aed']) {
      assert.ok(codes.includes(code), `Missing currency code ${code}`);
    }
    assert.equal(new Set(codes).size, codes.length);

    for (const currency of SUPPORTED_CURRENCIES) {
      assert.equal(currency.code, currency.code.toLowerCase());
      assert.ok(currency.name.trim().length > 0);
      assert.ok(currency.symbol.trim().length > 0);
    }
  });

  it('formats currencies with Indian grouping for INR, minus sign before symbol, and zero decimals for JPY/KRW', () => {
    assert.equal(formatCurrency(1234567, 'inr'), '₹12,34,567');
    assert.equal(formatCurrency(1234.5, 'inr', { showDecimals: true }), '₹1,234.50');
    assert.equal(formatCurrency(-500, 'inr'), '-₹500');
    assert.equal(formatCurrency(-500.25, 'USD', { showDecimals: true }), '-$500.25');
    assert.equal(formatCurrency(1500.75, 'jpy', { showDecimals: true }), '¥1,501');
    assert.equal(formatCurrency(5000.4, 'krw', { showDecimals: true }), '₩5,000');
    assert.equal(formatCurrency(-1200, 'usd', { includeSymbol: false, showDecimals: true }), '-1,200.00');
    assert.equal(formatCurrency(42, 'xyz'), 'XYZ 42');
    assert.equal(formatCurrency(Number.NaN, 'inr'), '₹0');
    assert.equal(formatCurrency(Number.POSITIVE_INFINITY, 'usd'), '$0');
  });

  it('formats multi-currency summaries without summing unlike currencies', () => {
    assert.deepEqual(
      formatMultiCurrencySummary({ inr: 125000, usd: 45.5, eur: 0.005, gbp: -20 }, 'INR'),
      {
        primary: '₹1,25,000',
        secondary: ['$46', '-£20'],
      }
    );

    assert.deepEqual(
      formatMultiCurrencySummary({ usd: 12.34 }, 'inr', true),
      {
        primary: '₹0.00',
        secondary: ['$12.34'],
      }
    );
  });
});

describe('split-bills metadata utilities', () => {
  it('strips [SPLIT:...], [SHARE:...], admin purge tags, and legacy prefixes from notes', () => {
    const complexNotes = `[SPLIT:${JSON.stringify(SAMPLE_SPLIT)}] [SHARE:${JSON.stringify(SAMPLE_SHARE)}] Seafood platter & drinks`;
    assert.equal(getCleanDebtNotes(complexNotes), 'Seafood platter & drinks');

    const withPurgeTag = `[SPLIT:${JSON.stringify(SAMPLE_SPLIT)}] [ADMIN_PURGED: duplicate] Team lunch`;
    assert.equal(getCleanDebtNotes(withPurgeTag), 'Team lunch');

    const withLegacyPrefix = 'Group Split Bill - Cab to airport';
    assert.equal(getCleanDebtNotes(withLegacyPrefix), 'Cab to airport');

    assert.equal(getCleanDebtNotes('[TRANSACTION PURGED BY ADMIN: policy]'), '');
    assert.equal(getCleanDebtNotes(null), '');
    assert.equal(getCleanDebtNotes(undefined), '');
    assert.equal(getCleanDebtNotes(''), '');
  });

  it('parses SplitBillDetails from JSONB objects, JSON strings, and [SPLIT:...] note fallbacks', () => {
    assert.deepEqual(parseSplitDetails({ split_details: SAMPLE_SPLIT }), SAMPLE_SPLIT);
    assert.deepEqual(parseSplitDetails({ split_details: JSON.stringify(SAMPLE_SPLIT) }), SAMPLE_SPLIT);

    const combinedNotes = `[SPLIT:${JSON.stringify(SAMPLE_SPLIT)}] [SHARE:${JSON.stringify(SAMPLE_SHARE)}] Dinner share`;
    assert.deepEqual(parseSplitDetails({ notes: combinedNotes }), SAMPLE_SPLIT);

    assert.equal(parseSplitDetails(null), null);
    assert.equal(parseSplitDetails(undefined), null);
    assert.equal(parseSplitDetails('plain string'), null);
    assert.equal(parseSplitDetails({ split_details: '{broken json' }), null);
    assert.equal(parseSplitDetails({ notes: '[SPLIT:{"unrelated":true}] note' }), null);
  });

  it('preserves both [SPLIT:...] and [SHARE:...] tags cleanly in buildDebtNotesWithMetadata', () => {
    const initial = buildDebtNotesWithMetadata(null, {
      splitDetails: SAMPLE_SPLIT,
      shareMetadata: SAMPLE_SHARE,
      userNote: 'Original note',
    });

    assert.ok(initial.includes('[SPLIT:'));
    assert.ok(initial.includes('[SHARE:'));
    assert.deepEqual(parseSplitDetails({ notes: initial }), SAMPLE_SPLIT);
    assert.deepEqual(parseShareMetadata({ notes: initial }), SAMPLE_SHARE);
    assert.equal(getCleanDebtNotes(initial), 'Original note');

    // Updating only userNote preserves both metadata tags intact
    const updatedUserNote = buildDebtNotesWithMetadata(initial, {
      userNote: 'Updated dinner note',
    });
    assert.deepEqual(parseSplitDetails({ notes: updatedUserNote }), SAMPLE_SPLIT);
    assert.deepEqual(parseShareMetadata({ notes: updatedUserNote }), SAMPLE_SHARE);
    assert.equal(getCleanDebtNotes(updatedUserNote), 'Updated dinner note');

    // Explicitly clearing one tag preserves the other tag and the user note
    const withoutShare = buildDebtNotesWithMetadata(updatedUserNote, {
      shareMetadata: null,
    });
    assert.deepEqual(parseSplitDetails({ notes: withoutShare }), SAMPLE_SPLIT);
    assert.equal(parseShareMetadata({ notes: withoutShare }), null);
    assert.equal(getCleanDebtNotes(withoutShare), 'Updated dinner note');

    // Works with full Debt object having native split_details column
    const debtObj: Partial<Debt> = {
      id: 'd-1',
      split_details: SAMPLE_SPLIT,
      notes: `[SHARE:${JSON.stringify(SAMPLE_SHARE)}] Keep me`,
    };
    const rebuilt = buildDebtNotesWithMetadata(debtObj as Debt, { userNote: 'Synced note' });
    assert.deepEqual(parseSplitDetails({ notes: rebuilt }), SAMPLE_SPLIT);
    assert.deepEqual(parseShareMetadata({ notes: rebuilt }), SAMPLE_SHARE);
    assert.equal(getCleanDebtNotes(rebuilt), 'Synced note');
  });
});

describe('upi-link utilities', () => {
  it('validates UPI VPA formats accurately', () => {
    assert.equal(isValidUPIId('satya@upi'), true);
    assert.equal(isValidUPIId('user.name-1_2@okhdfcbank'), true);
    assert.equal(isValidUPIId('  alice@ybl  '), true);

    assert.equal(isValidUPIId(''), false);
    assert.equal(isValidUPIId('invalid'), false);
    assert.equal(isValidUPIId('user@'), false);
    assert.equal(isValidUPIId('@upi'), false);
    assert.equal(isValidUPIId('user@123bank'), false);
    assert.equal(isValidUPIId('user name@upi'), false);
    assert.equal(isValidUPIId('a@b@c'), false);
  });

  it('returns empty string for empty VPA or non-INR currencies', () => {
    assert.equal(generateUPILink('', 'Aarav', 500, 'INR'), '');
    assert.equal(generateUPILink('aarav@upi', 'Aarav', 500, 'USD'), '');
    assert.equal(generateUPILink('aarav@upi', 'Aarav', 500, 'eur'), '');
    assert.equal(generateUPILink('aarav@upi', 'Aarav', 500, 'GBP'), '');
    assert.equal(generateUPILink('aarav@upi', 'Aarav', 500, 'jpy'), '');
  });

  it('encodes compliant INR UPI URIs with sanitized payee name, amount, and transaction note', () => {
    const link = generateUPILink(
      ' aarav.kumar@okhdfcbank ',
      'Aarav & Café!',
      1234.5,
      ' inr ',
      'DebtSync #42 — Goa Split!'
    );

    assert.equal(
      link,
      'upi://pay?pa=aarav.kumar%40okhdfcbank&pn=Aarav%20Cafe&am=1234.50&cu=INR&tn=DebtSync%2042%20Goa%20Split'
    );
  });

  it('omits am for missing/non-positive amounts and handles fallback payee name and 50-char truncation', () => {
    const noAmount = generateUPILink('meera@ybl', '', 0, 'INR');
    assert.equal(noAmount, 'upi://pay?pa=meera%40ybl&pn=Counterparty&cu=INR');

    const negativeAmount = generateUPILink('meera@ybl', '!!!', -25, 'INR', '   ');
    assert.equal(negativeAmount, 'upi://pay?pa=meera%40ybl&pn=Counterparty&cu=INR');

    const longText = 'A'.repeat(75);
    const truncated = generateUPILink('meera@ybl', longText, 99.9, 'INR', longText);
    assert.ok(truncated.includes(`pn=${'A'.repeat(50)}`));
    assert.ok(truncated.includes(`tn=${'A'.repeat(50)}`));
    assert.ok(truncated.includes('am=99.90'));
  });
});
