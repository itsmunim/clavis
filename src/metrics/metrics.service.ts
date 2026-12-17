import { Injectable } from '@nestjs/common';
import { collectDefaultMetrics, Counter, Registry } from 'prom-client';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly rotationItemsTotal = new Counter({
    name: 'clavis_rotation_items_total',
    help: 'Total key rotation items processed by outcome',
    labelNames: ['outcome'],
    registers: [this.registry],
  });
  readonly gitSyncEventsTotal = new Counter({
    name: 'clavis_git_sync_events_total',
    help: 'Total Git sync outbox events processed by outcome',
    labelNames: ['outcome'],
    registers: [this.registry],
  });
  readonly gitSyncDestinationFailuresTotal = new Counter({
    name: 'clavis_git_sync_destination_failures_total',
    help: 'Total Git sync destination sync failures by error code',
    labelNames: ['code'],
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }
}
