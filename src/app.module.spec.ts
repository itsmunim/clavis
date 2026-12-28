import { describe, expect, it } from 'vitest';
import { AppModule, DecryptOnlyAppModule, createAppModule } from './app.module.js';

describe('app module selection', () => {
  it('returns the full module by default and decrypt-only module for the profile', () => {
    expect(createAppModule('full')).toBe(AppModule);
    expect(createAppModule('decrypt-only')).toBe(DecryptOnlyAppModule);
  });
});
