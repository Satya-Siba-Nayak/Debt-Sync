import { Debt, Payment } from '../types/database';
import {
  calculateDebtBalance,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  isVerifiedEffectivePayment,
} from './interest';

export interface CashflowDataPoint {
  label: string;
  moneyIn: number;
  moneyOut: number;
}

export interface GrowthDataPoint {
  date: string;
  timestamp: number;
  owedToYou: number | null;
  youOwe: number | null;
  netBalance: number | null;
  projectedOwedToYou?: number | null;
  projectedYouOwe?: number | null;
}

const DAY_MS = 86400000;
const WEEK_MS = 7 * DAY_MS;
const EMPTY_PAYMENTS: Payment[] = [];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface PreparedDebt {
  debt: Debt;
  activeVariant: Debt;
  createdMs: number;
  settledMs: number | null;
  isSettled: boolean;
  isLender: boolean;
  hasActiveInterest: boolean;
  paymentTimes: number[];
  payments: Payment[];
}

function isChartEligibleDebt(d: Debt): boolean {
  return (
    d.status !== 'pending' &&
    d.status !== 'declined' &&
    d.status !== 'purged' &&
    !isDebtPurgedByAdmin(d)
  );
}

function prepareDebtsWithPayments(
  debts: Debt[],
  payments: Payment[],
  currentUserId: string
): PreparedDebt[] {
  const verifiedPayments = payments.filter(isVerifiedEffectivePayment);
  const grouped = groupPaymentsByDebt(verifiedPayments);
  const prepared: PreparedDebt[] = [];

  for (let i = 0; i < debts.length; i++) {
    const debt = debts[i];
    if (!isChartEligibleDebt(debt)) continue;

    const rawPayments = grouped.get(debt.id) ?? EMPTY_PAYMENTS;
    let sortedPayments: Payment[] = EMPTY_PAYMENTS;
    let paymentTimes: number[] = [];

    if (rawPayments.length > 0) {
      const entries = rawPayments.map((p) => ({
        payment: p,
        time: Date.parse(p.created_at),
      }));
      if (entries.length > 1) {
        entries.sort((a, b) => a.time - b.time);
      }
      sortedPayments = entries.map((e) => e.payment);
      paymentTimes = entries.map((e) => e.time);
    }

    const isSettled = debt.status === 'settled';
    const settledMs = debt.settled_at ? Date.parse(debt.settled_at) : null;

    prepared.push({
      debt,
      activeVariant: isSettled && settledMs !== null ? { ...debt, status: 'active' } : debt,
      createdMs: Date.parse(debt.created_at),
      settledMs,
      isSettled,
      isLender: debt.lender_id === currentUserId,
      hasActiveInterest:
        debt.status === 'active' &&
        debt.interest_type !== 'none' &&
        (Number(debt.interest_rate) || 0) > 0,
      paymentTimes,
      payments: sortedPayments,
    });
  }

  return prepared;
}

function getPaymentsUpTo(item: PreparedDebt, atMs: number): Payment[] {
  const times = item.paymentTimes;
  const len = times.length;
  if (len === 0) return EMPTY_PAYMENTS;
  if (times[len - 1] <= atMs) return item.payments;
  if (times[0] > atMs) return EMPTY_PAYMENTS;

  let lo = 0;
  let hi = len;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= atMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo === 0 ? EMPTY_PAYMENTS : item.payments.slice(0, lo);
}

/**
 * Computes actual Money In (repayments received as lender + loans borrowed)
 * vs Money Out (loans lent out + verified repayments made as borrower)
 * across 1 Month (weekly), 3 Months (monthly), or 1 Year (monthly) in a single O(D + P) pass.
 */
