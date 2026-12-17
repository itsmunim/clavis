import { HttpException, PreconditionFailedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { assertExpectedRowVersion, parseIfMatchHeader } from './if-match.js';

describe('if-match', () => {
  it('parses quoted and unquoted versions', () => {
    expect(parseIfMatchHeader('3')).toBe(3);
    expect(parseIfMatchHeader('"42"')).toBe(42);
  });

  it('requires the header', () => {
    expect(() => parseIfMatchHeader(undefined)).toThrow(HttpException);
    expect(() => parseIfMatchHeader('  ')).toThrow(HttpException);
  });

  it('rejects invalid versions', () => {
    expect(() => parseIfMatchHeader('W/"1"')).toThrow();
    expect(() => parseIfMatchHeader('0')).toThrow();
    expect(() => parseIfMatchHeader('1, 2')).toThrow();
  });

  it('compares row versions', () => {
    expect(() => assertExpectedRowVersion(2, 2)).not.toThrow();
    expect(() => assertExpectedRowVersion(2, 1)).toThrow(PreconditionFailedException);
  });
});
