import { Debt, Payment } from '../types/database';
import { calculateDebtBalance, isDebtPurgedByAdmin, isVerifiedEffectivePayment } from './interest';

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

function isChartEligibleDebt(d: Debt): boolean {
  return (
    d.status !== 'pending' &&
    d.status !== 'declined' &&
    d.status !== 'purged' &&
    !isDebtPurgedByAdmin(d)
  );
}

/**
 * Computes actual Money In (repayments received as lender + loans borrowed)
 * vs Money Out (loans lent out + verified repayments made as borrower)
 * across 1 Month (weekly), 3 Months (monthly), or 1 Year (monthly).
 */
export function generateCashflowData(
  debts: Debt[],
  payments: Payment[],
  currentUserId: string,
  period: '1M' | '3M' | '1Y' = '3M'
): CashflowDataPoint[] {
  const now = new Date();
  const eligibleDebts = debts.filter(isChartEligibleDebt);
  const debtMap = new Map<string, Debt>(eligibleDebts.map((d) => [d.id, d]));
  const verifiedPayments = payments.filter(isVerifiedEffectivePayment);

  const accumulateBucket = (bucketStart: Date, bucketEnd: Date): { moneyIn: number; moneyOut: number } => {
    let moneyIn = 0;
    let moneyOut = 0;

    for (const d of eligibleDebts) {
      const dDate = new Date(d.created_at);
      if (dDate >= bucketStart && dDate < bucketEnd) {
        if (d.lender_id === currentUserId) {
          moneyOut += Number(d.principal) || 0;
        } else if (d.borrower_id === currentUserId) {
          moneyIn += Number(d.principal) || 0;
        }
      }
    }

    for (const p of verifiedPayments) {
      const pDate = new Date(p.created_at);
      if (pDate >= bucketStart && pDate < bucketEnd) {
        const debt = debtMap.get(p.debt_id);
        if (!debt) continue;
        if (debt.lender_id === currentUserId) {
          moneyIn += Number(p.amount) || 0;
        } else if (debt.borrower_id === currentUserId) {
          moneyOut += Number(p.amount) || 0;
        }
      }
    }

    return { moneyIn: Math.round(moneyIn), moneyOut: Math.round(moneyOut) };
  };

  if (period === '1M') {
    const points: CashflowDataPoint[] = [];
    for (let w = 3; w >= 0; w--) {
      const weekStart = new Date(now.getTime() - (w + 1) * 7 * 86400000);
      const weekEnd = new Date(now.getTime() - w * 7 * 86400000);
      const { moneyIn, moneyOut } = accumulateBucket(weekStart, weekEnd);
      points.push({ label: `Wk ${4 - w}`, moneyIn, moneyOut });
    }
    return points;
  }

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthsBack = period === '3M' ? 2 : 11;
  const points: CashflowDataPoint[] = [];

  for (let m = monthsBack; m >= 0; m--) {
    const targetDate = new Date(now.getFullYear(), now.getMonth() - m, 1);
    const nextMonth = new Date(now.getFullYear(), now.getMonth() - m + 1, 1);
    const { moneyIn, moneyOut } = accumulateBucket(targetDate, nextMonth);
    points.push({ label: monthNames[targetDate.getMonth()], moneyIn, moneyOut });
  }

  return points;
}

/**
 * Evaluates a debt's historical balance at timestamp `t`, preserving pre-settlement balances
 * for settled debts when `t` is earlier than `settled_at`.
 */
function getHistoricalDebtBalanceAtTime(
  debt: Debt,
  debtPayments: Payment[],
  atMs: number,
  asOfDate: Date
) {
  const settledMs = debt.settled_at ? new Date(debt.settled_at).getTime() : null;
  const evalDebt: Debt =
    debt.status === 'settled' && settledMs !== null && atMs < settledMs
      ? { ...debt, status: 'active' }
      : debt;

  return calculateDebtBalance(evalDebt, debtPayments, asOfDate);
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
  const eligibleDebts = debts.filter(isChartEligibleDebt);
  const verifiedPayments = payments.filter(isVerifiedEffectivePayment);

  if (eligibleDebts.length === 0) {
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
  const allTimestamps = eligibleDebts.map((d) => new Date(d.created_at).getTime());
  const minStartMs = Math.min(...allTimestamps);
  const startMs = Math.max(minStartMs, nowMs - 90 * 86400000);
  const endMs = nowMs + projDays * 86400000;

  const totalDuration = endMs - startMs;
  const numSteps = 24;
  const stepMs = Math.max(86400000, totalDuration / numSteps);

  const labels: string[] = [];
  const historicalOwedToYou: (number | null)[] = [];
  const historicalYouOwe: (number | null)[] = [];
  const projectedOwedToYou: (number | null)[] = [];
  const projectedYouOwe: (number | null)[] = [];

  let hasActiveInterest = false;

  for (let t = startMs; t <= endMs + stepMs / 2; t += stepMs) {
    const dObj = new Date(t);
    labels.push(dObj.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

    let totalLentAtT = 0;
    let totalOwedAtT = 0;

    for (const d of eligibleDebts) {
      const dCreatedMs = new Date(d.created_at).getTime();
      if (t < dCreatedMs) continue;

      if (d.status === 'active' && d.interest_type !== 'none' && (Number(d.interest_rate) || 0) > 0) {
        hasActiveInterest = true;
      }

      const debtPayments = verifiedPayments.filter(
        (p) => p.debt_id === d.id && new Date(p.created_at).getTime() <= t
      );
      const calc = getHistoricalDebtBalanceAtTime(d, debtPayments, t, dObj);

      if (d.lender_id === currentUserId) {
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
  const eligibleDebts = personDebts.filter(isChartEligibleDebt);
  const verifiedPayments = personPayments.filter(isVerifiedEffectivePayment);

  const nowMs = Date.now();
  const allTimestamps = eligibleDebts.map((d) => new Date(d.created_at).getTime());
  const startMs = allTimestamps.length > 0 ? Math.min(...allTimestamps) : nowMs - 30 * 86400000;
  const endMs = nowMs + projDays * 86400000;

  const totalDuration = endMs - startMs;
  const numSteps = 20;
  const stepMs = Math.max(86400000, totalDuration / numSteps);

  const labels: string[] = [];
  const historicalBalance: (number | null)[] = [];
  const projectedBalance: (number | null)[] = [];
  const cumulativeRepayments: number[] = [];

  for (let t = startMs; t <= endMs + stepMs / 2; t += stepMs) {
    const dObj = new Date(t);
    labels.push(dObj.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

    let netAtT = 0;
    let paidUpToT = 0;

    for (const d of eligibleDebts) {
      const dCreatedMs = new Date(d.created_at).getTime();
      if (t < dCreatedMs) continue;

      const debtPayments = verifiedPayments.filter(
        (p) => p.debt_id === d.id && new Date(p.created_at).getTime() <= t
      );
      const calc = getHistoricalDebtBalanceAtTime(d, debtPayments, t, dObj);

      if (d.lender_id === currentUserId) {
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