export function generateCashflowData(
  debts: Debt[],
  payments: Payment[],
  currentUserId: string,
  period: '1M' | '3M' | '1Y' = '3M'
): CashflowDataPoint[] {
  const now = new Date();
  const nowMs = now.getTime();
  const eligibleDebts: Debt[] = [];
  const debtMap = new Map<string, Debt>();

  for (let i = 0; i < debts.length; i++) {
    const d = debts[i];
    if (!isChartEligibleDebt(d)) continue;
    eligibleDebts.push(d);
    debtMap.set(d.id, d);
  }

  if (period === '1M') {
    const numBuckets = 4;
    const windowStartMs = nowMs - numBuckets * WEEK_MS;
    const moneyIn = new Array<number>(numBuckets).fill(0);
    const moneyOut = new Array<number>(numBuckets).fill(0);

    for (let i = 0; i < eligibleDebts.length; i++) {
      const d = eligibleDebts[i];
      const ts = Date.parse(d.created_at);
      if (ts < windowStartMs || ts >= nowMs) continue;
      const idx = Math.floor((ts - windowStartMs) / WEEK_MS);
      if (idx < 0 || idx >= numBuckets) continue;
      const amt = Number(d.principal) || 0;
      if (d.lender_id === currentUserId) {
        moneyOut[idx] += amt;
      } else if (d.borrower_id === currentUserId) {
        moneyIn[idx] += amt;
      }
    }

    for (let i = 0; i < payments.length; i++) {
      const p = payments[i];
      if (!p || !isVerifiedEffectivePayment(p)) continue;
      const debt = debtMap.get(p.debt_id);
      if (!debt) continue;
      const ts = Date.parse(p.created_at);
      if (ts < windowStartMs || ts >= nowMs) continue;
      const idx = Math.floor((ts - windowStartMs) / WEEK_MS);
      if (idx < 0 || idx >= numBuckets) continue;
      const amt = Number(p.amount) || 0;
      if (debt.lender_id === currentUserId) {
        moneyIn[idx] += amt;
      } else if (debt.borrower_id === currentUserId) {
        moneyOut[idx] += amt;
      }
    }

    const points: CashflowDataPoint[] = new Array(numBuckets);
    for (let i = 0; i < numBuckets; i++) {
      points[i] = {
        label: `Wk ${i + 1}`,
        moneyIn: Math.round(moneyIn[i]),
        moneyOut: Math.round(moneyOut[i]),
      };
    }
    return points;
  }

  const monthsBack = period === '3M' ? 2 : 11;
  const numBuckets = monthsBack + 1;
  const firstMonthDate = new Date(now.getFullYear(), now.getMonth() - monthsBack, 1);
  const endMonthDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const firstYear = firstMonthDate.getFullYear();
  const firstMonth = firstMonthDate.getMonth();
  const firstStartMs = firstMonthDate.getTime();
  const endStartMs = endMonthDate.getTime();

  const moneyIn = new Array<number>(numBuckets).fill(0);
  const moneyOut = new Array<number>(numBuckets).fill(0);

  const getMonthBucket = (ts: number): number => {
    if (ts < firstStartMs || ts >= endStartMs) return -1;
    const dObj = new Date(ts);
    const idx = (dObj.getFullYear() - firstYear) * 12 + (dObj.getMonth() - firstMonth);
    return idx >= 0 && idx < numBuckets ? idx : -1;
  };

  for (let i = 0; i < eligibleDebts.length; i++) {
    const d = eligibleDebts[i];
    const idx = getMonthBucket(Date.parse(d.created_at));
    if (idx === -1) continue;
    const amt = Number(d.principal) || 0;
    if (d.lender_id === currentUserId) {
      moneyOut[idx] += amt;
    } else if (d.borrower_id === currentUserId) {
      moneyIn[idx] += amt;
    }
  }

  for (let i = 0; i < payments.length; i++) {
    const p = payments[i];
    if (!p || !isVerifiedEffectivePayment(p)) continue;
    const debt = debtMap.get(p.debt_id);
    if (!debt) continue;
    const idx = getMonthBucket(Date.parse(p.created_at));
    if (idx === -1) continue;
    const amt = Number(p.amount) || 0;
    if (debt.lender_id === currentUserId) {
      moneyIn[idx] += amt;
    } else if (debt.borrower_id === currentUserId) {
      moneyOut[idx] += amt;
    }
  }

  const points: CashflowDataPoint[] = new Array(numBuckets);
  for (let i = 0; i < numBuckets; i++) {
    const monthIndex = (firstMonth + i) % 12;
    points[i] = {
      label: MONTH_NAMES[(monthIndex + 12) % 12],
      moneyIn: Math.round(moneyIn[i]),
      moneyOut: Math.round(moneyOut[i]),
    };
  }
  return points;
}

/**
 * Generates historical trajectory and future compounding projection curves
 * based on active and settled loans with verified non-disputed payments.
 */
