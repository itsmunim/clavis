export interface SyncLocationContext {
  tenant: {
    id: string;
    name: string;
    metadata: Record<string, unknown>;
  };
  secretGroup?: {
    id: string;
    name: string;
    metadata: Record<string, unknown>;
  };
}

export interface SyncLocationTemplateOptions {
  allowSecretGroupTokens: boolean;
}
