import { Debt, Payment } from '../types/database';

/**
 * Standard financial rounding to 2 decimal places (cents / paise).
 */
export function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export const SETTLEMENT_TOLERANCE = 0.01;

export interface DebtBalanceCalculation {
  principal: number;
  totalAccruedInterest: number; // 2-decimal rounded for actual ledger calculations; 0 if < 0.01
  rawAccruedInterest: number;   // High-precision float for live continuous compounding ticker animations
  totalPaid: number;
  pendingVerificationPaid?: number;
  disputedPaid?: number;
  currentBalance: number;       // 2-decimal rounded; strictly 0 if settled or balance <= 0.01
  isOverdue?: boolean;
}

function isDisputedPayment(p: Payment & { status?: string }): boolean {
  return (
    p.status === 'disputed' ||
    (p.is_verified === false && p.verified_at != null) ||
    (typeof p.note === 'string' && p.note.includes('[DISPUTED]'))
  );
}

/**
 * Checks if a payment is verified and NOT disputed (eligible for balance reduction).
 */
export function isVerifiedEffectivePayment(p: Payment): boolean {
  return p.is_verified === true && !(typeof p.note === 'string' && p.note.includes('[DISPUTED]'));
}

/**
 * Parses a date string ('YYYY-MM-DD' or ISO timestamp) into a local calendar midnight timestamp
 * to avoid UTC midnight shift bugs.
 */
function parseLocalCalendarDay(dateStr: string): number | null {
  const cleanDateStr = dateStr.trim().split('T')[0];
  const parts = cleanDateStr.split('-').map(Number);
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    return new Date(parts[0], parts[1] - 1, parts[2]).getTime();
  }
  const parsed = new Date(dateStr);
  if (isNaN(parsed.getTime())) return null;
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime();
}

/**
 * Helper to identify whether a debt agreement has been marked as purged by an administrator
 * or is associated with a terminated/purged system account.
 */
export function isDebtPurgedByAdmin(debt: Partial<Debt> | null | undefined): boolean {
  if (!debt) return false;
  return (
    debt.status === 'purged' ||
    debt.lender_id === '00000000-0000-0000-0000-000000000001' ||
    debt.borrower_id === '00000000-0000-0000-0000-000000000001' ||
    (typeof debt.notes === 'string' &&
      (debt.notes.includes('[TRANSACTION PURGED BY ADMIN') || debt.notes.includes('[ADMIN_PURGED:'))) ||
    Boolean(debt.lender?.is_purged) ||
    Boolean(debt.borrower?.is_purged)
  );
}

/**
 * Calculates current outstanding balance using unified declining-balance accrual.
 * Parity with SQL `public.calculate_debt_obligation(debt_id, as_of)`:
 * - Start timestamp: `debt.created_at` (preserves backdated loans).
 * - Day count: `365.0` days/year (`52.0` weeks, `12.0` months, `1.0` year).
 * - `pending`, `declined`, and `purged` debts accrue `0` interest.
 * - Verified non-disputed payments are applied chronologically; interest accrues on remaining balance per segment.
 * - Settlement tolerance: `0.01` (`remaining <= 0.01` -> `0`).
 */
