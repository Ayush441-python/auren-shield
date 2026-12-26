import { writeFile } from 'node:fs/promises';
import { network } from 'hardhat';
import { type Address, getAddress } from 'viem';

import {
  DEFAULT_QUOTE_ASSET,
  PRICE_DECIMALS,
  fetchBinancePrices,
  formatFetchedPrices,
  parseSymbolMap,
} from './lib/binance-prices.js';

const DEFAULT_SYMBOLS = ['NVDAB', 'AAPLB', 'TSLAB', 'MSFTB', 'GOOGB'] as const;

function readOption(flag: string, envName: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index !== -1 && index + 1 < process.argv.length) {
    return process.argv[index + 1];
  }
  const envVal = process.env[envName];
  return envVal && envVal.length > 0 ? envVal : undefined;
}

async function saveSnapshot(
  outputPath: string,
  fetched: Awaited<ReturnType<typeof fetchBinancePrices>>,
): Promise<void> {
  const payload = {
    timestamp: new Date().toISOString(),
    scale: 10 ** PRICE_DECIMALS,
    prices: fetched.map((p) => ({
      symbol: p.symbol,
      pair: p.pair,
      rawPrice: p.rawPrice,
      scaledPrice: p.scaledPrice.toString(),
    })),
  };
  await writeFile(outputPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`Saved price snapshot to ${outputPath}`);
}

async function main() {
  const symbolsArg = readOption('--symbols', 'PRICE_SYMBOLS');
  const quoteArg = readOption('--quote', 'PRICE_QUOTE') ?? DEFAULT_QUOTE_ASSET;
  const symbolMapArg = readOption('--symbol-map', 'BINANCE_SYMBOL_MAP') ?? '';
  const contractArg = readOption('--contract', 'VAULT_ADDRESS');
  const outputArg = readOption('--output', 'PRICE_OUTPUT');

  const symbolMap = symbolMapArg.length > 0 ? parseSymbolMap(symbolMapArg) : {};

  if (contractArg) {
    const vaultAddress: Address = getAddress(contractArg);
    const connection = await network.create();
    const vault = await connection.viem.getContractAt('AurenShieldVault', vaultAddress);
    const symbols = [...(await vault.read.getAssetSymbols())];

    if (symbolsArg) {
      console.warn('Ignoring symbols override because VAULT_ADDRESS supplies the vault asset list.');
    }

    const fetched = await fetchBinancePrices(symbols, { quote: quoteArg, symbolMap });
    console.log(formatFetchedPrices(fetched));

    if (outputArg) {
      await saveSnapshot(outputArg, fetched);
    }

    const scaledPrices = fetched.map((p) => p.scaledPrice);
    const txHash = await vault.write.setPrices([scaledPrices]);
    console.log(`Pushing prices to AurenShieldVault (${vaultAddress}) — tx: ${txHash}`);
    const publicClient = await connection.viem.getPublicClient();
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== 'success') {
      throw new Error(`setPrices transaction ${txHash} failed.`);
    }
    console.log(`Confirmed setPrices on block ${receipt.blockNumber.toString()}.`);
    return;
  }

  const symbols = symbolsArg
    ? symbolsArg
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length > 0)
    : [...DEFAULT_SYMBOLS];

  const fetched = await fetchBinancePrices(symbols, { quote: quoteArg, symbolMap });
  console.log(formatFetchedPrices(fetched));
  console.log(`Comma-separated uint64 prices: ${fetched.map((p) => p.scaledPrice.toString()).join(',')}`);

  if (outputArg) {
    await saveSnapshot(outputArg, fetched);
  }
}

await main();
