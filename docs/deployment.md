# Deploying & Verifying AUREN Shield on BNB Testnet (Day 10)

This guide covers deploying `FHECounter` and `AurenShieldVault` to **BNB Smart Chain Testnet (chain ID `97`)** and verifying them on **BscScan Testnet**.

## 1. Configure Hardhat Keystore

Store your credentials securely (never commit keys):

```bash
npx hardhat keystore set BSC_TESTNET_RPC_URL
npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
npx hardhat keystore set ETHERSCAN_API_KEY
```

> `ETHERSCAN_API_KEY` uses Etherscan's unified v2 API endpoint (`https://api.etherscan.io/v2/api`) configured for chain ID `97` (`BscScan Testnet`) in `hardhat.config.ts`.

Make sure the deployer wallet has testnet BNB (tBNB) from a BNB Chain faucet.

## 2. Deploy Contracts

```bash
npm run compile
npm run deploy:bsc-testnet:counter
npm run deploy:vault:bsc-testnet
```

Record the deployed addresses printed by Hardhat Ignition (also saved under `ignition/deployments/counter-bsc-testnet/` and `ignition/deployments/vault-bsc-testnet/`).

## 3. Verify on BscScan Testnet

Verify `FHECounter` (no constructor args):

```bash
npm run verify:bsc-testnet -- <FHE_COUNTER_ADDRESS>
```

Verify `AurenShieldVault` (pass the tracked symbols array):

```bash
npm run verify:bsc-testnet -- <VAULT_ADDRESS> '["NVDAB","AAPLB","TSLAB","MSFTB","GOOGB"]'
```

## 4. Export ABI & Address to the Frontend

```bash
npm run export:abi
```

This writes `frontend/src/config/vaultAbi.ts` and updates `frontend/src/config/deployments.json` automatically.

## 5. Seed Initial Prices & Stress Scenarios (Owner Wallet)

```bash
npx hardhat --network bscTestnet vault set-prices <VAULT_ADDRESS> 135420000,225120000,250000000,420000000,180000000
npx hardhat --network bscTestnet vault set-scenarios <VAULT_ADDRESS> "2000,1500,2500,1500,1500;3500,3000,4500,3000,3000;5500,5000,6500,5000,5000"
```

Or pull live spot prices from Binance's public API:

```bash
npx hardhat --network bscTestnet vault push-prices <VAULT_ADDRESS> --quote USDT --symbolMap NVDAB=NVDAUSDT,AAPLB=AAPLUSDT,TSLAB=TSLAUSDT,MSFTB=MSFTUSDT,GOOGB=GOOGUSDT
```

## 6. Local Development Smoke Test (No tBNB Required)

```bash
# Terminal 1
npm run chain

# Terminal 2
npm run deploy:vault:localhost
npm run export:abi
```

Then run the frontend in `frontend/` (`npm run dev`) connected to `Localhost 8545` (chain ID `31337`).
