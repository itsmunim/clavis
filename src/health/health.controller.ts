import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/decorators/public.decorator.js';
import type { RuntimeProfile } from '../types/index.js';
import { HealthService } from './health.service.js';

@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get('live')
  live(): { status: string } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(): Promise<{
    status: string;
    role: string;
    runtimeProfile: RuntimeProfile;
    checks: Record<string, string>;
  }> {
    const body = await this.health.ready();
    if (body.status !== 'ready') {
      throw new ServiceUnavailableException(body);
    }
    return body;
  }
}
