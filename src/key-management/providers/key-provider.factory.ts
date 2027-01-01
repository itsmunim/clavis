import { AppConfigService } from '../../common/config/app-config.service.js';
import type { KeyEncryptionProvider, TenantKeyMaterialStore } from '../../types/index.js';
import { LocalWrappedProvider } from './local-wrapped.provider.js';
import { loadRootKeyFromFile } from './root-key.loader.js';

export function createKeyEncryptionProvider(
  config: AppConfigService,
  store: TenantKeyMaterialStore,
): KeyEncryptionProvider {
  const rootKey = loadRootKeyFromFile(config.platformRootKeyFile);
  const nextRootKey = config.platformRootKeyFileNew
    ? loadRootKeyFromFile(config.platformRootKeyFileNew)
    : null;
  const activeRootKeyFingerprint = store.getActiveRootKeyFingerprint
    ? () => store.getActiveRootKeyFingerprint!()
    : undefined;
  return new LocalWrappedProvider(rootKey, store, {
    nextRootKey,
    activeRootKeyFingerprint,
  });
}
