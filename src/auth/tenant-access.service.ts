import { Injectable, NotFoundException } from '@nestjs/common';
import { AuthPrincipal } from './principal.js';

@Injectable()
export class TenantAccessService {
  assertAccess(principal: AuthPrincipal, tenantId: string): void {
    if (principal.tenants.has('*') || principal.tenants.has(tenantId)) {
      return;
    }
    throw new NotFoundException('Tenant not found');
  }
}
