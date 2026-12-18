import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfigService } from '../common/config/app-config.service.js';
import { databaseEntities } from './entities.js';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        type: 'postgres',
        url: config.databaseUrl,
        ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
        extra: { max: config.databasePoolMax },
        uuidExtension: 'pgcrypto',
        entities: databaseEntities,
        autoLoadEntities: false,
        synchronize: false,
        migrationsRun: false,
        retryAttempts: 5,
        retryDelay: 1000,
      }),
    }),
  ],
})
export class DatabaseModule {}
