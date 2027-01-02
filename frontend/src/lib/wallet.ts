import {
  type Address,
  type Chain,
  type PublicClient,
  type WalletClient,
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  http,
} from 'viem';

export const bscTestnetChain: Chain = defineChain({
  id: 97,
  name: 'BNB Smart Chain Testnet',
  nativeCurrency: { name: 'Test BNB', symbol: 'tBNB', decimals: 18 },
  rpcUrls: {
    default: { http: ['https://data-seed-prebsc-1-s1.binance.org:8545'] },
  },
  blockExplorers: {
    default: { name: 'BscScan Testnet', url: 'https://testnet.bscscan.com' },
  },
  testnet: true,
});

export const localhostChain: Chain = defineChain({
  id: 31337,
  name: 'Hardhat Local',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: {
    default: { http: ['http://127.0.0.1:8545'] },
  },
  testnet: true,
});

export function getChainById(chainId: number): Chain {
  return chainId === 31337 ? localhostChain : bscTestnetChain;
}

export function getProvider(): EthereumProvider {
  if (!window.ethereum) {
    throw new Error('No browser wallet detected. Install MetaMask or another EIP-1193 wallet to continue.');
  }
  return window.ethereum;
}

export async function connectWallet(): Promise<{
  account: Address;
  chainId: number;
  walletClient: WalletClient;
  publicClient: PublicClient;
}> {
  const provider = getProvider();
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as Address[];
  if (!accounts || accounts.length === 0) {
    throw new Error('No wallet account was authorized.');
  }
  const chainIdHex = (await provider.request({ method: 'eth_chainId' })) as string;
  const chainId = Number.parseInt(chainIdHex, 16);
  const chain = getChainById(chainId);

  const walletClient = createWalletClient({
    account: accounts[0],
    chain,
    transport: custom(provider),
  });

  const publicClient = createPublicClient({
    chain,
    transport: chainId === 97 || chainId === 31337 ? http() : custom(provider),
  });

  return { account: accounts[0], chainId, walletClient, publicClient };
}

export async function switchToBscTestnet(): Promise<void> {
  const provider = getProvider();
  const chainIdHex = `0x${bscTestnetChain.id.toString(16)}`;
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainIdHex }],
    });
  } catch (err) {
    const code = (err as { code?: number })?.code;
    if (code === 4902) {
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: chainIdHex,
            chainName: bscTestnetChain.name,
            nativeCurrency: bscTestnetChain.nativeCurrency,
            rpcUrls: bscTestnetChain.rpcUrls.default.http,
            blockExplorerUrls: ['https://testnet.bscscan.com'],
          },
        ],
      });
      return;
    }
    throw err;
  }
}
