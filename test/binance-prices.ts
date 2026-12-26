import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  fetchBinancePrices,
  formatFetchedPrices,
  parseSymbolMap,
  resolveBinancePair,
  scaleDecimalPrice,
} from '../scripts/lib/binance-prices.js';

void describe('binance-prices helper', function () {
  void it('scales decimal prices accurately using string arithmetic', function () {
    assert.equal(scaleDecimalPrice('135'), 135_000_000n);
    assert.equal(scaleDecimalPrice('135.42'), 135_420_000n);
    assert.equal(scaleDecimalPrice('135.42000000'), 135_420_000n);
    // Half-up rounding on the 7th decimal place
    assert.equal(scaleDecimalPrice('1.0000005'), 1_000_001n);
    assert.equal(scaleDecimalPrice('1.0000004'), 1_000_000n);

    assert.throws(() => scaleDecimalPrice(''), /Invalid price string/);
    assert.throws(() => scaleDecimalPrice('-10.5'), /Invalid price string/);
    assert.throws(() => scaleDecimalPrice('abc'), /Invalid price string/);
    assert.throws(() => scaleDecimalPrice('0.0000001'), /rounds to zero/);
    assert.throws(() => scaleDecimalPrice('999999999999999999'), /exceeds uint64 max/);
  });

  void it('parses symbol override maps and resolves Binance pairs', function () {
    const map = parseSymbolMap(' nvdab=nvdausdt , AAPLB=AAPLUSDT ');
    assert.deepEqual(map, { NVDAB: 'NVDAUSDT', AAPLB: 'AAPLUSDT' });

    assert.equal(resolveBinancePair('nvdab', 'USDT', map), 'NVDAUSDT');
    assert.equal(resolveBinancePair('tslab', 'usdt', map), 'TSLABUSDT');

    assert.throws(() => parseSymbolMap('INVALID'), /KEY=PAIR/);
    assert.throws(() => parseSymbolMap('NVDAB=NVDA-USDT'), /alphanumeric/);
  });

  void it('fetches batch prices preserving vault symbol order', async function () {
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = (input) => {
      seenUrls.push(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      return Promise.resolve(
        new Response(
          JSON.stringify([
            { symbol: 'AAPLBUSDT', price: '225.12500000' },
            { symbol: 'NVDABUSDT', price: '135.42000000' },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const result = await fetchBinancePrices(['NVDAB', 'AAPLB'], { fetchImpl: mockFetch });
    assert.equal(seenUrls.length, 1);
    assert.ok(seenUrls[0].includes('/api/v3/ticker/price?symbols='));

    assert.deepEqual(result, [
      { symbol: 'NVDAB', pair: 'NVDABUSDT', rawPrice: '135.42000000', scaledPrice: 135_420_000n },
      { symbol: 'AAPLB', pair: 'AAPLBUSDT', rawPrice: '225.12500000', scaledPrice: 225_125_000n },
    ]);
    assert.ok(formatFetchedPrices(result).includes('NVDAB'));
  });

  void it('falls back to per-symbol queries when batch returns HTTP 400 and surfaces the bad pair', async function () {
    const mockFetch: typeof fetch = (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('symbols=')) {
        return Promise.resolve(new Response('{"code":-1121,"msg":"Invalid symbol."}', { status: 400 }));
      }
      if (url.includes('symbol=NVDABUSDT')) {
        return Promise.resolve(new Response(JSON.stringify({ symbol: 'NVDABUSDT', price: '135.5' }), { status: 200 }));
      }
      return Promise.resolve(new Response('{"code":-1121,"msg":"Invalid symbol."}', { status: 400 }));
    };

    await assert.rejects(() => fetchBinancePrices(['NVDAB', 'BADTICKER'], { fetchImpl: mockFetch }), /BADTICKERUSDT/);
  });

  void it('rejects non-OK server responses and missing tickers', async function () {
    const errorFetch: typeof fetch = () => Promise.resolve(new Response('boom', { status: 500 }));
    await assert.rejects(() => fetchBinancePrices(['NVDAB'], { fetchImpl: errorFetch }), /HTTP 500/);

    const missingFetch: typeof fetch = () =>
      Promise.resolve(new Response(JSON.stringify([{ symbol: 'OTHERUSDT', price: '10.0' }]), { status: 200 }));
    await assert.rejects(() => fetchBinancePrices(['NVDAB'], { fetchImpl: missingFetch }), /did not include price/);
  });
});