export function calculateDebtBalance(
  debt: Debt,
  payments: Payment[] = [],
  asOfDate: Date = new Date()
): DebtBalanceCalculation {
  const principal = round2(Number(debt.principal) || 0);

  const verifiedPayments = payments
    .filter(isVerifiedEffectivePayment)
    .sort((a, b) => {
      const diff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      if (diff !== 0) return diff;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });

  const pendingPayments = payments.filter(
    (p) => p.is_verified === false && !isDisputedPayment(p)
  );
  const disputedPayments = payments.filter(isDisputedPayment);

  const totalPaid = round2(verifiedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));
  const pendingVerificationPaid = round2(pendingPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));
  const disputedPaid = round2(disputedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0));

  const isPurged = isDebtPurgedByAdmin(debt);

  // Declined or purged agreements are void: balance is 0 and no interest accrues
  if (debt.status === 'declined' || isPurged) {
    return {
      principal,
      totalAccruedInterest: 0,
      rawAccruedInterest: 0,
      totalPaid,
      pendingVerificationPaid,
      disputedPaid,
      currentBalance: 0,
    };
  }

  // Settled agreements are completed: balance is 0 and interest is frozen at settled amount
  if (debt.status === 'settled') {
    const interestPaid = Math.max(0, round2(totalPaid - principal));
    return {
      principal,
      totalAccruedInterest: interestPaid,
      rawAccruedInterest: interestPaid,
      totalPaid,
      pendingVerificationPaid,
      disputedPaid,
      currentBalance: 0,
    };
  }

  // Pending or interest-free agreements accrue 0 interest
  const rate = Number(debt.interest_rate) || 0;
  if (debt.status === 'pending' || debt.interest_type === 'none' || rate <= 0) {
    let currentBalance = Math.max(0, round2(principal - totalPaid));
    if (currentBalance <= SETTLEMENT_TOLERANCE) currentBalance = 0;

    return {
      principal,
      totalAccruedInterest: 0,
      rawAccruedInterest: 0,
      totalPaid,
      pendingVerificationPaid,
      disputedPaid,
      currentBalance,
    };
  }

  // Declining-balance segment accrual from created_at to asOfDate
  const annualRate = rate / 100;
  const freq = debt.compound_freq || 'monthly';
  const n = freq === 'daily' ? 365.0 : freq === 'weekly' ? 52.0 : freq === 'yearly' ? 1.0 : 12.0;

  const asOfMs = asOfDate.getTime();
  let cursorMs = new Date(debt.created_at).getTime();
  let balance = principal;
  let rawAccruedInterest = 0;

  const accrueSegment = (days: number) => {
    if (balance <= 0 || days <= 0) return;
    const years = days / 365.0;
    const prev = balance;
    if (debt.interest_type === 'simple') {
      balance = balance * (1 + annualRate * years);
    } else if (debt.interest_type === 'compound') {
      balance = balance * Math.pow(1 + annualRate / n, n * years);
    }
    rawAccruedInterest += Math.max(0, balance - prev);
  };

  for (const p of verifiedPayments) {
    const pTime = new Date(p.created_at).getTime();
    if (pTime > asOfMs) break;
    const segMs = Math.max(cursorMs, pTime);
    const diffDays = (segMs - cursorMs) / (1000 * 60 * 60 * 24);
    accrueSegment(diffDays);
    cursorMs = segMs;
    balance = Math.max(0, balance - (Number(p.amount) || 0));
  }

  // Final segment to asOfDate
  const finalDays = Math.max(0, (asOfMs - cursorMs) / (1000 * 60 * 60 * 24));
  accrueSegment(finalDays);

  const roundedInterest = round2(rawAccruedInterest);
  const effectiveInterest = roundedInterest >= SETTLEMENT_TOLERANCE ? roundedInterest : 0;

  let currentBalance =
    effectiveInterest === 0
      ? Math.max(0, round2(principal - totalPaid))
      : Math.max(0, round2(balance));

  if (currentBalance <= SETTLEMENT_TOLERANCE) {
    currentBalance = 0;
  }

  return {
    principal,
    totalAccruedInterest: effectiveInterest,
    rawAccruedInterest,
    totalPaid,
    pendingVerificationPaid,
    disputedPaid,
    currentBalance,
  };
}

/**
 * Calculates aggregate daily and monthly accrual rates from active non-purged debts
 * based on remaining balance (excluding pending, declined, settled, and purged).
 */
export function calculatePortfolioAccrualRates(
  debts: Debt[],
  payments: Payment[] = [],
  userId?: string
) {
  let dailyInterestGrowth = 0;
  let monthlyInterestGrowth = 0;
  let borrowingDailyInterestGrowth = 0;
  let borrowingMonthlyInterestGrowth = 0;

  for (const debt of debts) {
    if (debt.status !== 'active' || isDebtPurgedByAdmin(debt)) continue;
    if (debt.interest_type === 'none' || !debt.interest_rate || debt.interest_rate <= 0) continue;

    const debtPayments = payments.filter((p) => p.debt_id === debt.id);
    const calc = calculateDebtBalance(debt, debtPayments);
    if (calc.currentBalance <= SETTLEMENT_TOLERANCE) continue;

    const rate = Number(debt.interest_rate) / 100;
    const annualInterest = calc.currentBalance * rate;

    if (userId && debt.borrower_id === userId && debt.lender_id !== userId) {
      borrowingDailyInterestGrowth += annualInterest / 365.0;
      borrowingMonthlyInterestGrowth += annualInterest / 12.0;
    } else {
      dailyInterestGrowth += annualInterest / 365.0;
      monthlyInterestGrowth += annualInterest / 12.0;
    }
  }

  return {
    dailyInterestGrowth,
    monthlyInterestGrowth,
    borrowingDailyInterestGrowth,
    borrowingMonthlyInterestGrowth,
  };
}

/**
 * Generates projected monthly values for charts (e.g. 12-month trajectory).
 */
