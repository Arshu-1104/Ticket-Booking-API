import 'dotenv/config';
import Redis from 'ioredis';
import { requiredEnv } from './config.js';

export const redis = new Redis(requiredEnv('REDIS_URL'), {
  maxRetriesPerRequest: null,
  lazyConnect: true
});
