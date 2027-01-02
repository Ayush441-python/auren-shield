import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { parseAddress } from './helpers.js';

type Args = { address: string; verifier: string };

const grantRiskPass: NewTaskActionFunction<Args> = async ({ address, verifier }, hre) => {
  const contractAddress = parseAddress(address);
  const verifierAddress = parseAddress(verifier);
  const connection = await hre.network.create();
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const txHash = await vault.write.grantRiskPass([verifierAddress]);
  console.log(`Waiting for grantRiskPass transaction ${txHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${txHash} failed.`);
  }
  console.log(`Granted yes/no Risk Pass to verifier ${verifierAddress}.`);
  return receipt;
};

export default grantRiskPass;
