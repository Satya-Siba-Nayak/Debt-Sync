export const CURRENCY_SYMBOLS: Record<string, string> = {
  inr: '₹',
  usd: '$',
  eur: '€',
  gbp: '£',
  jpy: '¥',
  krw: '₩',
  cad: 'C$',
  aud: 'A$',
  chf: 'CHF ',
  cny: 'CN¥',
  sgd: 'S$',
  aed: 'AED ',
  rub: '₽',
  thb: '฿',
};

const ZERO_DECIMAL_CURRENCIES = new Set(['jpy', 'krw']);

export const SUPPORTED_CURRENCIES = [
  { code: 'inr', name: 'Indian Rupee', symbol: '₹' },
  { code: 'usd', name: 'US Dollar', symbol: '$' },
  { code: 'eur', name: 'Euro', symbol: '€' },
  { code: 'gbp', name: 'British Pound', symbol: '£' },
  { code: 'jpy', name: 'Japanese Yen', symbol: '¥' },
  { code: 'cad', name: 'Canadian Dollar', symbol: 'C$' },
  { code: 'aud', name: 'Australian Dollar', symbol: 'A$' },
  { code: 'sgd', name: 'Singapore Dollar', symbol: 'S$' },
  { code: 'aed', name: 'UAE Dirham', symbol: 'AED' },
];

function getApiUrls(baseCurrency: string): string[] {
  const base = baseCurrency.toLowerCase();
  return [
    `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${base}.json`,
    `https://latest.currency-api.pages.dev/v1/currencies/${base}.json`,
  ];
}

const ratesCache: Record<string, { timestamp: number; rates: Record<string, number> }> = {};
const inflightRates = new Map<string, Promise<Record<string, number>>>();
const CACHE_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

const numberFormatterCache = new Map<string, Intl.NumberFormat>();

function getCachedNumberFormatter(locale: string, useDecimals: boolean): Intl.NumberFormat {
  const key = `${locale}|${useDecimals ? '2' : '0'}`;
  let formatter = numberFormatterCache.get(key);
  if (!formatter) {
    formatter = useDecimals
      ? new Intl.NumberFormat(locale, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : new Intl.NumberFormat(locale, {
          maximumFractionDigits: 0,
        });
    numberFormatterCache.set(key, formatter);
  }
  return formatter;
}

async function fetchWithTimeout(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches exchange rates for a given base currency with local caching,
 * in-flight promise deduplication, and 5s fetch timeouts.
 */
export async function fetchExchangeRates(baseCurrency: string = 'inr'): Promise<Record<string, number>> {
  const base = baseCurrency.toLowerCase();

  if (ratesCache[base] && Date.now() - ratesCache[base].timestamp < CACHE_TTL_MS) {
    return ratesCache[base].rates;
  }

  if (typeof window !== 'undefined') {
    try {
      const stored = localStorage.getItem(`rates_${base}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed?.rates && Date.now() - parsed.timestamp < CACHE_TTL_MS) {
          ratesCache[base] = parsed;
          return parsed.rates;
        }
      }
    } catch {}
  }

  const existing = inflightRates.get(base);
  if (existing) return existing;

  const request = (async () => {
    const urls = getApiUrls(base);
    let data: Record<string, unknown> | null = null;

    for (const url of urls) {
      try {
        const res = await fetchWithTimeout(url, FETCH_TIMEOUT_MS);
        if (res.ok) {
          data = await res.json();
          break;
        }
      } catch {}
    }

    if (data && typeof data[base] === 'object' && data[base] !== null) {
      const rates = data[base] as Record<string, number>;
      ratesCache[base] = { timestamp: Date.now(), rates };
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(`rates_${base}`, JSON.stringify(ratesCache[base]));
        } catch {}
      }
      return rates;
    }

    // Approximate fallback rates anchored to INR
    const inrFallback: Record<string, number> = {
      inr: 1,
      usd: 0.012,
      eur: 0.011,
      gbp: 0.0094,
      jpy: 1.82,
      krw: 16.4,
      cad: 0.016,
      aud: 0.018,
      sgd: 0.016,
      aed: 0.044,
    };

    if (base === 'inr') return inrFallback;
    const baseFactor = inrFallback[base];
    if (!baseFactor || baseFactor <= 0) return inrFallback;
    const converted: Record<string, number> = {};
    for (const [code, rate] of Object.entries(inrFallback)) {
      converted[code] = rate / baseFactor;
    }
    return converted;
  })();

  inflightRates.set(base, request);
  try {
    return await request;
  } finally {
    if (inflightRates.get(base) === request) {
      inflightRates.delete(base);
    }
  }
}

/**
 * Converts an amount from source currency to target currency given rates relative to baseCurrency.
 */
export function convertAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  rates?: Record<string, number>,
  baseCurrency: string = 'inr'
): number {
  const from = (fromCurrency || baseCurrency).toLowerCase();
  const to = (toCurrency || baseCurrency).toLowerCase();
  if (from === to) return amount;
  if (!rates) return amount;

  const base = baseCurrency.toLowerCase();
  const fromRate = from === base ? 1 : rates[from];
  const toRate = to === base ? 1 : rates[to];

  if (!fromRate || !toRate || fromRate <= 0) return amount;
  return (amount / fromRate) * toRate;
}

/**
 * Formats a currency value with `-` BEFORE the currency symbol (`-₹500`, never `₹-500`),
 * Indian grouping for INR, and zero decimals for JPY/KRW.
 */
export function formatCurrency(
  amount: number,
  currencyCode: string = 'inr',
  options: { includeSymbol?: boolean; showDecimals?: boolean } = {}
): string {
  const { includeSymbol = true, showDecimals = false } = options;
  const code = (currencyCode || 'inr').toLowerCase();
  const symbol = CURRENCY_SYMBOLS[code] || `${code.toUpperCase()} `;

  const rawNum = Number(amount);
  const num = Number.isFinite(rawNum) ? rawNum : 0;
  const isNegative = num < 0;
  const absNum = Math.abs(num);
  const useDecimals = showDecimals && !ZERO_DECIMAL_CURRENCIES.has(code);

  const locale =
    code === 'inr' ? 'en-IN' : code === 'jpy' ? 'ja-JP' : code === 'krw' ? 'ko-KR' : 'en-US';

  const formatter = getCachedNumberFormatter(locale, useDecimals);
  const formattedNumber = useDecimals
    ? formatter.format(absNum)
    : formatter.format(Math.round(absNum));

  const sign = isNegative ? '-' : '';
  return includeSymbol ? `${sign}${symbol}${formattedNumber}` : `${sign}${formattedNumber}`;
}

/**
 * Formats multi-currency totals without improperly summing unlike currencies.
 * Returns the primary currency display string and secondary formatted non-zero entries.
 */
export function formatMultiCurrencySummary(
  totalsByCurrency: Record<string, number>,
  primaryCurrency: string,
  showDecimals: boolean = false
): { primary: string; secondary: string[] } {
  const primaryCode = (primaryCurrency || 'inr').toLowerCase();
  const primaryTotal = totalsByCurrency[primaryCode] ?? 0;
  const secondary: string[] = [];

  for (const [rawCode, total] of Object.entries(totalsByCurrency)) {
    const code = rawCode.toLowerCase();
    if (code === primaryCode) continue;
    if (Math.abs(total) > 0.01) {
      secondary.push(formatCurrency(total, code, { showDecimals }));
    }
  }

  return {
    primary: formatCurrency(primaryTotal, primaryCode, { showDecimals }),
    secondary,
  };
}
