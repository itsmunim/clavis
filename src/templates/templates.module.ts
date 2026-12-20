import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { TemplatesController } from './templates.controller.js';
import { TemplateProjectionService } from './template-projection.service.js';
import { TemplatesRepository } from './templates.repository.js';
import { TemplatesService } from './templates.service.js';

@Module({
  imports: [DatabaseModule, AuthModule, AuditModule, OutboxModule],
  controllers: [TemplatesController],
  providers: [
    TemplatesService,
    TemplatesRepository,
    TemplateProjectionService,
  ],
  exports: [TemplatesService, TemplatesRepository],
})
export class TemplatesModule {}
