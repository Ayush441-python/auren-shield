import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { type Address, type Hex, type PublicClient, type WalletClient, getAddress, isAddress } from 'viem';

import deployments from './config/deployments.json';
import { AUREN_SHIELD_VAULT_ABI } from './config/vaultAbi.ts';
import {
  decryptHandlesWithWalletPermit,
  encryptHoldingsInBrowser,
  encryptLimitInBrowser,
  getFhevmBrowserClient,
} from './lib/fhevm.ts';
import {
  DEFAULT_SCENARIOS,
  MAX_UINT64,
  SCENARIO_LABELS,
  explorerAddressUrl,
  explorerTxUrl,
  formatPercent,
  formatScaledUsd,
  formatTimestamp,
  parseNonNegativeUint,
  parsePositivePriceToScaled,
  parseUsdToScaled,
  shortenAddress,
  toPlainError,
} from './lib/format.ts';
import { connectWallet, switchToBscTestnet } from './lib/wallet.ts';

type TabKey = 'submit' | 'dashboard' | 'risk-pass' | 'admin';

type VaultSnapshot = {
  owner: Address;
  symbols: string[];
  prices: bigint[];
  pricesSet: boolean;
  scenariosSet: boolean;
  scenarios: number[][];
  concentrationThresholdBps: number;
  hasHoldings: boolean;
  holdingsUpdatedAt: bigint;
  hasRiskReport: boolean;
  hasLimit: boolean;
  hasLimitCheck: boolean;
  hasConcentrationCheck: boolean;
};

type DecryptedDashboard = {
  holdings: bigint[];
  portfolioValue: bigint;
  stressLosses: bigint[];
  isConcentrated: boolean;
  concentrationThresholdBps: number;
  hasLimitCheck: boolean;
  isWithinLimit: boolean;
  computedAt: bigint;
  adHocConcentration?: { isConcentrated: boolean; thresholdBps: number; checkedAt: bigint };
};

type RiskPassView = {
  active: boolean;
  grantedAt: bigint;
  isWithinLimit: boolean;
};

type BannerState = {
  kind: 'info' | 'success' | 'error' | 'warning';
  message: string;
  txHash?: string;
};

const STORAGE_KEY = 'auren_shield_vault_address';

function resolveInitialVaultAddress(): string {
  const fromQuery = new URLSearchParams(window.location.search).get('vault');
  if (fromQuery && isAddress(fromQuery)) return getAddress(fromQuery);
  const fromStorage = window.localStorage.getItem(STORAGE_KEY);
  if (fromStorage && isAddress(fromStorage)) return getAddress(fromStorage);
  const fromEnv = import.meta.env.VITE_VAULT_ADDRESS as string | undefined;
  if (fromEnv && isAddress(fromEnv)) return getAddress(fromEnv);
  if (deployments.bscTestnetVault && isAddress(deployments.bscTestnetVault)) {
    return getAddress(deployments.bscTestnetVault);
  }
  return '';
}

