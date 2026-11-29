import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from './env';

/** Typed accessor over validated environment variables. */
@Injectable()
export class AppConfig {
  constructor(private readonly config: ConfigService<Env, true>) {}

  get<K extends keyof Env>(key: K): Env[K] {
    return this.config.get(key, { infer: true });
  }

  get isProd(): boolean {
    return this.get('NODE_ENV') === 'production';
  }

  get isTest(): boolean {
    return this.get('NODE_ENV') === 'test';
  }

  /** Resolved store for security-relevant rate limits. */
  get rateLimitStore(): 'redis' | 'memory' {
    const choice = this.get('RATE_LIMIT_STORE');
    if (choice !== 'auto') return choice;
    const url = this.get('REDIS_URL');
    const local = /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(url);
    return this.isProd && !local ? 'redis' : 'memory';
  }

  get apiDocsEnabled(): boolean {
    return this.get('API_DOCS_ENABLED') ?? !this.isProd;
  }

  get corsOrigins(): string[] {
    return this.get('CORS_ORIGINS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
}
