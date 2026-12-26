import type { NewTaskActionFunction } from 'hardhat/types/tasks';

import { parseAddress } from './helpers.js';

type Args = { address: string; scenarios: string };

const SCENARIO_COUNT = 3;
const BPS_DENOMINATOR = 10_000;

function parseScenarios(raw: string): number[][] {
  const groups = raw
    .split(';')
    .map((group) => group.trim())
    .filter((group) => group.length > 0);

  if (groups.length !== SCENARIO_COUNT) {
    throw new Error(`Expected ${String(SCENARIO_COUNT)} semicolon-separated scenarios, got ${String(groups.length)}.`);
  }

  return groups.map((group, sIndex) => {
    const parts = group
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) {
      throw new Error(`Scenario ${String(sIndex)} is empty.`);
    }
    return parts.map((part, aIndex) => {
      if (!/^\d+$/.test(part)) {
        throw new Error(
          `Invalid shock '${part}' at scenario ${String(sIndex)}, asset ${String(aIndex)}: expected integer bps.`,
        );
      }
      const value = Number(part);
      if (!Number.isSafeInteger(value) || value > BPS_DENOMINATOR) {
        throw new Error(
          `Shock '${part}' at scenario ${String(sIndex)}, asset ${String(aIndex)} must be between 0 and ${String(BPS_DENOMINATOR)} bps.`,
        );
      }
      return value;
    });
  });
}

const setScenarios: NewTaskActionFunction<Args> = async ({ address, scenarios }, hre) => {
  const contractAddress = parseAddress(address);
  const parsedScenarios = parseScenarios(scenarios);
  const connection = await hre.network.create();
  const vault = await connection.viem.getContractAt('AurenShieldVault', contractAddress);

  const assetCount = Number(await vault.read.assetCount());
  for (let s = 0; s < parsedScenarios.length; s++) {
    if (parsedScenarios[s].length !== assetCount) {
      throw new Error(
        `Scenario ${String(s)} has ${String(parsedScenarios[s].length)} values; expected ${String(assetCount)}.`,
      );
    }
  }

  const transactionHash = await vault.write.setScenarios([parsedScenarios]);
  console.log(`Waiting for transaction ${transactionHash}...`);
  const publicClient = await connection.viem.getPublicClient();
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transactionHash });
  if (receipt.status !== 'success') {
    throw new Error(`Transaction ${transactionHash} failed.`);
  }
  console.log(`Updated ${String(SCENARIO_COUNT)} stress-test scenarios on AurenShieldVault.`);
  return receipt;
};

export default setScenarios;
