import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthPrincipal } from '../types/index.js';

@Injectable()
export class TenantAccessService {
  canAccess(principal: AuthPrincipal, tenantId: string): boolean {
    return principal.tenants.has('*') || principal.tenants.has(tenantId);
  }

  assertAccess(principal: AuthPrincipal, tenantId: string): void {
    if (this.canAccess(principal, tenantId)) {
      return;
    }
    throw new NotFoundException('Tenant not found');
  }
}
