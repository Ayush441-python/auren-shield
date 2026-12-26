import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { parseAddress } from './helpers.js';

type Args = { address: string; prices: string };

const MAX_UINT64 = (1n << 64n) - 1n;

function parsePrices(raw: string): bigint[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    throw new Error('Expected at least one comma-separated positive integer price.');
  }

  return parts.map((part, index) => {
    if (!/^\d+$/.test(part)) {
      throw new Error(`Invalid price '${part}' at index ${String(index)}: expected a positive integer.`);
    }
    const parsed = BigInt(part);
    if (parsed === 0n) {
      throw new Error(`Invalid price at index ${String(index)}: price must be greater than zero.`);
    }
    if (parsed > MAX_UINT64) {
      throw new Error(`Price '${part}' at index ${String(index)} exceeds uint64 max (${MAX_UINT64.toString()}).`);
    }
    return parsed;
  });
}

const setPrices: NewTaskActionFunction<Args> = async ({ address, prices }, hre) => {
  const contractAddress = parseAddress(address);
  const parsedPrices = parsePrices(prices);
  const connection = await hre.network.create();
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const assetCount = Number(await vault.read.assetCount());
  if (parsedPrices.length !== assetCount) {
    const symbols = await vault.read.getAssetSymbols();
    throw new Error(
      `Expected ${String(assetCount)} prices for [${symbols.join(', ')}], got ${String(parsedPrices.length)}.`,
    );
  }

  const transactionHash = await vault.write.setPrices([parsedPrices]);
  console.log(`Waiting for transaction ${transactionHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transactionHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${transactionHash} failed.`);
  }
  console.log(`Updated ${String(parsedPrices.length)} asset prices on AurenShieldVault.`);
  return receipt;
};

export default setPrices;
