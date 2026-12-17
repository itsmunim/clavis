import { IncomingMessage } from 'node:http';

export interface AuthPrincipal {
  subject: string;
  scopes: Set<string>;
  tenants: Set<string>;
}

export interface AuthenticatedRequest extends Omit<IncomingMessage, 'id'> {
  id?: string;
  principal?: AuthPrincipal;
}
