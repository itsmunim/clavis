import { randomUUID } from 'node:crypto';
import { RequestMethod } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import { AppConfigService } from '../config/app-config.service.js';

@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.logLevel,
          genReqId: (req, res) => {
            const incoming = req.headers['x-request-id'];
            const id =
              typeof incoming === 'string' && incoming.length > 0 && incoming.length <= 128
                ? incoming
                : randomUUID();
            res.setHeader('x-request-id', id);
            return id;
          },
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["x-api-key"]',
              'req.body',
              'res.body',
            ],
            censor: '[REDACTED]',
          },
          autoLogging: {
            ignore: (req) =>
              req.url === '/health/live' || req.url === '/health/ready' || req.url === '/metrics',
          },
        },
        exclude: [{ method: RequestMethod.ALL, path: 'health/live' }],
      }),
    }),
  ],
})
export class AppLoggerModule {}
