import { describe, expect, it } from 'vitest';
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
    expect(SUPPORTED_CURRENCIES.length).toBeGreaterThanOrEqual(9);
    const codes = SUPPORTED_CURRENCIES.map((c) => c.code);
    expect(codes).toEqual(expect.arrayContaining(['inr', 'usd', 'eur', 'gbp', 'jpy', 'cad', 'aud', 'sgd', 'aed']));
    expect(new Set(codes).size).toBe(codes.length);

    for (const currency of SUPPORTED_CURRENCIES) {
      expect(currency.code).toBe(currency.code.toLowerCase());
      expect(currency.name.trim().length).toBeGreaterThan(0);
      expect(currency.symbol.trim().length).toBeGreaterThan(0);
    }
  });

  it('formats currencies with Indian grouping for INR, minus sign before symbol, and zero decimals for JPY/KRW', () => {
    expect(formatCurrency(1234567, 'inr')).toBe('₹12,34,567');
    expect(formatCurrency(1234.5, 'inr', { showDecimals: true })).toBe('₹1,234.50');
    expect(formatCurrency(-500, 'inr')).toBe('-₹500');
    expect(formatCurrency(-500.25, 'USD', { showDecimals: true })).toBe('-$500.25');
    expect(formatCurrency(1500.75, 'jpy', { showDecimals: true })).toBe('¥1,501');
    expect(formatCurrency(5000.4, 'krw', { showDecimals: true })).toBe('₩5,000');
    expect(formatCurrency(-1200, 'usd', { includeSymbol: false, showDecimals: true })).toBe('-1,200.00');
    expect(formatCurrency(42, 'xyz')).toBe('XYZ 42');
    expect(formatCurrency(Number.NaN, 'inr')).toBe('₹0');
    expect(formatCurrency(Number.POSITIVE_INFINITY, 'usd')).toBe('$0');
  });

  it('formats multi-currency summaries without summing unlike currencies', () => {
    expect(
      formatMultiCurrencySummary({ inr: 125000, usd: 45.5, eur: 0.005, gbp: -20 }, 'INR')
    ).toEqual({
      primary: '₹1,25,000',
      secondary: ['$46', '-£20'],
    });

    expect(
      formatMultiCurrencySummary({ usd: 12.34 }, 'inr', true)
    ).toEqual({
      primary: '₹0.00',
      secondary: ['$12.34'],
    });
  });
});

describe('split-bills metadata utilities', () => {
  it('strips [SPLIT:...], [SHARE:...], admin purge tags, and legacy prefixes from notes', () => {
    const complexNotes = `[SPLIT:${JSON.stringify(SAMPLE_SPLIT)}] [SHARE:${JSON.stringify(SAMPLE_SHARE)}] Seafood platter & drinks`;
    expect(getCleanDebtNotes(complexNotes)).toBe('Seafood platter & drinks');

    const withPurgeTag = `[SPLIT:${JSON.stringify(SAMPLE_SPLIT)}] [ADMIN_PURGED: duplicate] Team lunch`;
    expect(getCleanDebtNotes(withPurgeTag)).toBe('Team lunch');

    const withLegacyPrefix = 'Group Split Bill - Cab to airport';
    expect(getCleanDebtNotes(withLegacyPrefix)).toBe('Cab to airport');

    expect(getCleanDebtNotes('[TRANSACTION PURGED BY ADMIN: policy]')).toBe('');
    expect(getCleanDebtNotes(null)).toBe('');
    expect(getCleanDebtNotes(undefined)).toBe('');
    expect(getCleanDebtNotes('')).toBe('');
  });

  it('parses SplitBillDetails from JSONB objects, JSON strings, and [SPLIT:...] note fallbacks', () => {
    expect(parseSplitDetails({ split_details: SAMPLE_SPLIT })).toEqual(SAMPLE_SPLIT);
    expect(parseSplitDetails({ split_details: JSON.stringify(SAMPLE_SPLIT) })).toEqual(SAMPLE_SPLIT);

    const combinedNotes = `[SPLIT:${JSON.stringify(SAMPLE_SPLIT)}] [SHARE:${JSON.stringify(SAMPLE_SHARE)}] Dinner share`;
    expect(parseSplitDetails({ notes: combinedNotes })).toEqual(SAMPLE_SPLIT);

    expect(parseSplitDetails(null)).toBeNull();
    expect(parseSplitDetails(undefined)).toBeNull();
    expect(parseSplitDetails('plain string')).toBeNull();
    expect(parseSplitDetails({ split_details: '{broken json' })).toBeNull();
    expect(parseSplitDetails({ notes: '[SPLIT:{"unrelated":true}] note' })).toBeNull();
  });

  it('preserves both [SPLIT:...] and [SHARE:...] tags cleanly in buildDebtNotesWithMetadata', () => {
    const initial = buildDebtNotesWithMetadata(null, {
      splitDetails: SAMPLE_SPLIT,
      shareMetadata: SAMPLE_SHARE,
      userNote: 'Original note',
    });

    expect(initial).toContain('[SPLIT:');
    expect(initial).toContain('[SHARE:');
    expect(parseSplitDetails({ notes: initial })).toEqual(SAMPLE_SPLIT);
    expect(parseShareMetadata({ notes: initial })).toEqual(SAMPLE_SHARE);
    expect(getCleanDebtNotes(initial)).toBe('Original note');

    // Updating only userNote preserves both metadata tags intact
    const updatedUserNote = buildDebtNotesWithMetadata(initial, {
      userNote: 'Updated dinner note',
    });
    expect(parseSplitDetails({ notes: updatedUserNote })).toEqual(SAMPLE_SPLIT);
    expect(parseShareMetadata({ notes: updatedUserNote })).toEqual(SAMPLE_SHARE);
    expect(getCleanDebtNotes(updatedUserNote)).toBe('Updated dinner note');

    // Explicitly clearing one tag preserves the other tag and the user note
    const withoutShare = buildDebtNotesWithMetadata(updatedUserNote, {
      shareMetadata: null,
    });
    expect(parseSplitDetails({ notes: withoutShare })).toEqual(SAMPLE_SPLIT);
    expect(parseShareMetadata({ notes: withoutShare })).toBeNull();
    expect(getCleanDebtNotes(withoutShare)).toBe('Updated dinner note');

    // Works with full Debt object having native split_details column
    const debtObj: Partial<Debt> = {
      id: 'd-1',
      split_details: SAMPLE_SPLIT,
      notes: `[SHARE:${JSON.stringify(SAMPLE_SHARE)}] Keep me`,
    };
    const rebuilt = buildDebtNotesWithMetadata(debtObj as Debt, { userNote: 'Synced note' });
    expect(parseSplitDetails({ notes: rebuilt })).toEqual(SAMPLE_SPLIT);
    expect(parseShareMetadata({ notes: rebuilt })).toEqual(SAMPLE_SHARE);
    expect(getCleanDebtNotes(rebuilt)).toBe('Synced note');
  });
});

