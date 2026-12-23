import { BadRequestException } from '@nestjs/common';
import Handlebars from 'handlebars';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { TemplateFormat } from '../types/index.js';

const MAX_TEMPLATE_LENGTH = 65536;
const MAX_RENDERED_LENGTH = 1024 * 1024;

Handlebars.registerHelper('json', (value: unknown) =>
  new Handlebars.SafeString(JSON.stringify(value) ?? 'null'),
);

// Renders a value as an indented YAML block starting on the next line, e.g.
// `field: {{yaml value 4}}` -> `field:\n    key: value`. `value` undefined
// renders as null so optional paths can use `(lookup ...)` safely.
Handlebars.registerHelper('yaml', (value: unknown, ...args: unknown[]) => {
  const indentArg = args.find(
    (arg) => typeof arg === 'number' || (typeof arg === 'string' && arg.trim() !== ''),
  );
  const indent = Math.max(0, Math.floor(Number(indentArg ?? 0)) || 0);
  const rendered = stringifyYaml(value === undefined ? null : value).replace(/\n$/, '');
  const pad = ' '.repeat(indent);
  return new Handlebars.SafeString(`\n${rendered.split('\n').map((line) => `${pad}${line}`).join('\n')}`);
});

function parseAsFormat(
  content: string,
  format: TemplateFormat,
  label: string,
): Record<string, unknown> {
  const formatName = format === 'json' ? 'JSON' : 'YAML';
  let parsed: unknown;
  try {
    parsed = format === 'json' ? JSON.parse(content) : parseYaml(content);
  } catch {
    throw new BadRequestException(`${label} must be valid ${formatName}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestException(`${label} must be a ${formatName} object`);
  }
  return parsed as Record<string, unknown>;
}

export function validateTemplateContent(content: unknown, format: TemplateFormat): string {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new BadRequestException('Template content must be a non-empty string');
  }
  if (content.length > MAX_TEMPLATE_LENGTH) {
    throw new BadRequestException('Template content is too large');
  }

  parseAsFormat(content, format, 'Template content');

  try {
    Handlebars.parse(content);
    Handlebars.compile(content, { noEscape: true, strict: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new BadRequestException(`Template is not a valid Handlebars template: ${message}`);
  }
  return content;
}

export function renderHandlebarsTemplateString(
  content: string,
  context: Record<string, unknown>,
): string {
  let rendered: string;
  try {
    const template = Handlebars.compile(content, { noEscape: true, strict: true });
    rendered = template(context);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    throw new BadRequestException(`Template rendering failed: ${message}`);
  }

  if (Buffer.byteLength(rendered, 'utf8') > MAX_RENDERED_LENGTH) {
    throw new BadRequestException('Rendered template output exceeds the maximum size');
  }
  return rendered;
}

export function renderHandlebarsTemplate(
  content: string,
  context: Record<string, unknown>,
  format: TemplateFormat,
): Record<string, unknown> {
  const rendered = renderHandlebarsTemplateString(content, context);
  return parseAsFormat(rendered, format, 'Rendered template output');
}
