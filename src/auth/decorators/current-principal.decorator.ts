import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthPrincipal, AuthenticatedRequest } from '../../types/index.js';

export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthPrincipal => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.principal) {
      throw new Error('Authenticated principal is not available');
    }
    return request.principal;
  },
);

export const RequestId = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | null => {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    return request.id ?? null;
  },
);
