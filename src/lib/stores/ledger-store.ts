'use client';

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import type { Debt, DebtEditSuggestion, Payment, Profile } from '../types/database';
import {
  calculateDebtBalance,
  calculatePortfolioAccrualRates,
  groupPaymentsByDebt,
  isDebtPurgedByAdmin,
  round2,
  SETTLEMENT_TOLERANCE,
} from '../utils/interest';
import { invalidateServerTrustCache } from '../utils/trust-score';

/**
 * Unified superset `debts` projection used by dashboard, transactions, analytics,
 * directory, and debt modals so shared SWR cache payloads satisfy every consumer.
 */
export const UNIFIED_DEBT_SELECT =
  '*, lender:profiles!debts_lender_id_fkey(id, full_name, email, phone, avatar_url, upi_id, is_shadow, is_verified, is_isolated, is_purged, secondary_emails, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name), borrower:profiles!debts_borrower_id_fkey(id, full_name, email, phone, avatar_url, upi_id, is_shadow, is_verified, is_isolated, is_purged, secondary_emails, preferred_repayment_method, bank_name, bank_account_number, bank_ifsc, bank_account_holder_name)';

export const FRESH_MS = 15_000;
const REALTIME_DEBOUNCE_MS = 350;
const CACHE_KEY = 'debtsync_ledger_cache_v2';
const REALTIME_CHANNEL_NAME = 'debtsync-realtime-singleton';

