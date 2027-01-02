import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { network } from 'hardhat';
import { parseEventLogs, zeroHash } from 'viem';

const DEFAULT_SYMBOLS = ['NVDAB', 'AAPLB', 'TSLAB'] as const;

void describe('AurenShieldVault', async function () {
  const connection = await network.create();
  const { fhevm, viem } = connection;
  const publicClient = await viem.getPublicClient();
  const [alice, bob, charlie] = await viem.getWalletClients();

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

  void it('allows only owner to configure prices, scenarios, and concentration threshold', async function () {
    const vault = await deployVault();

    assert.equal((await vault.read.owner()).toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(await vault.read.pricesSet(), false);
    assert.equal(await vault.read.scenariosSet(), false);
    assert.equal(await vault.read.concentrationThresholdBps(), 4_000);

    const prices = [135_500_000n, 225_000_000n, 250_000_000n] as const;
    const priceTx = await vault.write.setPrices([[...prices]], { account: alice.account });
    const priceReceipt = await publicClient.waitForTransactionReceipt({ hash: priceTx });

    assert.equal(await vault.read.pricesSet(), true);
    assert.ok((await vault.read.pricesUpdatedAt()) > 0n);
    assert.deepEqual(await vault.read.getPrices(), [...prices]);

    const priceEvents = parseEventLogs({ abi: vault.abi, logs: priceReceipt.logs, eventName: 'PricesUpdated' });
    assert.equal(priceEvents.length, 1);
    assert.deepEqual(priceEvents[0].args.prices, [...prices]);

    const scenarios = [
      [2_000, 1_500, 2_500],
      [3_500, 3_000, 4_500],
      [5_500, 5_000, 6_500],
    ];
    await vault.write.setScenarios([scenarios], { account: alice.account });
    assert.equal(await vault.read.scenariosSet(), true);
    assert.ok((await vault.read.scenariosUpdatedAt()) > 0n);
    assert.deepEqual(await vault.read.getScenarios(), scenarios);
    assert.deepEqual(await vault.read.getScenario([1n]), scenarios[1]);

    await vault.write.setConcentrationThreshold([5_000], { account: alice.account });
    assert.equal(await vault.read.concentrationThresholdBps(), 5_000);

    await assert.rejects(() => vault.write.setPrices([[1n, 2n, 3n]], { account: bob.account }), /Unauthorized/);
    await assert.rejects(() => vault.write.setScenarios([scenarios], { account: bob.account }), /Unauthorized/);
    await assert.rejects(
      () => vault.write.setConcentrationThreshold([3_000], { account: bob.account }),
      /Unauthorized/,
    );
  });

  void it('validates prices, scenarios, and threshold inputs', async function () {
    const vault = await deployVault();

    await assert.rejects(
      () => vault.write.setPrices([[100n, 200n]], { account: alice.account }),
      /InvalidPricesLength/,
    );
    await assert.rejects(() => vault.write.setPrices([[100n, 0n, 200n]], { account: alice.account }), /ZeroPrice/);

    await assert.rejects(
      () =>
        vault.write.setScenarios(
          [
            [
              [1_000, 1_000, 1_000],
              [2_000, 2_000, 2_000],
            ],
          ],
          { account: alice.account },
        ),
      /InvalidScenarioCount/,
    );
    await assert.rejects(
      () =>
        vault.write.setScenarios(
          [
            [
              [1_000, 1_000],
              [2_000, 2_000, 2_000],
              [3_000, 3_000, 3_000],
            ],
          ],
          { account: alice.account },
        ),
      /InvalidScenarioLength/,
    );
    await assert.rejects(
      () =>
        vault.write.setScenarios(
          [
            [
              [1_000, 10_001, 1_000],
              [2_000, 2_000, 2_000],
              [3_000, 3_000, 3_000],
            ],
          ],
          { account: alice.account },
        ),
      /InvalidScenarioShock/,
    );

    await assert.rejects(() => vault.read.getScenario([3n]), /InvalidScenarioId/);
    await assert.rejects(
      () => vault.write.setConcentrationThreshold([10_001], { account: alice.account }),
      /InvalidConcentrationThreshold/,
    );
  });

  void it('enforces prerequisites for computeRisk and checkConcentration', async function () {
    const vault = await deployVault();

    await assert.rejects(() => vault.write.computeRisk({ account: alice.account }), /NoHoldingsSubmitted/);
    await assert.rejects(
      () => vault.write.checkConcentration([4_000], { account: alice.account }),
      /NoHoldingsSubmitted/,
    );

    const encrypted = await encryptAmounts(vault.address, alice.account.address, [10n, 10n, 10n]);
    await vault.write.submitHoldings([encrypted.encryptedValues, encrypted.inputProof], { account: alice.account });

    await assert.rejects(() => vault.write.computeRisk({ account: alice.account }), /PricesNotSet/);
    await assert.rejects(() => vault.write.checkConcentration([4_000], { account: alice.account }), /PricesNotSet/);

    await vault.write.setPrices([[100_000_000n, 200_000_000n, 300_000_000n]], { account: alice.account });
    await assert.rejects(() => vault.write.computeRisk({ account: alice.account }), /ScenariosNotSet/);
    await assert.rejects(
      () => vault.write.checkConcentration([10_001], { account: alice.account }),
      /InvalidConcentrationThreshold/,
    );
  });

  void it('computes encrypted portfolio value, three stress-test losses, and concentration privately', async function () {
    const vault = await deployVault();
    // Alice holds: 10 NVDAB @ $100 = $1,000; 2 AAPLB @ $200 = $400; 1 TSLAB @ $600 = $600. Total = $2,000.
    // Scaled by 1e6: NVDAB=1e9, AAPLB=4e8, TSLAB=6e8, total=2e9 (50% / 20% / 30%).
    const amounts = [10n, 2n, 1n] as const;
    const prices = [100_000_000n, 200_000_000n, 600_000_000n] as const;
    const scenarios = [
      [1_000, 0, 2_000], // loss = (1e9 * 1000 + 6e8 * 2000) / 10000 = 2.2e8 ($220)
      [3_000, 2_500, 5_000], // loss = (1e9 * 3000 + 4e8 * 2500 + 6e8 * 5000) / 10000 = 7e8 ($700)
      [10_000, 10_000, 10_000], // full wipeout = 2e9 ($2,000)
    ];

    await vault.write.setPrices([[...prices]], { account: alice.account });
    await vault.write.setScenarios([scenarios], { account: alice.account });

    const encrypted = await encryptAmounts(vault.address, alice.account.address, amounts);
    await vault.write.submitHoldings([encrypted.encryptedValues, encrypted.inputProof], { account: alice.account });

    const txHash = await vault.write.computeRisk({ account: alice.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

    const riskEvents = parseEventLogs({ abi: vault.abi, logs: receipt.logs, eventName: 'RiskComputed' });
    assert.equal(riskEvents.length, 1);
    assert.equal(riskEvents[0].args.owner.toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(riskEvents[0].args.thresholdBps, 4_000);

    assert.equal(await vault.read.hasRiskReport([alice.account.address]), true);
    assert.equal(await vault.read.hasConcentrationCheck([alice.account.address]), true);

    const [valueHandle, lossHandles, concentratedHandle, thresholdBps, computedAt] = await vault.read.getRiskReport([
      alice.account.address,
    ]);
    assert.equal(thresholdBps, 4_000);
    assert.ok(computedAt > 0n);

    const clearValue = await fhevm.helpers.decryptUint128({
      euint128: valueHandle,
      contractAddress: vault.address,
      userAddress: alice.account.address,
    });
    assert.equal(clearValue, 2_000_000_000n);

    const expectedLosses = [220_000_000n, 700_000_000n, 2_000_000_000n] as const;
    for (let s = 0; s < 3; s++) {
      const clearLoss = await fhevm.helpers.decryptUint128({
        euint128: lossHandles[s],
        contractAddress: vault.address,
        userAddress: alice.account.address,
      });
      assert.equal(clearLoss, expectedLosses[s]);
    }

    // NVDAB is 50% > default 40% threshold.
    const clearConcentrated = await fhevm.helpers.decryptBool({
      ebool: concentratedHandle,
      contractAddress: vault.address,
      userAddress: alice.account.address,
    });
    assert.equal(clearConcentrated, true);

    // Bob cannot decrypt Alice's portfolio value, stress losses, or concentration flag.
    await assert.rejects(() =>
      fhevm.helpers.decryptUint128({
        euint128: valueHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
    await assert.rejects(() =>
      fhevm.helpers.decryptUint128({
        euint128: lossHandles[0],
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
    await assert.rejects(() =>
      fhevm.helpers.decryptBool({
        ebool: concentratedHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
  });

  void it('checks encrypted concentration accurately across strict boundary and empty-portfolio cases', async function () {
    const vault = await deployVault();
    await vault.write.setPrices([[100_000_000n, 100_000_000n, 100_000_000n]], { account: alice.account });

    // 70% / 20% / 10%
    const encConcentrated = await encryptAmounts(vault.address, alice.account.address, [70n, 20n, 10n]);
    await vault.write.submitHoldings([encConcentrated.encryptedValues, encConcentrated.inputProof], {
      account: alice.account,
    });

    // Strictly above 69.99% => true
    await vault.write.checkConcentration([6_999], { account: alice.account });
    let [flagHandle, threshold] = await vault.read.getConcentrationResult([alice.account.address]);
    assert.equal(threshold, 6_999);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: flagHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      true,
    );

    // Exactly at 70.00% => false (strict >)
    await vault.write.checkConcentration([7_000], { account: alice.account });
    [flagHandle, threshold] = await vault.read.getConcentrationResult([alice.account.address]);
    assert.equal(threshold, 7_000);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: flagHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      false,
    );

    // Unauthorized address cannot decrypt concentration result.
    await assert.rejects(() =>
      fhevm.helpers.decryptBool({
        ebool: flagHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );

    // Balanced portfolio: 33.3% / 33.3% / 33.3%
    const encBalanced = await encryptAmounts(vault.address, alice.account.address, [100n, 100n, 100n]);
    await vault.write.submitHoldings([encBalanced.encryptedValues, encBalanced.inputProof], {
      account: alice.account,
    });
    await vault.write.checkConcentration([4_000], { account: alice.account });
    [flagHandle] = await vault.read.getConcentrationResult([alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: flagHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      false,
    );

    await vault.write.checkConcentration([3_300], { account: alice.account });
    [flagHandle] = await vault.read.getConcentrationResult([alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: flagHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      true,
    );

    // Empty portfolio => false even at 0% threshold (no division by zero).
    const encEmpty = await encryptAmounts(vault.address, alice.account.address, [0n, 0n, 0n]);
    await vault.write.submitHoldings([encEmpty.encryptedValues, encEmpty.inputProof], { account: alice.account });
    await vault.write.checkConcentration([0], { account: alice.account });
    [flagHandle] = await vault.read.getConcentrationResult([alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: flagHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      false,
    );
  });

  void it('enforces prerequisites for checkLimit, grantRiskPass, and revokeRiskPass', async function () {
    const vault = await deployVault();

    await assert.rejects(() => vault.write.checkLimit({ account: alice.account }), /LimitNotSet/);
    await assert.rejects(
      () => vault.write.grantRiskPass([bob.account.address], { account: alice.account }),
      /LimitCheckNotComputed/,
    );
    await assert.rejects(
      () => vault.write.grantRiskPass(['0x0000000000000000000000000000000000000000'], { account: alice.account }),
      /InvalidVerifier/,
    );
    await assert.rejects(
      () => vault.write.revokeRiskPass(['0x0000000000000000000000000000000000000000'], { account: alice.account }),
      /InvalidVerifier/,
    );

    const encLimit = await fhevm.client.encryptValue({
      value: { type: 'euint128', value: 500_000_000n },
      contractAddress: vault.address,
      userAddress: alice.account.address,
    });
    await vault.write.setLimit([encLimit.encryptedValue, encLimit.inputProof], { account: alice.account });
    assert.equal(await vault.read.hasLimit([alice.account.address]), true);
    assert.equal(await vault.read.hasLimitCheck([alice.account.address]), false);

    await assert.rejects(() => vault.write.checkLimit({ account: alice.account }), /RiskReportNotComputed/);
  });

  void it('evaluates encrypted limit checks and enforces Risk Pass ACL for owner, lender, and stranger', async function () {
    const vault = await deployVault();
    // Alice: 10 NVDAB @ $100 = $1,000; 2 AAPLB @ $200 = $400; 1 TSLAB @ $600 = $600 (Total = $2,000).
    const amounts = [10n, 2n, 1n] as const;
    const prices = [100_000_000n, 200_000_000n, 600_000_000n] as const;
    // Scenario losses: 220M ($220), 700M ($700), 900M ($900). Worst loss = 900_000_000.
    const scenarios = [
      [1_000, 0, 2_000],
      [3_000, 2_500, 5_000],
      [4_000, 5_000, 5_000],
    ];

    await vault.write.setPrices([[...prices]], { account: alice.account });
    await vault.write.setScenarios([scenarios], { account: alice.account });
    const encHoldings = await encryptAmounts(vault.address, alice.account.address, amounts);
    await vault.write.submitHoldings([encHoldings.encryptedValues, encHoldings.inputProof], { account: alice.account });

    // Set limit first (exact boundary = 900_000_000 => should be UNDER limit: YES), then computeRisk.
    const encExactLimit = await fhevm.client.encryptValue({
      value: { type: 'euint128', value: 900_000_000n },
      contractAddress: vault.address,
      userAddress: alice.account.address,
    });
    await vault.write.setLimit([encExactLimit.encryptedValue, encExactLimit.inputProof], { account: alice.account });
    await vault.write.computeRisk({ account: alice.account });

    assert.equal(await vault.read.hasLimitCheck([alice.account.address]), true);
    const [withinHandle] = await vault.read.getLimitCheck([alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: withinHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      true,
    );

    // Before grantRiskPass, neither Bob (lender) nor Charlie (stranger) can decrypt the yes/no result.
    await assert.rejects(() =>
      fhevm.helpers.decryptBool({
        ebool: withinHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );

    // Grant Risk Pass to Bob (lender).
    const grantTx = await vault.write.grantRiskPass([bob.account.address], { account: alice.account });
    const grantReceipt = await publicClient.waitForTransactionReceipt({ hash: grantTx });
    const grantEvents = parseEventLogs({ abi: vault.abi, logs: grantReceipt.logs, eventName: 'RiskPassGranted' });
    assert.equal(grantEvents.length, 1);
    assert.equal(grantEvents[0].args.owner.toLowerCase(), alice.account.address.toLowerCase());
    assert.equal(grantEvents[0].args.verifier.toLowerCase(), bob.account.address.toLowerCase());

    assert.equal(await vault.read.hasRiskPass([alice.account.address, bob.account.address]), true);
    assert.equal(await vault.read.hasRiskPass([alice.account.address, charlie.account.address]), false);

    const [bobPassHandle, grantedAt, active] = await vault.read.getRiskPass([
      alice.account.address,
      bob.account.address,
    ]);
    assert.equal(active, true);
    assert.ok(grantedAt > 0n);

    // Granted lender (Bob) CAN decrypt the yes/no Risk Pass boolean.
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: bobPassHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
      true,
    );

    // Granted lender (Bob) CANNOT decrypt holdings, risk limit, value, stress losses, or concentration.
    const aliceHoldings = await vault.read.getHoldings([alice.account.address]);
    const aliceLimitHandle = await vault.read.getLimit([alice.account.address]);
    const [aliceValueHandle, aliceLossHandles, aliceConcentratedHandle] = await vault.read.getRiskReport([
      alice.account.address,
    ]);

    await assert.rejects(() =>
      fhevm.helpers.decryptUint64({
        euint64: aliceHoldings[0],
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
    await assert.rejects(() =>
      fhevm.helpers.decryptUint128({
        euint128: aliceLimitHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
    await assert.rejects(() =>
      fhevm.helpers.decryptUint128({
        euint128: aliceValueHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
    await assert.rejects(() =>
      fhevm.helpers.decryptUint128({
        euint128: aliceLossHandles[2],
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );
    await assert.rejects(() =>
      fhevm.helpers.decryptBool({
        ebool: aliceConcentratedHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );

    // Stranger (Charlie) CANNOT decrypt the Risk Pass handle granted to Bob.
    await assert.rejects(() =>
      fhevm.helpers.decryptBool({
        ebool: bobPassHandle,
        contractAddress: vault.address,
        userAddress: charlie.account.address,
      }),
    );

    // Lower limit by 1 unit (899_999_999 < 900_000_000) => automatically refreshes limit check to NO.
    const encTightLimit = await fhevm.client.encryptValue({
      value: { type: 'euint128', value: 899_999_999n },
      contractAddress: vault.address,
      userAddress: alice.account.address,
    });
    await vault.write.setLimit([encTightLimit.encryptedValue, encTightLimit.inputProof], { account: alice.account });

    const [newWithinHandle] = await vault.read.getLimitCheck([alice.account.address]);
    assert.notEqual(newWithinHandle, withinHandle);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: newWithinHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      false,
    );

    // Bob is NOT automatically authorized on the new handle until Alice re-grants Risk Pass.
    await assert.rejects(() =>
      fhevm.helpers.decryptBool({
        ebool: newWithinHandle,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
    );

    // Re-granting lets Bob see the updated NO result; revoking marks it inactive.
    await vault.write.grantRiskPass([bob.account.address], { account: alice.account });
    const [updatedBobPass] = await vault.read.getRiskPass([alice.account.address, bob.account.address]);
    assert.equal(
      await fhevm.helpers.decryptBool({
        ebool: updatedBobPass,
        contractAddress: vault.address,
        userAddress: bob.account.address,
      }),
      false,
    );

    await vault.write.revokeRiskPass([bob.account.address], { account: alice.account });
    assert.equal(await vault.read.hasRiskPass([alice.account.address, bob.account.address]), false);
    const [, , activeAfterRevoke] = await vault.read.getRiskPass([alice.account.address, bob.account.address]);
    assert.equal(activeAfterRevoke, false);
  });

  void it('handles large holdings and prices in euint128 without overflowing uint64', async function () {
    const vault = await deployVault();
    // 10^12 * 10^9 = 10^21, well above uint64 max (~1.84 * 10^19) but safely inside uint128.
    const amounts = [1_000_000_000_000n, 0n, 0n] as const;
    const prices = [1_000_000_000n, 1_000_000_000n, 1_000_000_000n] as const;
    const scenarios = [
      [2_500, 0, 0],
      [5_000, 0, 0],
      [0, 0, 0],
    ];

    await vault.write.setPrices([[...prices]], { account: alice.account });
    await vault.write.setScenarios([scenarios], { account: alice.account });

    const encrypted = await encryptAmounts(vault.address, alice.account.address, amounts);
    await vault.write.submitHoldings([encrypted.encryptedValues, encrypted.inputProof], { account: alice.account });
    await vault.write.computeRisk({ account: alice.account });

    const [valueHandle, lossHandles] = await vault.read.getRiskReport([alice.account.address]);
    assert.equal(
      await fhevm.helpers.decryptUint128({
        euint128: valueHandle,
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      1_000_000_000_000_000_000_000n,
    );
    assert.equal(
      await fhevm.helpers.decryptUint128({
        euint128: lossHandles[0],
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      250_000_000_000_000_000_000n,
    );
    assert.equal(
      await fhevm.helpers.decryptUint128({
        euint128: lossHandles[2],
        contractAddress: vault.address,
        userAddress: alice.account.address,
      }),
      0n,
    );
  });
});
