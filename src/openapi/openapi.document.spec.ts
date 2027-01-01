import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from './openapi.document.js';

describe('OpenAPI document', () => {
  it('builds the API document with current routes and schemas', () => {
    const doc = buildOpenApiDocument();
    expect(doc.openapi).toMatch(/^3\./);
    expect(doc.info.title).toBe('Clavis API');
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/tenants',
        '/api/v1/tenants/{tenantId}',
        '/api/v1/tenants/{tenantId}/secret-groups/{secretGroupId}/keys/{key}',
        '/api/v1/render/secret-group',
      ]),
    );
    expect(doc.components?.schemas).toHaveProperty('Tenant');
    expect(doc.components?.schemas).toHaveProperty('GitDestinationCreate');
  });
});
