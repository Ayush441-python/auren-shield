import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseEventLogs, zeroHash } from 'viem';

const DEFAULT_SYMBOLS = ['NVDAB', 'AAPLB', 'TSLAB'] as const;

void describe('AurenShieldVault', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const publicClient = await viem.getPublicClient();
  const [alice, bob] = await viem.getWalletClients();

  async function deployVault(symbols: readonly string[] = DEFAULT_SYMBOLS) {
    return viem.deployContract('AurenShieldVault', [[...symbols]]);
  }

  async function encryptAmounts(
    contractAddress: `0x${string}`,
    userAddress: `0x${string}`,
    amounts: readonly bigint[],
  ) {
    return fhevm.client.encryptValues({
      values: amounts.map((value) => ({ type: 'euint64', value })),
      contractAddress,
      userAddress,
    });
  }

  void it('initializes tracked asset metadata and leaves holdings uninitialized', async function () {
    const vault = await deployVault();

    assert.equal(await vault.read.assetCount(), BigInt(DEFAULT_SYMBOLS.length));
    assert.deepEqual(await vault.read.getAssetSymbols(), [...DEFAULT_SYMBOLS]);
    assert.equal(await vault.read.assetSymbol([0n]), 'NVDAB');
    assert.equal(await vault.read.hasHoldings([alice.account.address]), false);
    assert.equal(await vault.read.holdingsUpdatedAt([alice.account.address]), 0n);

    const handles = await vault.read.getHoldings([alice.account.address]);
    assert.deepEqual(handles, [zeroHash, zeroHash, zeroHash]);
  });

  void it('rejects invalid constructor asset lists', async function () {
    await assert.rejects(() => deployVault([]), /EmptyAssetList/);
    await assert.rejects(() => deployVault(['NVDAB', '']), /EmptyAssetSymbol/);
    await assert.rejects(() => deployVault(['NVDAB', 'AAPLB', 'NVDAB']), /DuplicateAssetSymbol/);

    const seventeenAssets = Array.from({ length: 17 }, (_, i) => `ASSET${String(i)}`);
    await assert.rejects(() => deployVault(seventeenAssets), /TooManyAssets/);
  });

  void it('stores encrypted holdings via batched proof and lets owner decrypt them', async function () {
    const vault = await deployVault();
    const amounts = [125_000_000n, 0n, 10_000_000_000n] as const;

    const encrypted = await encryptAmounts(vault.address, alice.account.address, amounts);
    const txHash = await vault.write.submitHoldings([encrypted.encryptedValues, encrypted.inputProof], {
      account: alice.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

    assert.equal(await vault.read.hasHoldings([alice.account.address]), true);
    assert.ok((await vault.read.holdingsUpdatedAt([alice.account.address])) > 0n);

    const events = parseEventLogs({
      abi: vault.abi,
      logs: receipt.logs,
      eventName: 'HoldingsSubmitted',
    });
    assert.equal(events.length, 1);
    assert.equal(events[0].args.owner.toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(events[0].args.assetCount, BigInt(amounts.length));

    const handles = await vault.read.getHoldings([alice.account.address]);
    assert.equal(handles.length, amounts.length);

    for (let i = 0; i < amounts.length; i++) {
      assert.notEqual(handles[i], zeroHash);
      const singleHandle = await vault.read.getHolding([alice.account.address, BigInt(i)]);
      assert.equal(singleHandle, handles[i]);

      const clear = await fhevm.helpers.decryptUint64({
        euint64: handles[i],
        contractAddress: vault.address,
        userAddress: alice.account.address,
      });
      assert.equal(clear, amounts[i]);
    }
  });

  void it('replaces previous encrypted holdings on resubmission', async function () {
    const vault = await deployVault();

    const first = await encryptAmounts(vault.address, alice.account.address, [10n, 20n, 30n]);
    await vault.write.submitHoldings([first.encryptedValues, first.inputProof], { account: alice.account });
    const firstHandles = await vault.read.getHoldings([alice.account.address]);

    const second = await encryptAmounts(vault.address, alice.account.address, [42n, 0n, 99n]);
    await vault.write.submitHoldings([second.encryptedValues, second.inputProof], { account: alice.account });
    const secondHandles = await vault.read.getHoldings([alice.account.address]);

    assert.notEqual(secondHandles[0], firstHandles[0]);

    const expected = [42n, 0n, 99n];
    for (let i = 0; i < expected.length; i++) {
      const clear = await fhevm.helpers.decryptUint64({
        euint64: secondHandles[i],
        contractAddress: vault.address,
        userAddress: alice.account.address,
      });
      assert.equal(clear, expected[i]);
    }
  });

  void it('isolates holdings per user and blocks unauthorized decryption', async function () {
    const vault = await deployVault();

    const aliceAmounts = [500n, 1_000n, 250n] as const;
    const bobAmounts = [1n, 2n, 3n] as const;

    const encAlice = await encryptAmounts(vault.address, alice.account.address, aliceAmounts);
    await vault.write.submitHoldings([encAlice.encryptedValues, encAlice.inputProof], { account: alice.account });

    const encBob = await encryptAmounts(vault.address, bob.account.address, bobAmounts);
    await vault.write.submitHoldings([encBob.encryptedValues, encBob.inputProof], { account: bob.account });

    const aliceHandles = await vault.read.getHoldings([alice.account.address]);
    const bobHandles = await vault.read.getHoldings([bob.account.address]);

    // Each owner can decrypt their own positions.
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: aliceHandles[0],
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      500n,
    );
    assert.equal(
      await fhevm.helpers.decryptUint64({
        euint64: bobHandles[0],
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
      1n,
    );

    // Bob is NOT granted ACL access to Alice's encrypted holding handle.
    await assert.rejects(() =>
      fhevm.helpers.decryptUint64({
        euint64: aliceHandles[0],
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
  });

  void it('reverts on mismatched holdings length and out-of-bounds asset ids', async function () {
    const vault = await deployVault();

    const tooShort = await encryptAmounts(vault.address, alice.account.address, [10n, 20n]);
    await assert.rejects(
      () => vault.write.submitHoldings([tooShort.encryptedValues, tooShort.inputProof], { account: alice.account }),
      /InvalidHoldingsLength/,
    );

    await assert.rejects(() => vault.read.assetSymbol([3n]), /InvalidAssetId/);
    await assert.rejects(() => vault.read.getHolding([alice.account.address, 3n]), /InvalidAssetId/);
  });
});