export interface LedgerCacheData {
  userId: string;
  debts: Debt[];
  payments: Payment[];
  paymentsByDebt?: Map<string, Payment[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contacts?: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  people?: any[];
  currency: string;
  timestamp: number;
}

export interface CachedUserSettings {
  default_currency: string;
  [key: string]: unknown;
}

export interface CachedSlice<T> {
  userId: string;
  data: T;
  timestamp: number;
}

export interface GroupDetailCache<T = unknown> {
  userId: string;
  groupId: string;
  data: T;
  timestamp: number;
}

export interface FetchSharedOptions {
  force?: boolean;
  currency?: string;
  maxAgeMs?: number;
}

export function computeDashboardStats(
  allDebts: Debt[],
  allPaymentsOrMap: Payment[] | Map<string, Payment[]>,
  userId: string
) {
  let lentSum = 0;
  let owedSum = 0;
  let lentCount = 0;
  let owedCount = 0;
  let lenderInterestSum = 0;
  let borrowerInterestSum = 0;

  const paymentsMap =
    allPaymentsOrMap instanceof Map ? allPaymentsOrMap : groupPaymentsByDebt(allPaymentsOrMap);
  const nowMs = Date.now();
  const emptyPayments: Payment[] = [];

  for (let i = 0; i < allDebts.length; i++) {
    const d = allDebts[i];
    if (
      d.status === 'settled' ||
      d.status === 'declined' ||
      d.status === 'pending' ||
      d.status === 'purged' ||
      isDebtPurgedByAdmin(d)
    ) {
      continue;
    }

    const debtPayments = paymentsMap.get(d.id) ?? emptyPayments;
    const calc = calculateDebtBalance(d, debtPayments, nowMs);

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

  const rates = calculatePortfolioAccrualRates(allDebts, paymentsMap, userId, nowMs);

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

// ============================================================================
// Pure In-Memory SWR Slices (SSR & Hydration #418 Safe)
// ============================================================================

let memoryCache: LedgerCacheData | null = null;
let userSettingsCache: CachedSlice<CachedUserSettings> | null = null;
let currentUserProfileCache: CachedSlice<Profile> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let contactsCache: CachedSlice<any[]> | null = null;
let pendingSuggestionsCache: CachedSlice<Record<string, DebtEditSuggestion>> | null = null;
let groupsListCache: CachedSlice<unknown[]> | null = null;
const groupDetailById = new Map<string, GroupDetailCache<unknown>>();

const inflightLedgerFetch = new Map<string, Promise<LedgerCacheData>>();
const inflightUserSettingsFetch = new Map<string, Promise<CachedUserSettings>>();
const ledgerFetchSeq = new Map<string, number>();
const userSettingsFetchSeq = new Map<string, number>();
let storeGeneration = 0;

// Singleton debounced Realtime manager state
type RealtimeDomain = 'ledger' | 'groups' | 'contacts' | 'suggestions';

let realtimeSupabase: SupabaseClient | null = null;
let realtimeUserId: string | null = null;
let realtimeChannel: RealtimeChannel | null = null;
let rtDebounceTimer: ReturnType<typeof setTimeout> | null = null;
const dirtyDomains = new Set<RealtimeDomain>();

let clearListenerAttached = false;

function ensureStoreClearListener(): void {
  if (typeof window === 'undefined' || clearListenerAttached) return;
  clearListenerAttached = true;
  window.addEventListener('debtsync:clear_memory_caches', () => {
    resetAllStoreState();
  });
}

function resetAllStoreState(): void {
  storeGeneration++;
  teardownRealtimeManager();
  memoryCache = null;
  userSettingsCache = null;
  currentUserProfileCache = null;
  contactsCache = null;
  pendingSuggestionsCache = null;
  groupsListCache = null;
  groupDetailById.clear();
  inflightLedgerFetch.clear();
  inflightUserSettingsFetch.clear();
  ledgerFetchSeq.clear();
  userSettingsFetchSeq.clear();
  invalidateServerTrustCache();
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(CACHE_KEY);
  } catch {}
}

function matchesUser(sliceUserId: string | undefined, userId?: string | null): boolean {
  if (!userId) return true;
  return sliceUserId === userId;
}

/**
 * Checks whether a cache object or timestamp is within `freshMs` (defaults to `FRESH_MS` = 15s).
 */
export function isCacheFresh(
  cacheOrTimestamp: LedgerCacheData | number | null | undefined,
  freshMs: number = FRESH_MS
): boolean {
  if (typeof cacheOrTimestamp === 'number') {
    if (!Number.isFinite(cacheOrTimestamp) || cacheOrTimestamp <= 0) return false;
    return Date.now() - cacheOrTimestamp < freshMs;
  }
  if (!cacheOrTimestamp || typeof cacheOrTimestamp.timestamp !== 'number' || cacheOrTimestamp.timestamp <= 0) {
    return false;
  }
  return Date.now() - cacheOrTimestamp.timestamp < freshMs;
}

/**
 * Purely in-memory ledger getter (SSR & Hydration #418 safe).
 * Never deletes stale entries on TTL expiry so callers can render immediately while revalidating.
 * Returns `null` if `userId` does not match the cached user.
 */
export function getMemoryLedgerCache(userId?: string | null): LedgerCacheData | null {
  ensureStoreClearListener();
  if (!memoryCache) return null;
  if (!matchesUser(memoryCache.userId, userId)) return null;
  return memoryCache;
}

/**
 * Alias for `getMemoryLedgerCache` (purely in-memory to guarantee SSR/cold-load hydration parity).
 * Call `hydrateLedgerFromSession()` inside `useEffect` on cold loads if you want sessionStorage hydration.
 */
export function getLedgerCache(userId?: string | null): LedgerCacheData | null {
  return getMemoryLedgerCache(userId);
}

/**
 * Cold-load hydration helper — call ONLY inside `useEffect` (never during render).
 * Loads cached ledger data from `sessionStorage`, rebuilds `paymentsByDebt`, and guards by `userId`.
 */
export function hydrateLedgerFromSession(userId?: string | null): LedgerCacheData | null {
  ensureStoreClearListener();
  if (typeof window === 'undefined') return null;

  if (memoryCache && matchesUser(memoryCache.userId, userId)) {
    return memoryCache;
  }

  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LedgerCacheData | null;
    if (!parsed || !parsed.userId || !Array.isArray(parsed.debts) || !Array.isArray(parsed.payments)) {
      return null;
    }
    if (!matchesUser(parsed.userId, userId)) {
      return null;
    }
    const hydrated: LedgerCacheData = {
      ...parsed,
      paymentsByDebt: groupPaymentsByDebt(parsed.payments),
    };
    memoryCache = hydrated;
    return hydrated;
  } catch {
    return null;
  }
}

export function setLedgerCache(data: LedgerCacheData): void {
  ensureStoreClearListener();
  let peopleToKeep = data.people;
  let contactsToKeep = data.contacts;

  if (!peopleToKeep || !contactsToKeep) {
    if (memoryCache && memoryCache.userId === data.userId) {
      if (!peopleToKeep && memoryCache.people) peopleToKeep = memoryCache.people;
      if (!contactsToKeep && memoryCache.contacts) contactsToKeep = memoryCache.contacts;
    } else if (typeof window !== 'undefined') {
      try {
        const raw = sessionStorage.getItem(CACHE_KEY);
        if (raw) {
          const existing = JSON.parse(raw) as LedgerCacheData;
          if (existing?.userId === data.userId) {
            if (!peopleToKeep && existing.people) peopleToKeep = existing.people;
            if (!contactsToKeep && existing.contacts) contactsToKeep = existing.contacts;
          }
        }
      } catch {}
    }
  }

  const paymentsByDebt =
    data.paymentsByDebt instanceof Map
      ? data.paymentsByDebt
      : groupPaymentsByDebt(data.payments);

  const serializable: LedgerCacheData = {
    userId: data.userId,
    debts: data.debts,
    payments: data.payments,
    currency: data.currency,
    timestamp: data.timestamp,
    ...(contactsToKeep ? { contacts: contactsToKeep } : {}),
    ...(peopleToKeep ? { people: peopleToKeep } : {}),
  };

  memoryCache = {
    ...serializable,
    paymentsByDebt,
  };

  if (typeof window === 'undefined') return;
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(serializable));
  } catch {}
}

