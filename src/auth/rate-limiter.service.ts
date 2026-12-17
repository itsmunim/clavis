import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../common/config/app-config.service.js';

interface WindowState {
  count: number;
  resetAt: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

@Injectable()
export class RateLimiterService {
  private readonly windows = new Map<string, WindowState>();
  private lastSweep = Date.now();

  constructor(private readonly config: AppConfigService) {}

  consume(key: string): RateLimitDecision {
    if (!this.config.rateLimitEnabled) {
      return { allowed: true, retryAfterSeconds: 0 };
    }
    const now = Date.now();
    const windowMs = this.config.rateLimitWindowSeconds * 1000;
    const maxRequests = this.config.rateLimitMaxRequests;
    this.sweepExpired(now);
    let state = this.windows.get(key);
    if (!state || state.resetAt <= now) {
      state = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, state);
    }
    if (state.count >= maxRequests) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((state.resetAt - now) / 1000)),
      };
    }
    state.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private sweepExpired(now: number): void {
    if (now - this.lastSweep < 30000 && this.windows.size < 10000) {
      return;
    }
    this.lastSweep = now;
    for (const [key, state] of this.windows) {
      if (state.resetAt <= now) {
        this.windows.delete(key);
      }
    }
  }
}
