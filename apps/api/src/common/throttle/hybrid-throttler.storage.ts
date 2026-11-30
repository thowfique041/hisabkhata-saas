import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ThrottlerStorageService, type ThrottlerStorage } from '@nestjs/throttler';
import IORedis from 'ioredis';
import { AppConfig } from '../../config/app-config.service';

/**
 * Limits at or below this count per window are the security-relevant ones (login, register,
 * token, refresh, password reset, contact form). Those are counted in Redis so every serverless
 * instance shares one counter. The broad 300/min API limit stays in memory: it only smooths load,
 * and sending every request through Redis would burn a free Upstash plan's command quota.
 */
export const SHARED_LIMIT_THRESHOLD = 30;

// Fixed window counter with optional block: one round-trip per request.
// KEYS[1] hits key, KEYS[2] block key; ARGV ttl ms, limit, block ms.
const SCRIPT = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl > 0 then
  return { tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1]), 1, blockTtl }
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
if hits > tonumber(ARGV[2]) then
  local block = tonumber(ARGV[3])
  if block > 0 then
    redis.call('SET', KEYS[2], '1', 'PX', block)
    return { hits, ttl, 1, block }
  end
  return { hits, ttl, 1, ttl }
end
return { hits, ttl, 0, 0 }
`;

@Injectable()
export class HybridThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly logger = new Logger(HybridThrottlerStorage.name);
  private readonly memory = new ThrottlerStorageService();
  private readonly redis?: IORedis;
  private warned = false;

  constructor(config: AppConfig) {
    if (config.rateLimitStore === 'redis') {
      this.redis = new IORedis(config.get('REDIS_URL'), {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 3000,
        lazyConnect: false,
      });
      this.redis.on('error', (err) => {
        if (!this.warned)
          this.logger.error({ err: err.message }, 'Rate-limit Redis unavailable, using memory');
        this.warned = true;
      });
      this.redis.on('ready', () => (this.warned = false));
    }
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): ReturnType<ThrottlerStorage['increment']> {
    if (!this.redis || limit > SHARED_LIMIT_THRESHOLD || this.redis.status !== 'ready') {
      return this.memory.increment(key, ttl, limit, blockDuration, throttlerName);
    }
    try {
      const prefix = `hk:rl:${throttlerName}:${key}`;
      const [hits, ttlMs, blocked, blockMs] = (await this.redis.eval(
        SCRIPT,
        2,
        `${prefix}:hits`,
        `${prefix}:block`,
        String(ttl),
        String(limit),
        String(blockDuration),
      )) as [number, number, number, number];
      return {
        totalHits: hits,
        timeToExpire: Math.ceil(Math.max(ttlMs, 0) / 1000),
        isBlocked: blocked === 1,
        timeToBlockExpire: Math.ceil(Math.max(blockMs, 0) / 1000),
      };
    } catch (err) {
      // Never take the API down because the limiter's store is unreachable.
      this.logger.warn(
        { err: (err as Error).message },
        'Rate-limit Redis call failed, using memory',
      );
      return this.memory.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }

  async onModuleDestroy() {
    this.memory.onApplicationShutdown();
    await this.redis?.quit().catch(() => undefined);
  }
}
