import { bscTestnet as fhevmBscTestnet } from '@fhevm/sdk/chains';
import { createFhevmClient, hasFhevmRuntimeConfig, initFhevmRuntime, setFhevmRuntimeConfig } from '@fhevm/sdk/viem';
import type { Address, Hex, PublicClient, WalletClient } from 'viem';

export type FhevmBrowserClient = ReturnType<typeof createFhevmClient>;

let runtimePromise: Promise<void> | undefined;
let cachedClient: FhevmBrowserClient | undefined;
let cachedChainId: number | undefined;

export function ensureFhevmRuntime(): Promise<void> {
  if (!runtimePromise) {
    if (!hasFhevmRuntimeConfig()) {
      setFhevmRuntimeConfig({
        singleThread: true,
        wasmAssetLoadMode: 'auto',
      });
    }
    runtimePromise = initFhevmRuntime().catch((err: unknown) => {
      runtimePromise = undefined;
      throw err;
    });
  }
  return runtimePromise;
}

export async function getFhevmBrowserClient(publicClient: PublicClient, chainId: number): Promise<FhevmBrowserClient> {
  if (chainId !== 97) {
    throw new Error(
      'Browser-side Zama FHEVM relayer encryption/decryption is configured for BNB Smart Chain Testnet (chain ID 97). Switch networks to encrypt or decrypt via the relayer.',
    );
  }
  await ensureFhevmRuntime();
  if (cachedClient && cachedChainId === chainId) {
    return cachedClient;
  }
  const client = createFhevmClient({
    publicClient,
    chain: fhevmBscTestnet,
  });
  cachedClient = client;
  cachedChainId = chainId;
  return client;
}

export async function encryptHoldingsInBrowser(
  client: FhevmBrowserClient,
  contractAddress: Address,
  userAddress: Address,
  amounts: readonly bigint[],
): Promise<{ encryptedValues: readonly Hex[]; inputProof: Hex }> {
  const result = await client.encryptValues({
    values: amounts.map((value) => ({ type: 'euint64', value })),
    contractAddress,
    userAddress,
  });
  return {
    encryptedValues: result.encryptedValues as readonly Hex[],
    inputProof: result.inputProof as Hex,
  };
}

export async function encryptLimitInBrowser(
  client: FhevmBrowserClient,
  contractAddress: Address,
  userAddress: Address,
  maxLossScaled: bigint,
): Promise<{ encryptedValue: Hex; inputProof: Hex }> {
  const result = await client.encryptValue({
    value: { type: 'euint128', value: maxLossScaled },
    contractAddress,
    userAddress,
  });
  return {
    encryptedValue: result.encryptedValue as Hex,
    inputProof: result.inputProof as Hex,
  };
}

function asBigInt(value: boolean | bigint | number | string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(value);
  if (typeof value === 'string') return BigInt(value);
  return value ? 1n : 0n;
}

function asBool(value: boolean | bigint | number | string): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'number') return value !== 0;
  return value === 'true' || value === '1';
}

export async function decryptHandlesWithWalletPermit(
  client: FhevmBrowserClient,
  walletClient: WalletClient,
  userAddress: Address,
  contractAddress: Address,
  handles: readonly Hex[],
): Promise<{ bigints: bigint[]; bools: boolean[] }> {
  const transportKeyPair = await client.generateTransportKeyPair();
  const startTimestamp = Math.floor(Date.now() / 1000) - 60;
  const durationSeconds = 3600;

  const signedPermit = await client.signLegacyDecryptionPermit({
    contractAddresses: [contractAddress],
    startTimestamp,
    durationSeconds,
    signerAddress: userAddress,
    signer: walletClient,
    transportKeyPair,
  });

  const nonZeroIndices: number[] = [];
  const nonZeroHandles: Hex[] = [];
  handles.forEach((h, i) => {
    if (BigInt(h) !== 0n) {
      nonZeroIndices.push(i);
      nonZeroHandles.push(h);
    }
  });

  const bigints = handles.map(() => 0n);
  const bools = handles.map(() => false);

  if (nonZeroHandles.length === 0) {
    return { bigints, bools };
  }

  const decrypted = await client.decryptValues({
    encryptedValues: nonZeroHandles,
    contractAddress,
    transportKeyPair,
    signedPermit,
  });

  decrypted.forEach((item, idx) => {
    const target = nonZeroIndices[idx];
    bigints[target] = asBigInt(item.value);
    bools[target] = asBool(item.value);
  });

  return { bigints, bools };
}
