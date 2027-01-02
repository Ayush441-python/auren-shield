import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { firstWallet, parseAddress } from './helpers.js';

type Args = { address: string; owner: string; verifierIndex: number };

const verifyRiskPass: NewTaskActionFunction<Args> = async ({ address, owner, verifierIndex }, hre) => {
  const contractAddress = parseAddress(address);
  const ownerAddress = parseAddress(owner);
  const connection = await hre.network.create();
  const wallets = await connection.viem.getWalletClients();
  const verifier =
    verifierIndex >= 0 && verifierIndex < wallets.length ? wallets[verifierIndex] : await firstWallet(connection);
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const [resultHandle, grantedAt, active] = await vault.read.getRiskPass([ownerAddress, verifier.account.address]);
  if (!active || BigInt(resultHandle) === 0n) {
    console.log(`No active Risk Pass found from ${ownerAddress} for verifier ${verifier.account.address}.`);
    return { active: false };
  }

  const isWithinLimit = await connection.fhevm.helpers.decryptBool({
    ebool: resultHandle,
    contractAddress,
    userAddress: verifier.account.address,
  });

  console.log(
    `Risk Pass for owner ${ownerAddress} (verifier ${verifier.account.address}, grantedAt ${grantedAt.toString()}):`,
  );
  console.log(`  Under limit: ${isWithinLimit ? 'YES' : 'NO'}`);
  return { active: true, isWithinLimit, grantedAt: grantedAt.toString() };
};

export default verifyRiskPass;
