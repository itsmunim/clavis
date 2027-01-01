import { describe, expect, it } from 'vitest';
import {
  validateDescription,
  validateKubernetesNamespace,
  validateKubernetesSecretName,
  validateKubernetesSecretType,
  validateMetadata,
  validateProjectionFileName,
  validateSecretData,
  validateSecretGroupName,
  validateSecretKey,
  validateTags,
  validateTemplateName,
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

  it('rejects invalid metadata, tags, and secret payloads', () => {
    expect(() => validateMetadata('not-an-object')).toThrow();
    expect(() => validateMetadata({ '': 1 })).toThrow();
    expect(() => validateMetadata({ ['a'.repeat(129)]: 1 })).toThrow();
    expect(() => validateMetadata({ nested: { bad: undefined } })).toThrow();
    expect(() => validateMetadata({ large: 'x'.repeat(17 * 1024) })).toThrow();
    expect(() => validateTags('not-array')).toThrow();
    expect(() => validateTags(Array.from({ length: 51 }, (_, i) => `tag-${i}`))).toThrow();
    expect(() => validateTags([1])).toThrow();
    expect(() => validateSecretData({ ['a'.repeat(254)]: 'x' })).toThrow();
    expect(() =>
      validateSecretData(Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`k${i}`, 'v']))),
    ).toThrow();
    expect(() => validateSecretData({ big: 'x'.repeat(512 * 1024 + 1) })).toThrow();
    expect(() => validateSecretKey(123)).toThrow();
    expect(() => validateSecretKey('.')).toThrow();
    expect(() => validateSecretKey('ok')).not.toThrow();
  });

  it('validates descriptions, projection file names, and template names', () => {
    expect(validateDescription(undefined)).toBeNull();
    expect(validateDescription(null)).toBeNull();
    expect(validateDescription('description')).toBe('description');
    expect(() => validateDescription('x'.repeat(1025))).toThrow();
    expect(() => validateDescription(1)).toThrow();
    expect(validateProjectionFileName(undefined, 'fileName')).toBeNull();
    expect(validateProjectionFileName('creds', 'fileName')).toBe('creds');
    expect(() => validateProjectionFileName('creds.yaml', 'fileName')).toThrow();
    expect(() => validateProjectionFileName('bad name', 'fileName')).toThrow();
    expect(validateProjectionFileName('', 'fileName')).toBeNull();
    expect(() => validateProjectionFileName(123, 'fileName')).toThrow();
    expect(validateTemplateName('my-template')).toBe('my-template');
    expect(() => validateTemplateName('bad name')).toThrow();
    expect(() => validateTemplateName('')).toThrow();
    expect(() => validateTemplateName(123)).toThrow();
  });
});
