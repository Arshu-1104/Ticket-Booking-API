import bcrypt from 'bcryptjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './pool.js';
import { requiredEnv } from '../config.js';

export async function seedAdmin(
  email = requiredEnv('ADMIN_EMAIL'),
  password = requiredEnv('ADMIN_PASSWORD')
) {
  const normalizedEmail = email.trim().toLowerCase();
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters and at most 72 UTF-8 bytes');
  }
  const passwordHash = await bcrypt.hash(password, 12);
  await pool.query(
    `INSERT INTO users (email, password_hash, role)
     VALUES ($1, $2, 'admin')
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, role = 'admin'`,
    [normalizedEmail, passwordHash]
  );
  console.log(`Seeded admin account ${normalizedEmail}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedAdmin()
    .catch((error) => {
      console.error('Admin seed failed', error);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
