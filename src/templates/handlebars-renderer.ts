import { BadRequestException } from '@nestjs/common';
import Handlebars from 'handlebars';

const MAX_TEMPLATE_LENGTH = 65536;
const MAX_RENDERED_LENGTH = 1024 * 1024;

export function validateTemplateContent(content: unknown): string {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new BadRequestException('Template content must be a non-empty string');
  }
  if (content.length > MAX_TEMPLATE_LENGTH) {
    throw new BadRequestException('Template content is too large');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new BadRequestException('Template content must be valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestException('Template content must be a JSON object');
  }

  try {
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
): Record<string, unknown> {
  const rendered = renderHandlebarsTemplateString(content, context);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rendered);
  } catch {
    throw new BadRequestException('Rendered template output must be valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestException('Rendered template output must be a JSON object');
  }
  return parsed as Record<string, unknown>;
}
