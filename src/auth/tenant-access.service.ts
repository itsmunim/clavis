import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthPrincipal } from '../types/index.js';

@Injectable()
export class TenantAccessService {
  assertAccess(principal: AuthPrincipal, tenantId: string): void {
    if (principal.tenants.has('*') || principal.tenants.has(tenantId)) {
      return;
    }
    throw new NotFoundException('Tenant not found');
  }
}
