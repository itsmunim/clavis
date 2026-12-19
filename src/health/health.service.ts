import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppConfigService } from '../common/config/app-config.service.js';
import { KEY_ENCRYPTION_PROVIDER } from '../key-management/key-provider.constants.js';
import type { KeyEncryptionProvider, RuntimeProfile } from '../types/index.js';
import { RenderService } from '../render/render.service.js';

@Injectable()
export class HealthService {
  constructor(
    private readonly config: AppConfigService,
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() @Inject(KEY_ENCRYPTION_PROVIDER)
    private readonly keyProvider?: KeyEncryptionProvider,
    @Optional() private readonly renderService?: RenderService,
  ) {}

  async ready(): Promise<{
    status: string;
    role: string;
    runtimeProfile: RuntimeProfile;
    checks: Record<string, string>;
  }> {
    const checks: Record<string, string> = {};
    let ok = true;

    if (this.config.runtimeProfile === 'decrypt-only') {
      const render = this.renderService?.healthCheck();
      checks.render = render?.ok ? 'ok' : 'unavailable';
      if (!render?.ok) {
        ok = false;
      }
    } else {
      try {
        await this.dataSource?.query('SELECT 1');
        checks.database = 'ok';
      } catch {
        checks.database = 'unavailable';
        ok = false;
      }

      try {
        const result = await this.keyProvider?.healthCheck();
        checks.keyProvider = result?.ok ? 'ok' : 'unavailable';
        if (!result?.ok) {
          ok = false;
        }
      } catch {
        checks.keyProvider = 'unavailable';
        ok = false;
      }
    }

    return {
      status: ok ? 'ready' : 'not_ready',
      role: this.config.role,
      runtimeProfile: this.config.runtimeProfile,
      checks,
    };
  }
}
