import { describe, expect, it } from 'vitest';
import {
  validateKubernetesNamespace,
  validateKubernetesSecretName,
  validateKubernetesSecretType,
  validateMetadata,
  validateSecretData,
  validateSecretGroupName,
  validateTags,
  validateTenantName,
} from './validation.js';

describe('validation', () => {
  it('validates secret data keys and values', () => {
    expect(validateSecretData({ 'db-password': 's3cr3t', '.env': 'a=b' })).toEqual({
      'db-password': 's3cr3t',
      '.env': 'a=b',
    });
    expect(() => validateSecretData({ 'bad key': 'x' })).toThrow();
    expect(() => validateSecretData({ '..': 'x' })).toThrow();
    expect(() => validateSecretData({ key: 1 })).toThrow();
    expect(() => validateSecretData([])).toThrow();
  });

  it('validates names and kubernetes identifiers', () => {
    expect(validateTenantName('Acme_Corp-1')).toBe('Acme_Corp-1');
    expect(() => validateTenantName('bad name')).toThrow();
    expect(validateSecretGroupName('db-creds')).toBe('db-creds');
    expect(() => validateSecretGroupName('Bad_Name')).toThrow();
    expect(validateKubernetesSecretName('apps.example.com')).toBe('apps.example.com');
    expect(() => validateKubernetesSecretName('Bad')).toThrow();
    expect(validateKubernetesNamespace('payments')).toBe('payments');
    expect(() => validateKubernetesNamespace('bad ns')).toThrow();
    expect(validateKubernetesSecretType('kubernetes.io/tls')).toBe('kubernetes.io/tls');
    expect(() => validateKubernetesSecretType('bad type')).toThrow();
  });

  it('validates metadata and tags', () => {
    expect(validateMetadata({ a: [1, 'b', null] })).toEqual({ a: [1, 'b', null] });
    expect(() => validateMetadata({ a: { b: { c: { d: { e: 1 } } } } })).toThrow();
    expect(validateTags(['prod', 'team-a'])).toEqual(['prod', 'team-a']);
    expect(() => validateTags(['bad tag'])).toThrow();
    expect(validateTags(['ok', 'ok'])).toEqual(['ok']);
  });
});