export function invalidateLedgerCache(): void {
  resetAllStoreState();
}

// ============================================================================
// Shared Slice Getters / Setters / Freshness Checks
// ============================================================================

export function getUserSettingsCache(userId?: string | null): CachedSlice<CachedUserSettings> | null {
  ensureStoreClearListener();
  if (!userSettingsCache || !matchesUser(userSettingsCache.userId, userId)) return null;
  return userSettingsCache;
}

export function setUserSettingsCache(userId: string, data: CachedUserSettings): void {
  ensureStoreClearListener();
  userSettingsCache = { userId, data, timestamp: Date.now() };
}

export function isUserSettingsCacheFresh(userId?: string | null, freshMs: number = FRESH_MS): boolean {
  const entry = getUserSettingsCache(userId);
  return entry ? isCacheFresh(entry.timestamp, freshMs) : false;
}

export function getCurrentUserProfileCache(userId?: string | null): CachedSlice<Profile> | null {
  ensureStoreClearListener();
  if (!currentUserProfileCache || !matchesUser(currentUserProfileCache.userId, userId)) return null;
  return currentUserProfileCache;
}

export function setCurrentUserProfileCache(userId: string, data: Profile): void {
  ensureStoreClearListener();
  currentUserProfileCache = { userId, data, timestamp: Date.now() };
}

