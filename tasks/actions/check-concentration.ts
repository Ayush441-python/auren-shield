import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { firstWallet, parseAddress } from './helpers.js';

type Args = { address: string; thresholdBps: number };

const checkConcentration: NewTaskActionFunction<Args> = async ({ address, thresholdBps }, hre) => {
  if (!Number.isSafeInteger(thresholdBps) || thresholdBps < 0 || thresholdBps > 10_000) {
    throw new Error(`Invalid threshold '${String(thresholdBps)}': expected integer bps between 0 and 10000.`);
  }

  const contractAddress = parseAddress(address);
  const connection = await hre.network.create();
  const wallet = await firstWallet(connection);
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const txHash = await vault.write.checkConcentration([thresholdBps]);
  console.log(`Waiting for checkConcentration transaction ${txHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${txHash} failed.`);
  }

  const [concentratedHandle] = await vault.read.getConcentrationResult([wallet.account.address]);
  const isConcentrated = await connection.fhevm.helpers.decryptBool({
    ebool: concentratedHandle,
    contractAddress,
    userAddress: wallet.account.address,
  });

  console.log(
    `Concentration check for ${wallet.account.address} (> ${String(thresholdBps / 100)}%): ${String(isConcentrated)}`,
  );
  return { isConcentrated, thresholdBps };
};

export default checkConcentration;
