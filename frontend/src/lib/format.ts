export const PRICE_SCALE = 1_000_000n;
export const BPS_DENOMINATOR = 10_000;
export const MAX_UINT64 = (1n << 64n) - 1n;
export const MAX_UINT128 = (1n << 128n) - 1n;

export const SCENARIO_LABELS = [
  'Scenario 1 — Tech Pullback',
  'Scenario 2 — Market Crash',
  'Scenario 3 — Severe Shock',
] as const;

export const DEFAULT_SCENARIOS: readonly (readonly number[])[] = [
  [2000, 1500, 2500, 1500, 1500],
  [3500, 3000, 4500, 3000, 3000],
  [5500, 5000, 6500, 5000, 5000],
];

export function shortenAddress(address: string): string {
  if (address.length < 10) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function formatScaledUsd(scaled: bigint): string {
  const negative = scaled < 0n;
  const abs = negative ? -scaled : scaled;
  const whole = abs / PRICE_SCALE;
  const frac = ((abs % PRICE_SCALE) / 10_000n).toString().padStart(2, '0');
  const formattedWhole = whole.toLocaleString('en-US');
  return `${negative ? '-' : ''}$${formattedWhole}.${frac}`;
}

export function formatPercent(value: number, total: number): string {
  if (total <= 0) return '0.0%';
  return `${((value / total) * 100).toFixed(1)}%`;
}

export function formatTimestamp(epochSeconds: bigint): string {
  if (epochSeconds === 0n) return 'Never';
  return new Date(Number(epochSeconds) * 1000).toLocaleString();
}

export function parseNonNegativeUint(raw: string, max: bigint, label: string): bigint {
  const trimmed = raw.trim();
  if (trimmed === '') return 0n;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${label} must be a whole non-negative number.`);
  }
  const value = BigInt(trimmed);
  if (value > max) {
    throw new Error(`${label} exceeds the supported encrypted integer limit.`);
  }
  return value;
}

export function parseUsdToScaled(raw: string, label: string): bigint {
  const trimmed = raw.trim().replaceAll(',', '').replace(/^\$/, '');
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) {
    throw new Error(`${label} must be a valid USD amount (up to 6 decimals).`);
  }
  const [whole, frac = ''] = trimmed.split('.');
  const scaled = BigInt(whole + frac.padEnd(6, '0'));
  if (scaled > MAX_UINT128) {
    throw new Error(`${label} exceeds uint128 max.`);
  }
  return scaled;
}

export function parsePositivePriceToScaled(raw: string, label: string): bigint {
  const value = parseUsdToScaled(raw, label);
  if (value === 0n) {
    throw new Error(`${label} must be greater than zero.`);
  }
  if (value > MAX_UINT64) {
    throw new Error(`${label} exceeds uint64 max.`);
  }
  return value;
}

export function explorerTxUrl(chainId: number, hash: string): string | undefined {
  if (chainId === 97) return `https://testnet.bscscan.com/tx/${hash}`;
  return undefined;
}

export function explorerAddressUrl(chainId: number, address: string): string | undefined {
  if (chainId === 97) return `https://testnet.bscscan.com/address/${address}`;
  return undefined;
}

export function toPlainError(error: unknown): string {
  if (error instanceof Error) {
    const msg = error.message;
    if (/user rejected|denied transaction|4001/i.test(msg)) {
      return 'Transaction or signature was cancelled in your wallet.';
    }
    if (/NoHoldingsSubmitted/i.test(msg)) {
      return 'Submit encrypted holdings first before running risk or concentration checks.';
    }
    if (/PricesNotSet/i.test(msg)) {
      return 'Public asset prices have not been configured on this vault yet.';
    }
    if (/ScenariosNotSet/i.test(msg)) {
      return 'Stress-test scenarios have not been configured on this vault yet.';
    }
    if (/LimitNotSet/i.test(msg)) {
      return 'Set an encrypted risk limit first before checking your limit.';
    }
    if (/RiskReportNotComputed/i.test(msg)) {
      return 'Run Compute Risk before checking your limit.';
    }
    if (/LimitCheckNotComputed/i.test(msg)) {
      return 'Run Compute Risk with a limit set before granting a Risk Pass.';
    }
    if (/Unauthorized/i.test(msg)) {
      return 'Only the vault owner wallet can perform this action.';
    }
    if (/ZeroPrice/i.test(msg)) {
      return 'All asset prices must be greater than zero.';
    }
    if (/InvalidConcentrationThreshold/i.test(msg)) {
      return 'Concentration threshold must be between 0% and 100% (0–10,000 bps).';
    }
    if (/InvalidScenarioShock/i.test(msg)) {
      return 'Every scenario shock must be between 0% and 100% (0–10,000 bps).';
    }
    if (/InvalidVerifier/i.test(msg)) {
      return 'Please enter a valid non-zero verifier address.';
    }
    if (/chain.*mismatch|wrong network/i.test(msg)) {
      return 'Your wallet is on a different network. Switch to BNB Smart Chain Testnet (97).';
    }
    if (/relayer|fetch|network error|failed to fetch/i.test(msg)) {
      return `Could not reach the Zama FHE relayer or RPC node: ${msg}`;
    }
    return msg.length > 220 ? `${msg.slice(0, 220)}...` : msg;
  }
  return String(error);
}
