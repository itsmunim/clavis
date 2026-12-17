import { AppConfigService } from '../../common/config/app-config.service.js';
import { KeyEncryptionProvider, TenantKeyMaterialStore } from './key-encryption-provider.interface.js';
import { LocalWrappedProvider } from './local-wrapped.provider.js';
import { loadRootKeyFromFile } from './root-key.loader.js';

export function createKeyEncryptionProvider(
  config: AppConfigService,
  store: TenantKeyMaterialStore,
): KeyEncryptionProvider {
  return new LocalWrappedProvider(loadRootKeyFromFile(config.platformRootKeyFile), store);
}
