import { buildModule } from '@nomicfoundation/hardhat-ignition/modules';

export const DEFAULT_ASSET_SYMBOLS = ['NVDAB', 'AAPLB', 'TSLAB', 'MSFTB', 'GOOGB'] as const;

export default buildModule('AurenShieldVaultModule', (m) => {
  const symbols = m.getParameter('symbols', [...DEFAULT_ASSET_SYMBOLS]);
  const vault = m.contract('AurenShieldVault', [symbols]);

  return { vault };
});
