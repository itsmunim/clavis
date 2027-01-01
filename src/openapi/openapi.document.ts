import type { OpenAPIObject } from '@nestjs/swagger';

const errorResponse = {
  description: 'Error response',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Error' },
    },
  },
};

const uuidParameter = (name: string, description: string) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema: { type: 'string', format: 'uuid' },
});

const idempotencyHeader = {
  name: 'Idempotency-Key',
  in: 'header',
  required: true,
  description: 'Client-generated key that makes retries safe.',
  schema: { type: 'string', minLength: 1, maxLength: 255 },
};

const ifMatchHeader = {
  name: 'If-Match',
  in: 'header',
  required: false,
  description: 'Expected current row version. Strongly recommended for updates.',
  schema: { type: 'integer', minimum: 1 },
};

const jsonBody = (schema: Record<string, unknown>, example?: unknown) => ({
  required: true,
  content: {
    'application/json': {
      schema,
      ...(example === undefined ? {} : { example }),
    },
  },
});

const jsonResponse = (description: string, schema: Record<string, unknown>, example?: unknown) => ({
  description,
  content: {
    'application/json': {
      schema,
      ...(example === undefined ? {} : { example }),
    },
  },
});

export function buildOpenApiDocument(): OpenAPIObject {
  const document = {
    openapi: '3.0.3',
    info: {
      title: 'Clavis API',
      version: '0.1.0',
      description:
        'Simple, envelope-encrypted, multi-tenant secret manager. ' +
        'Secrets are stored encrypted in PostgreSQL, optionally projected to Git, and rendered as Kubernetes Secrets.',
    },
    servers: [{ url: '/', description: 'Current Clavis deployment' }],
    tags: [
      { name: 'API clients' },
      { name: 'Templates' },
      { name: 'Tenants' },
      { name: 'Secret groups' },
      { name: 'Rendering' },
      { name: 'Key rotation' },
      { name: 'Git destinations' },
      { name: 'Operations' },
    ],
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Access token for API calls. Clavis-issued EdDSA JWT: obtain one from POST /api/v1/oauth/token with client credentials. A local bootstrap token (minted with ./scripts/generate-bootstrap-token.mjs, stored in secrets/bootstrap-token) only has the client:manage scope for registering API clients. Claims: sub, scope, tenants[].',
        },
        clientBasicAuth: {
          type: 'http',
          scheme: 'basic',
          description:
            'API client credentials (client_id / client_secret) used only on POST /api/v1/oauth/token to obtain a short-lived access token.',
        },
      },
      parameters: {
        TenantId: uuidParameter('tenantId', 'Tenant UUID'),
        SecretGroupId: uuidParameter('secretGroupId', 'Secret group UUID'),
        DestinationId: uuidParameter('destinationId', 'Git destination UUID'),
        JobId: uuidParameter('jobId', 'Rewrap job UUID'),
        KeyVersion: {
          name: 'version',
          in: 'path',
          required: true,
          description: 'Tenant KEK version',
          schema: { type: 'integer', minimum: 1 },
        },
        IdempotencyKey: idempotencyHeader,
        IfMatch: ifMatchHeader,
      },
      schemas: {
        Error: {
          type: 'object',
          required: ['statusCode', 'message'],
          properties: {
            statusCode: { type: 'integer' },
            message: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
            error: { type: 'string' },
            requestId: { type: 'string', nullable: true },
          },
        },
        TenantCreate: {
          type: 'object',
          required: ['name'],
          properties: {
            name: { type: 'string', example: 'acme' },
            metadata: { type: 'object', additionalProperties: true, example: { environment: 'prod' } },
            syncLocation: {
              type: 'string',
              description: 'Directory for this tenant inside the Git destination. Defaults to tenants/{{tenant.id}}.',
              example: 'tenants/{{tenant.id}}',
            },
            fileName: {
              type: 'string',
              maxLength: 128,
              description: 'Optional projection file name without an extension. Defaults to tenant.',
            },
            syncFileExtension: {
              type: 'string',
              enum: ['json', 'yaml'],
              default: 'yaml',
            },
            outputTemplate: {
              type: 'string',
              maxLength: 255,
              description: 'Registered template name referenced by this tenant.',
            },
            skipTemplating: {
              type: 'boolean',
              default: false,
            },
            gitDestinationId: {
              type: 'string',
              format: 'uuid',
              description: 'Existing Git destination to link when the tenant is created.',
            },
          },
        },
        TenantUpdate: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            metadata: { type: 'object', additionalProperties: true },
            syncLocation: { type: 'string' },
            fileName: { type: 'string', maxLength: 128, nullable: true },
            syncFileExtension: { type: 'string', enum: ['json', 'yaml'] },
            outputTemplate: {
              type: 'string',
              maxLength: 255,
              nullable: true,
              description: 'Registered template name; null clears the reference.',
            },
            skipTemplating: { type: 'boolean' },
            gitDestinationId: {
              type: 'string',
              format: 'uuid',
              nullable: true,
              description: 'Set to link or replace the tenant Git destination; null detaches it.',
            },
            status: { type: 'string', enum: ['ACTIVE', 'SUSPENDED'] },
          },
        },
        Tenant: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            status: { type: 'string', enum: ['ACTIVE', 'SUSPENDED', 'DELETING', 'DELETED'] },
            activeKekVersion: { type: 'integer' },
            syncLocation: { type: 'string' },
            fileName: { type: 'string', nullable: true },
            syncFileExtension: { type: 'string', enum: ['json', 'yaml'] },
            outputTemplate: { type: 'string', nullable: true },
            skipTemplating: { type: 'boolean' },
            gitDestinationId: { type: 'string', format: 'uuid', nullable: true },
            metadata: { type: 'object', additionalProperties: true },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        SecretGroupCreate: {
          type: 'object',
          required: ['name', 'data'],
          properties: {
            name: { type: 'string', example: 'database-credentials' },
            description: { type: 'string', nullable: true },
            data: {
              type: 'object',
              additionalProperties: { type: 'string' },
              example: { username: 'app', password: 's3cr3t' },
            },
            metadata: { type: 'object', additionalProperties: true },
            tags: { type: 'array', items: { type: 'string' } },
            syncLocation: {
              type: 'string',
              description: 'Path for this secret group, relative to the tenant directory. Defaults to secret-groups/{{secretGroup.id}}.',
              example: 'secret-groups/{{secretGroup.id}}',
            },
            fileName: {
              type: 'string',
              maxLength: 128,
              description: 'Optional projection file name without an extension. Defaults to the secret-group ID.',
            },
            syncFileExtension: {
              type: 'string',
              enum: ['json', 'yaml'],
              default: 'yaml',
            },
            outputTemplate: {
              type: 'string',
              maxLength: 255,
              description: 'Registered template name referenced by this secret group.',
            },
            skipTemplating: {
              type: 'boolean',
              default: false,
            },
          },
        },
        SecretGroupReplacePayload: {
          type: 'object',
          required: ['data'],
          properties: {
            data: {
              type: 'object',
              additionalProperties: { type: 'string' },
              example: { username: 'app', password: 'new-s3cr3t' },
            },
            description: { type: 'string', nullable: true },
            metadata: { type: 'object', additionalProperties: true },
            tags: { type: 'array', items: { type: 'string' } },
            syncLocation: { type: 'string' },
            fileName: { type: 'string', maxLength: 128, nullable: true },
            syncFileExtension: { type: 'string', enum: ['json', 'yaml'] },
            outputTemplate: {
              type: 'string',
              maxLength: 255,
              nullable: true,
              description: 'Registered template name; null clears the reference.',
            },
            skipTemplating: { type: 'boolean' },
          },
        },
        SecretGroupUpdateMetadata: {
          type: 'object',
          properties: {
            description: { type: 'string', nullable: true },
            metadata: { type: 'object', additionalProperties: true },
            tags: { type: 'array', items: { type: 'string' } },
            syncLocation: { type: 'string' },
            fileName: { type: 'string', maxLength: 128, nullable: true },
            syncFileExtension: { type: 'string', enum: ['json', 'yaml'] },
            outputTemplate: {
              type: 'string',
              maxLength: 255,
              nullable: true,
              description: 'Registered template name; null clears the reference.',
            },
            skipTemplating: { type: 'boolean' },
          },
        },
        SecretGroup: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            tenantId: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            description: { type: 'string', nullable: true },
            status: { type: 'string', enum: ['ACTIVE', 'DELETING', 'DELETED'] },
            payloadVersion: { type: 'integer' },
            revision: { type: 'integer' },
            rowVersion: { type: 'integer' },
            kekVersion: { type: 'integer' },
            syncLocation: { type: 'string', nullable: true },
            fileName: { type: 'string', nullable: true },
            syncFileExtension: { type: 'string', enum: ['json', 'yaml'] },
            outputTemplate: { type: 'string', nullable: true },
            skipTemplating: { type: 'boolean' },
            metadata: { type: 'object', additionalProperties: true },
            tags: { type: 'array', items: { type: 'string' } },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        SecretGroupList: {
          type: 'object',
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/SecretGroup' } },
            pagination: {
              type: 'object',
              properties: {
                limit: { type: 'integer' },
                offset: { type: 'integer' },
                total: { type: 'integer' },
              },
            },
          },
        },
        PlaintextSecretGroup: {
          type: 'object',
          properties: {
            tenantId: { type: 'string', format: 'uuid' },
            secretGroupId: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            payloadVersion: { type: 'integer' },
            revision: { type: 'integer' },
            data: {
              type: 'object',
              additionalProperties: { type: 'string' },
              example: { username: 'app', password: 's3cr3t' },
            },
          },
        },
        SecretGroupKey: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            value: { type: 'string' },
            payloadVersion: { type: 'integer' },
            revision: { type: 'integer' },
            rowVersion: { type: 'integer' },
          },
        },
        SecretGroupKeyMutation: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            revision: { type: 'integer' },
            rowVersion: { type: 'integer' },
          },
        },
        SetSecretKey: {
          type: 'object',
          required: ['value'],
          properties: {
            value: { type: 'string' },
          },
        },
        RenderSecretGroupFromGitRequest: {
          type: 'object',
          required: ['tenant', 'secretGroup'],
          properties: {
            tenant: {
              type: 'object',
              additionalProperties: true,
              description: 'EncryptedTenant document read from Git.',
            },
            secretGroup: {
              type: 'object',
              additionalProperties: true,
              description: 'EncryptedSecretGroup document read from Git.',
            },
            outputTemplate: {
              type: 'string',
              maxLength: 16384,
              description:
                'Optional JSON/YAML template. Available fields include tenantId, secretGroupId, name, payloadVersion, revision, data.<key>, plaintext.<key>, tenant.<field>, and secretGroup.<field>. When omitted, the plaintext secret-group JSON is returned.',
            },
            format: { type: 'string', enum: ['json', 'yaml'], default: 'json' },
          },
        },
        KubernetesRenderOptions: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Kubernetes Secret name. Defaults to the secret-group name.' },
            namespace: { type: 'string', description: 'Defaults to default.' },
            type: { type: 'string', description: 'Defaults to Opaque.' },
            format: { type: 'string', enum: ['json', 'yaml'], default: 'json' },
          },
        },
        RenderFromGitRequest: {
          type: 'object',
          required: ['tenant', 'secretGroup'],
          properties: {
            tenant: {
              type: 'object',
              additionalProperties: true,
              description: 'EncryptedTenant document read from Git.',
            },
            secretGroup: {
              type: 'object',
              additionalProperties: true,
              description: 'EncryptedSecretGroup document read from Git.',
            },
            name: { type: 'string' },
            namespace: { type: 'string', default: 'default' },
            type: { type: 'string', default: 'Opaque' },
            outputTemplate: {
              type: 'string',
              maxLength: 16384,
              description:
                'Optional JSON/YAML template. Available fields include metadata.name, metadata.namespace, data.<key>, plaintext.<key>, tenant.<field>, and secretGroup.<field>.',
            },
            format: { type: 'string', enum: ['json', 'yaml'], default: 'json' },
          },
        },
        RotateKey: {
          type: 'object',
          properties: {
            reason: { type: 'string', nullable: true },
            autoRewrap: { type: 'boolean', default: false },
          },
        },
        RetireKey: {
          type: 'object',
          required: ['confirm'],
          properties: { confirm: { type: 'boolean', enum: [true] } },
        },
        RotatePlatformRootKey: {
          type: 'object',
          required: ['confirm'],
          properties: { confirm: { type: 'boolean', enum: [true] } },
        },
        StartRewrap: {
          type: 'object',
          properties: {
            targetKekVersion: { type: 'integer', minimum: 1 },
            includeRetainedVersions: { type: 'boolean', default: true },
          },
        },
        GitDestinationCreate: {
          type: 'object',
          required: ['provider', 'displayName', 'repositoryOwnerOrGroup', 'repositoryName', 'accessToken'],
          properties: {
            provider: { type: 'string', enum: ['GITHUB', 'GITLAB'], example: 'GITLAB' },
            displayName: { type: 'string', example: 'prod config repo' },
            repositoryOwnerOrGroup: { type: 'string', example: 'acme' },
            repositoryName: { type: 'string', example: 'clavis-config' },
            repositoryId: { type: 'string', nullable: true },
            apiBaseUrl: { type: 'string', nullable: true, example: 'https://gitlab.com/api/v4' },
            branch: { type: 'string', default: 'main' },
            basePath: { type: 'string', default: '', example: 'clusters/prod' },
            accessToken: { type: 'string', description: 'Stored encrypted; never returned. The credential must allow direct commits to the configured branch.' },
          },
        },
        GitDestinationUpdate: {
          type: 'object',
          properties: {
            displayName: { type: 'string' },
            repositoryOwnerOrGroup: { type: 'string' },
            repositoryName: { type: 'string' },
            repositoryId: { type: 'string', nullable: true },
            apiBaseUrl: { type: 'string', nullable: true },
            branch: { type: 'string' },
            basePath: { type: 'string' },
            accessToken: { type: 'string' },
            status: { type: 'string', enum: ['ACTIVE', 'PAUSED'] },
          },
        },
        GitDestination: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            provider: { type: 'string', enum: ['GITHUB', 'GITLAB'] },
            displayName: { type: 'string' },
            repositoryOwnerOrGroup: { type: 'string' },
            repositoryName: { type: 'string' },
            repositoryId: { type: 'string', nullable: true },
            apiBaseUrl: { type: 'string', nullable: true },
            branch: { type: 'string' },
            basePath: { type: 'string' },
            status: { type: 'string', enum: ['ACTIVE', 'PAUSED', 'ERROR'] },
            lastErrorCode: { type: 'string', nullable: true },
            lastCommitSha: { type: 'string', nullable: true },
            lastSyncedAt: { type: 'string', format: 'date-time', nullable: true },
            credentialConfigured: { type: 'boolean' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        TemplateCreate: {
          type: 'object',
          required: ['name', 'format', 'content'],
          properties: {
            name: {
              type: 'string',
              maxLength: 255,
              description: 'Immutable template name used by tenants and secret groups.',
              example: 'tenant-k8s',
            },
            engine: {
              type: 'string',
              enum: ['handlebars'],
              default: 'handlebars',
            },
            format: {
              type: 'string',
              enum: ['json', 'yaml'],
              description:
                'Immutable content and output format. Selects the parser used to validate the template content and the rendered output.',
            },
            content: {
              type: 'string',
              maxLength: 65536,
              description:
                'Handlebars template in the declared format. The rendered output must be an object in the same format and must match the tenant/group syncFileExtension when used for Git projection.',
            },
            description: { type: 'string', maxLength: 1024, nullable: true },
          },
        },
        TemplateUpdate: {
          type: 'object',
          properties: {
            content: {
              type: 'string',
              maxLength: 65536,
              description:
                'New template content in the template format.',
            },
            description: { type: 'string', maxLength: 1024, nullable: true },
          },
        },
        Template: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            engine: { type: 'string', enum: ['handlebars'] },
            format: { type: 'string', enum: ['json', 'yaml'] },
            content: { type: 'string' },
            description: { type: 'string', nullable: true },
            version: { type: 'integer' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            createdBy: { type: 'string', nullable: true },
            updatedBy: { type: 'string', nullable: true },
          },
        },
        TemplateList: {
          type: 'object',
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/Template' } },
            pagination: {
              type: 'object',
              properties: {
                limit: { type: 'integer' },
                offset: { type: 'integer' },
                total: { type: 'integer' },
              },
            },
          },
        },
        ApiClientCreate: {
          type: 'object',
          required: ['name', 'scopes', 'tenants'],
          properties: {
            name: { type: 'string', example: 'Choreon API' },
            scopes: {
              type: 'array',
              items: { type: 'string' },
              example: ['tenant:read', 'secret-group:read-metadata'],
            },
            tenants: {
              type: 'array',
              items: { type: 'string' },
              description: 'Tenant UUIDs, or ["*"] for all tenants.',
              example: ['*'],
            },
          },
        },
        ApiClientUpdate: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            scopes: { type: 'array', items: { type: 'string' } },
            tenants: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['ACTIVE', 'DISABLED'] },
            rotateSecret: {
              type: 'boolean',
              default: false,
              description: 'Set true to rotate the client secret. The new secret is returned once.',
            },
          },
        },
        ApiClient: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            clientId: {
              type: 'string',
              readOnly: true,
              description: 'Server-generated public client identifier (prefix "cl_").',
            },
            name: { type: 'string' },
            scopes: { type: 'array', items: { type: 'string' } },
            tenants: { type: 'array', items: { type: 'string' } },
            status: { type: 'string', enum: ['ACTIVE', 'DISABLED'] },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
        ApiClientSecret: {
          allOf: [
            { $ref: '#/components/schemas/ApiClient' },
            {
              type: 'object',
              properties: {
                clientSecret: {
                  type: 'string',
                  description: 'Returned once at creation or rotation; stored only as a hash.',
                },
              },
            },
          ],
        },
        ApiClientList: {
          type: 'object',
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/ApiClient' } },
            pagination: {
              type: 'object',
              properties: {
                limit: { type: 'integer' },
                offset: { type: 'integer' },
                total: { type: 'integer' },
              },
            },
          },
        },
        OAuthTokenResponse: {
          type: 'object',
          properties: {
            access_token: { type: 'string' },
            token_type: { type: 'string', enum: ['bearer'] },
            expires_in: { type: 'integer' },
            scope: { type: 'string' },
          },
        },
        Jwks: {
          type: 'object',
          properties: {
            keys: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  kty: { type: 'string' },
                  crv: { type: 'string' },
                  x: { type: 'string' },
                  kid: { type: 'string' },
                  alg: { type: 'string' },
                  use: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    paths: {
      '/health/live': {
        get: {
          tags: ['Operations'],
          summary: 'Liveness probe',
          security: [],
          responses: { '200': { description: 'Process is alive' } },
        },
      },
      '/health/ready': {
        get: {
          tags: ['Operations'],
          summary: 'Readiness probe',
          security: [],
          responses: {
            '200': jsonResponse('Ready', {
              type: 'object',
              properties: {
                status: { type: 'string' },
                role: { type: 'string' },
                runtimeProfile: { type: 'string', enum: ['full', 'decrypt-only'] },
                checks: { type: 'object', additionalProperties: { type: 'string' } },
              },
            }),
            '503': { description: 'Not ready' },
          },
        },
      },
      '/metrics': {
        get: {
          tags: ['Operations'],
          summary: 'Prometheus metrics',
          security: [],
          responses: { '200': { description: 'Prometheus exposition text' } },
        },
      },
      '/api/v1/oauth/token': {
        post: {
          tags: ['API clients'],
          summary: 'Obtain a short-lived access token (client credentials grant)',
          security: [{ clientBasicAuth: [] }],
          description:
            'Authenticates with HTTP Basic auth (client_id/client_secret) ' +
            'or a client_id/client_secret body. Returns an EdDSA-signed JWT with the client scopes and tenants. ' +
            'Optionally request a subset with a space-separated scope parameter.',
          responses: {
            '200': jsonResponse('Access token issued', {
              $ref: '#/components/schemas/OAuthTokenResponse',
            }),
            '400': errorResponse,
            '401': errorResponse,
            '429': errorResponse,
            '503': errorResponse,
          },
        },
      },
      '/.well-known/jwks.json': {
        get: {
          tags: ['API clients'],
          summary: 'Public signing keys for verifying Clavis-issued access tokens',
          security: [],
          responses: {
            '200': jsonResponse('JSON Web Key Set', { $ref: '#/components/schemas/Jwks' }),
            '503': errorResponse,
          },
        },
      },
      '/api/v1/clients': {
        post: {
          tags: ['API clients'],
          summary: 'Register an API client',
          requestBody: jsonBody({ $ref: '#/components/schemas/ApiClientCreate' }, {
            name: 'Choreon API',
            scopes: ['tenant:read', 'secret-group:read-metadata'],
            tenants: ['*'],
          }),
          responses: {
            '201': jsonResponse('Client created; secret is returned once', {
              $ref: '#/components/schemas/ApiClientSecret',
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
        get: {
          tags: ['API clients'],
          summary: 'List API clients',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
          ],
          responses: {
            '200': jsonResponse('API clients', { $ref: '#/components/schemas/ApiClientList' }),
            '401': errorResponse,
            '403': errorResponse,
          },
        },
      },
      '/api/v1/clients/{clientId}': {
        get: {
          tags: ['API clients'],
          summary: 'Get an API client',
          parameters: [
            {
              name: 'clientId',
              in: 'path',
              required: true,
              description: 'Public client identifier',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': jsonResponse('API client', { $ref: '#/components/schemas/ApiClient' }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        patch: {
          tags: ['API clients'],
          summary: 'Update an API client (scopes, tenants, status, secret rotation)',
          parameters: [
            {
              name: 'clientId',
              in: 'path',
              required: true,
              description: 'Public client identifier',
              schema: { type: 'string' },
            },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/ApiClientUpdate' }, {
            status: 'DISABLED',
          }),
          responses: {
            '200': jsonResponse('Updated API client', {
              oneOf: [
                { $ref: '#/components/schemas/ApiClient' },
                { $ref: '#/components/schemas/ApiClientSecret' },
              ],
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        delete: {
          tags: ['API clients'],
          summary: 'Delete an API client',
          parameters: [
            {
              name: 'clientId',
              in: 'path',
              required: true,
              description: 'Public client identifier',
              schema: { type: 'string' },
            },
          ],
          responses: {
            '204': { description: 'Deleted' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/templates': {
        post: {
          tags: ['Templates'],
          summary: 'Create a named Handlebars template',
          requestBody: jsonBody({ $ref: '#/components/schemas/TemplateCreate' }, {
            name: 'tenant-k8s',
            engine: 'handlebars',
            format: 'json',
            content: '{"kind":"Secret","metadata":{"name":"{{metadata.name}}"}}',
            description: 'Custom encrypted projection',
          }),
          responses: {
            '201': jsonResponse('Template created', { $ref: '#/components/schemas/Template' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
        get: {
          tags: ['Templates'],
          summary: 'List templates',
          parameters: [
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', minimum: 0, default: 0 },
            },
          ],
          responses: {
            '200': jsonResponse('Templates', { $ref: '#/components/schemas/TemplateList' }),
            '401': errorResponse,
            '403': errorResponse,
          },
        },
      },
      '/api/v1/templates/{name}': {
        get: {
          tags: ['Templates'],
          summary: 'Get a template by name',
          parameters: [
            {
              name: 'name',
              in: 'path',
              required: true,
              schema: { type: 'string', maxLength: 255 },
            },
          ],
          responses: {
            '200': jsonResponse('Template', { $ref: '#/components/schemas/Template' }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        patch: {
          tags: ['Templates'],
          summary: 'Update a template and enqueue reprojections',
          parameters: [
            {
              name: 'name',
              in: 'path',
              required: true,
              schema: { type: 'string', maxLength: 255 },
            },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/TemplateUpdate' }, {
            content: '{"kind":"Secret","metadata":{"name":"{{metadata.name}}"}}',
          }),
          responses: {
            '200': jsonResponse('Updated template', { $ref: '#/components/schemas/Template' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        delete: {
          tags: ['Templates'],
          summary: 'Delete an unreferenced template',
          parameters: [
            {
              name: 'name',
              in: 'path',
              required: true,
              schema: { type: 'string', maxLength: 255 },
            },
          ],
          responses: {
            '204': { description: 'Deleted' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/tenants': {
        post: {
          tags: ['Tenants'],
          summary: 'Create a tenant and its first KEK',
          parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
          requestBody: jsonBody({ $ref: '#/components/schemas/TenantCreate' }, {
            name: 'acme',
            metadata: { environment: 'prod' },
          }),
          responses: {
            '201': jsonResponse('Tenant created', { $ref: '#/components/schemas/Tenant' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}': {
        get: {
          tags: ['Tenants'],
          summary: 'Get tenant metadata',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            {
              name: 'skipTemplating',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Runtime-only override. Returns the canonical response when true.',
            },
          ],
          responses: {
            '200': jsonResponse('Tenant', { $ref: '#/components/schemas/Tenant' }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        patch: {
          tags: ['Tenants'],
          summary: 'Update tenant metadata, path or status',
          parameters: [{ $ref: '#/components/parameters/TenantId' }],
          requestBody: jsonBody({ $ref: '#/components/schemas/TenantUpdate' }, {
            metadata: { environment: 'staging' },
          }),
          responses: {
            '200': jsonResponse('Updated tenant', { $ref: '#/components/schemas/Tenant' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        delete: {
          tags: ['Tenants'],
          summary: 'Permanently delete a tenant and all associated data',
          description:
            'Irreversible. Permanently deletes the tenant, every secret group, all encryption keys and encrypted payloads, and removes the tenant and secret-group documents from the linked Git destination. Audit records are retained. This action cannot be undone or recovered. Confirm by passing the exact tenant name in confirm.',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            {
              name: 'confirm',
              in: 'query',
              required: true,
              schema: { type: 'string' },
              description:
                'Exact tenant name. Deleting a tenant is permanent: all secret groups, keys, values, and Git-projected files are removed and cannot be recovered. Audit records are kept.',
            },
          ],
          responses: {
            '204': { description: 'Tenant permanently deleted' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '502': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/secret-groups': {
        post: {
          tags: ['Secret groups'],
          summary: 'Create an encrypted secret group',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/IdempotencyKey' },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/SecretGroupCreate' }, {
            name: 'database-credentials',
            data: { username: 'app', password: 's3cr3t' },
          }),
          responses: {
            '201': jsonResponse('Secret group created', { $ref: '#/components/schemas/SecretGroup' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
        get: {
          tags: ['Secret groups'],
          summary: 'List secret groups (metadata only)',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', default: 0 } },
            { name: 'tag', in: 'query', schema: { type: 'string' } },
          ],
          responses: {
            '200': jsonResponse('Secret groups', { $ref: '#/components/schemas/SecretGroupList' }),
            '401': errorResponse,
            '403': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/secret-groups/{secretGroupId}': {
        get: {
          tags: ['Secret groups'],
          summary: 'Get secret-group metadata',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
            {
              name: 'skipTemplating',
              in: 'query',
              required: false,
              schema: { type: 'boolean' },
              description: 'Runtime-only override. Returns the canonical response when true.',
            },
          ],
          responses: {
            '200': jsonResponse('Secret group', { $ref: '#/components/schemas/SecretGroup' }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        put: {
          tags: ['Secret groups'],
          summary: 'Replace the encrypted payload',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
            { $ref: '#/components/parameters/IfMatch' },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/SecretGroupReplacePayload' }, {
            data: { username: 'app', password: 'new-s3cr3t' },
          }),
          responses: {
            '200': jsonResponse('Updated secret group', { $ref: '#/components/schemas/SecretGroup' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '412': errorResponse,
          },
        },
        delete: {
          tags: ['Secret groups'],
          summary: 'Permanently delete a secret group',
          description:
            'Irreversible. Deletes the secret group and its encrypted payload, removes its document from the linked Git destination, and cannot be recovered. Audit records are retained.',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
          ],
          responses: {
            '204': { description: 'Secret group permanently deleted' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '502': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/secret-groups/{secretGroupId}/metadata': {
        patch: {
          tags: ['Secret groups'],
          summary: 'Update metadata without re-encrypting the payload',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
            { $ref: '#/components/parameters/IfMatch' },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/SecretGroupUpdateMetadata' }, {
            tags: ['prod'],
          }),
          responses: {
            '200': jsonResponse('Updated secret group', { $ref: '#/components/schemas/SecretGroup' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '412': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/secret-groups/{secretGroupId}/keys/{key}': {
        get: {
          tags: ['Secret groups'],
          summary: 'Read a single plaintext key',
          description: 'Requires secret-group:key:read. Response is sent with Cache-Control: no-store.',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
            { name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: 'Secret data key.' },
          ],
          responses: {
            '200': jsonResponse('Single plaintext key', { $ref: '#/components/schemas/SecretGroupKey' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
        put: {
          tags: ['Secret groups'],
          summary: 'Set (upsert) a single plaintext key',
          description: 'Requires secret-group:key:write. Re-encrypts the secret-group payload and queues a Git projection update.',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
            { name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: 'Secret data key.' },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/SetSecretKey' }, { value: 'new-value' }),
          responses: {
            '200': jsonResponse('Updated key metadata', { $ref: '#/components/schemas/SecretGroupKeyMutation' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
        delete: {
          tags: ['Secret groups'],
          summary: 'Delete a single key',
          description: 'Requires secret-group:key:write. Re-encrypts the secret-group payload and queues a Git projection update.',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
            { name: 'key', in: 'path', required: true, schema: { type: 'string' }, description: 'Secret data key.' },
          ],
          responses: {
            '204': { description: 'Key deleted' },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/secret-groups/{secretGroupId}/plaintext': {
        get: {
          tags: ['Secret groups'],
          summary: 'Read the decrypted key-value payload',
          description: 'Requires secret-group:read-plaintext. Response is sent with Cache-Control: no-store.',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
          ],
          responses: {
            '200': jsonResponse('Plaintext payload', { $ref: '#/components/schemas/PlaintextSecretGroup' }, {
              tenantId: '00000000-0000-0000-0000-000000000000',
              secretGroupId: '00000000-0000-0000-0000-000000000000',
              name: 'database-credentials',
              payloadVersion: 1,
              revision: 1,
              data: { username: 'app', password: 's3cr3t' },
            }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/secret-groups/{secretGroupId}/kubernetes-secret': {
        post: {
          tags: ['Rendering'],
          summary: 'Render a Kubernetes Secret from PostgreSQL',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/SecretGroupId' },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/KubernetesRenderOptions' },
                example: { name: 'db-creds', namespace: 'default', format: 'json' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Kubernetes Secret manifest (JSON or YAML)',
              headers: { 'Cache-Control': { schema: { type: 'string', example: 'no-store' } } },
              content: {
                'application/json': { schema: { type: 'object', additionalProperties: true } },
                'application/yaml': { schema: { type: 'string' } },
              },
            },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
      },
      '/api/v1/render/kubernetes-secret': {
        post: {
          tags: ['Rendering'],
          summary: 'Reverse-render a Kubernetes Secret from Git documents',
          description:
            'No database lookup. Pass the EncryptedTenant and EncryptedSecretGroup documents read from Git. ' +
            'Requires secret-group:read-plaintext and a matching tenant claim.',
          requestBody: jsonBody({ $ref: '#/components/schemas/RenderFromGitRequest' }),
          responses: {
            '200': {
              description: 'Kubernetes Secret manifest (JSON or YAML)',
              headers: { 'Cache-Control': { schema: { type: 'string', example: 'no-store' } } },
              content: {
                'application/json': { schema: { type: 'object', additionalProperties: true } },
                'application/yaml': { schema: { type: 'string' } },
              },
            },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
      },
      '/api/v1/render/secret-group': {
        post: {
          tags: ['Rendering'],
          summary: 'Reverse-render a plaintext secret group from Git documents',
          description:
            'No database lookup. Pass the EncryptedTenant and EncryptedSecretGroup documents read from Git. ' +
            'Without outputTemplate, returns the plaintext secret group. With outputTemplate, returns the rendered object. Requires secret-group:read-plaintext and a matching tenant claim.',
          requestBody: jsonBody({ $ref: '#/components/schemas/RenderSecretGroupFromGitRequest' }),
          responses: {
            '200': {
              description: 'Plaintext secret group or rendered template output (JSON or YAML)',
              headers: { 'Cache-Control': { schema: { type: 'string', example: 'no-store' } } },
              content: {
                'application/json': { schema: { type: 'object', additionalProperties: true } },
                'application/yaml': { schema: { type: 'string' } },
              },
            },
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
            '422': errorResponse,
          },
        },
      },
      '/api/v1/platform/root-key/rotate': {
        post: {
          tags: ['Key rotation'],
          summary: 'Rotate the platform root key across all tenant KEKs',
          description:
            'Rewraps every tenant KEK from PLATFORM_ROOT_KEY_FILE to PLATFORM_ROOT_KEY_FILE_NEW, updates the active root key fingerprint, and queues tenant projection updates. Requires confirm=true and a client with platform-key:rotate. Identical keys, an already-active next key, or queued/running tenant key rotation jobs are rejected.',
          requestBody: jsonBody({ $ref: '#/components/schemas/RotatePlatformRootKey' }, { confirm: true }),
          responses: {
            '200': jsonResponse('Platform root key rotated', {
              type: 'object',
              properties: {
                status: { type: 'string', example: 'ROTATED' },
                previousRootKeyFingerprint: { type: 'string' },
                activeRootKeyFingerprint: { type: 'string' },
                tenantKeyVersionsRewrapped: { type: 'integer' },
                tenants: { type: 'integer' },
                tenantProjectionsQueued: { type: 'integer' },
              },
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/keys/rotate': {
        post: {
          tags: ['Key rotation'],
          summary: 'Create and activate a new tenant KEK version',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/IdempotencyKey' },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RotateKey' },
                example: { reason: 'scheduled rotation', autoRewrap: true },
              },
            },
          },
          responses: {
            '201': jsonResponse('Key rotated', {
              type: 'object',
              properties: {
                tenantId: { type: 'string', format: 'uuid' },
                previousActiveVersion: { type: 'integer' },
                newActiveVersion: { type: 'integer' },
                status: { type: 'string', example: 'ACTIVE' },
                rewrapRequired: { type: 'boolean' },
                rewrapJobId: { type: 'string', format: 'uuid' },
              },
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/keys': {
        get: {
          tags: ['Key rotation'],
          summary: 'List tenant key versions',
          parameters: [{ $ref: '#/components/parameters/TenantId' }],
          responses: {
            '200': jsonResponse('Key versions', {
              type: 'object',
              properties: {
                tenantId: { type: 'string', format: 'uuid' },
                activeKekVersion: { type: 'integer' },
                keys: { type: 'array', items: { type: 'object', additionalProperties: true } },
              },
            }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/keys/{version}/retire': {
        post: {
          tags: ['Key rotation'],
          summary: 'Disable an old key version after reference and Git projection checks',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/KeyVersion' },
          ],
          requestBody: jsonBody({ $ref: '#/components/schemas/RetireKey' }, { confirm: true }),
          responses: {
            '200': jsonResponse('Key retired', { type: 'object', additionalProperties: true }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/rewrap': {
        post: {
          tags: ['Key rotation'],
          summary: 'Queue an asynchronous rewrap job',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/IdempotencyKey' },
          ],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/StartRewrap' },
                example: { targetKekVersion: 2, includeRetainedVersions: true },
              },
            },
          },
          responses: {
            '202': jsonResponse('Rewrap queued', {
              type: 'object',
              properties: {
                jobId: { type: 'string', format: 'uuid' },
                tenantId: { type: 'string', format: 'uuid' },
                sourceVersions: { type: 'array', items: { type: 'integer' } },
                targetKekVersion: { type: 'integer' },
                status: { type: 'string', example: 'QUEUED' },
              },
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/tenants/{tenantId}/rewrap/{jobId}': {
        get: {
          tags: ['Key rotation'],
          summary: 'Get rewrap job status',
          parameters: [
            { $ref: '#/components/parameters/TenantId' },
            { $ref: '#/components/parameters/JobId' },
          ],
          responses: {
            '200': jsonResponse('Rewrap job', {
              type: 'object',
              properties: {
                jobId: { type: 'string', format: 'uuid' },
                status: { type: 'string' },
                gitProjection: {
                  type: 'object',
                  properties: {
                    pending: { type: 'integer' },
                    processing: { type: 'integer' },
                    completed: { type: 'integer' },
                    dead: { type: 'integer' },
                  },
                },
              },
              additionalProperties: true,
            }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations': {
        post: {
          tags: ['Git destinations'],
          summary: 'Create a Git destination',
          description:
            'Destinations are unique by provider, repository owner/group, repository name, and branch.',
          requestBody: jsonBody({ $ref: '#/components/schemas/GitDestinationCreate' }, {
            provider: 'GITLAB',
            displayName: 'prod config repo',
            repositoryOwnerOrGroup: 'acme',
            repositoryName: 'clavis-config',
            branch: 'main',
            basePath: 'clusters/prod',
            accessToken: 'glpat-...',
          }),
          responses: {
            '201': jsonResponse('Destination created', { $ref: '#/components/schemas/GitDestination' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '409': errorResponse,
          },
        },
        get: {
          tags: ['Git destinations'],
          summary: 'List Git destinations',
          responses: {
            '200': {
              description: 'Destinations',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/GitDestination' },
                  },
                },
              },
            },
            '401': errorResponse,
            '403': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations/{destinationId}': {
        get: {
          tags: ['Git destinations'],
          summary: 'Get a Git destination',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          responses: {
            '200': jsonResponse('Destination', { $ref: '#/components/schemas/GitDestination' }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
        patch: {
          tags: ['Git destinations'],
          summary: 'Update a Git destination',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          requestBody: jsonBody({ $ref: '#/components/schemas/GitDestinationUpdate' }, {
            branch: 'main',
            status: 'ACTIVE',
          }),
          responses: {
            '200': jsonResponse('Updated destination', { $ref: '#/components/schemas/GitDestination' }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
          },
        },
        delete: {
          tags: ['Git destinations'],
          summary: 'Delete an unlinked Git destination',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          responses: {
            '204': { description: 'Deleted' },
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
            '409': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations/{destinationId}/test': {
        post: {
          tags: ['Git destinations'],
          summary: 'Test repository access',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          responses: {
            '200': jsonResponse('Connection result', {
              type: 'object',
              properties: {
                ok: { type: 'boolean' },
                message: { type: 'string' },
                defaultBranch: { type: 'string', nullable: true },
              },
            }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations/{destinationId}/preview': {
        post: {
          tags: ['Git destinations'],
          summary: 'Preview the encrypted Git document for a tenant secret group',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          requestBody: jsonBody({
            type: 'object',
            required: ['tenantId', 'secretGroupId'],
            properties: {
              tenantId: { type: 'string', format: 'uuid' },
              secretGroupId: { type: 'string', format: 'uuid' },
            },
          }),
          responses: {
            '200': jsonResponse('Encrypted preview', {
              type: 'object',
              properties: {
                path: { type: 'string' },
                format: { type: 'string', enum: ['json', 'yaml'] },
                content: { type: 'string' },
              },
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations/{destinationId}/dry-run': {
        post: {
          tags: ['Git destinations'],
          summary: 'Alias for preview',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          requestBody: jsonBody({
            type: 'object',
            required: ['tenantId', 'secretGroupId'],
            properties: {
              tenantId: { type: 'string', format: 'uuid' },
              secretGroupId: { type: 'string', format: 'uuid' },
            },
          }),
          responses: {
            '200': jsonResponse('Encrypted preview', {
              type: 'object',
              properties: {
                path: { type: 'string' },
                format: { type: 'string', enum: ['json', 'yaml'] },
                content: { type: 'string' },
              },
            }),
            '400': errorResponse,
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations/{destinationId}/sync': {
        post: {
          tags: ['Git destinations'],
          summary: 'Queue a manual sync for linked tenant active and deleted groups',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          responses: {
            '202': jsonResponse('Sync queued', {
              type: 'object',
              properties: {
                status: { type: 'string', example: 'QUEUED' },
                destinationId: { type: 'string', format: 'uuid' },
                queued: { type: 'integer' },
              },
            }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
      '/api/v1/git-destinations/{destinationId}/sync-status': {
        get: {
          tags: ['Git destinations'],
          summary: 'Get destination and linked-tenant outbox sync status',
          parameters: [{ $ref: '#/components/parameters/DestinationId' }],
          responses: {
            '200': jsonResponse('Sync status', { type: 'object', additionalProperties: true }),
            '401': errorResponse,
            '403': errorResponse,
            '404': errorResponse,
          },
        },
      },
    },
  } as unknown as OpenAPIObject;

  return document;
}
