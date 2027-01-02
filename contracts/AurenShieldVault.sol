// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, euint128, externalEuint64, externalEuint128} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title AUREN Shield Encrypted Vault
/// @notice Stores per-user portfolio holdings as encrypted `euint64` amounts using Zama FHEVM,
///         combines them with public asset prices and stress-test scenarios, computes encrypted
///         portfolio value, stress-test losses, concentration checks, and risk-limit checks,
///         and lets owners selectively share ONLY the yes/no limit outcome via Risk Pass.
/// @dev Milestones through Day 14 (Jan 2):
///      - Day 4 (Dec 23): `submitHoldings` encrypted vault storage.
///      - Day 5 (Dec 24): `setPrices` and `setScenarios` public market/scenario inputs.
///      - Day 6 (Dec 25): `computeRisk` (part 1) encrypted portfolio value and 3 stress-test losses.
///      - Day 7 (Dec 26): encrypted concentration check (`position_i / total > X%`) without division.
///      - Day 8 (Dec 27): `setLimit` and encrypted limit check returning yes/no (`ebool`).
///      - Day 9 (Dec 28): `grantRiskPass` sharing only the encrypted yes/no handle with a verifier.
contract AurenShieldVault is ZamaMultiChainConfig {
    /// @notice Maximum number of assets a vault instance can track to keep FHE operations bounded.
    uint256 public constant MAX_ASSETS = 16;

    /// @notice Fixed number of stress-test scenarios evaluated by `computeRisk`.
    uint256 public constant SCENARIO_COUNT = 3;

    /// @notice Basis points denominator (100% = 10,000 bps).
    uint16 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Recommended fixed-point scale for USD prices pushed via `setPrices` (6 decimals).
    uint64 public constant PRICE_SCALE = 1_000_000;

    /// @notice Default single-position concentration threshold in basis points (40%).
    uint16 public constant DEFAULT_CONCENTRATION_BPS = 4_000;

    /// @notice Encrypted risk snapshot produced by `computeRisk`.
    struct RiskReport {
        euint128 portfolioValue;
        euint128[SCENARIO_COUNT] stressLosses;
        ebool isConcentrated;
        uint16 concentrationThresholdBps;
        uint64 computedAt;
        bool exists;
    }

    /// @notice Encrypted concentration check result produced by `computeRisk` or `checkConcentration`.
    struct ConcentrationCheck {
        ebool isConcentrated;
        uint16 thresholdBps;
        uint64 checkedAt;
        bool exists;
    }

    /// @notice Encrypted risk-limit check result (`true` iff all 3 stress-test losses <= maxLossLimit).
    struct LimitCheck {
        ebool isWithinLimit;
        uint64 checkedAt;
        bool exists;
    }

    /// @notice Snapshot of a Risk Pass granted by a portfolio owner to a verifier address.
    struct RiskPassGrant {
        ebool resultHandle;
        uint64 grantedAt;
        bool active;
    }

    /// @notice Thrown when a caller without owner privileges invokes an admin function.
    error Unauthorized(address caller);

    /// @notice Thrown when the constructor receives no asset symbols.
    error EmptyAssetList();

    /// @notice Thrown when the constructor receives more than `MAX_ASSETS` symbols.
    error TooManyAssets(uint256 maxAllowed, uint256 actual);

    /// @notice Thrown when an asset symbol string is empty.
    error EmptyAssetSymbol(uint256 index);

    /// @notice Thrown when duplicate asset symbols are provided in the constructor.
    error DuplicateAssetSymbol(string symbol);

    /// @notice Thrown when `assetId` is outside `[0, assetCount)`.
    error InvalidAssetId(uint256 assetId, uint256 count);

    /// @notice Thrown when `scenarioId` is outside `[0, SCENARIO_COUNT)`.
    error InvalidScenarioId(uint256 scenarioId, uint256 count);

    /// @notice Thrown when `submitHoldings` receives a different number of amounts than `assetCount`.
    error InvalidHoldingsLength(uint256 expected, uint256 actual);

    /// @notice Thrown when `setPrices` receives a different number of prices than `assetCount`.
    error InvalidPricesLength(uint256 expected, uint256 actual);

    /// @notice Thrown when a price passed to `setPrices` is zero.
    error ZeroPrice(uint256 assetId);

    /// @notice Thrown when `setScenarios` does not receive exactly `SCENARIO_COUNT` scenarios.
    error InvalidScenarioCount(uint256 expected, uint256 actual);

    /// @notice Thrown when a scenario vector does not match `assetCount`.
    error InvalidScenarioLength(uint256 scenarioId, uint256 expected, uint256 actual);

    /// @notice Thrown when a scenario shock exceeds `BPS_DENOMINATOR` (100%).
    error InvalidScenarioShock(uint256 scenarioId, uint256 assetId, uint16 shockBps);

    /// @notice Thrown when a concentration threshold exceeds `BPS_DENOMINATOR` (100%).
    error InvalidConcentrationThreshold(uint16 thresholdBps);

    /// @notice Thrown when risk or concentration computation runs before the caller submits holdings.
    error NoHoldingsSubmitted(address account);

    /// @notice Thrown when risk or concentration computation runs before prices are set.
    error PricesNotSet();

    /// @notice Thrown when `computeRisk` runs before stress-test scenarios are set.
    error ScenariosNotSet();

    /// @notice Thrown when a limit check runs before the caller sets an encrypted risk limit.
    error LimitNotSet(address account);

    /// @notice Thrown when a limit check runs before the caller computes a risk report.
    error RiskReportNotComputed(address account);

    /// @notice Thrown when `grantRiskPass` runs before a limit check result exists.
    error LimitCheckNotComputed(address account);

    /// @notice Thrown when `grantRiskPass` or `revokeRiskPass` receives the zero address.
    error InvalidVerifier(address verifier);

    /// @notice Emitted when an account submits or replaces its encrypted holdings.
    /// @dev Intentionally excludes all holding values so no portfolio information leaks in logs.
    event HoldingsSubmitted(address indexed owner, uint256 assetCount, uint64 updatedAt);

    /// @notice Emitted when public asset prices are updated.
    /// @dev Prices are intentionally public; holdings remain encrypted.
    event PricesUpdated(address indexed updater, uint64[] prices, uint64 updatedAt);

    /// @notice Emitted when stress-test scenario shock vectors are updated.
    event ScenariosUpdated(address indexed updater, uint256 scenarioCount, uint64 updatedAt);

    /// @notice Emitted when the default concentration threshold is updated.
    event ConcentrationThresholdUpdated(address indexed updater, uint16 thresholdBps);

    /// @notice Emitted when an account computes its encrypted portfolio risk snapshot.
    /// @dev Intentionally excludes all encrypted values and risk results.
    event RiskComputed(address indexed owner, uint16 thresholdBps, uint64 computedAt);

    /// @notice Emitted when an account runs an encrypted concentration check.
    /// @dev Intentionally excludes the encrypted boolean outcome.
    event ConcentrationChecked(address indexed owner, uint16 thresholdBps, uint64 checkedAt);

    /// @notice Emitted when an account sets or updates its encrypted max-loss risk limit.
    /// @dev Intentionally excludes the encrypted limit value.
    event LimitSet(address indexed owner, uint64 updatedAt);

    /// @notice Emitted when an account evaluates whether all stress-test losses are within its limit.
    /// @dev Intentionally excludes the encrypted yes/no outcome.
    event LimitChecked(address indexed owner, uint64 checkedAt);

    /// @notice Emitted when a portfolio owner grants a verifier access to the yes/no Risk Pass handle.
    /// @dev Intentionally excludes the encrypted yes/no outcome.
    event RiskPassGranted(address indexed owner, address indexed verifier, uint64 grantedAt);

    /// @notice Emitted when a portfolio owner marks a Risk Pass grant inactive in the registry.
    event RiskPassRevoked(address indexed owner, address indexed verifier, uint64 revokedAt);

    /// @notice Vault administrator permitted to update public prices, scenarios, and default threshold.
    address public owner;

    /// @notice Public asset prices in USD scaled uniformly (recommended `PRICE_SCALE = 1e6`).
    bool public pricesSet;
    uint64 public pricesUpdatedAt;

    /// @notice Whether stress-test scenarios have been configured.
    bool public scenariosSet;
    uint64 public scenariosUpdatedAt;

    /// @notice Default single-position concentration threshold (basis points) used by `computeRisk`.
    uint16 public concentrationThresholdBps;

    string[] private _assetSymbols;
    uint64[] private _prices;
    mapping(uint256 => uint16[]) private _scenarios;

    mapping(address => mapping(uint256 => euint64)) private _holdings;
    mapping(address => bool) private _hasHoldings;
    mapping(address => uint64) private _holdingsUpdatedAt;

    mapping(address => RiskReport) private _riskReports;
    mapping(address => ConcentrationCheck) private _concentrationChecks;

    mapping(address => euint128) private _riskLimits;
    mapping(address => bool) private _hasLimit;
    mapping(address => uint64) private _limitUpdatedAt;
    mapping(address => LimitCheck) private _limitChecks;

    mapping(address => mapping(address => RiskPassGrant)) private _riskPassGrants;

    modifier onlyOwner() {
        if (msg.sender != owner) {
            revert Unauthorized(msg.sender);
        }
        _;
    }

    /// @notice Creates a new vault tracking the specified asset symbols (e.g., `["NVDAB", "AAPLB", ...]`).
    /// @param initialSymbols Ordered list of unique, non-empty ticker symbols tracked by this vault.
    constructor(string[] memory initialSymbols) {
        uint256 len = initialSymbols.length;
        if (len == 0) {
            revert EmptyAssetList();
        }
        if (len > MAX_ASSETS) {
            revert TooManyAssets(MAX_ASSETS, len);
        }

        owner = msg.sender;
        concentrationThresholdBps = DEFAULT_CONCENTRATION_BPS;

        for (uint256 i = 0; i < len; ) {
            string memory symbol = initialSymbols[i];
            if (bytes(symbol).length == 0) {
                revert EmptyAssetSymbol(i);
            }
            bytes32 symbolHash = keccak256(bytes(symbol));
            for (uint256 j = 0; j < i; ) {
                if (keccak256(bytes(_assetSymbols[j])) == symbolHash) {
                    revert DuplicateAssetSymbol(symbol);
                }
                unchecked {
                    ++j;
                }
            }
            _assetSymbols.push(symbol);
            _prices.push(0);
            unchecked {
                ++i;
            }
        }
    }

    /// @notice Stores or replaces the caller's full vector of encrypted asset amounts.
    /// @param encryptedAmounts Ordered encrypted share/token amounts matching `getAssetSymbols()`.
    /// @param inputProof Batched ZK input proof binding all ciphertexts to `(this, msg.sender)`.
    function submitHoldings(externalEuint64[] calldata encryptedAmounts, bytes calldata inputProof) external {
        uint256 len = _assetSymbols.length;
        if (encryptedAmounts.length != len) {
            revert InvalidHoldingsLength(len, encryptedAmounts.length);
        }

        for (uint256 i = 0; i < len; ) {
            euint64 amount = FHE.fromExternal(encryptedAmounts[i], inputProof);
            _holdings[msg.sender][i] = amount;

            // Allow the contract to run future encrypted risk computations on these holdings.
            FHE.allowThis(amount);
            // Allow only the portfolio owner to decrypt their own raw holdings.
            FHE.allow(amount, msg.sender);

            unchecked {
                ++i;
            }
        }

        uint64 updatedAt = uint64(block.timestamp);
        _hasHoldings[msg.sender] = true;
        _holdingsUpdatedAt[msg.sender] = updatedAt;

        emit HoldingsSubmitted(msg.sender, len, updatedAt);
    }

    /// @notice Updates the public asset prices used for encrypted valuation and risk checks.
    /// @param prices Ordered non-zero prices matching `getAssetSymbols()`, uniformly scaled (e.g., `1e6`).
    function setPrices(uint64[] calldata prices) external onlyOwner {
        uint256 len = _assetSymbols.length;
        if (prices.length != len) {
            revert InvalidPricesLength(len, prices.length);
        }

        uint64[] memory stored = new uint64[](len);
        for (uint256 i = 0; i < len; ) {
            uint64 price = prices[i];
            if (price == 0) {
                revert ZeroPrice(i);
            }
            _prices[i] = price;
            stored[i] = price;
            unchecked {
                ++i;
            }
        }

        uint64 updatedAt = uint64(block.timestamp);
        pricesSet = true;
        pricesUpdatedAt = updatedAt;

        emit PricesUpdated(msg.sender, stored, updatedAt);
    }

    /// @notice Configures the three stress-test drawdown scenarios in basis points (0..10,000).
    /// @dev Example: `2000` represents a `-20%` price shock for that asset in that scenario.
    /// @param scenarioShocksBps Three ordered drawdown vectors, each matching `getAssetSymbols()`.
    function setScenarios(uint16[][] calldata scenarioShocksBps) external onlyOwner {
        if (scenarioShocksBps.length != SCENARIO_COUNT) {
            revert InvalidScenarioCount(SCENARIO_COUNT, scenarioShocksBps.length);
        }

        uint256 len = _assetSymbols.length;
        for (uint256 s = 0; s < SCENARIO_COUNT; ) {
            uint16[] calldata shocks = scenarioShocksBps[s];
            if (shocks.length != len) {
                revert InvalidScenarioLength(s, len, shocks.length);
            }

            delete _scenarios[s];
            for (uint256 i = 0; i < len; ) {
                uint16 shock = shocks[i];
                if (shock > BPS_DENOMINATOR) {
                    revert InvalidScenarioShock(s, i, shock);
                }
                _scenarios[s].push(shock);
                unchecked {
                    ++i;
                }
            }

            unchecked {
                ++s;
            }
        }

        uint64 updatedAt = uint64(block.timestamp);
        scenariosSet = true;
        scenariosUpdatedAt = updatedAt;

        emit ScenariosUpdated(msg.sender, SCENARIO_COUNT, updatedAt);
    }

    /// @notice Updates the default single-position concentration threshold used by `computeRisk`.
    /// @param thresholdBps Threshold in basis points (0..10,000). E.g., `4000` = 40%.
    function setConcentrationThreshold(uint16 thresholdBps) external onlyOwner {
        if (thresholdBps > BPS_DENOMINATOR) {
            revert InvalidConcentrationThreshold(thresholdBps);
        }
        concentrationThresholdBps = thresholdBps;
        emit ConcentrationThresholdUpdated(msg.sender, thresholdBps);
    }

    /// @notice Computes the caller's encrypted portfolio value, three stress-test losses, and
    ///         single-position concentration flag against `concentrationThresholdBps`.
    /// @dev All outputs are authorized for both this contract (for future Risk Pass / limit checks)
    ///      and `msg.sender` only. No plaintext portfolio metrics are exposed onchain.
    /// @return portfolioValue Encrypted total portfolio value (`sum(holding_i * price_i)`).
    /// @return stressLosses Encrypted loss for each of the 3 scenarios (`sum(v_i * shock_s_i) / 10_000`).
    /// @return isConcentrated Encrypted boolean: true iff any position strictly exceeds threshold%.
    function computeRisk()
        external
        returns (euint128 portfolioValue, euint128[SCENARIO_COUNT] memory stressLosses, ebool isConcentrated)
    {
        if (!_hasHoldings[msg.sender]) {
            revert NoHoldingsSubmitted(msg.sender);
        }
        if (!pricesSet) {
            revert PricesNotSet();
        }
        if (!scenariosSet) {
            revert ScenariosNotSet();
        }

        (euint128[] memory positionValues, euint128 totalValue) = _computePositionValues(msg.sender);
        portfolioValue = totalValue;
        FHE.allowThis(portfolioValue);
        FHE.allow(portfolioValue, msg.sender);

        uint256 len = _assetSymbols.length;
        for (uint256 s = 0; s < SCENARIO_COUNT; ) {
            euint128 weightedLossSum = FHE.asEuint128(0);
            uint16[] storage shocks = _scenarios[s];

            for (uint256 i = 0; i < len; ) {
                uint16 shock = shocks[i];
                if (shock > 0) {
                    euint128 weightedLoss = FHE.mul(positionValues[i], uint128(shock));
                    weightedLossSum = FHE.add(weightedLossSum, weightedLoss);
                }
                unchecked {
                    ++i;
                }
            }

            euint128 scenarioLoss = FHE.div(weightedLossSum, uint128(BPS_DENOMINATOR));
            FHE.allowThis(scenarioLoss);
            FHE.allow(scenarioLoss, msg.sender);
            stressLosses[s] = scenarioLoss;

            unchecked {
                ++s;
            }
        }

        uint16 thresholdBps = concentrationThresholdBps;
        isConcentrated = _evaluateConcentration(positionValues, totalValue, thresholdBps);
        FHE.allowThis(isConcentrated);
        FHE.allow(isConcentrated, msg.sender);

        uint64 computedAt = uint64(block.timestamp);
        RiskReport storage report = _riskReports[msg.sender];
        report.portfolioValue = portfolioValue;
        report.stressLosses = stressLosses;
        report.isConcentrated = isConcentrated;
        report.concentrationThresholdBps = thresholdBps;
        report.computedAt = computedAt;
        report.exists = true;

        _concentrationChecks[msg.sender] = ConcentrationCheck({
            isConcentrated: isConcentrated,
            thresholdBps: thresholdBps,
            checkedAt: computedAt,
            exists: true
        });

        emit RiskComputed(msg.sender, thresholdBps, computedAt);
        emit ConcentrationChecked(msg.sender, thresholdBps, computedAt);

        if (_hasLimit[msg.sender]) {
            _evaluateLimit(msg.sender);
        }
    }

    /// @notice Stores or replaces the caller's encrypted max-loss risk limit (scaled like `portfolioValue`).
    /// @dev If the caller already has a computed risk report, also refreshes their encrypted limit check.
    /// @param encryptedMaxLoss Encrypted maximum acceptable loss across all 3 stress-test scenarios.
    /// @param inputProof ZK input proof binding `encryptedMaxLoss` to `(this, msg.sender)`.
    function setLimit(externalEuint128 encryptedMaxLoss, bytes calldata inputProof) external {
        euint128 maxLoss = FHE.fromExternal(encryptedMaxLoss, inputProof);
        _riskLimits[msg.sender] = maxLoss;

        // Only this contract and the portfolio owner may compute with or decrypt the limit.
        FHE.allowThis(maxLoss);
        FHE.allow(maxLoss, msg.sender);

        uint64 updatedAt = uint64(block.timestamp);
        _hasLimit[msg.sender] = true;
        _limitUpdatedAt[msg.sender] = updatedAt;

        emit LimitSet(msg.sender, updatedAt);

        if (_riskReports[msg.sender].exists) {
            _evaluateLimit(msg.sender);
        }
    }

    /// @notice Evaluates whether all three stress-test losses are within the caller's encrypted limit.
    /// @dev Returns encrypted `true` iff `loss[0] <= limit && loss[1] <= limit && loss[2] <= limit`.
    /// @return isWithinLimit Encrypted boolean authorized only for this contract and `msg.sender`.
    function checkLimit() external returns (ebool isWithinLimit) {
        if (!_hasLimit[msg.sender]) {
            revert LimitNotSet(msg.sender);
        }
        if (!_riskReports[msg.sender].exists) {
            revert RiskReportNotComputed(msg.sender);
        }
        return _evaluateLimit(msg.sender);
    }

    /// @notice Grants `verifier` read/decryption access to ONLY the caller's current yes/no limit check.
    /// @dev Never grants ACL access to holdings, prices, risk limits, portfolio value, stress losses,
    ///      or concentration flags. Re-call `grantRiskPass` after recomputing risk to share the new handle.
    /// @param verifier Address (e.g., lender) authorized to decrypt the yes/no Risk Pass boolean.
    function grantRiskPass(address verifier) external {
        if (verifier == address(0)) {
            revert InvalidVerifier(verifier);
        }
        LimitCheck storage limitCheck = _limitChecks[msg.sender];
        if (!limitCheck.exists) {
            revert LimitCheckNotComputed(msg.sender);
        }

        ebool resultHandle = limitCheck.isWithinLimit;
        FHE.allow(resultHandle, verifier);

        uint64 grantedAt = uint64(block.timestamp);
        _riskPassGrants[msg.sender][verifier] = RiskPassGrant({
            resultHandle: resultHandle,
            grantedAt: grantedAt,
            active: true
        });

        emit RiskPassGranted(msg.sender, verifier, grantedAt);
    }

    /// @notice Marks an existing Risk Pass registry entry as inactive for `verifier`.
    /// @dev Note: Zama FHEVM ACL permissions on historical ciphertext handles are immutable once granted.
    ///      Deactivating prevents this contract from surfacing the old handle as active, while newly
    ///      computed limit checks produce fresh handles that `verifier` cannot decrypt.
    function revokeRiskPass(address verifier) external {
        if (verifier == address(0)) {
            revert InvalidVerifier(verifier);
        }
        _riskPassGrants[msg.sender][verifier].active = false;
        emit RiskPassRevoked(msg.sender, verifier, uint64(block.timestamp));
    }

    /// @notice Checks whether any single position strictly exceeds `thresholdBps` of the caller's
    ///         total portfolio value using cross-multiplied encrypted comparisons (no division).
    /// @dev Evaluates `position_i * 10_000 > totalValue * thresholdBps` across all assets.
    ///      When `totalValue == 0`, returns encrypted `false`.
    /// @param thresholdBps Concentration limit in basis points (0..10,000). E.g., `5000` = 50%.
    /// @return isConcentrated Encrypted boolean flag authorized only for this contract and `msg.sender`.
    function checkConcentration(uint16 thresholdBps) external returns (ebool isConcentrated) {
        if (thresholdBps > BPS_DENOMINATOR) {
            revert InvalidConcentrationThreshold(thresholdBps);
        }
        if (!_hasHoldings[msg.sender]) {
            revert NoHoldingsSubmitted(msg.sender);
        }
        if (!pricesSet) {
            revert PricesNotSet();
        }

        (euint128[] memory positionValues, euint128 totalValue) = _computePositionValues(msg.sender);
        isConcentrated = _evaluateConcentration(positionValues, totalValue, thresholdBps);
        FHE.allowThis(isConcentrated);
        FHE.allow(isConcentrated, msg.sender);

        uint64 checkedAt = uint64(block.timestamp);
        _concentrationChecks[msg.sender] = ConcentrationCheck({
            isConcentrated: isConcentrated,
            thresholdBps: thresholdBps,
            checkedAt: checkedAt,
            exists: true
        });

        emit ConcentrationChecked(msg.sender, thresholdBps, checkedAt);
    }

    /// @notice Returns the number of assets tracked by this vault.
    function assetCount() external view returns (uint256) {
        return _assetSymbols.length;
    }

    /// @notice Returns the symbol at `assetId`.
    function assetSymbol(uint256 assetId) external view returns (string memory) {
        uint256 len = _assetSymbols.length;
        if (assetId >= len) {
            revert InvalidAssetId(assetId, len);
        }
        return _assetSymbols[assetId];
    }

    /// @notice Returns all tracked asset symbols in order.
    function getAssetSymbols() external view returns (string[] memory) {
        return _assetSymbols;
    }

    /// @notice Returns all configured public asset prices in asset order.
    function getPrices() external view returns (uint64[] memory) {
        return _prices;
    }

    /// @notice Returns the shock vector (in basis points) for a single stress-test scenario.
    function getScenario(uint256 scenarioId) external view returns (uint16[] memory) {
        if (scenarioId >= SCENARIO_COUNT) {
            revert InvalidScenarioId(scenarioId, SCENARIO_COUNT);
        }
        return _scenarios[scenarioId];
    }

    /// @notice Returns all three stress-test shock vectors in basis points.
    function getScenarios() external view returns (uint16[][] memory scenarios) {
        scenarios = new uint16[][](SCENARIO_COUNT);
        for (uint256 s = 0; s < SCENARIO_COUNT; ) {
            scenarios[s] = _scenarios[s];
            unchecked {
                ++s;
            }
        }
    }

    /// @notice Returns whether `account` has submitted holdings at least once.
    function hasHoldings(address account) external view returns (bool) {
        return _hasHoldings[account];
    }

    /// @notice Returns the block timestamp of `account`'s latest submission, or `0` if none.
    function holdingsUpdatedAt(address account) external view returns (uint64) {
        return _holdingsUpdatedAt[account];
    }

    /// @notice Returns the encrypted handle for `account`'s holding of `assetId`.
    /// @dev Returning a handle does not reveal its plaintext; only ACL-authorized addresses can decrypt it.
    function getHolding(address account, uint256 assetId) external view returns (euint64) {
        uint256 len = _assetSymbols.length;
        if (assetId >= len) {
            revert InvalidAssetId(assetId, len);
        }
        return _holdings[account][assetId];
    }

    /// @notice Returns all encrypted holding handles for `account` in asset order.
    /// @dev Returning handles does not reveal plaintexts; only ACL-authorized addresses can decrypt them.
    function getHoldings(address account) external view returns (euint64[] memory handles) {
        uint256 len = _assetSymbols.length;
        handles = new euint64[](len);
        for (uint256 i = 0; i < len; ) {
            handles[i] = _holdings[account][i];
            unchecked {
                ++i;
            }
        }
    }

    /// @notice Returns whether `account` has a computed risk report.
    function hasRiskReport(address account) external view returns (bool) {
        return _riskReports[account].exists;
    }

    /// @notice Returns the encrypted risk report handles for `account`.
    /// @dev Only ACL-authorized addresses (the portfolio owner) can decrypt the returned handles.
    function getRiskReport(
        address account
    )
        external
        view
        returns (
            euint128 portfolioValue,
            euint128[SCENARIO_COUNT] memory stressLosses,
            ebool isConcentrated,
            uint16 thresholdBps,
            uint64 computedAt
        )
    {
        RiskReport storage report = _riskReports[account];
        return (
            report.portfolioValue,
            report.stressLosses,
            report.isConcentrated,
            report.concentrationThresholdBps,
            report.computedAt
        );
    }

    /// @notice Returns whether `account` has a recorded concentration check.
    function hasConcentrationCheck(address account) external view returns (bool) {
        return _concentrationChecks[account].exists;
    }

    /// @notice Returns the encrypted concentration check handle and metadata for `account`.
    function getConcentrationResult(
        address account
    ) external view returns (ebool isConcentrated, uint16 thresholdBps, uint64 checkedAt) {
        ConcentrationCheck storage result = _concentrationChecks[account];
        return (result.isConcentrated, result.thresholdBps, result.checkedAt);
    }

    /// @notice Returns whether `account` has configured an encrypted risk limit.
    function hasLimit(address account) external view returns (bool) {
        return _hasLimit[account];
    }

    /// @notice Returns the block timestamp of `account`'s latest risk limit update, or `0` if none.
    function limitUpdatedAt(address account) external view returns (uint64) {
        return _limitUpdatedAt[account];
    }

    /// @notice Returns the encrypted risk-limit handle for `account` (owner-only decryption).
    function getLimit(address account) external view returns (euint128) {
        return _riskLimits[account];
    }

    /// @notice Returns whether `account` has an evaluated encrypted limit check result.
    function hasLimitCheck(address account) external view returns (bool) {
        return _limitChecks[account].exists;
    }

    /// @notice Returns the encrypted yes/no limit check handle and timestamp for `account`.
    function getLimitCheck(address account) external view returns (ebool isWithinLimit, uint64 checkedAt) {
        LimitCheck storage result = _limitChecks[account];
        return (result.isWithinLimit, result.checkedAt);
    }

    /// @notice Returns whether `portfolioOwner` currently has an active Risk Pass grant for `verifier`.
    function hasRiskPass(address portfolioOwner, address verifier) external view returns (bool) {
        return _riskPassGrants[portfolioOwner][verifier].active;
    }

    /// @notice Returns the encrypted yes/no Risk Pass handle granted by `portfolioOwner` to `verifier`.
    /// @dev Only `portfolioOwner` and `verifier` (if granted via `grantRiskPass`) can decrypt the handle.
    function getRiskPass(
        address portfolioOwner,
        address verifier
    ) external view returns (ebool isWithinLimit, uint64 grantedAt, bool active) {
        RiskPassGrant storage grant = _riskPassGrants[portfolioOwner][verifier];
        return (grant.resultHandle, grant.grantedAt, grant.active);
    }

    /// @dev Evaluates `(loss[0] <= limit) && (loss[1] <= limit) && (loss[2] <= limit)` privately.
    function _evaluateLimit(address account) internal returns (ebool isWithinLimit) {
        euint128 limit = _riskLimits[account];
        euint128[SCENARIO_COUNT] storage losses = _riskReports[account].stressLosses;

        isWithinLimit = FHE.asEbool(true);
        for (uint256 s = 0; s < SCENARIO_COUNT; ) {
            ebool scenarioWithin = FHE.le(losses[s], limit);
            isWithinLimit = FHE.and(isWithinLimit, scenarioWithin);
            unchecked {
                ++s;
            }
        }

        FHE.allowThis(isWithinLimit);
        FHE.allow(isWithinLimit, account);

        uint64 checkedAt = uint64(block.timestamp);
        _limitChecks[account] = LimitCheck({isWithinLimit: isWithinLimit, checkedAt: checkedAt, exists: true});

        emit LimitChecked(account, checkedAt);
    }

    /// @dev Computes encrypted position values (`holding_i * price_i`) and their sum in `euint128`.
    function _computePositionValues(
        address account
    ) internal returns (euint128[] memory positionValues, euint128 totalValue) {
        uint256 len = _assetSymbols.length;
        positionValues = new euint128[](len);
        totalValue = FHE.asEuint128(0);

        for (uint256 i = 0; i < len; ) {
            euint128 value = FHE.mul(FHE.asEuint128(_holdings[account][i]), uint128(_prices[i]));
            positionValues[i] = value;
            totalValue = FHE.add(totalValue, value);
            unchecked {
                ++i;
            }
        }
    }

    /// @dev Checks `position_i * BPS_DENOMINATOR > totalValue * thresholdBps` across all positions.
    ///      Uses multiplication and comparison only (no encrypted division, no divide-by-zero edge case).
    function _evaluateConcentration(
        euint128[] memory positionValues,
        euint128 totalValue,
        uint16 thresholdBps
    ) internal returns (ebool anyConcentrated) {
        uint256 len = positionValues.length;
        euint128 scaledTotal = FHE.mul(totalValue, uint128(thresholdBps));
        anyConcentrated = FHE.asEbool(false);

        for (uint256 i = 0; i < len; ) {
            euint128 scaledPosition = FHE.mul(positionValues[i], uint128(BPS_DENOMINATOR));
            ebool exceeds = FHE.gt(scaledPosition, scaledTotal);
            anyConcentrated = FHE.or(anyConcentrated, exceeds);
            unchecked {
                ++i;
            }
        }
    }
}
