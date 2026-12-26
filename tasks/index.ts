import { emptyTask, task } from 'hardhat/config';
import { definePlugin } from 'hardhat/plugins';
import { ArgumentType } from 'hardhat/types/arguments';
import type { HardhatPlugin } from 'hardhat/types/plugins';

const templateTasks: HardhatPlugin = definePlugin({
  id: 'fhevm-hardhat-template',
  tasks: [
    task('accounts', 'Prints the accounts exposed by the selected network')
      .setAction(() => import('./actions/accounts.js'))
      .build(),
    emptyTask(['counter'], 'Interact with a deployed FHECounter contract').build(),
    task(['counter', 'decrypt-count'], 'Decrypts the current counter value')
      .addPositionalArgument({ name: 'address', description: 'The deployed FHECounter address' })
      .setAction(() => import('./actions/decrypt-count.js'))
      .build(),
    task(['counter', 'increment'], 'Increments the encrypted counter')
      .addPositionalArgument({ name: 'address', description: 'The deployed FHECounter address' })
      .addPositionalArgument({
        name: 'value',
        description: 'The non-negative integer increment',
        type: ArgumentType.INT,
      })
      .setAction(() => import('./actions/increment.js'))
      .build(),
    task(['counter', 'decrement'], 'Decrements the encrypted counter')
      .addPositionalArgument({ name: 'address', description: 'The deployed FHECounter address' })
      .addPositionalArgument({
        name: 'value',
        description: 'The non-negative integer decrement',
        type: ArgumentType.INT,
      })
      .setAction(() => import('./actions/decrement.js'))
      .build(),
    emptyTask(['vault'], 'Interact with a deployed AurenShieldVault contract').build(),
    task(['vault', 'submit-holdings'], 'Encrypts and submits portfolio holdings to the vault')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .addPositionalArgument({
        name: 'amounts',
        description: 'Comma-separated non-negative integer amounts matching vault asset order',
      })
      .setAction(() => import('./actions/submit-holdings.js'))
      .build(),
    task(['vault', 'decrypt-holdings'], 'Decrypts portfolio holdings from the vault')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .addOption({
        name: 'account',
        description: 'Account whose holdings to read (defaults to first wallet)',
        defaultValue: '',
      })
      .setAction(() => import('./actions/decrypt-holdings.js'))
      .build(),
    task(['vault', 'set-prices'], 'Sets public scaled asset prices on the vault')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .addPositionalArgument({
        name: 'prices',
        description: 'Comma-separated positive integer prices (scaled by 1e6) matching vault asset order',
      })
      .setAction(() => import('./actions/set-prices.js'))
      .build(),
    task(['vault', 'push-prices'], 'Fetches tokenized-stock prices from Binance public API and pushes them onchain')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .addOption({
        name: 'quote',
        description: 'Quote asset suffix for Binance pairs (defaults to USDT)',
        defaultValue: 'USDT',
      })
      .addOption({
        name: 'symbolMap',
        description: 'Optional overrides in SYMBOL=PAIR format, comma-separated (e.g. NVDAB=NVDAUSDT)',
        defaultValue: '',
      })
      .setAction(() => import('./actions/push-prices.js'))
      .build(),
    task(['vault', 'set-scenarios'], 'Sets the 3 stress-test drawdown scenarios (basis points) on the vault')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .addPositionalArgument({
        name: 'scenarios',
        description: 'Three semicolon-separated vectors of comma-separated bps shocks (0..10000)',
      })
      .setAction(() => import('./actions/set-scenarios.js'))
      .build(),
    task(['vault', 'compute-risk'], 'Computes and decrypts portfolio value, 3 stress-test losses, and concentration')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .setAction(() => import('./actions/compute-risk.js'))
      .build(),
    task(['vault', 'check-concentration'], 'Checks whether any position exceeds threshold bps of total value')
      .addPositionalArgument({ name: 'address', description: 'The deployed AurenShieldVault address' })
      .addPositionalArgument({
        name: 'thresholdBps',
        description: 'Concentration threshold in basis points (0..10000, e.g. 4000 for 40%)',
        type: ArgumentType.INT,
      })
      .setAction(() => import('./actions/check-concentration.js'))
      .build(),
  ],
});

export default templateTasks;
