import { Module } from '@nestjs/common';
import { AppConfigService } from '../common/config/app-config.service.js';
import { DatabaseModule } from '../database/database.module.js';
import { KEY_ENCRYPTION_PROVIDER } from './key-provider.constants.js';
import { createKeyEncryptionProvider } from './providers/key-provider.factory.js';
import { TenantKeyMaterialStore } from './providers/key-encryption-provider.interface.js';
import { TypeOrmTenantKeyMaterialStore } from './providers/typeorm-tenant-key-material.store.js';
import { TenantKeyVersionRepository } from './tenant-key-version.repository.js';

@Module({
  imports: [DatabaseModule],
  providers: [
    TenantKeyVersionRepository,
    {
      provide: TenantKeyMaterialStore,
      useClass: TypeOrmTenantKeyMaterialStore,
    },
    {
      provide: KEY_ENCRYPTION_PROVIDER,
      inject: [AppConfigService, TenantKeyMaterialStore],
      useFactory: (config: AppConfigService, store: TenantKeyMaterialStore) =>
        createKeyEncryptionProvider(config, store),
    },
  ],
  exports: [KEY_ENCRYPTION_PROVIDER, TenantKeyMaterialStore, TenantKeyVersionRepository],
})
export class KeyManagementModule {}