export function isCurrentUserProfileCacheFresh(userId?: string | null, freshMs: number = FRESH_MS): boolean {
  const entry = getCurrentUserProfileCache(userId);
  return entry ? isCacheFresh(entry.timestamp, freshMs) : false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getContactsCache<T = any>(userId?: string | null): CachedSlice<T[]> | null {
  ensureStoreClearListener();
  if (!contactsCache || !matchesUser(contactsCache.userId, userId)) return null;
  return contactsCache as CachedSlice<T[]>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function setContactsCache<T = any>(userId: string, data: T[]): void {
  ensureStoreClearListener();
  contactsCache = { userId, data, timestamp: Date.now() };
}

export function isContactsCacheFresh(userId?: string | null, freshMs: number = FRESH_MS): boolean {
  const entry = getContactsCache(userId);
  return entry ? isCacheFresh(entry.timestamp, freshMs) : false;
}

export function getPendingSuggestionsCache(
  userId?: string | null
): CachedSlice<Record<string, DebtEditSuggestion>> | null {
  ensureStoreClearListener();
  if (!pendingSuggestionsCache || !matchesUser(pendingSuggestionsCache.userId, userId)) return null;
  return pendingSuggestionsCache;
}

export function setPendingSuggestionsCache(
  userId: string,
  data: Record<string, DebtEditSuggestion>
): void {
  ensureStoreClearListener();
  pendingSuggestionsCache = { userId, data, timestamp: Date.now() };
}

export function isPendingSuggestionsCacheFresh(userId?: string | null, freshMs: number = FRESH_MS): boolean {
  const entry = getPendingSuggestionsCache(userId);
  return entry ? isCacheFresh(entry.timestamp, freshMs) : false;
}

export function getGroupsListCache<T = unknown>(userId?: string | null): CachedSlice<T[]> | null {
  ensureStoreClearListener();
  if (!groupsListCache || !matchesUser(groupsListCache.userId, userId)) return null;
  return groupsListCache as CachedSlice<T[]>;
}

export function setGroupsListCache<T = unknown>(userId: string, data: T[]): void {
  ensureStoreClearListener();
  groupsListCache = { userId, data, timestamp: Date.now() };
}

export function isGroupsListCacheFresh(userId?: string | null, freshMs: number = FRESH_MS): boolean {
  const entry = getGroupsListCache(userId);
  return entry ? isCacheFresh(entry.timestamp, freshMs) : false;
}

export function getGroupDetailCache<T = unknown>(
  groupId: string,
  userId?: string | null
): GroupDetailCache<T> | null {
  ensureStoreClearListener();
  const entry = groupDetailById.get(groupId);
  if (!entry || !matchesUser(entry.userId, userId)) return null;
  return entry as GroupDetailCache<T>;
}

export function setGroupDetailCache<T = unknown>(groupId: string, userId: string, data: T): void {
  ensureStoreClearListener();
  groupDetailById.set(groupId, { userId, groupId, data, timestamp: Date.now() });
}

export function isGroupDetailCacheFresh(
  groupId: string,
  userId?: string | null,
  freshMs: number = FRESH_MS
): boolean {
  const entry = getGroupDetailCache(groupId, userId);
  return entry ? isCacheFresh(entry.timestamp, freshMs) : false;
}

export function invalidateGroupDetailCache(groupId?: string): void {
  if (groupId) {
    groupDetailById.delete(groupId);
  } else {
    groupDetailById.clear();
  }
}

// ============================================================================
// In-Flight Deduplicated Shared Fetchers
// ============================================================================

/**
 * Fetches `user_settings` once across concurrent callers with SWR caching.
 */
export async function fetchUserSettingsShared(
  supabase: SupabaseClient,
  userId: string,
  options?: Pick<FetchSharedOptions, 'force' | 'maxAgeMs'>
): Promise<CachedUserSettings> {
  ensureStoreClearListener();
  const maxAgeMs = options?.maxAgeMs ?? FRESH_MS;

  if (!options?.force && userSettingsCache && userSettingsCache.userId === userId) {
    if (isCacheFresh(userSettingsCache.timestamp, maxAgeMs)) {
      return userSettingsCache.data;
    }
  }

  if (!options?.force) {
    const existing = inflightUserSettingsFetch.get(userId);
    if (existing) return existing;
  }

  const genAtStart = storeGeneration;
  const seq = (userSettingsFetchSeq.get(userId) ?? 0) + 1;
  userSettingsFetchSeq.set(userId, seq);
  const request = (async (): Promise<CachedUserSettings> => {
    const { data, error } = await supabase
      .from('user_settings')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    const normalized: CachedUserSettings = data
      ? {
          ...(data as Record<string, unknown>),
          default_currency: String(
            (data as { default_currency?: string | null }).default_currency || 'inr'
          ).toLowerCase(),
        }
      : { default_currency: 'inr' };

    if (storeGeneration === genAtStart && userSettingsFetchSeq.get(userId) === seq) {
      setUserSettingsCache(userId, normalized);
    }
    return normalized;
  })();

  inflightUserSettingsFetch.set(userId, request);
  try {
    return await request;
  } finally {
    if (inflightUserSettingsFetch.get(userId) === request) {
      inflightUserSettingsFetch.delete(userId);
    }
  }
}

/**
 * Fetches the authenticated user's debts (using `UNIFIED_DEBT_SELECT`) and payments
 * once across all concurrent callers, populating the shared SWR ledger store.
 * Guards against cross-user contamination and post-logout stale writes.
 */
export async function fetchLedgerShared(
  supabase: SupabaseClient,
  userId: string,
  options?: FetchSharedOptions
): Promise<LedgerCacheData> {
  ensureStoreClearListener();
  const maxAgeMs = options?.maxAgeMs ?? FRESH_MS;

  if (!options?.force && memoryCache && memoryCache.userId === userId) {
    if (isCacheFresh(memoryCache.timestamp, maxAgeMs)) {
      return memoryCache;
    }
  }

  if (!options?.force) {
    const existing = inflightLedgerFetch.get(userId);
    if (existing) return existing;
  }

  const genAtStart = storeGeneration;
  const seq = (ledgerFetchSeq.get(userId) ?? 0) + 1;
  ledgerFetchSeq.set(userId, seq);
  const request = (async (): Promise<LedgerCacheData> => {
    const { data: debtRows, error: debtsError } = await supabase
      .from('debts')
      .select(UNIFIED_DEBT_SELECT)
      .or(`lender_id.eq.${userId},borrower_id.eq.${userId}`);

    if (debtsError) {
      throw debtsError;
    }

    const debts = (debtRows as Debt[] | null) || [];
    const debtIds = debts.map((d) => d.id);
    let payments: Payment[] = [];

    if (debtIds.length > 0) {
      const { data: paymentRows, error: paymentsError } = await supabase
        .from('payments')
        .select('*')
        .in('debt_id', debtIds);

      if (paymentsError) {
        throw paymentsError;
      }
      payments = (paymentRows as Payment[] | null) || [];
    }

    const resolvedCurrency = (
      options?.currency ||
      (userSettingsCache?.userId === userId ? userSettingsCache.data.default_currency : undefined) ||
      (memoryCache?.userId === userId ? memoryCache.currency : undefined) ||
      'inr'
    ).toLowerCase();

    const paymentsByDebt = groupPaymentsByDebt(payments);
    const nextData: LedgerCacheData = {
      userId,
      debts,
      payments,
      paymentsByDebt,
      currency: resolvedCurrency,
      timestamp: Date.now(),
    };

    if (storeGeneration === genAtStart && ledgerFetchSeq.get(userId) === seq) {
      setLedgerCache(nextData);
      return memoryCache ?? nextData;
    }
    return nextData;
  })();

  inflightLedgerFetch.set(userId, request);
  try {
    return await request;
  } finally {
    if (inflightLedgerFetch.get(userId) === request) {
      inflightLedgerFetch.delete(userId);
    }
  }
}

// ============================================================================
// Single Session-Wide Debounced Realtime Manager
// ============================================================================

const REALTIME_TABLES: Array<{ table: string; domain: RealtimeDomain }> = [
  { table: 'debts', domain: 'ledger' },
  { table: 'payments', domain: 'ledger' },
  { table: 'contacts', domain: 'contacts' },
  { table: 'contact_requests', domain: 'contacts' },
  { table: 'debt_edit_suggestions', domain: 'suggestions' },
  { table: 'groups', domain: 'groups' },
  { table: 'group_members', domain: 'groups' },
  { table: 'group_expenses', domain: 'groups' },
  { table: 'group_expense_votes', domain: 'groups' },
  { table: 'group_settlements', domain: 'groups' },
];

function flushDirtyDomains(): void {
  rtDebounceTimer = null;
  if (dirtyDomains.size === 0) return;

  const toFlush = Array.from(dirtyDomains);
  dirtyDomains.clear();

  for (let i = 0; i < toFlush.length; i++) {
    const domain = toFlush[i];
    if (domain === 'ledger') {
      // Mark stale cleanly without wiping rendered data so UI never flickers
      if (memoryCache) {
        memoryCache = { ...memoryCache, timestamp: 0 };
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('debtsync:rt_ledger'));
      }
    } else if (domain === 'groups') {
      if (groupsListCache) {
        groupsListCache = { ...groupsListCache, timestamp: 0 };
      }
      for (const [gid, entry] of groupDetailById.entries()) {
        groupDetailById.set(gid, { ...entry, timestamp: 0 });
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('debtsync:rt_groups'));
      }
    } else if (domain === 'contacts') {
      if (contactsCache) {
        contactsCache = { ...contactsCache, timestamp: 0 };
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('debtsync:rt_contacts'));
      }
    } else if (domain === 'suggestions') {
      if (pendingSuggestionsCache) {
        pendingSuggestionsCache = { ...pendingSuggestionsCache, timestamp: 0 };
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('debtsync:rt_suggestions'));
      }
    }
  }
}

