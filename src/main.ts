import 'reflect-metadata';
import 'dotenv/config';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { SwaggerModule } from '@nestjs/swagger';
import { AppConfigService } from './common/config/app-config.service.js';
import { buildOpenApiDocument } from './openapi/openapi.document.js';
import { createAppModule } from './app.module.js';

async function bootstrap(): Promise<void> {
  const runtimeProfile = process.env.RUNTIME_PROFILE === 'decrypt-only' ? 'decrypt-only' : 'full';
  const app = await NestFactory.create<NestExpressApplication>(createAppModule(runtimeProfile), {
    bufferLogs: true,
  });
  app.useBodyParser('json', { limit: '2mb' });
  app.useBodyParser('urlencoded', { limit: '2mb', extended: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'health/live', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
      { path: 'metrics', method: RequestMethod.GET },
      { path: '.well-known/jwks.json', method: RequestMethod.GET },
    ],
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  SwaggerModule.setup('docs', app, buildOpenApiDocument(), {
    customSiteTitle: 'Clavis API',
    swaggerOptions: { persistAuthorization: true },
  });

  const config = app.get(AppConfigService);
  await app.listen(config.port);
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  process.stderr.write(`Failed to start Clavis: ${message}\n`);
  process.exit(1);
});
