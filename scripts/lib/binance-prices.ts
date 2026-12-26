export const BINANCE_API_BASE_URL = 'https://api.binance.com';
export const DEFAULT_QUOTE_ASSET = 'USDT';
export const PRICE_DECIMALS = 6;
export const PRICE_SCALE = 10n ** BigInt(PRICE_DECIMALS);
export const MAX_UINT64 = (1n << 64n) - 1n;

export type BinanceTickerPrice = {
  symbol: string;
  price: string;
};

export type FetchedPrice = {
  symbol: string;
  pair: string;
  rawPrice: string;
  scaledPrice: bigint;
};

export type FetchBinancePricesOptions = {
  baseUrl?: string;
  quote?: string;
  symbolMap?: Record<string, string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Parses a positive decimal price string (e.g. "135.42000000") into an exact fixed-point
 * `uint64` bigint scaled by `10 ** decimals` (default 1e6), rounding half-up without floats.
 */
export function scaleDecimalPrice(priceStr: string, decimals = PRICE_DECIMALS): bigint {
  const trimmed = priceStr.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) {
    throw new Error(`Invalid price string '${priceStr}': expected a non-negative decimal number.`);
  }
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error(`Invalid decimals '${String(decimals)}': expected a non-negative integer.`);
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  const paddedFrac = fracPart.padEnd(decimals + 1, '0');
  const keptFrac = paddedFrac.slice(0, decimals);
  const roundDigit = paddedFrac[decimals];

  let scaled = BigInt(wholePart + keptFrac);
  if (roundDigit >= '5') {
    scaled += 1n;
  }

  if (scaled === 0n) {
    throw new Error(`Price '${priceStr}' rounds to zero at ${String(decimals)} decimals.`);
  }
  if (scaled > MAX_UINT64) {
    throw new Error(`Scaled price '${scaled.toString()}' exceeds uint64 max (${MAX_UINT64.toString()}).`);
  }
  return scaled;
}

/**
 * Parses a comma-separated override mapping like `"NVDAB=NVDAUSDT,AAPLB=AAPLUSDT"`.
 */
export function parseSymbolMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  const entries = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  for (const entry of entries) {
    const eqIndex = entry.indexOf('=');
    if (eqIndex <= 0 || eqIndex === entry.length - 1) {
      throw new Error(`Invalid symbol mapping '${entry}': expected KEY=PAIR format (e.g. NVDAB=NVDAUSDT).`);
    }
    const key = entry.slice(0, eqIndex).trim().toUpperCase();
    const pair = entry
      .slice(eqIndex + 1)
      .trim()
      .toUpperCase();
    if (!/^[A-Z0-9]+$/.test(key) || !/^[A-Z0-9]+$/.test(pair)) {
      throw new Error(`Invalid symbol mapping '${entry}': tickers must be alphanumeric.`);
    }
    map[key] = pair;
  }

  return map;
}

/**
 * Resolves a vault asset symbol (e.g. `NVDAB`) to its Binance spot ticker pair.
 */
export function resolveBinancePair(
  symbol: string,
  quote = DEFAULT_QUOTE_ASSET,
  symbolMap: Record<string, string> = {},
): string {
  const normalized = symbol.trim().toUpperCase();
  if (!normalized) {
    throw new Error('Asset symbol cannot be empty.');
  }
  if (normalized in symbolMap) {
    return symbolMap[normalized];
  }
  const normalizedQuote = quote.trim().toUpperCase();
  if (!normalizedQuote) {
    throw new Error('Quote asset cannot be empty.');
  }
  return `${normalized}${normalizedQuote}`;
}

function isTickerPrice(value: unknown): value is BinanceTickerPrice {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.symbol === 'string' && typeof candidate.price === 'string';
}

async function fetchJson(url: string, fetchImpl: typeof fetch, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  try {
    return await fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches public spot prices from Binance's `/api/v3/ticker/price` endpoint for each vault symbol.
 * Attempts a batched query first, then falls back to per-symbol queries if the batch is rejected.
 */
export async function fetchBinancePrices(
  symbols: readonly string[],
  options: FetchBinancePricesOptions = {},
): Promise<FetchedPrice[]> {
  if (symbols.length === 0) {
    throw new Error('Expected at least one asset symbol.');
  }

  const baseUrl = (options.baseUrl ?? BINANCE_API_BASE_URL).replace(/\/+$/, '');
  const quote = options.quote ?? DEFAULT_QUOTE_ASSET;
  const symbolMap = options.symbolMap ?? {};
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  const mappings = symbols.map((symbol) => ({
    symbol: symbol.trim().toUpperCase(),
    pair: resolveBinancePair(symbol, quote, symbolMap),
  }));

  const uniquePairs = [...new Set(mappings.map((m) => m.pair))];
  const priceByPair = new Map<string, string>();

  const batchUrl = `${baseUrl}/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(uniquePairs))}`;
  const batchResponse = await fetchJson(batchUrl, fetchImpl, timeoutMs);

  if (batchResponse.ok) {
    const payload: unknown = await batchResponse.json();
    if (!Array.isArray(payload)) {
      throw new Error('Unexpected Binance batch ticker response: expected an array.');
    }
    for (const item of payload) {
      if (!isTickerPrice(item)) {
        throw new Error('Unexpected Binance ticker entry shape.');
      }
      priceByPair.set(item.symbol.toUpperCase(), item.price);
    }
  } else if (batchResponse.status === 400) {
    for (const pair of uniquePairs) {
      const singleUrl = `${baseUrl}/api/v3/ticker/price?symbol=${encodeURIComponent(pair)}`;
      const singleResponse = await fetchJson(singleUrl, fetchImpl, timeoutMs);
      if (!singleResponse.ok) {
        const body = await singleResponse.text();
        throw new Error(`Binance returned HTTP ${String(singleResponse.status)} for pair '${pair}': ${body}`);
      }
      const payload: unknown = await singleResponse.json();
      if (!isTickerPrice(payload)) {
        throw new Error(`Unexpected Binance ticker response for pair '${pair}'.`);
      }
      priceByPair.set(payload.symbol.toUpperCase(), payload.price);
    }
  } else {
    const body = await batchResponse.text();
    throw new Error(`Binance API returned HTTP ${String(batchResponse.status)}: ${body}`);
  }

  return mappings.map(({ symbol, pair }) => {
    const rawPrice = priceByPair.get(pair);
    if (rawPrice === undefined) {
      throw new Error(`Binance response did not include price for pair '${pair}' (asset '${symbol}').`);
    }
    return {
      symbol,
      pair,
      rawPrice,
      scaledPrice: scaleDecimalPrice(rawPrice),
    };
  });
}

/**
 * Formats fetched prices as an easy-to-read table string for terminal logs / demos.
 */
export function formatFetchedPrices(prices: readonly FetchedPrice[]): string {
  const lines = prices.map(
    (entry) =>
      `  ${entry.symbol.padEnd(8)} (${entry.pair.padEnd(10)})  $${entry.rawPrice.padEnd(14)} -> ${entry.scaledPrice.toString()}`,
  );
  return ['Fetched prices from Binance public API (scale: 1e6):', ...lines].join('\n');
}
