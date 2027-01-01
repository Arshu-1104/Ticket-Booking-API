import 'dotenv/config';
import { createServer } from 'node:http';
import { createApp } from './app.js';
import { getJwtSecret } from './config.js';
import { pool } from './db/pool.js';
import { bookingQueue } from './booking-queue.js';
import { redis } from './redis.js';

getJwtSecret();
const app = createApp();
const server = createServer(app);
const port = Number(process.env.PORT || 3000);

server.listen(port, '0.0.0.0', () => {
  console.log(`API listening on port ${port}`);
});

let shutdownStarted = false;
async function shutdown(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log(`${signal} received; draining API`);
  app.get('setDraining')(true);

  const forceExit = setTimeout(() => {
    console.error('Graceful shutdown timed out');
    process.exit(1);
  }, 10000);
  forceExit.unref();

  try {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    await bookingQueue.close();
    await redis.quit();
    await pool.end();
    clearTimeout(forceExit);
    process.exitCode = 0;
  } catch (error) {
    console.error('Graceful shutdown failed', error);
    process.exitCode = 1;
  }
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });
