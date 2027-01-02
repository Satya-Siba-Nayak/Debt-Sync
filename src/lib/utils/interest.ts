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

const EMPTY_PAYMENTS: Payment[] = [];

/**
 * Groups payments by `debt_id` in a single O(P) pass.
 */
export function groupPaymentsByDebt(payments: Payment[] = []): Map<string, Payment[]> {
  const map = new Map<string, Payment[]>();
  if (!payments || payments.length === 0) return map;
  for (let i = 0; i < payments.length; i++) {
    const p = payments[i];
    if (!p || !p.debt_id) continue;
    let bucket = map.get(p.debt_id);
    if (!bucket) {
      bucket = [];
      map.set(p.debt_id, bucket);
    }
    bucket.push(p);
  }
  return map;
}

function getTodayLocalMidnightMs(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
}

function toTimestampMs(value: Date | number): number {
  return typeof value === 'number' ? value : value.getTime();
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
  payments: Payment[] = EMPTY_PAYMENTS,
  asOfDate: Date | number = Date.now()
): DebtBalanceCalculation {
  const principal = round2(Number(debt.principal) || 0);
  const isPurged = isDebtPurgedByAdmin(debt);
  const rate = Number(debt.interest_rate) || 0;
  const needsAccrual =
    debt.status !== 'declined' &&
    !isPurged &&
    debt.status !== 'settled' &&
    debt.status !== 'pending' &&
    debt.interest_type !== 'none' &&
    rate > 0;

  let totalPaidRaw = 0;
  let pendingPaidRaw = 0;
  let disputedPaidRaw = 0;
  const verifiedEntries: Array<{ time: number; amount: number; idStr: string }> | null =
    needsAccrual && payments.length > 0 ? [] : null;

  for (let i = 0; i < payments.length; i++) {
    const p = payments[i];
    if (!p) continue;
    const amt = Number(p.amount) || 0;
    const disputed = isDisputedPayment(p);

    if (isVerifiedEffectivePayment(p)) {
      totalPaidRaw += amt;
      if (verifiedEntries) {
        verifiedEntries.push({
          time: Date.parse(p.created_at),
          amount: amt,
          idStr: String(p.id || ''),
        });
      }
    } else if (p.is_verified === false && !disputed) {
      pendingPaidRaw += amt;
    }

    if (disputed) {
      disputedPaidRaw += amt;
    }
  }

  const totalPaid = round2(totalPaidRaw);
  const pendingVerificationPaid = round2(pendingPaidRaw);
  const disputedPaid = round2(disputedPaidRaw);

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
  if (!needsAccrual) {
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

  if (verifiedEntries && verifiedEntries.length > 1) {
    verifiedEntries.sort((a, b) => {
      const diff = a.time - b.time;
      if (diff !== 0) return diff;
      return a.idStr.localeCompare(b.idStr);
    });
  }

  // Declining-balance segment accrual from created_at to asOfDate
  const annualRate = rate / 100;
  const freq = debt.compound_freq || 'monthly';
  const n = freq === 'daily' ? 365.0 : freq === 'weekly' ? 52.0 : freq === 'yearly' ? 1.0 : 12.0;

  const asOfMs = toTimestampMs(asOfDate);
  let cursorMs = Date.parse(debt.created_at);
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

  if (verifiedEntries) {
    for (let i = 0; i < verifiedEntries.length; i++) {
      const entry = verifiedEntries[i];
      if (entry.time > asOfMs) break;
      const segMs = Math.max(cursorMs, entry.time);
      const diffDays = (segMs - cursorMs) / (1000 * 60 * 60 * 24);
      accrueSegment(diffDays);
      cursorMs = segMs;
      balance = Math.max(0, balance - entry.amount);
    }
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
  paymentsOrMap: Payment[] | Map<string, Payment[]> = EMPTY_PAYMENTS,
  userId?: string,
  nowInput?: Date | number
) {
  let dailyInterestGrowth = 0;
  let monthlyInterestGrowth = 0;
  let borrowingDailyInterestGrowth = 0;
  let borrowingMonthlyInterestGrowth = 0;

  const paymentsMap =
    paymentsOrMap instanceof Map ? paymentsOrMap : groupPaymentsByDebt(paymentsOrMap);
  const asOfMs = nowInput === undefined ? Date.now() : toTimestampMs(nowInput);

  for (let i = 0; i < debts.length; i++) {
    const debt = debts[i];
    if (debt.status !== 'active' || isDebtPurgedByAdmin(debt)) continue;
    if (debt.interest_type === 'none' || !debt.interest_rate || debt.interest_rate <= 0) continue;

    const debtPayments = paymentsMap.get(debt.id) ?? EMPTY_PAYMENTS;
    const calc = calculateDebtBalance(debt, debtPayments, asOfMs);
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
  currentBalance?: number,
  todayMidnightMs?: number
): boolean {
  if (!dueDate || status === 'settled' || status === 'declined' || status === 'purged' || status === 'pending') {
    return false;
  }
  if (currentBalance !== undefined && currentBalance <= SETTLEMENT_TOLERANCE) return false;
  const dueDay = parseLocalCalendarDay(dueDate);
  if (dueDay === null) return false;
  const nowDay = todayMidnightMs !== undefined ? todayMidnightMs : getTodayLocalMidnightMs();
  return dueDay < nowDay;
}

/**
 * Returns the effective status of a debt.
 * If a debt has status === 'active' (or disputed) but its remaining balance
 * is <= 0.01, its effective status is 'settled'.
 * Pass `precomputedBalance` to avoid recomputing `calculateDebtBalance`.
 */
export function getEffectiveDebtStatus(
  debt: Pick<Debt, 'id' | 'status' | 'principal' | 'interest_type' | 'interest_rate' | 'compound_freq' | 'created_at'> & { notes?: string | null },
  payments: Payment[] = EMPTY_PAYMENTS,
  precomputedBalance?: DebtBalanceCalculation
): 'pending' | 'active' | 'settled' | 'declined' | 'purged' | 'disputed' {
  if (debt.status === 'purged' || isDebtPurgedByAdmin(debt)) return 'purged';
  if (debt.status === 'declined') return 'declined';
  if (debt.status === 'pending') return 'pending';
  if (debt.status === 'settled') return 'settled';

  const calc = precomputedBalance ?? calculateDebtBalance(debt as Debt, payments);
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
>(
  debtsList: T[],
  allPaymentsOrMap?: Payment[] | Map<string, Payment[]>,
  precomputedBalances?: Map<string, DebtBalanceCalculation>
): T[] {
  if (debtsList.length <= 1) return [...debtsList];

  const hasPaymentsInput = allPaymentsOrMap !== undefined || precomputedBalances !== undefined;
  const paymentsMap =
    allPaymentsOrMap instanceof Map
      ? allPaymentsOrMap
      : allPaymentsOrMap
      ? groupPaymentsByDebt(allPaymentsOrMap)
      : null;

  const nowMs = Date.now();
  const todayMidnightMs = getTodayLocalMidnightMs();

  const decorated = new Array<{
    debt: T;
    isOverdue: boolean;
    dueTime: number;
    priority: number;
    createdTime: number;
  }>(debtsList.length);

  for (let i = 0; i < debtsList.length; i++) {
    const d = debtsList[i];
    let effectiveStatus: string = d.status;
    let calc: DebtBalanceCalculation | undefined;

    if (hasPaymentsInput) {
      const dPayments = paymentsMap?.get(d.id) ?? EMPTY_PAYMENTS;
      calc = precomputedBalances?.get(d.id) ?? calculateDebtBalance(d as unknown as Debt, dPayments, nowMs);
      effectiveStatus = getEffectiveDebtStatus(d as unknown as Debt, dPayments, calc);
    }

    const overdue =
      effectiveStatus === 'active' &&
      isDebtOverdue(d.due_date, effectiveStatus, calc?.currentBalance, todayMidnightMs);

    decorated[i] = {
      debt: d,
      isOverdue: overdue,
      dueTime: overdue && d.due_date ? Date.parse(d.due_date) : 0,
      priority: DEBT_STATUS_PRIORITY[effectiveStatus] ?? 99,
      createdTime: Date.parse(d.created_at),
    };
  }

  decorated.sort((a, b) => {
    if (a.isOverdue && !b.isOverdue) return -1;
    if (!a.isOverdue && b.isOverdue) return 1;
    if (a.isOverdue && b.isOverdue && a.dueTime !== b.dueTime) {
      return a.dueTime - b.dueTime;
    }

    if (a.priority !== b.priority) return a.priority - b.priority;

    return b.createdTime - a.createdTime;
  });

  return decorated.map((item) => item.debt);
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