describe('upi-link utilities', () => {
  it('validates UPI VPA formats accurately', () => {
    expect(isValidUPIId('satya@upi')).toBe(true);
    expect(isValidUPIId('user.name-1_2@okhdfcbank')).toBe(true);
    expect(isValidUPIId('  alice@ybl  ')).toBe(true);

    expect(isValidUPIId('')).toBe(false);
    expect(isValidUPIId('invalid')).toBe(false);
    expect(isValidUPIId('user@')).toBe(false);
    expect(isValidUPIId('@upi')).toBe(false);
    expect(isValidUPIId('user@123bank')).toBe(false);
    expect(isValidUPIId('user name@upi')).toBe(false);
    expect(isValidUPIId('a@b@c')).toBe(false);
  });

  it('returns empty string for empty VPA or non-INR currencies', () => {
    expect(generateUPILink('', 'Aarav', 500, 'INR')).toBe('');
    expect(generateUPILink('aarav@upi', 'Aarav', 500, 'USD')).toBe('');
    expect(generateUPILink('aarav@upi', 'Aarav', 500, 'eur')).toBe('');
    expect(generateUPILink('aarav@upi', 'Aarav', 500, 'GBP')).toBe('');
    expect(generateUPILink('aarav@upi', 'Aarav', 500, 'jpy')).toBe('');
  });

  it('encodes compliant INR UPI URIs with sanitized payee name, amount, and transaction note', () => {
    const link = generateUPILink(
      ' aarav.kumar@okhdfcbank ',
      'Aarav & Café!',
      1234.5,
      ' inr ',
      'DebtSync #42 — Goa Split!'
    );

    expect(link).toBe(
      'upi://pay?pa=aarav.kumar%40okhdfcbank&pn=Aarav%20Cafe&am=1234.50&cu=INR&tn=DebtSync%2042%20Goa%20Split'
    );
  });

  it('omits am for missing/non-positive amounts and handles fallback payee name and 50-char truncation', () => {
    const noAmount = generateUPILink('meera@ybl', '', 0, 'INR');
    expect(noAmount).toBe('upi://pay?pa=meera%40ybl&pn=Counterparty&cu=INR');

    const negativeAmount = generateUPILink('meera@ybl', '!!!', -25, 'INR', '   ');
    expect(negativeAmount).toBe('upi://pay?pa=meera%40ybl&pn=Counterparty&cu=INR');

    const longText = 'A'.repeat(75);
    const truncated = generateUPILink('meera@ybl', longText, 99.9, 'INR', longText);
    expect(truncated).toContain(`pn=${'A'.repeat(50)}`);
    expect(truncated).toContain(`tn=${'A'.repeat(50)}`);
    expect(truncated).toContain('am=99.90');
  });
});
