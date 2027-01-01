import { pool } from './db/pool.js';

export async function processBookingConfirmation({ bookingId }) {
  const { rows } = await pool.query(
    `UPDATE bookings
     SET status = 'confirmed', updated_at = NOW()
     WHERE id = $1 AND status = 'pending'
     RETURNING id`,
    [bookingId]
  );
  if (rows.length) return;

  const existing = await pool.query('SELECT status FROM bookings WHERE id = $1', [bookingId]);
  if (!existing.rowCount) {
    throw new Error(`Booking ${bookingId} does not exist`);
  }
}
