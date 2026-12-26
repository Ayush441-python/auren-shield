import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { firstWallet, parseAddress } from './helpers.js';

type Args = { address: string };

const computeRisk: NewTaskActionFunction<Args> = async ({ address }, hre) => {
  const contractAddress = parseAddress(address);
  const connection = await hre.network.create();
  const wallet = await firstWallet(connection);
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const txHash = await vault.write.computeRisk();
  console.log(`Waiting for computeRisk transaction ${txHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${txHash} failed.`);
  }

  const [portfolioValueHandle, stressLossHandles, concentratedHandle, thresholdBps] = await vault.read.getRiskReport([
    wallet.account.address,
  ]);

  const portfolioValue = await connection.fhevm.helpers.decryptUint128({
    euint128: portfolioValueHandle,
    contractAddress,
    userAddress: wallet.account.address,
  });

  const stressLosses: string[] = [];
  for (const handle of stressLossHandles) {
    const loss = await connection.fhevm.helpers.decryptUint128({
      euint128: handle,
      contractAddress,
      userAddress: wallet.account.address,
    });
    stressLosses.push(loss.toString());
  }

  const isConcentrated = await connection.fhevm.helpers.decryptBool({
    ebool: concentratedHandle,
    contractAddress,
    userAddress: wallet.account.address,
  });

  console.log(`Decrypted risk report for ${wallet.account.address} (owner-only):`);
  console.log(`  Portfolio value (scaled): ${portfolioValue.toString()}`);
  stressLosses.forEach((loss, index) => {
    console.log(`  Stress scenario ${String(index)} loss (scaled): ${loss}`);
  });
  console.log(`  Concentrated (> ${String(thresholdBps / 100)}%): ${String(isConcentrated)}`);

  return {
    portfolioValue: portfolioValue.toString(),
    stressLosses,
    isConcentrated,
    thresholdBps,
  };
};

export default computeRisk;
