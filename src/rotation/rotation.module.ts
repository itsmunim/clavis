import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { KeyManagementModule } from '../key-management/key-management.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { RotationController } from './rotation.controller.js';
import { RotationService } from './rotation.service.js';
import { RotationWorkerService } from './rotation.worker.js';

@Module({
  imports: [
    DatabaseModule,
    KeyManagementModule,
    IdempotencyModule,
    AuditModule,
    OutboxModule,
    AuthModule,
  ],
  controllers: [RotationController],
  providers: [RotationService, RotationWorkerService],
  exports: [RotationService, RotationWorkerService],
})
export class RotationModule {}
