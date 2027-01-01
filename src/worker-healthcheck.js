import 'dotenv/config';
import { pool } from './db/pool.js';
import { redis } from './redis.js';

const heartbeatKey = `booking-worker:${process.env.HOSTNAME || process.pid}`;

try {
  const [heartbeat, database, cache] = await Promise.all([
    redis.get(heartbeatKey),
    pool.query('SELECT 1'),
    redis.ping()
  ]);
  const heartbeatAgeMs = Date.now() - Number(heartbeat);
  if (!heartbeat || !Number.isFinite(heartbeatAgeMs) || heartbeatAgeMs > 30000 || cache !== 'PONG') {
    throw new Error('Worker heartbeat or dependency check failed');
  }
  if (!database.rowCount) throw new Error('Database health query returned no rows');
} catch (error) {
  console.error('Worker health check failed', error);
  process.exitCode = 1;
} finally {
  await redis.quit();
  await pool.end();
}
