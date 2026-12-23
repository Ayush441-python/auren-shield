# AUREN Shield

Private portfolio risk engine on BNB Chain built with [Zama FHEVM](https://docs.zama.org/protocol) and Hardhat 3.

> Know your risk. Prove your risk. Never reveal your portfolio.

## Build progress (through Day 4)

- **Day 1 — Setup:** Repository initialized from Zama's Hardhat 3 FHEVM template (`@fhevm/solidity`, `@fhevm/sdk`, `@fhevm/hardhat-plugin-v3`). Claiming tBNB is done manually in your wallet via faucet.
- **Day 2 — Hello-world encrypted contract:** `contracts/FHECounter.sol` and `bscTestnet` (chain ID `97`) network configuration in `hardhat.config.ts`.
- **Day 3 — Chain 97 & relayer config:** Verified BSC Testnet FHEVM addresses and relayer URL documented in [`docs/network-config.md`](docs/network-config.md).
- **Day 4 — Encrypted vault:** `contracts/AurenShieldVault.sol` stores per-user encrypted portfolio holdings (`euint64`) via `submitHoldings(externalEuint64[], bytes)` with strict ACL (`FHE.allowThis` for future risk computation, `FHE.allow(amount, msg.sender)` for owner-only decryption), Ignition deployment module, Hardhat tasks, and unit tests.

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
npx hardhat --network localhost vault submit-holdings <ADDRESS> 100,50,0,25,10
npx hardhat --network localhost vault decrypt-holdings <ADDRESS>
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

| Script                               | Description                              |
| ------------------------------------ | ---------------------------------------- |
| `npm run compile`                    | Compile contracts                        |
| `npm test`                           | Run tests                                |
| `npm run test:coverage`              | Run tests with coverage                  |
| `npm run lint`                       | Run ESLint and Prettier checks           |
| `npm run build:ts`                   | Type-check TypeScript                    |
| `npm run deploy:vault:localhost`     | Deploy `AurenShieldVault` to localhost   |
| `npm run deploy:vault:bsc-testnet`   | Deploy `AurenShieldVault` to BNB Testnet |
| `npm run deploy:bsc-testnet:counter` | Deploy `FHECounter` to BNB Testnet       |
| `npm run clean`                      | Remove build and deployment output       |

## License

[BSD-3-Clause-Clear](LICENSE)
