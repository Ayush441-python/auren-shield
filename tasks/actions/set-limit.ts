import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { firstWallet, parseAddress } from './helpers.js';

type Args = { address: string; maxLoss: string };

const MAX_UINT128 = (1n << 128n) - 1n;

function parseUint128(raw: string): bigint {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid maxLoss '${raw}': expected a non-negative integer scaled like portfolioValue.`);
  }
  const value = BigInt(trimmed);
  if (value > MAX_UINT128) {
    throw new Error(`maxLoss '${raw}' exceeds uint128 max.`);
  }
  return value;
}

const setLimit: NewTaskActionFunction<Args> = async ({ address, maxLoss }, hre) => {
  const contractAddress = parseAddress(address);
  const clearLimit = parseUint128(maxLoss);
  const connection = await hre.network.create();
  const wallet = await firstWallet(connection);
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const encrypted = await connection.fhevm.client.encryptValue({
    value: { type: 'euint128', value: clearLimit },
    contractAddress,
    userAddress: wallet.account.address,
  });

  const txHash = await vault.write.setLimit([encrypted.encryptedValue, encrypted.inputProof]);
  console.log(`Waiting for setLimit transaction ${txHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${txHash} failed.`);
  }

  const hasCheck = await vault.read.hasLimitCheck([wallet.account.address]);
  if (hasCheck) {
    const [withinHandle] = await vault.read.getLimitCheck([wallet.account.address]);
    const isWithinLimit = await connection.fhevm.helpers.decryptBool({
      ebool: withinHandle,
      contractAddress,
      userAddress: wallet.account.address,
    });
    console.log(`Encrypted limit set. Under limit across all 3 scenarios: ${isWithinLimit ? 'YES' : 'NO'}`);
    return { isWithinLimit };
  }

  console.log('Encrypted limit set. Run `vault compute-risk` to evaluate your limit check.');
  return receipt;
};

export default setLimit;
