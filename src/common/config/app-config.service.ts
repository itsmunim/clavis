import { Injectable } from '@nestjs/common';
import type { Role, RuntimeProfile, LogLevel } from '../../types/index.js';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class AppConfigService {
  constructor(private readonly config: ConfigService) {}

  private get<T>(key: string): T {
    const value = this.config.get<T>(key);
    if (value === undefined) {
      throw new Error(`Missing configuration value: ${key}`);
    }
    return value;
  }

  get nodeEnv(): 'development' | 'test' | 'production' {
    return this.get('NODE_ENV');
  }

  get port(): number {
    return this.get('PORT');
  }

  get role(): Role {
    return this.get('ROLE');
  }

  get runtimeProfile(): RuntimeProfile {
    return this.get('RUNTIME_PROFILE');
  }

  get databaseUrl(): string {
    const value = this.config.get<string>('DATABASE_URL');
    if (!value) {
      throw new Error('DATABASE_URL is required for the full runtime profile');
    }
    return value;
  }

  get databaseSsl(): boolean {
    return this.get('DATABASE_SSL');
  }

  get databasePoolMax(): number {
    return this.get('DATABASE_POOL_MAX');
  }

  get platformRootKeyFile(): string {
    return this.get('PLATFORM_ROOT_KEY_FILE');
  }

  get authJwtSecretFile(): string {
    return this.get('AUTH_JWT_SECRET_FILE');
  }

  get authJwtIssuer(): string | undefined {
    return this.config.get<string>('AUTH_JWT_ISSUER');
  }

  get authJwtAudience(): string | undefined {
    return this.config.get<string>('AUTH_JWT_AUDIENCE');
  }

  get rateLimitEnabled(): boolean {
    return this.config.get<boolean>('RATE_LIMIT_ENABLED') ?? true;
  }

  get rateLimitWindowSeconds(): number {
    return this.config.get<number>('RATE_LIMIT_WINDOW_SECONDS') ?? 60;
  }

  get rateLimitMaxRequests(): number {
    return this.config.get<number>('RATE_LIMIT_MAX_REQUESTS') ?? 600;
  }

  get gitCredentialEncryptionKeyFile(): string | undefined {
    return this.config.get<string>('GIT_CREDENTIAL_ENCRYPTION_KEY_FILE');
  }

  get outboxPollIntervalMs(): number {
    return this.get('OUTBOX_POLL_INTERVAL_MS');
  }

  get outboxBatchSize(): number {
    return this.get('OUTBOX_BATCH_SIZE');
  }

  get outboxMaxAttempts(): number {
    return this.get('OUTBOX_MAX_ATTEMPTS');
  }

  get workerConcurrency(): number {
    return this.get('WORKER_CONCURRENCY');
  }

  get rotationBatchSize(): number {
    return this.get('ROTATION_BATCH_SIZE');
  }

  get rotationMaxAttempts(): number {
    return this.get('ROTATION_MAX_ATTEMPTS');
  }

  get logLevel(): LogLevel {
    return this.get('LOG_LEVEL');
  }
}