function scheduleRealtimeDomain(domain: RealtimeDomain): void {
  dirtyDomains.add(domain);
  if (rtDebounceTimer !== null) {
    clearTimeout(rtDebounceTimer);
  }
  rtDebounceTimer = setTimeout(flushDirtyDomains, REALTIME_DEBOUNCE_MS);
}

/**
 * Ensures exactly ONE session-wide Supabase Realtime channel (`debtsync-realtime-singleton`)
 * subscribes to core tables with a 350ms trailing debounce, emitting table-scoped events:
 * `debtsync:rt_ledger`, `debtsync:rt_groups`, `debtsync:rt_contacts`, `debtsync:rt_suggestions`.
 */
export function ensureRealtimeManager(supabase: SupabaseClient, userId: string): void {
  ensureStoreClearListener();
  if (typeof window === 'undefined' || !supabase || !userId) return;

  if (realtimeChannel && realtimeUserId === userId && realtimeSupabase === supabase) {
    return;
  }

  teardownRealtimeManager();

  realtimeSupabase = supabase;
  realtimeUserId = userId;

  let channel = supabase.channel(REALTIME_CHANNEL_NAME);
  for (let i = 0; i < REALTIME_TABLES.length; i++) {
    const { table, domain } = REALTIME_TABLES[i];
    channel = channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table },
      () => {
        scheduleRealtimeDomain(domain);
      }
    );
  }

  realtimeChannel = channel.subscribe();
}

/**
 * Tears down the singleton Realtime channel and cancels any pending debounce timer.
 */
export function teardownRealtimeManager(): void {
  if (rtDebounceTimer !== null) {
    clearTimeout(rtDebounceTimer);
    rtDebounceTimer = null;
  }
  dirtyDomains.clear();

  if (realtimeChannel && realtimeSupabase) {
    const ch = realtimeChannel;
    const client = realtimeSupabase;
    realtimeChannel = null;
    realtimeSupabase = null;
    realtimeUserId = null;
    try {
      void client.removeChannel(ch);
    } catch {}
  } else {
    realtimeChannel = null;
    realtimeSupabase = null;
    realtimeUserId = null;
  }
}