export function generatePortfolioGrowthData(
  debts: Debt[],
  payments: Payment[],
  currentUserId: string,
  projDays: 30 | 90 | 365 = 30
): {
  labels: string[];
  historicalOwedToYou: (number | null)[];
  historicalYouOwe: (number | null)[];
  projectedOwedToYou: (number | null)[];
  projectedYouOwe: (number | null)[];
  hasActiveInterest: boolean;
} {
  const preparedDebts = prepareDebtsWithPayments(debts, payments, currentUserId);

  if (preparedDebts.length === 0) {
    return {
      labels: ['Today', `+${projDays}D`],
      historicalOwedToYou: [0, null],
      historicalYouOwe: [0, null],
      projectedOwedToYou: [0, 0],
      projectedYouOwe: [0, 0],
      hasActiveInterest: false,
    };
  }

  const nowMs = Date.now();
  let minStartMs = preparedDebts[0].createdMs;
  for (let i = 1; i < preparedDebts.length; i++) {
    if (preparedDebts[i].createdMs < minStartMs) {
      minStartMs = preparedDebts[i].createdMs;
    }
  }
  const startMs = Math.max(minStartMs, nowMs - 90 * DAY_MS);
  const endMs = nowMs + projDays * DAY_MS;

  const totalDuration = endMs - startMs;
  const numSteps = 24;
  const stepMs = Math.max(DAY_MS, totalDuration / numSteps);

  const labels: string[] = [];
  const historicalOwedToYou: (number | null)[] = [];
  const historicalYouOwe: (number | null)[] = [];
  const projectedOwedToYou: (number | null)[] = [];
  const projectedYouOwe: (number | null)[] = [];

  let hasActiveInterest = false;

  for (let t = startMs; t <= endMs + stepMs / 2; t += stepMs) {
    labels.push(new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

    let totalLentAtT = 0;
    let totalOwedAtT = 0;

    for (let i = 0; i < preparedDebts.length; i++) {
      const item = preparedDebts[i];
      if (t < item.createdMs) continue;

      if (item.hasActiveInterest) {
        hasActiveInterest = true;
      }

      const evalDebt =
        item.isSettled && item.settledMs !== null && t < item.settledMs
          ? item.activeVariant
          : item.debt;
      const debtPayments = getPaymentsUpTo(item, t);
      const calc = calculateDebtBalance(evalDebt, debtPayments, t);

      if (item.isLender) {
        totalLentAtT += calc.currentBalance;
      } else {
        totalOwedAtT += calc.currentBalance;
      }
    }

    const roundedLent = Math.round(totalLentAtT * 100) / 100;
    const roundedOwed = Math.round(totalOwedAtT * 100) / 100;

    if (t <= nowMs) {
      historicalOwedToYou.push(roundedLent);
      historicalYouOwe.push(roundedOwed);
      if (t + stepMs > nowMs) {
        projectedOwedToYou.push(roundedLent);
        projectedYouOwe.push(roundedOwed);
      } else {
        projectedOwedToYou.push(null);
        projectedYouOwe.push(null);
      }
    } else {
      historicalOwedToYou.push(null);
      historicalYouOwe.push(null);
      projectedOwedToYou.push(roundedLent);
      projectedYouOwe.push(roundedOwed);
    }
  }

  return {
    labels,
    historicalOwedToYou,
    historicalYouOwe,
    projectedOwedToYou,
    projectedYouOwe,
    hasActiveInterest,
  };
}

/**
 * Generates person-specific growth & historical repayment data.
 */
export function generatePersonGrowthData(
  personDebts: Debt[],
  personPayments: Payment[],
  currentUserId: string,
  projDays: 30 | 90 | 365 = 30
): {
  labels: string[];
  historicalBalance: (number | null)[];
  projectedBalance: (number | null)[];
  cumulativeRepayments: number[];
} {
  const preparedDebts = prepareDebtsWithPayments(personDebts, personPayments, currentUserId);

  const nowMs = Date.now();
  let startMs = nowMs - 30 * DAY_MS;
  if (preparedDebts.length > 0) {
    startMs = preparedDebts[0].createdMs;
    for (let i = 1; i < preparedDebts.length; i++) {
      if (preparedDebts[i].createdMs < startMs) {
        startMs = preparedDebts[i].createdMs;
      }
    }
  }
  const endMs = nowMs + projDays * DAY_MS;

  const totalDuration = endMs - startMs;
  const numSteps = 20;
  const stepMs = Math.max(DAY_MS, totalDuration / numSteps);

  const labels: string[] = [];
  const historicalBalance: (number | null)[] = [];
  const projectedBalance: (number | null)[] = [];
  const cumulativeRepayments: number[] = [];

  for (let t = startMs; t <= endMs + stepMs / 2; t += stepMs) {
    labels.push(new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

    let netAtT = 0;
    let paidUpToT = 0;

    for (let i = 0; i < preparedDebts.length; i++) {
      const item = preparedDebts[i];
      if (t < item.createdMs) continue;

      const evalDebt =
        item.isSettled && item.settledMs !== null && t < item.settledMs
          ? item.activeVariant
          : item.debt;
      const debtPayments = getPaymentsUpTo(item, t);
      const calc = calculateDebtBalance(evalDebt, debtPayments, t);

      if (item.isLender) {
        netAtT += calc.currentBalance;
      } else {
        netAtT -= calc.currentBalance;
      }

      paidUpToT += calc.totalPaid;
    }

    const roundedNet = Math.round(netAtT * 100) / 100;
    cumulativeRepayments.push(Math.round(paidUpToT * 100) / 100);

    if (t <= nowMs) {
      historicalBalance.push(roundedNet);
      if (t + stepMs > nowMs) {
        projectedBalance.push(roundedNet);
      } else {
        projectedBalance.push(null);
      }
    } else {
      historicalBalance.push(null);
      projectedBalance.push(roundedNet);
    }
  }

  return {
    labels,
    historicalBalance,
    projectedBalance,
    cumulativeRepayments,
  };
}