export default function App() {
  const [account, setAccount] = useState<Address>();
  const [chainId, setChainId] = useState<number>();
  const [publicClient, setPublicClient] = useState<PublicClient>();
  const [walletClient, setWalletClient] = useState<WalletClient>();

  const [vaultInput, setVaultInput] = useState<string>(resolveInitialVaultAddress);
  const [activeVault, setActiveVault] = useState<Address | undefined>(() => {
    const initial = resolveInitialVaultAddress();
    return isAddress(initial) ? getAddress(initial) : undefined;
  });

  const [snapshot, setSnapshot] = useState<VaultSnapshot>();
  const [activeTab, setActiveTab] = useState<TabKey>('submit');
  const [banner, setBanner] = useState<BannerState>();
  const [busyStep, setBusyStep] = useState<string>();

  // Holdings form state
  const [holdingInputs, setHoldingInputs] = useState<string[]>([]);

  // Dashboard state
  const [limitUsdInput, setLimitUsdInput] = useState<string>('1000');
  const [concThresholdInput, setConcThresholdInput] = useState<string>('40');
  const [decrypted, setDecrypted] = useState<DecryptedDashboard>();

  // Risk pass state
  const [grantVerifierInput, setGrantVerifierInput] = useState<string>('');
  const [checkOwnerInput, setCheckOwnerInput] = useState<string>('');
  const [riskPassView, setRiskPassView] = useState<RiskPassView>();

  // Admin state
  const [priceInputs, setPriceInputs] = useState<string[]>([]);
  const [scenarioInputs, setScenarioInputs] = useState<string[][]>([]);
  const [defaultConcInput, setDefaultConcInput] = useState<string>('40');

  const isOwner = useMemo(() => {
    if (!account || !snapshot) return false;
    return account.toLowerCase() === snapshot.owner.toLowerCase();
  }, [account, snapshot]);

  const isBscTestnet = chainId === 97;

  const loadSnapshot = useCallback(async (client: PublicClient, vaultAddress: Address, userAddress?: Address) => {
    const [owner, symbols, prices, pricesSet, scenariosSet, scenarios, concentrationThresholdBps] = (await Promise.all([
      client.readContract({ address: vaultAddress, abi: AUREN_SHIELD_VAULT_ABI, functionName: 'owner' }),
      client.readContract({ address: vaultAddress, abi: AUREN_SHIELD_VAULT_ABI, functionName: 'getAssetSymbols' }),
      client.readContract({ address: vaultAddress, abi: AUREN_SHIELD_VAULT_ABI, functionName: 'getPrices' }),
      client.readContract({ address: vaultAddress, abi: AUREN_SHIELD_VAULT_ABI, functionName: 'pricesSet' }),
      client.readContract({ address: vaultAddress, abi: AUREN_SHIELD_VAULT_ABI, functionName: 'scenariosSet' }),
      client.readContract({ address: vaultAddress, abi: AUREN_SHIELD_VAULT_ABI, functionName: 'getScenarios' }),
      client.readContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'concentrationThresholdBps',
      }),
    ])) as [Address, string[], bigint[], boolean, boolean, number[][], number];

    let hasHoldings = false;
    let holdingsUpdatedAt = 0n;
    let hasRiskReport = false;
    let hasLimit = false;
    let hasLimitCheck = false;
    let hasConcentrationCheck = false;

    if (userAddress) {
      [hasHoldings, holdingsUpdatedAt, hasRiskReport, hasLimit, hasLimitCheck, hasConcentrationCheck] =
        (await Promise.all([
          client.readContract({
            address: vaultAddress,
            abi: AUREN_SHIELD_VAULT_ABI,
            functionName: 'hasHoldings',
            args: [userAddress],
          }),
          client.readContract({
            address: vaultAddress,
            abi: AUREN_SHIELD_VAULT_ABI,
            functionName: 'holdingsUpdatedAt',
            args: [userAddress],
          }),
          client.readContract({
            address: vaultAddress,
            abi: AUREN_SHIELD_VAULT_ABI,
            functionName: 'hasRiskReport',
            args: [userAddress],
          }),
          client.readContract({
            address: vaultAddress,
            abi: AUREN_SHIELD_VAULT_ABI,
            functionName: 'hasLimit',
            args: [userAddress],
          }),
          client.readContract({
            address: vaultAddress,
            abi: AUREN_SHIELD_VAULT_ABI,
            functionName: 'hasLimitCheck',
            args: [userAddress],
          }),
          client.readContract({
            address: vaultAddress,
            abi: AUREN_SHIELD_VAULT_ABI,
            functionName: 'hasConcentrationCheck',
            args: [userAddress],
          }),
        ])) as [boolean, bigint, boolean, boolean, boolean, boolean];
    }

    setSnapshot({
      owner,
      symbols: [...symbols],
      prices: [...prices],
      pricesSet,
      scenariosSet,
      scenarios: scenarios.map((row) => [...row]),
      concentrationThresholdBps: Number(concentrationThresholdBps),
      hasHoldings,
      holdingsUpdatedAt,
      hasRiskReport,
      hasLimit,
      hasLimitCheck,
      hasConcentrationCheck,
    });

    setHoldingInputs((prev) => (prev.length === symbols.length ? prev : symbols.map(() => '0')));
    setPriceInputs((prev) =>
      prev.length === symbols.length ? prev : prices.map((p) => (p > 0n ? (Number(p) / 1_000_000).toString() : '')),
    );
    setScenarioInputs((prev) => {
      if (prev.length === 3 && prev[0]?.length === symbols.length) return prev;
      return [0, 1, 2].map((s) => {
        const existing = scenarios[s];
        if (existing && existing.length === symbols.length) {
          return existing.map((bps) => (Number(bps) / 100).toString());
        }
        const fallback = DEFAULT_SCENARIOS[s];
        return symbols.map((_, i) => ((fallback[i] ?? 2000) / 100).toString());
      });
    });
    setDefaultConcInput((Number(concentrationThresholdBps) / 100).toString());
  }, []);

  const handleConnect = useCallback(async () => {
    try {
      setBanner(undefined);
      setBusyStep('Connecting wallet...');
      const session = await connectWallet();
      setAccount(session.account);
      setChainId(session.chainId);
      setPublicClient(session.publicClient);
      setWalletClient(session.walletClient);
      setDecrypted(undefined);
      setRiskPassView(undefined);
      if (activeVault) {
        await loadSnapshot(session.publicClient, activeVault, session.account);
      }
      if (session.chainId !== 97) {
        setBanner({
          kind: 'warning',
          message: `Connected on chain ${String(session.chainId)}. Switch to BNB Smart Chain Testnet (97) for live Zama FHEVM relayer encryption and decryption.`,
        });
      }
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  }, [activeVault, loadSnapshot]);

  const handleSwitchNetwork = useCallback(async () => {
    try {
      setBanner(undefined);
      setBusyStep('Switching to BNB Smart Chain Testnet (97)...');
      await switchToBscTestnet();
      const session = await connectWallet();
      setAccount(session.account);
      setChainId(session.chainId);
      setPublicClient(session.publicClient);
      setWalletClient(session.walletClient);
      if (activeVault) {
        await loadSnapshot(session.publicClient, activeVault, session.account);
      }
      setBanner({ kind: 'success', message: 'Connected to BNB Smart Chain Testnet (chain ID 97).' });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  }, [activeVault, loadSnapshot]);

  const handleLoadVault = useCallback(
    async (e?: FormEvent) => {
      e?.preventDefault();
      if (!isAddress(vaultInput.trim())) {
        setBanner({ kind: 'error', message: 'Enter a valid AurenShieldVault contract address (0x...).' });
        return;
      }
      const checksummed = getAddress(vaultInput.trim());
      setActiveVault(checksummed);
      setVaultInput(checksummed);
      window.localStorage.setItem(STORAGE_KEY, checksummed);
      setDecrypted(undefined);
      setRiskPassView(undefined);
      setHoldingInputs([]);
      setPriceInputs([]);
      setScenarioInputs([]);

      if (publicClient) {
        try {
          setBusyStep('Loading vault metadata...');
          await loadSnapshot(publicClient, checksummed, account);
          setBanner({ kind: 'info', message: `Loaded AurenShieldVault at ${shortenAddress(checksummed)}.` });
        } catch (err) {
          setSnapshot(undefined);
          setBanner({ kind: 'error', message: toPlainError(err) });
        } finally {
          setBusyStep(undefined);
        }
      }
    },
    [account, loadSnapshot, publicClient, vaultInput],
  );

  useEffect(() => {
    const provider = window.ethereum;
    if (!provider?.on || !provider.removeListener) return;
    const onAccountsChanged = () => {
      setDecrypted(undefined);
      setRiskPassView(undefined);
      void handleConnect();
    };
    const onChainChanged = () => {
      setDecrypted(undefined);
      setRiskPassView(undefined);
      void handleConnect();
    };
    provider.on('accountsChanged', onAccountsChanged);
    provider.on('chainChanged', onChainChanged);
    return () => {
      provider.removeListener?.('accountsChanged', onAccountsChanged);
      provider.removeListener?.('chainChanged', onChainChanged);
    };
  }, [handleConnect]);

  const requireReady = () => {
    if (!account || !publicClient || !walletClient || chainId === undefined) {
      throw new Error('Connect your wallet first.');
    }
    if (!activeVault) {
      throw new Error('Enter and load a deployed AurenShieldVault address first.');
    }
    return { account, publicClient, walletClient, chainId, vaultAddress: activeVault };
  };

  const handleSubmitHoldings = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { account: user, publicClient: pub, walletClient: wal, chainId: cid, vaultAddress } = requireReady();
      if (!snapshot) throw new Error('Load vault metadata first.');

      const amounts = snapshot.symbols.map((sym, i) =>
        parseNonNegativeUint(holdingInputs[i] ?? '0', MAX_UINT64, `${sym} amount`),
      );

      setBanner(undefined);
      setBusyStep('1/4 Initializing Zama FHEVM runtime in your browser...');
      const fhevm = await getFhevmBrowserClient(pub, cid);

      setBusyStep('2/4 Encrypting holdings locally & generating ZK input proof...');
      const encrypted = await encryptHoldingsInBrowser(fhevm, vaultAddress, user, amounts);

      setBusyStep('3/4 Waiting for wallet confirmation (submitHoldings)...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'submitHoldings',
        args: [encrypted.encryptedValues, encrypted.inputProof],
        account: user,
        chain: wal.chain,
      });

      setBusyStep('4/4 Confirming transaction onchain...');
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setDecrypted(undefined);
      setBanner({
        kind: 'success',
        message: 'Encrypted holdings stored onchain. Plaintext quantities never left your browser.',
        txHash,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleSetLimit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { account: user, publicClient: pub, walletClient: wal, chainId: cid, vaultAddress } = requireReady();
      const maxLossScaled = parseUsdToScaled(limitUsdInput, 'Max stress-test loss limit');

      setBanner(undefined);
      setBusyStep('1/3 Initializing Zama FHEVM runtime...');
      const fhevm = await getFhevmBrowserClient(pub, cid);

      setBusyStep('2/3 Encrypting risk limit locally...');
      const encrypted = await encryptLimitInBrowser(fhevm, vaultAddress, user, maxLossScaled);

      setBusyStep('3/3 Submitting encrypted limit onchain...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'setLimit',
        args: [encrypted.encryptedValue, encrypted.inputProof],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setDecrypted(undefined);
      setBanner({
        kind: 'success',
        message: 'Encrypted risk limit updated. Re-decrypt below to view your updated status.',
        txHash,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleComputeRisk = async () => {
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      setBanner(undefined);
      setBusyStep('Running encrypted computeRisk() onchain (FHE takes a few seconds)...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'computeRisk',
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setDecrypted(undefined);
      setBanner({
        kind: 'success',
        message: 'Encrypted portfolio value, 3 stress-test losses, and concentration computed. Decrypt below to view.',
        txHash,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleCheckConcentration = async () => {
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      const pct = Number(concThresholdInput);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw new Error('Concentration threshold must be a percentage between 0 and 100.');
      }
      const thresholdBps = Math.round(pct * 100);
      setBanner(undefined);
      setBusyStep(`Running encrypted concentration check (> ${String(pct)}%)...`);
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'checkConcentration',
        args: [thresholdBps],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setBanner({
        kind: 'success',
        message: `Encrypted concentration check (> ${String(pct)}%) recorded. Click Decrypt My Portfolio & Risk to view.`,
        txHash,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleDecryptDashboard = async () => {
    try {
      const { account: user, publicClient: pub, walletClient: wal, chainId: cid, vaultAddress } = requireReady();
      if (!snapshot) throw new Error('Load vault metadata first.');

      setBanner(undefined);
      setBusyStep('1/3 Reading encrypted handles from chain...');
      const holdingHandles = (await pub.readContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'getHoldings',
        args: [user],
      })) as Hex[];

      const [valueHandle, stressHandles, concHandle, thresholdBps, computedAt] = (await pub.readContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'getRiskReport',
        args: [user],
      })) as [Hex, readonly [Hex, Hex, Hex], Hex, number, bigint];

      const [limitCheckHandle] = (await pub.readContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'getLimitCheck',
        args: [user],
      })) as [Hex, bigint];

      const [adHocConcHandle, adHocThreshold, adHocCheckedAt] = (await pub.readContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'getConcentrationResult',
        args: [user],
      })) as [Hex, number, bigint];

      const allHandles: Hex[] = [
        ...holdingHandles,
        valueHandle,
        stressHandles[0],
        stressHandles[1],
        stressHandles[2],
        concHandle,
        limitCheckHandle,
        adHocConcHandle,
      ];

      setBusyStep('2/3 Initializing Zama FHEVM runtime & signing EIP-712 decryption permit...');
      const fhevm = await getFhevmBrowserClient(pub, cid);

      setBusyStep('3/3 Decrypting values privately in your browser...');
      const { bigints, bools } = await decryptHandlesWithWalletPermit(fhevm, wal, user, vaultAddress, allHandles);

      const n = holdingHandles.length;
      setDecrypted({
        holdings: bigints.slice(0, n),
        portfolioValue: bigints[n],
        stressLosses: bigints.slice(n + 1, n + 4),
        isConcentrated: bools[n + 4],
        concentrationThresholdBps: Number(thresholdBps),
        hasLimitCheck: snapshot.hasLimitCheck && BigInt(limitCheckHandle) !== 0n,
        isWithinLimit: bools[n + 5],
        computedAt,
        adHocConcentration:
          snapshot.hasConcentrationCheck && BigInt(adHocConcHandle) !== 0n
            ? { isConcentrated: bools[n + 6], thresholdBps: Number(adHocThreshold), checkedAt: adHocCheckedAt }
            : undefined,
      });

      setBanner({ kind: 'success', message: 'Decryption complete — visible only in your browser.' });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleGrantRiskPass = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      if (!isAddress(grantVerifierInput.trim())) {
        throw new Error('Enter a valid verifier address (0x...).');
      }
      const verifier = getAddress(grantVerifierInput.trim());
      setBanner(undefined);
      setBusyStep('Granting yes/no Risk Pass onchain...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'grantRiskPass',
        args: [verifier],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      setBanner({
        kind: 'success',
        message: `Risk Pass granted to ${shortenAddress(verifier)}. They can decrypt ONLY the YES/NO limit status.`,
        txHash,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleRevokeRiskPass = async () => {
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      if (!isAddress(grantVerifierInput.trim())) {
        throw new Error('Enter a valid verifier address (0x...).');
      }
      const verifier = getAddress(grantVerifierInput.trim());
      setBanner(undefined);
      setBusyStep('Marking Risk Pass inactive...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'revokeRiskPass',
        args: [verifier],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      setBanner({
        kind: 'info',
        message: `Risk Pass for ${shortenAddress(verifier)} marked inactive in the registry.`,
        txHash,
      });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleVerifyRiskPass = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { account: verifier, publicClient: pub, walletClient: wal, chainId: cid, vaultAddress } = requireReady();
      if (!isAddress(checkOwnerInput.trim())) {
        throw new Error('Enter a valid portfolio owner address (0x...).');
      }
      const ownerAddr = getAddress(checkOwnerInput.trim());
      setBanner(undefined);
      setRiskPassView(undefined);
      setBusyStep('Reading Risk Pass grant...');
      const [resultHandle, grantedAt, active] = (await pub.readContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'getRiskPass',
        args: [ownerAddr, verifier],
      })) as [Hex, bigint, boolean];

      if (!active || BigInt(resultHandle) === 0n) {
        setRiskPassView({ active: false, grantedAt: 0n, isWithinLimit: false });
        setBanner({
          kind: 'warning',
          message: `No active Risk Pass found from ${shortenAddress(ownerAddr)} for your wallet.`,
        });
        return;
      }

      setBusyStep('Decrypting YES/NO Risk Pass via Zama relayer...');
      const fhevm = await getFhevmBrowserClient(pub, cid);
      const { bools } = await decryptHandlesWithWalletPermit(fhevm, wal, verifier, vaultAddress, [resultHandle]);
      setRiskPassView({ active: true, grantedAt, isWithinLimit: bools[0] });
      setBanner({ kind: 'success', message: 'Risk Pass verified privately — no portfolio details exposed.' });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleSetPrices = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      if (!snapshot) throw new Error('Load vault metadata first.');
      const prices = snapshot.symbols.map((sym, i) => parsePositivePriceToScaled(priceInputs[i] ?? '', `${sym} price`));
      setBanner(undefined);
      setBusyStep('Updating public asset prices...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'setPrices',
        args: [prices],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setBanner({ kind: 'success', message: 'Public asset prices updated onchain.', txHash });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleSetScenarios = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      if (!snapshot) throw new Error('Load vault metadata first.');
      const parsed = [0, 1, 2].map((s) =>
        snapshot.symbols.map((sym, i) => {
          const pct = Number(scenarioInputs[s]?.[i] ?? '');
          if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
            throw new Error(`Scenario ${String(s + 1)} ${sym} shock must be between 0% and 100%.`);
          }
          return Math.round(pct * 100);
        }),
      );
      setBanner(undefined);
      setBusyStep('Updating stress-test scenarios...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'setScenarios',
        args: [parsed],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setBanner({ kind: 'success', message: 'Three stress-test scenarios saved onchain.', txHash });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const handleSetDefaultConc = async () => {
    try {
      const { account: user, publicClient: pub, walletClient: wal, vaultAddress } = requireReady();
      const pct = Number(defaultConcInput);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        throw new Error('Default concentration threshold must be between 0% and 100%.');
      }
      setBanner(undefined);
      setBusyStep('Updating default concentration threshold...');
      const txHash = await wal.writeContract({
        address: vaultAddress,
        abi: AUREN_SHIELD_VAULT_ABI,
        functionName: 'setConcentrationThreshold',
        args: [Math.round(pct * 100)],
        account: user,
        chain: wal.chain,
      });
      await pub.waitForTransactionReceipt({ hash: txHash });
      await loadSnapshot(pub, vaultAddress, user);
      setBanner({ kind: 'success', message: `Default concentration threshold set to ${String(pct)}%.`, txHash });
    } catch (err) {
      setBanner({ kind: 'error', message: toPlainError(err) });
    } finally {
      setBusyStep(undefined);
    }
  };

  const loadDemoAmounts = () => {
    if (!snapshot) return;
    const preset = ['10', '4', '2', '5', '3'];
    setHoldingInputs(snapshot.symbols.map((_, i) => preset[i] ?? '1'));
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <h1>AUREN Shield</h1>
            <p>Private Portfolio Risk Engine · Zama FHEVM</p>
          </div>
        </div>
        <div className="wallet-controls">
          {chainId !== undefined && (
            <span className={`pill ${isBscTestnet ? 'pill-blue' : 'pill-amber'}`}>
              {isBscTestnet ? 'BNB Testnet (97)' : `Chain ${String(chainId)}`}
            </span>
          )}
          {account && !isBscTestnet && (
            <button
              type="button"
              className="btn"
              onClick={() => void handleSwitchNetwork()}
              disabled={Boolean(busyStep)}
            >
              Switch to BNB Testnet
            </button>
          )}
          {account ? (
            <span className="pill pill-green">{shortenAddress(account)}</span>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleConnect()}
              disabled={Boolean(busyStep)}
            >
              Connect Wallet
            </button>
          )}
        </div>
      </header>

      <section className="hero">
        <h2>Know your risk. Prove your risk. Never reveal your portfolio.</h2>
        <p>
          Positions are encrypted in your browser with Zama FHEVM before touching BNB Chain. Prices stay public; your
          holdings, value, stress-test losses, and risk limit remain encrypted.
        </p>
      </section>

      <form className="config-bar" onSubmit={(e) => void handleLoadVault(e)}>
        <div className="field field-grow">
          <label htmlFor="vault-address">AurenShieldVault Contract Address</label>
          <input
            id="vault-address"
            className="input input-mono"
            placeholder="0x... (paste deployed BNB Testnet vault address)"
            value={vaultInput}
            onChange={(e) => setVaultInput(e.target.value)}
          />
        </div>
        <button type="submit" className="btn" disabled={Boolean(busyStep)}>
          Load Vault
        </button>
        {activeVault && chainId !== undefined && explorerAddressUrl(chainId, activeVault) && (
          <a className="btn btn-ghost" href={explorerAddressUrl(chainId, activeVault)} target="_blank" rel="noreferrer">
            View on BscScan
          </a>
        )}
      </form>

      {busyStep && <div className="banner banner-info">{busyStep}</div>}
      {banner && (
        <div className={`banner banner-${banner.kind}`}>
          {banner.message}
          {banner.txHash && chainId !== undefined && explorerTxUrl(chainId, banner.txHash) && (
            <>
              {' '}
              <a href={explorerTxUrl(chainId, banner.txHash)} target="_blank" rel="noreferrer">
                View tx ↗
              </a>
            </>
          )}
        </div>
      )}

      {snapshot && (
        <div className="actions-row" style={{ marginBottom: 18 }}>
          <span className={`pill ${snapshot.pricesSet ? 'pill-green' : 'pill-amber'}`}>
            Prices: {snapshot.pricesSet ? 'Configured' : 'Not set'}
          </span>
          <span className={`pill ${snapshot.scenariosSet ? 'pill-green' : 'pill-amber'}`}>
            Scenarios: {snapshot.scenariosSet ? 'Configured' : 'Not set'}
          </span>
          <span className={`pill ${snapshot.hasHoldings ? 'pill-blue' : ''}`}>
            Holdings: {snapshot.hasHoldings ? `Submitted (${formatTimestamp(snapshot.holdingsUpdatedAt)})` : 'None'}
          </span>
          <span className={`pill ${snapshot.hasRiskReport ? 'pill-blue' : ''}`}>
            Risk Report: {snapshot.hasRiskReport ? 'Ready' : 'Not computed'}
          </span>
          <span className={`pill ${snapshot.hasLimit ? 'pill-blue' : ''}`}>
            Risk Limit: {snapshot.hasLimit ? 'Encrypted' : 'Not set'}
          </span>
        </div>
      )}

      <nav className="tabs" role="tablist">
        <button
          type="button"
          className={`tab ${activeTab === 'submit' ? 'tab-active' : ''}`}
          onClick={() => setActiveTab('submit')}
        >
          Submit Holdings
        </button>
        <button
          type="button"
          className={`tab ${activeTab === 'dashboard' ? 'tab-active' : ''}`}
          onClick={() => setActiveTab('dashboard')}
        >
          Owner Dashboard
        </button>
        <button
          type="button"
          className={`tab ${activeTab === 'risk-pass' ? 'tab-active' : ''}`}
          onClick={() => setActiveTab('risk-pass')}
        >
          Risk Pass
        </button>
        {isOwner && (
          <button
            type="button"
            className={`tab ${activeTab === 'admin' ? 'tab-active' : ''}`}
            onClick={() => setActiveTab('admin')}
          >
            Vault Setup (Owner)
          </button>
        )}
      </nav>

      {activeTab === 'submit' && (
        <section className="card">
          <div className="card-header">
            <h3>Encrypt & Submit Holdings</h3>
            <button type="button" className="btn btn-ghost" onClick={loadDemoAmounts} disabled={!snapshot}>
              Load demo amounts
            </button>
          </div>
          <p className="card-subtitle">
            Each quantity is encrypted locally as an <code>euint64</code> ciphertext with a batched ZK input proof bound
            to your wallet. Nobody — including node operators or block explorers — can read your positions.
          </p>

          {!snapshot ? (
            <p className="muted">Connect your wallet and load a deployed AurenShieldVault address to get started.</p>
          ) : (
            <form onSubmit={(e) => void handleSubmitHoldings(e)}>
              <div className="asset-grid">
                {snapshot.symbols.map((symbol, index) => (
                  <div className="asset-box" key={symbol}>
                    <div className="asset-box-top">
                      <span className="asset-symbol">{symbol}</span>
                      <span className="asset-price">
                        {snapshot.prices[index] > 0n ? formatScaledUsd(snapshot.prices[index]) : 'No price'}
                      </span>
                    </div>
                    <input
                      className="input"
                      type="text"
                      inputMode="numeric"
                      aria-label={`${symbol} shares`}
                      placeholder="0"
                      value={holdingInputs[index] ?? '0'}
                      onChange={(e) =>
                        setHoldingInputs((prev) => prev.map((v, idx) => (idx === index ? e.target.value : v)))
                      }
                    />
                  </div>
                ))}
              </div>
              <div className="actions-row">
                <button type="submit" className="btn btn-primary" disabled={Boolean(busyStep) || !account}>
                  Encrypt & Submit Holdings
                </button>
                <span className="muted">
                  Only your wallet can decrypt your submitted balances via EIP-712 permit signature.
                </span>
              </div>
            </form>
          )}
        </section>
      )}

      {activeTab === 'dashboard' && (
        <>
          <div className="two-col">
            <section className="card">
              <h3>1. Set Encrypted Risk Limit</h3>
              <p className="card-subtitle">
                Max acceptable loss across all three stress-test scenarios (encrypted as <code>euint128</code>).
              </p>
              <form onSubmit={(e) => void handleSetLimit(e)} className="actions-row">
                <div className="field field-grow">
                  <label htmlFor="limit-usd">Max Stress Loss (USD)</label>
                  <input
                    id="limit-usd"
                    className="input"
                    value={limitUsdInput}
                    onChange={(e) => setLimitUsdInput(e.target.value)}
                    placeholder="1000"
                  />
                </div>
                <button type="submit" className="btn" disabled={Boolean(busyStep) || !snapshot || !account}>
                  Save Limit
                </button>
              </form>
            </section>

            <section className="card">
              <h3>2. Compute Encrypted Risk</h3>
              <p className="card-subtitle">
                Runs valuation, 3 stress-test losses, concentration check (default &gt;{' '}
                {snapshot ? `${String(snapshot.concentrationThresholdBps / 100)}%` : '40%'}), and limit check onchain.
              </p>
              <div className="actions-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleComputeRisk()}
                  disabled={
                    Boolean(busyStep) || !snapshot?.hasHoldings || !snapshot?.pricesSet || !snapshot?.scenariosSet
                  }
                >
                  Run computeRisk()
                </button>
              </div>
              <div className="actions-row" style={{ marginTop: 14 }}>
                <div className="field" style={{ width: 130 }}>
                  <label htmlFor="conc-pct">Custom Threshold %</label>
                  <input
                    id="conc-pct"
                    className="input"
                    value={concThresholdInput}
                    onChange={(e) => setConcThresholdInput(e.target.value)}
                    placeholder="40"
                  />
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleCheckConcentration()}
                  disabled={Boolean(busyStep) || !snapshot?.hasHoldings || !snapshot?.pricesSet}
                >
                  Check Concentration
                </button>
              </div>
            </section>
          </div>

          <section className="card">
            <div className="card-header">
              <div>
                <h3>3. Owner Decryption Dashboard</h3>
                <p className="muted" style={{ margin: '4px 0 0' }}>
                  Your eyes only — decrypts portfolio value, stress-test losses, concentration, holdings, and limit
                  status in your browser.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleDecryptDashboard()}
                disabled={Boolean(busyStep) || !snapshot?.hasRiskReport}
              >
                Decrypt My Portfolio & Risk
              </button>
            </div>

            {!decrypted ? (
              <p className="muted">
                {snapshot?.hasRiskReport
                  ? 'Click "Decrypt My Portfolio & Risk" and sign the EIP-712 permit in your wallet to view your private numbers.'
                  : 'Submit holdings, then run computeRisk() to generate your encrypted risk report.'}
              </p>
            ) : (
              <>
                <div className="metrics-grid">
                  <div className="metric-card">
                    <div className="metric-label">Portfolio Value</div>
                    <div className="metric-value">{formatScaledUsd(decrypted.portfolioValue)}</div>
                    <div className="metric-note">Computed {formatTimestamp(decrypted.computedAt)}</div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">Concentration Check</div>
                    <div
                      className="metric-value"
                      style={{ color: decrypted.isConcentrated ? 'var(--warning)' : 'var(--success)' }}
                    >
                      {decrypted.isConcentrated ? 'CONCENTRATED' : 'DIVERSIFIED'}
                    </div>
                    <div className="metric-note">
                      Single asset &gt; {String(decrypted.concentrationThresholdBps / 100)}%
                      {decrypted.adHocConcentration &&
                        decrypted.adHocConcentration.thresholdBps !== decrypted.concentrationThresholdBps && (
                          <>
                            {' · '}Latest check (&gt; {String(decrypted.adHocConcentration.thresholdBps / 100)}%):{' '}
                            {decrypted.adHocConcentration.isConcentrated ? 'YES' : 'NO'}
                          </>
                        )}
                    </div>
                  </div>
                  <div className="metric-card">
                    <div className="metric-label">Risk Limit Status</div>
                    <div
                      className="metric-value"
                      style={{
                        color: !decrypted.hasLimitCheck
                          ? 'var(--text-muted)'
                          : decrypted.isWithinLimit
                            ? 'var(--success)'
                            : 'var(--danger)',
                      }}
                    >
                      {!decrypted.hasLimitCheck ? 'NOT SET' : decrypted.isWithinLimit ? 'UNDER LIMIT' : 'OVER LIMIT'}
                    </div>
                    <div className="metric-note">Evaluated across all 3 stress scenarios</div>
                  </div>
                </div>

                <h3 style={{ marginBottom: 8 }}>Stress-Test Losses</h3>
                <div className="stress-list">
                  {decrypted.stressLosses.map((loss, idx) => {
                    const totalNum = Number(decrypted.portfolioValue);
                    const lossNum = Number(loss);
                    const pctNum = totalNum > 0 ? Math.min(100, (lossNum / totalNum) * 100) : 0;
                    return (
                      <div className="stress-row" key={SCENARIO_LABELS[idx]}>
                        <div className="stress-row-top">
                          <span>{SCENARIO_LABELS[idx]}</span>
                          <strong>
                            -{formatScaledUsd(loss)} ({formatPercent(lossNum, totalNum)})
                          </strong>
                        </div>
                        <div className="bar-track">
                          <div className="bar-fill" style={{ width: `${pctNum.toFixed(1)}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {snapshot && (
                  <>
                    <h3 style={{ margin: '22px 0 8px' }}>Decrypted Positions</h3>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Asset</th>
                          <th>Shares</th>
                          <th>Public Price</th>
                          <th>Value</th>
                          <th>Weight</th>
                        </tr>
                      </thead>
                      <tbody>
                        {snapshot.symbols.map((symbol, idx) => {
                          const qty = decrypted.holdings[idx] ?? 0n;
                          const price = snapshot.prices[idx] ?? 0n;
                          const value = qty * price;
                          return (
                            <tr key={symbol}>
                              <td>
                                <strong>{symbol}</strong>
                              </td>
                              <td>{qty.toString()}</td>
                              <td>{formatScaledUsd(price)}</td>
                              <td>{formatScaledUsd(value)}</td>
                              <td>{formatPercent(Number(value), Number(decrypted.portfolioValue))}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </>
                )}
              </>
            )}
          </section>
        </>
      )}

      {activeTab === 'risk-pass' && (
        <div className="two-col">
          <section className="card">
            <h3>Grant Risk Pass (Owner)</h3>
            <p className="card-subtitle">
              Allow a lender or counterparty wallet to decrypt <strong>ONLY</strong> whether your worst stress-test loss
              is under your encrypted limit (`YES / NO`). They can never see your holdings, value, or losses.
            </p>
            <form onSubmit={(e) => void handleGrantRiskPass(e)}>
              <div className="field" style={{ marginBottom: 14 }}>
                <label htmlFor="verifier-addr">Verifier (Lender) Address</label>
                <input
                  id="verifier-addr"
                  className="input input-mono"
                  placeholder="0x..."
                  value={grantVerifierInput}
                  onChange={(e) => setGrantVerifierInput(e.target.value)}
                />
              </div>
              <div className="actions-row">
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={Boolean(busyStep) || !snapshot?.hasLimitCheck}
                >
                  Grant Risk Pass
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleRevokeRiskPass()}
                  disabled={Boolean(busyStep)}
                >
                  Revoke Registry Entry
                </button>
              </div>
            </form>
          </section>

          <section className="card">
            <h3>Verify Risk Pass (Lender View)</h3>
            <p className="card-subtitle">
              Enter a portfolio owner address that granted you a Risk Pass. You will see only the encrypted yes/no
              result.
            </p>
            <form onSubmit={(e) => void handleVerifyRiskPass(e)}>
              <div className="field" style={{ marginBottom: 14 }}>
                <label htmlFor="owner-addr">Portfolio Owner Address</label>
                <input
                  id="owner-addr"
                  className="input input-mono"
                  placeholder="0x..."
                  value={checkOwnerInput}
                  onChange={(e) => setCheckOwnerInput(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={Boolean(busyStep) || !activeVault || !account}
              >
                Decrypt Risk Pass
              </button>
            </form>

            {riskPassView && riskPassView.active && (
              <div className="verdict-box">
                <span className="muted">Under limit across all 3 scenarios</span>
                <strong style={{ color: riskPassView.isWithinLimit ? 'var(--success)' : 'var(--danger)' }}>
                  {riskPassView.isWithinLimit ? 'YES' : 'NO'}
                </strong>
                <div className="muted" style={{ marginTop: 6 }}>
                  Granted {formatTimestamp(riskPassView.grantedAt)}
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === 'admin' && isOwner && snapshot && (
        <div className="two-col">
          <section className="card">
            <h3>Public Asset Prices (USD)</h3>
            <p className="card-subtitle">Prices are intentionally public; stored onchain scaled by 1e6.</p>
            <form onSubmit={(e) => void handleSetPrices(e)}>
              <div className="asset-grid">
                {snapshot.symbols.map((symbol, idx) => (
                  <div className="field" key={symbol}>
                    <label htmlFor={`price-${symbol}`}>{symbol}</label>
                    <input
                      id={`price-${symbol}`}
                      className="input"
                      placeholder="135.42"
                      value={priceInputs[idx] ?? ''}
                      onChange={(e) => setPriceInputs((prev) => prev.map((v, i) => (i === idx ? e.target.value : v)))}
                    />
                  </div>
                ))}
              </div>
              <button type="submit" className="btn btn-primary" disabled={Boolean(busyStep)}>
                Save Public Prices
              </button>
            </form>

            <div className="actions-row" style={{ marginTop: 22 }}>
              <div className="field" style={{ width: 170 }}>
                <label htmlFor="default-conc">Default Concentration %</label>
                <input
                  id="default-conc"
                  className="input"
                  value={defaultConcInput}
                  onChange={(e) => setDefaultConcInput(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn"
                onClick={() => void handleSetDefaultConc()}
                disabled={Boolean(busyStep)}
              >
                Update Threshold
              </button>
            </div>
          </section>

          <section className="card">
            <h3>Stress-Test Drawdown Scenarios (%)</h3>
            <p className="card-subtitle">Enter percentage price drops (0–100) for each asset across 3 scenarios.</p>
            <form onSubmit={(e) => void handleSetScenarios(e)}>
              {[0, 1, 2].map((s) => (
                <div key={s} style={{ marginBottom: 14 }}>
                  <div className="muted" style={{ marginBottom: 6, fontWeight: 600 }}>
                    {SCENARIO_LABELS[s]}
                  </div>
                  <div
                    className="asset-grid"
                    style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(90px, 1fr))', marginBottom: 0 }}
                  >
                    {snapshot.symbols.map((symbol, idx) => (
                      <div className="field" key={`${String(s)}-${symbol}`}>
                        <label>{symbol}</label>
                        <input
                          className="input"
                          value={scenarioInputs[s]?.[idx] ?? ''}
                          onChange={(e) =>
                            setScenarioInputs((prev) =>
                              prev.map((row, si) =>
                                si === s ? row.map((val, ai) => (ai === idx ? e.target.value : val)) : row,
                              ),
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
              <button type="submit" className="btn btn-primary" disabled={Boolean(busyStep)}>
                Save 3 Scenarios
              </button>
            </form>
          </section>
        </div>
      )}

      <footer className="footer">
        <span>AUREN Shield · Built on BNB Smart Chain Testnet with Zama FHEVM</span>
        <span>Relayer: {deployments.relayerUrl}</span>
      </footer>
    </div>
  );
}
