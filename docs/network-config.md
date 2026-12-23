# Zama FHEVM Network Configuration (Chain 97 — BSC Testnet)

These values come directly from the installed packages in this repository:

- `@fhevm/solidity/config/ZamaConfig.sol` (`_getBscTestnetConfig`)
- `@fhevm/sdk/core/chains/definitions/bscTestnet.ts`
- `@fhevm/hardhat-plugin-v3/_types/internal/vendored/fhevm-chains.d.ts` (`testnet` group)

`FHECounter` and `AurenShieldVault` both inherit `ZamaMultiChainConfig`, which automatically selects the matching coprocessor configuration from `block.chainid` at deployment time.

## Relayer & Gateway (`testnet`)

| Parameter   | Value                              |
| ----------- | ---------------------------------- |
| Chain ID    | `97` (`bsc_testnet`)               |
| Protocol ID | `10001`                            |
| Gateway ID  | `10901`                            |
| Relayer URL | `https://relayer.testnet.zama.org` |

## Host Contracts (`bsc_testnet`, chain ID `97`)

| Contract                               | Address                                      |
| -------------------------------------- | -------------------------------------------- |
| `ACL`                                  | `0x9Adac873Ae2f737AF011f0778305Cff0B220ac36` |
| `FHEVMExecutor` (`CoprocessorAddress`) | `0x24f6bBCd97E2FE90E43cb9C32B89A9828d8Ece08` |
| `HCULimit`                             | `0x7bDfa66E82659de3e47C6bc69E97B82f7142441E` |
| `InputVerifier`                        | `0xDd378841F0125656b97818d9d371e1027Df4c424` |
| `KMSVerifier`                          | `0x1F7CAD0c05fDED5F988683AdfDB4F242b310cdcB` |
| `PauserSet`                            | `0x50BE8E5f57bd7A8A22fEfd0340Bbe8b425A4a1A3` |
| `ProtocolConfig`                       | `0xC320dd3d4e15D8E4c20dff42fE09Aa936A88b3ED` |

## Gateway Contracts (`testnet`, gateway ID `10901`)

| Contract            | Address                                      |
| ------------------- | -------------------------------------------- |
| `CiphertextCommits` | `0xE327808C4aD514D6bd405e1f12cC86Fcd08e5228` |
| `Decryption`        | `0x5D8BD78e2ea6bbE41f26dFe9fdaEAa349e077478` |
| `GatewayConfig`     | `0x94153006067B89399e059284f5a7Fe016940E332` |
| `InputVerification` | `0x483b9dE06E4E4C7D35CCf5837A1668487406D955` |
| `KMSGeneration`     | `0x5779Ac320BbDB267Cc4d1b77195a203F926bBC60` |
| `MultichainACL`     | `0xe877cA18d8Ea5490e9256e4B28414320726a8c3c` |
| `PauserSet`         | `0x057dC9855536470A6D8C21d075bA17EA062A5dE7` |

## Hardhat Keystore Setup (for live BNB Testnet deploys)

```bash
npx hardhat keystore set BSC_TESTNET_RPC_URL
npx hardhat keystore set BSC_TESTNET_PRIVATE_KEY
```

Deploy commands:

```bash
npm run deploy:bsc-testnet:counter
npm run deploy:vault:bsc-testnet
```
