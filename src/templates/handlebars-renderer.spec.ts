import { describe, expect, it } from 'vitest';
import {
  renderHandlebarsTemplate,
  validateTemplateContent,
} from './handlebars-renderer.js';

describe('validateTemplateContent', () => {
  it('validates JSON content only with the declared json format', () => {
    const json = JSON.stringify({ kind: 'Secret', name: '{{name}}' });
    expect(validateTemplateContent(json, 'json')).toBe(json);
    expect(() => validateTemplateContent('kind: Secret\nmetadata:\n  name: "{{name}}"\n', 'json')).toThrow(
      /valid JSON/,
    );
  });

  it('validates YAML content only with the declared yaml format', () => {
    const yaml = 'kind: Secret\nmetadata:\n  name: "{{name}}"\n';
    expect(validateTemplateContent(yaml, 'yaml')).toBe(yaml);
    expect(() => validateTemplateContent('kind: [unclosed', 'yaml')).toThrow(/valid YAML/);
  });

  it('rejects non-object and malformed content', () => {
    expect(() => validateTemplateContent('not json', 'json')).toThrow(/valid JSON/);
    expect(() => validateTemplateContent('not json', 'yaml')).toThrow(/YAML object/);
    expect(() => validateTemplateContent('[1, 2]', 'json')).toThrow(/JSON object/);
    expect(() => validateTemplateContent('[1, 2]', 'yaml')).toThrow(/YAML object/);
    expect(() => validateTemplateContent('', 'json')).toThrow(/non-empty string/);
    expect(() => validateTemplateContent('kind: "{{#if x}}unterminated"', 'yaml')).toThrow(
      /Handlebars/,
    );
  });
});

describe('renderHandlebarsTemplate', () => {
  it('renders JSON content into an object', () => {
    const template = JSON.stringify({
      kind: 'Secret',
      metadata: { name: '{{name}}' },
    });
    expect(renderHandlebarsTemplate(template, { name: 'acme' }, 'json')).toEqual({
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
      renderHandlebarsTemplate(
        template,
        {
          name: 'acme',
          encryption: { ciphertext: 'abc' },
        },
        'yaml',
      ),
    ).toEqual({
      apiVersion: 'example.io/v1',
      kind: 'ChoreonSG',
      metadata: { name: 'acme', values: { ciphertext: 'abc' } },
    });
  });

  it('renders the json helper inline in JSON and YAML', () => {
    const context = { nested: { a: 1, b: 'two' }, name: 'acme' };

    const jsonTemplate = '{"name":"{{name}}","nested":{{json nested}} }';
    expect(renderHandlebarsTemplate(jsonTemplate, context, 'json')).toEqual({
      name: 'acme',
      nested: { a: 1, b: 'two' },
    });

    const yamlTemplate = 'name: "{{name}}"\nnested: {{json nested}}\n';
    expect(renderHandlebarsTemplate(yamlTemplate, context, 'yaml')).toEqual({
      name: 'acme',
      nested: { a: 1, b: 'two' },
    });
  });

  it('renders the yaml helper as an indented structured block', () => {
    const template = 'kind: Secret\nnested: {{yaml nested 4}}\n';
    const result = renderHandlebarsTemplate(
      template,
      { nested: { a: 1, b: 'two', child: { c: true } } },
      'yaml',
    );
    expect(result).toEqual({
      kind: 'Secret',
      nested: { a: 1, b: 'two', child: { c: true } },
    });
    const rendered = validateTemplateContent(template, 'yaml');
    expect(rendered).toBe(template);
    const missing = 'kind: Secret\nnested: {{yaml (lookup data "missing") 4}}\n';
    expect(renderHandlebarsTemplate(missing, { data: {} }, 'yaml')).toEqual({
      kind: 'Secret',
      nested: null,
    });
  });

  it('rejects missing context and non-object output', () => {
    expect(() =>
      renderHandlebarsTemplate('kind: Secret\nname: "{{missing}}"', {}, 'yaml'),
    ).toThrow(/rendering failed/i);
    expect(() => renderHandlebarsTemplate('plain {{name}}', { name: 'x' }, 'yaml')).toThrow(
      /YAML object/,
    );
    expect(() => renderHandlebarsTemplate('plain {{name}}', { name: 'x' }, 'json')).toThrow(
      /valid JSON/,
    );
  });
});
