// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title AUREN Shield Encrypted Vault
/// @notice Stores per-user portfolio holdings as encrypted `euint64` amounts using Zama FHEVM.
/// @dev Day 4 milestone: confidential vault storage (`submitHoldings`). Prices, stress-test
///      scenarios, risk computations, concentration checks, limits, and Risk Pass sharing
///      build directly on top of these encrypted handles in subsequent milestones.
contract AurenShieldVault is ZamaMultiChainConfig {
    /// @notice Maximum number of assets a vault instance can track to keep FHE operations bounded.
    uint256 public constant MAX_ASSETS = 16;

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

    /// @notice Thrown when `submitHoldings` receives a different number of amounts than `assetCount`.
    error InvalidHoldingsLength(uint256 expected, uint256 actual);

    /// @notice Emitted when an account submits or replaces its encrypted holdings.
    /// @dev Intentionally excludes all holding values so no portfolio information leaks in logs.
    event HoldingsSubmitted(address indexed owner, uint256 assetCount, uint64 updatedAt);

    string[] private _assetSymbols;
    mapping(address => mapping(uint256 => euint64)) private _holdings;
    mapping(address => bool) private _hasHoldings;
    mapping(address => uint64) private _holdingsUpdatedAt;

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
}
