# AUREN Shield

Private portfolio risk engine on BNB Chain built with [Zama FHEVM](https://docs.zama.org/protocol) and Hardhat 3.

> Know your risk. Prove your risk. Never reveal your portfolio.

## Build progress (through Day 14 / Jan 2)

- **Day 1 (Dec 20) — Setup:** Repository initialized from Zama's Hardhat 3 FHEVM template (`@fhevm/solidity`, `@fhevm/sdk`, `@fhevm/hardhat-plugin-v3`). Claiming tBNB is done manually in your wallet via faucet.
- **Day 2 (Dec 21) — Hello-world encrypted contract:** `contracts/FHECounter.sol` and `bscTestnet` (chain ID `97`) network configuration in `hardhat.config.ts`.
- **Day 3 (Dec 22) — Chain 97 & relayer config:** Verified BSC Testnet FHEVM addresses and relayer URL documented in [`docs/network-config.md`](docs/network-config.md).
- **Day 4 (Dec 23) — Encrypted vault:** `contracts/AurenShieldVault.sol` stores per-user encrypted portfolio holdings (`euint64`) via `submitHoldings(externalEuint64[], bytes)` with strict ACL (`FHE.allowThis` and `FHE.allow(amount, msg.sender)`).
- **Day 5 (Dec 24) — Public prices & stress scenarios:** Owner-gated `setPrices(uint64[])` (scaled by `PRICE_SCALE = 1e6`) and `setScenarios(uint16[][])` (3 drawdown vectors in basis points), plus the Binance public API fetcher (`scripts/fetch-prices.ts`, `scripts/lib/binance-prices.ts`) and `vault push-prices` task.
- **Day 6 (Dec 25) — `computeRisk` part 1:** Encrypted `euint128` portfolio value (`sum(holding_i * price_i)`) and 3 stress-test losses (`sum(value_i * shock_s_i) / 10_000`) computed privately with owner-only ACL decryption.
- **Day 7 (Dec 26) — Encrypted concentration check & tests:** Division-free encrypted comparison (`position_i * 10_000 > totalValue * thresholdBps`) exposed via both `computeRisk()` and `checkConcentration(uint16 thresholdBps)`.
- **Day 8 (Dec 27) — Encrypted risk limit:** `setLimit(externalEuint128, bytes)` and `checkLimit()` evaluate `(loss[0] <= limit) && (loss[1] <= limit) && (loss[2] <= limit)` privately, returning an encrypted `ebool` (`YES / NO`). Auto-refreshes regardless of whether `setLimit` or `computeRisk` is called first.
- **Day 9 (Dec 28) — Risk Pass & access tests:** `grantRiskPass(address verifier)` authorizes a lender/verifier on **only** the yes/no `ebool` handle (never holdings, limits, value, losses, or concentration), plus `revokeRiskPass`. Tested for owner, granted verifier, stranger, and stale-handle rotation.
- **Day 10 (Dec 29) — BSC Testnet deploy & BscScan verify setup:** Configured `chainDescriptors` for chain ID `97` in `hardhat.config.ts`, `npm run verify:bsc-testnet`, `npm run export:abi` (`scripts/export-frontend.ts`), and full step-by-step instructions in [`docs/deployment.md`](docs/deployment.md).
- **Days 11–14 (Dec 30–Jan 2) — AUREN Shield frontend (`frontend/`):** React + Vite + `viem` + `@fhevm/sdk` app featuring wallet connect & BNB Testnet switching, browser-side `euint64` / `euint128` encryption, end-to-end Submit Holdings flow, plain-language error handling, owner decryption dashboard (portfolio value, 3 stress-test losses, concentration, holdings, and limit status), Risk Pass grant/verifier view, and owner setup panel.

## Requirements

- Node.js 22.23.4 or later

## Install, compile, and test

```bash
npm install
npm run compile
npm test
npm run build:ts
npm run lint
```

## Local node

Start the node:

```bash
npm run chain
```

In a second terminal, deploy `AurenShieldVault`:

```bash
npm run deploy:vault:localhost
```

Default tracked symbols: `NVDAB`, `AAPLB`, `TSLAB`, `MSFTB`, `GOOGB`.

## Vault tasks

Replace `<ADDRESS>` with the deployed `AurenShieldVault` address:

```bash
# Submit and decrypt encrypted holdings (owner-only)
npx hardhat --network localhost vault submit-holdings <ADDRESS> 100,50,0,25,10
npx hardhat --network localhost vault decrypt-holdings <ADDRESS>

# Set public prices manually (scaled by 1e6) or pull from Binance public API
npx hardhat --network localhost vault set-prices <ADDRESS> 135420000,225120000,250000000,420000000,180000000
npx hardhat --network localhost vault push-prices <ADDRESS> --quote USDT --symbol-map NVDAB=NVDAUSDT

# Standalone Binance price fetcher script (optional VAULT_ADDRESS env var pushes onchain)
npm run prices:fetch

# Configure 3 stress-test drawdown scenarios in basis points (0..10000)
npx hardhat --network localhost vault set-scenarios <ADDRESS> "2000,1500,2500,1500,1500;3500,3000,4500,3000,3000;5500,5000,6500,5000,5000"

# Compute and decrypt encrypted portfolio value, 3 stress-test losses, and concentration
npx hardhat --network localhost vault compute-risk <ADDRESS>

# Run an ad-hoc encrypted concentration check (4000 bps = 40%)
npx hardhat --network localhost vault check-concentration <ADDRESS> 4000

# Encrypt and store a max stress-test loss risk limit (scaled like portfolioValue)
npx hardhat --network localhost vault set-limit <ADDRESS> 1000000000

# Grant a verifier (lender) access to ONLY your yes/no Risk Pass
npx hardhat --network localhost vault grant-risk-pass <ADDRESS> <VERIFIER_ADDRESS>
npx hardhat --network localhost vault verify-risk-pass <ADDRESS> <OWNER_ADDRESS> --verifierIndex 1
```

## Frontend web app (`frontend/`)

```bash
npm --prefix frontend install
npm run export:abi
npm run frontend:dev
```

Build for production:

```bash
npm run frontend:build
```

## Deploy to BNB Testnet (chain ID 97)

Configure credentials in Hardhat's keystore (see [`docs/network-config.md`](docs/network-config.md) for the Zama chain 97 addresses and relayer config):

```bash
npx hardhat keystore set BSC_TESTNET_RPC_URL
npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
```

Deploy:

```bash
npm run deploy:bsc-testnet:counter
npm run deploy:vault:bsc-testnet
```

> The Hardhat plugin's encryption and decryption helpers work on development networks only (`hardhatMainnet`, `localhost`, anvil). On live testnets, use `@fhevm/sdk` with the relayer (`https://relayer.testnet.zama.org`).

## Scripts

| Script                               | Description                               |
| ------------------------------------ | ----------------------------------------- |
| `npm run compile`                    | Compile contracts                         |
| `npm test`                           | Run tests                                 |
| `npm run test:coverage`              | Run tests with coverage                   |
| `npm run lint`                       | Run ESLint and Prettier checks            |
| `npm run build:ts`                   | Type-check TypeScript                     |
| `npm run deploy:vault:localhost`     | Deploy `AurenShieldVault` to localhost    |
| `npm run deploy:vault:bsc-testnet`   | Deploy `AurenShieldVault` to BNB Testnet  |
| `npm run deploy:bsc-testnet:counter` | Deploy `FHECounter` to BNB Testnet        |
| `npm run prices:fetch`               | Fetch tokenized-stock prices from Binance |
| `npm run clean`                      | Remove build and deployment output        |

## License

[BSD-3-Clause-Clear](LICENSE)
