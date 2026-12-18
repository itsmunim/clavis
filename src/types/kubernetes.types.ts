export interface KubernetesSecretManifest {
  [key: string]: unknown;
  apiVersion: 'v1';
  kind: 'Secret';
  metadata: { name: string; namespace: string };
  type: string;
  data: Record<string, string>;
}
