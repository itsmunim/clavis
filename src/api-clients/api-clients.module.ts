import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ApiClientsController } from './api-clients.controller.js';
import { ApiClientsRepository } from './api-clients.repository.js';
import { ApiClientsService } from './api-clients.service.js';

@Module({
  imports: [DatabaseModule, AuthModule, AuditModule],
  controllers: [ApiClientsController],
  providers: [ApiClientsService, ApiClientsRepository],
  exports: [ApiClientsService, ApiClientsRepository],
})
export class ApiClientsModule {}
