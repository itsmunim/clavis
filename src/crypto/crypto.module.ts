import { Module } from '@nestjs/common';
import { KeyManagementModule } from '../key-management/key-management.module.js';
import { PayloadCryptoService } from './payload-crypto.service.js';

@Module({
  imports: [KeyManagementModule],
  providers: [PayloadCryptoService],
  exports: [PayloadCryptoService],
})
export class CryptoModule {}
