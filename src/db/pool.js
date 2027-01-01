import { requiredEnv } from '../config.js';
import pg from 'pg';

const { Pool } = pg;

export const pool = new Pool({
  connectionString: requiredEnv('DATABASE_URL'),
  max: Number(process.env.DB_POOL_MAX || 10)
});

pool.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error', error);
});
