import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Public } from '../auth/decorators/public.decorator.js';
import { AppConfigService } from '../common/config/app-config.service.js';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import { KeyEncryptionProvider } from '../key-management/providers/key-encryption-provider.interface.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly config: AppConfigService,
    @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider: KeyEncryptionProvider,
  ) {}

  @Get('live')
  live(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{
    status: string;
    role: string;
    checks: Record<string, string>;
  }> {
    const checks: Record<string, string> = {};
    let ok = true;

    try {
      await this.dataSource.query('SELECT 1');
      checks.database = 'ok';
    } catch {
      checks.database = 'unavailable';
      ok = false;
    }

    try {
      const result = await this.keyProvider.healthCheck();
      checks.keyProvider = result.ok ? 'ok' : 'unavailable';
      if (!result.ok) {
        ok = false;
      }
    } catch {
      checks.keyProvider = 'unavailable';
      ok = false;
    }

    const body = {
      status: ok ? 'ready' : 'not_ready',
      role: this.config.role,
      checks,
    };
    if (!ok) {
      throw new ServiceUnavailableException(body);
    }
    return body;
  }
}
