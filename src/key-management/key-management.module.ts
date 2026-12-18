import { Module } from '@nestjs/common';
import { AppConfigService } from '../common/config/app-config.service.js';
import { DatabaseModule } from '../database/database.module.js';
import type { TenantKeyMaterialStore } from '../types/index.js';
import { KEY_ENCRYPTION_PROVIDER, TENANT_KEY_MATERIAL_STORE } from './key-provider.constants.js';
import { createKeyEncryptionProvider } from './providers/key-provider.factory.js';
import { TypeOrmTenantKeyMaterialStore } from './providers/typeorm-tenant-key-material.store.js';
import { TenantKeyVersionRepository } from './tenant-key-version.repository.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    TenantKeyVersionRepository,
    {
      provide: TENANT_KEY_MATERIAL_STORE,
      useClass: TypeOrmTenantKeyMaterialStore,
    },
    {
      provide: KEY_ENCRYPTION_PROVIDER,
      inject: [AppConfigService, TENANT_KEY_MATERIAL_STORE],
      useFactory: (config: AppConfigService, store: TenantKeyMaterialStore) =>
        createKeyEncryptionProvider(config, store),
    },
  ],
  exports: [KEY_ENCRYPTION_PROVIDER, TENANT_KEY_MATERIAL_STORE, TenantKeyVersionRepository],
})
export class KeyManagementModule {}
