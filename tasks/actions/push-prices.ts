import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import {
  DEFAULT_QUOTE_ASSET,
  fetchBinancePrices,
  formatFetchedPrices,
  parseSymbolMap,
} from '../../scripts/lib/binance-prices.js';
import { parseAddress } from './helpers.js';

type Args = { address: string; quote: string; symbolMap: string };

const pushPrices: NewTaskActionFunction<Args> = async ({ address, quote, symbolMap }, hre) => {
  const contractAddress = parseAddress(address);
  const connection = await hre.network.create();
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);
  const symbols = [...(await vault.read.getAssetSymbols())];

  const resolvedMap = symbolMap.length > 0 ? parseSymbolMap(symbolMap) : {};
  const resolvedQuote = quote.length > 0 ? quote : DEFAULT_QUOTE_ASSET;

  const fetched = await fetchBinancePrices(symbols, {
    quote: resolvedQuote,
    symbolMap: resolvedMap,
  });
  console.log(formatFetchedPrices(fetched));

  const scaledPrices = fetched.map((entry) => entry.scaledPrice);
  const transactionHash = await vault.write.setPrices([scaledPrices]);
  console.log(`Waiting for transaction ${transactionHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transactionHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${transactionHash} failed.`);
  }
  console.log(`Pushed ${String(scaledPrices.length)} Binance prices to AurenShieldVault.`);
  return receipt;
};

export default pushPrices;
