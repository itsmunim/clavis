import { describe, expect, it } from 'vitest';
import {
  renderHandlebarsTemplate,
  validateTemplateContent,
} from './handlebars-renderer.js';

describe('validateTemplateContent', () => {
  it('accepts JSON and YAML object content', () => {
    const json = JSON.stringify({ kind: 'Secret', name: '{{name}}' });
    expect(validateTemplateContent(json)).toBe(json);

    const yaml = 'kind: Secret\nmetadata:\n  name: "{{name}}"\n';
    expect(validateTemplateContent(yaml)).toBe(yaml);
  });

  it('rejects non-object and malformed content', () => {
    expect(() => validateTemplateContent('not json')).toThrow(/JSON or YAML object/);
    expect(() => validateTemplateContent('[1, 2]')).toThrow(/JSON or YAML object/);
    expect(() => validateTemplateContent('kind: [unclosed')).toThrow(/valid JSON or YAML/);
    expect(() => validateTemplateContent('')).toThrow(/non-empty string/);
    expect(() => validateTemplateContent('kind: "{{#if x}}unterminated"')).toThrow(/Handlebars/);
  });
});

describe('renderHandlebarsTemplate', () => {
  it('renders JSON content into an object', () => {
    const template = JSON.stringify({
      kind: 'Secret',
      metadata: { name: '{{name}}' },
    });
    expect(renderHandlebarsTemplate(template, { name: 'acme' })).toEqual({
      kind: 'Secret',
      metadata: { name: 'acme' },
    });
  });

  it('renders YAML content into an object', () => {
    const template = [
      'apiVersion: example.io/v1',
      'kind: ChoreonSG',
      'metadata:',
      '  name: "{{name}}"',
      '  values:',
      '    ciphertext: "{{encryption.ciphertext}}"',
    ].join('\n');
    expect(
      renderHandlebarsTemplate(template, {
        name: 'acme',
        encryption: { ciphertext: 'abc' },
      }),
    ).toEqual({
      apiVersion: 'example.io/v1',
      kind: 'ChoreonSG',
      metadata: { name: 'acme', values: { ciphertext: 'abc' } },
    });
  });

  it('rejects missing context, non-object output and oversized output', () => {
    expect(() => renderHandlebarsTemplate('kind: Secret\nname: "{{missing}}"', {})).toThrow(
      /rendering failed/i,
    );
    expect(() => renderHandlebarsTemplate('plain {{name}}', { name: 'x' })).toThrow(
      /JSON or YAML object/,
    );
  });
});
