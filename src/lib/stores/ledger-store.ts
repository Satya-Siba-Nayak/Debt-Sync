'use client';

import { Debt, Payment } from '../types/database';
import {
  calculateDebtBalance,
  calculatePortfolioAccrualRates,
  isDebtPurgedByAdmin,
  round2,
  SETTLEMENT_TOLERANCE,
} from '../utils/interest';
import { invalidateServerTrustCache } from '../utils/trust-score';

export interface LedgerCacheData {
  userId: string;
  debts: Debt[];
  payments: Payment[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contacts?: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  people?: any[];
  currency: string;
  timestamp: number;
}

export function computeDashboardStats(allDebts: Debt[], allPayments: Payment[], userId: string) {
  let lentSum = 0;
  let owedSum = 0;
  let lentCount = 0;
  let owedCount = 0;
  let lenderInterestSum = 0;
  let borrowerInterestSum = 0;

  for (const d of allDebts) {
    if (
      d.status === 'settled' ||
      d.status === 'declined' ||
      d.status === 'pending' ||
      d.status === 'purged' ||
      isDebtPurgedByAdmin(d)
    ) {
      continue;
    }

    const debtPayments = allPayments.filter((p) => p.debt_id === d.id);
    const calc = calculateDebtBalance(d, debtPayments);

    if (d.lender_id === userId) {
      lentSum += calc.currentBalance;
      if (calc.currentBalance > SETTLEMENT_TOLERANCE) lentCount++;
      lenderInterestSum += calc.totalAccruedInterest;
    } else {
      owedSum += calc.currentBalance;
      if (calc.currentBalance > SETTLEMENT_TOLERANCE) owedCount++;
      borrowerInterestSum += calc.totalAccruedInterest;
    }
  }

  const rates = calculatePortfolioAccrualRates(allDebts, allPayments, userId);

  return {
    totalLent: round2(lentSum),
    totalOwed: round2(owedSum),
    netPosition: round2(lentSum - owedSum),
    activeLentCount: lentCount,
    activeOwedCount: owedCount,
    totalInterestAccrued: round2(lenderInterestSum),
    borrowingInterestAccrued: round2(borrowerInterestSum),
    dailyAccrualRate: rates.dailyInterestGrowth,
    borrowingDailyAccrualRate: rates.borrowingDailyInterestGrowth,
  };
}

let memoryCache: LedgerCacheData | null = null;

const CACHE_KEY = 'debtsync_ledger_cache_v2';
const CACHE_TTL_MS = 60 * 1000;

export function isCacheFresh(cache: LedgerCacheData | null): boolean {
  if (!cache || typeof cache.timestamp !== 'number') return false;
  return Date.now() - cache.timestamp < CACHE_TTL_MS;
}

export function getLedgerCache(userId?: string | null): LedgerCacheData | null {
  if (memoryCache && (!userId || memoryCache.userId === userId)) {
    if (isCacheFresh(memoryCache)) {
      return memoryCache;
    }
    memoryCache = null;
  }

  if (typeof window === 'undefined') return null;

  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed: LedgerCacheData = JSON.parse(raw);
      if ((!userId || parsed.userId === userId) && isCacheFresh(parsed)) {
        memoryCache = parsed;
        return parsed;
      }
      if (!isCacheFresh(parsed)) {
        sessionStorage.removeItem(CACHE_KEY);
      }
    }
  } catch {}

  return null;
}

export function setLedgerCache(data: LedgerCacheData): void {
  let peopleToKeep = data.people;

  if (!peopleToKeep) {
    if (memoryCache?.people && memoryCache.userId === data.userId) {
      peopleToKeep = memoryCache.people;
    } else if (typeof window !== 'undefined') {
      try {
        const raw = sessionStorage.getItem(CACHE_KEY);
        if (raw) {
          const existing: LedgerCacheData = JSON.parse(raw);
          if (existing?.userId === data.userId && existing.people) {
            peopleToKeep = existing.people;
          }
        }
      } catch {}
    }
  }

  const nextCache: LedgerCacheData = {
    ...data,
    ...(peopleToKeep ? { people: peopleToKeep } : {}),
  };

  memoryCache = nextCache;
  if (typeof window === 'undefined') return;

  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(nextCache));
  } catch {}
}

export function invalidateLedgerCache(): void {
  memoryCache = null;
  invalidateServerTrustCache();
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(CACHE_KEY);
  } catch {}
}