export function projectDebtGrowth(
  principal: number,
  interestType: 'none' | 'simple' | 'compound',
  annualRatePercent: number,
  compoundFreq: 'daily' | 'weekly' | 'monthly' | 'yearly' = 'monthly',
  monthsCount: number = 12
): { month: number; principal: number; interest: number; total: number }[] {
  const points = [];
  const r = (annualRatePercent || 0) / 100;
  const n =
    compoundFreq === 'daily'
      ? 365.0
      : compoundFreq === 'weekly'
      ? 52.0
      : compoundFreq === 'yearly'
      ? 1.0
      : 12.0;

  for (let m = 0; m <= monthsCount; m++) {
    const t = m / 12.0;
    let total = principal;

    if (interestType === 'none' || r <= 0) {
      total = principal;
    } else if (interestType === 'simple') {
      total = principal * (1 + r * t);
    } else if (interestType === 'compound') {
      total = principal * Math.pow(1 + r / n, n * t);
    }

    const interest = Math.max(0, total - principal);
    points.push({
      month: m,
      principal,
      interest: round2(interest),
      total: round2(total),
    });
  }

  return points;
}

/**
 * Helper to check if an active debt is overdue using local YYYY-MM-DD calendar day comparison.
 */
export function isDebtOverdue(
  dueDate?: string | null,
  status?: string,
  currentBalance?: number
): boolean {
  if (!dueDate || status === 'settled' || status === 'declined' || status === 'purged' || status === 'pending') {
    return false;
  }
  if (currentBalance !== undefined && currentBalance <= SETTLEMENT_TOLERANCE) return false;
  const dueDay = parseLocalCalendarDay(dueDate);
  if (dueDay === null) return false;
  const now = new Date();
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return dueDay < nowDay;
}

/**
 * Returns the effective status of a debt.
 * If a debt has status === 'active' (or disputed) but its remaining balance
 * is <= 0.01, its effective status is 'settled'.
 */
export function getEffectiveDebtStatus(
  debt: Pick<Debt, 'id' | 'status' | 'principal' | 'interest_type' | 'interest_rate' | 'compound_freq' | 'created_at'> & { notes?: string | null },
  payments: Payment[] = []
): 'pending' | 'active' | 'settled' | 'declined' | 'purged' | 'disputed' {
  if (debt.status === 'purged' || isDebtPurgedByAdmin(debt)) return 'purged';
  if (debt.status === 'declined') return 'declined';
  if (debt.status === 'pending') return 'pending';
  if (debt.status === 'settled') return 'settled';

  const calc = calculateDebtBalance(debt as Debt, payments);
  if (calc.currentBalance <= SETTLEMENT_TOLERANCE) {
    return 'settled';
  }

  return debt.status || 'active';
}

export const DEBT_STATUS_PRIORITY: Record<string, number> = {
  pending: 1,
  active: 2,
  disputed: 3,
  settled: 4,
  declined: 5,
  purged: 6,
};

export function sortDebtsActiveFirst<
  T extends Pick<Debt, 'id' | 'status' | 'created_at'> & { due_date?: string | null; settled_at?: string | null }
>(debtsList: T[], allPayments?: Payment[]): T[] {
  return [...debtsList].sort((a, b) => {
    const aPayments = allPayments ? allPayments.filter((p) => p.debt_id === a.id) : [];
    const bPayments = allPayments ? allPayments.filter((p) => p.debt_id === b.id) : [];
    const aStatus = allPayments ? getEffectiveDebtStatus(a as unknown as Debt, aPayments) : a.status;
    const bStatus = allPayments ? getEffectiveDebtStatus(b as unknown as Debt, bPayments) : b.status;

    const aCalc = allPayments ? calculateDebtBalance(a as unknown as Debt, aPayments) : undefined;
    const bCalc = allPayments ? calculateDebtBalance(b as unknown as Debt, bPayments) : undefined;

    const aOverdue = aStatus === 'active' && isDebtOverdue(a.due_date, aStatus, aCalc?.currentBalance);
    const bOverdue = bStatus === 'active' && isDebtOverdue(b.due_date, bStatus, bCalc?.currentBalance);

    if (aOverdue && !bOverdue) return -1;
    if (!aOverdue && bOverdue) return 1;
    if (aOverdue && bOverdue) {
      const dateA = a.due_date ? new Date(a.due_date).getTime() : 0;
      const dateB = b.due_date ? new Date(b.due_date).getTime() : 0;
      if (dateA !== dateB) return dateA - dateB;
    }

    const pA = DEBT_STATUS_PRIORITY[aStatus] ?? 99;
    const pB = DEBT_STATUS_PRIORITY[bStatus] ?? 99;
    if (pA !== pB) return pA - pB;

    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });
}

export function sortPaymentsPendingFirst<
  T extends Pick<Payment, 'created_at'> & { is_verified?: boolean }
>(paymentsList: T[]): T[] {
  return [...paymentsList].sort((a, b) => {
    const isAPending = a.is_verified === false;
    const isBPending = b.is_verified === false;
    if (isAPending && !isBPending) return -1;
    if (!isAPending && isBPending) return 1;
    return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
  });
}
