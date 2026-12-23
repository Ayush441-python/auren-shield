import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { firstWallet, parseAddress } from './helpers.js';

type Args = { address: string; account: string };

const decryptHoldings: NewTaskActionFunction<Args> = async ({ address, account }, hre) => {
  const contractAddress = parseAddress(address);
  const connection = await hre.network.create();
  const wallet = await firstWallet(connection);
  const targetAccount = account.length > 0 ? parseAddress(account) : wallet.account.address;
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const symbols = await vault.read.getAssetSymbols();
  const handles = await vault.read.getHoldings([targetAccount]);
  const results: Record<string, string> = {};

  for (let i = 0; i < symbols.length; i++) {
    const symbol = symbols[i];
    const handle = handles[i];
    if (BigInt(handle) === 0n) {
      results[symbol] = '0';
      continue;
    }
    const clear = await connection.fhevm.helpers.decryptUint64({
      euint64: handle,
      contractAddress,
      userAddress: wallet.account.address,
    });
    results[symbol] = clear.toString();
  }

  console.log(`Holdings for ${targetAccount}:`);
  for (const [symbol, amount] of Object.entries(results)) {
    console.log(`  ${symbol}: ${amount}`);
  }
  return results;
};

export default decryptHoldings;
