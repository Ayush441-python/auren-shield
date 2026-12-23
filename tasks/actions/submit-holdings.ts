import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { firstWallet, parseAddress } from './helpers.js';

type Args = { address: string; amounts: string };

const MAX_UINT64 = (1n << 64n) - 1n;

function parseAmounts(raw: string): bigint[] {
  const parts = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (parts.length === 0) {
    throw new Error('Expected at least one comma-separated non-negative integer amount.');
  }

  return parts.map((part, index) => {
    if (!/^\d+$/.test(part)) {
      throw new Error(`Invalid amount '${part}' at index ${String(index)}: expected a non-negative integer.`);
    }
    const parsed = BigInt(part);
    if (parsed > MAX_UINT64) {
      throw new Error(`Amount '${part}' at index ${String(index)} exceeds uint64 max (${MAX_UINT64.toString()}).`);
    }
    return parsed;
  });
}

const submitHoldings: NewTaskActionFunction<Args> = async ({ address, amounts }, hre) => {
  const contractAddress = parseAddress(address);
  const clearAmounts = parseAmounts(amounts);
  const connection = await hre.network.create();
  const wallet = await firstWallet(connection);
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const assetCount = Number(await vault.read.assetCount());
  if (clearAmounts.length !== assetCount) {
    const symbols = await vault.read.getAssetSymbols();
    throw new Error(
      `Expected ${String(assetCount)} amounts for [${symbols.join(', ')}], got ${String(clearAmounts.length)}.`,
    );
  }

  const encrypted = await connection.fhevm.client.encryptValues({
    values: clearAmounts.map((value) => ({ type: 'euint64', value })),
    contractAddress,
    userAddress: wallet.account.address,
  });

  const transactionHash = await vault.write.submitHoldings([encrypted.encryptedValues, encrypted.inputProof]);
  console.log(`Waiting for transaction ${transactionHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transactionHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${transactionHash} failed.`);
  }
  console.log(`Submitted ${String(clearAmounts.length)} encrypted holdings to AurenShieldVault.`);
  return receipt;
};

export default submitHoldings;
