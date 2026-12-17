import { BadRequestException } from '@nestjs/common';

export interface KubernetesSecretManifest {
  [key: string]: unknown;
  apiVersion: 'v1';
  kind: 'Secret';
  metadata: { name: string; namespace: string };
  type: string;
  data: Record<string, string>;
}

export function buildKubernetesSecretManifest(input: {
  data: Record<string, string>;
  name: string;
  namespace: string;
  type: string;
}): KubernetesSecretManifest {
  const encoded: Record<string, string> = {};
  let encodedBytes = 0;
  for (const [key, value] of Object.entries(input.data)) {
    const encodedValue = Buffer.from(value, 'utf8').toString('base64');
    encoded[key] = encodedValue;
    encodedBytes += Buffer.byteLength(encodedValue, 'utf8');
  }
  if (encodedBytes > 1024 * 1024) {
    throw new BadRequestException('Rendered Kubernetes Secret exceeds the 1 MiB size limit');
  }
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    metadata: { name: input.name, namespace: input.namespace },
    type: input.type,
    data: encoded,
  };
}
