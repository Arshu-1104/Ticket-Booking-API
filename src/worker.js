import 'dotenv/config';
import { Worker } from 'bullmq';
import { processBookingConfirmation } from './booking-worker.js';
import { pool } from './db/pool.js';
import { redis } from './redis.js';

const worker = new Worker(
  'booking-confirmations',
  async (job) => processBookingConfirmation(job.data),
  { connection: redis, concurrency: Number(process.env.WORKER_CONCURRENCY || 5) }
);
const heartbeatKey = `booking-worker:${process.env.HOSTNAME || process.pid}`;
const writeHeartbeat = async () => {
  await redis.set(heartbeatKey, String(Date.now()), 'EX', 30);
};
const heartbeatTimer = setInterval(() => {
  writeHeartbeat().catch((error) => console.error('Worker heartbeat failed', error));
}, 10000);
heartbeatTimer.unref();
writeHeartbeat().catch((error) => console.error('Worker heartbeat failed', error));

worker.on('completed', (job) => console.log(`Confirmation processed for ${job.data.bookingId}`));
worker.on('failed', (job, error) => {
  console.error(`Confirmation attempt failed for ${job?.data.bookingId}`, error);
});

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received; stopping worker`);
  try {
    await worker.close();
    clearInterval(heartbeatTimer);
    await redis.del(heartbeatKey);
    await redis.quit();
    await pool.end();
  } catch (error) {
    console.error('Worker shutdown failed', error);
    process.exitCode = 1;
  }
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });
