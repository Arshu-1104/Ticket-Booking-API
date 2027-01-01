import express from 'express';
import { z } from 'zod';
import { credentialsSchema, loginUser, registerUser, requireAdmin, requireAuth } from './auth.js';
import { enqueueBookingConfirmation } from './booking-queue.js';
import { pool } from './db/pool.js';
import { redis } from './redis.js';
import { redisRateLimit } from './rate-limit.js';
import { createBannerUpload } from './s3.js';

const eventSchema = z.object({
  name: z.string().trim().min(1).max(160),
  seatCount: z.number().int().min(1).max(100000)
});
const bannerSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp'])
});
const bookingSchema = z.object({
  eventId: z.coerce.number().int().positive().safe(),
  seatNo: z.number().int().positive()
});

function validate(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      return res.status(400).json({
        error: 'Invalid request body',
        details: result.error.issues.map(({ path, message }) => ({ path, message }))
      });
    }
    req.validatedBody = result.data;
    return next();
  };
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));
  app.use(redisRateLimit({
    windowSeconds: Number(process.env.RATE_LIMIT_WINDOW_SECONDS || 900),
    maxRequests: Number(process.env.RATE_LIMIT_MAX || 120)
  }));

  let draining = false;
  app.set('setDraining', (value) => { draining = value; });

  app.get('/health', asyncRoute(async (_req, res) => {
    if (draining) {
      return res.status(503).json({ status: 'draining' });
    }
    const [database, cache] = await Promise.allSettled([
      pool.query('SELECT 1'),
      redis.ping()
    ]);
    const checks = {
      database: database.status === 'fulfilled' ? 'ok' : 'error',
      redis: cache.status === 'fulfilled' && cache.value === 'PONG' ? 'ok' : 'error'
    };
    const healthy = Object.values(checks).every((status) => status === 'ok');
    return res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'unhealthy',
      checks
    });
  }));

  app.post('/auth/register', validate(credentialsSchema), asyncRoute(async (req, res) => {
    const user = await registerUser(req.validatedBody);
    return res.status(201).json({ user: { ...user, id: String(user.id) } });
  }));

  app.post('/auth/login', validate(credentialsSchema), asyncRoute(async (req, res) => {
    return res.json(await loginUser(req.validatedBody));
  }));

  app.get('/events', asyncRoute(async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT id, name, seat_count AS "seatCount", banner_key AS "bannerKey", created_at AS "createdAt"
       FROM events ORDER BY id`
    );
    return res.json({ events: rows });
  }));

  app.post('/events', requireAuth, requireAdmin, validate(eventSchema), asyncRoute(async (req, res) => {
    const { name, seatCount } = req.validatedBody;
    const { rows } = await pool.query(
      `INSERT INTO events (name, seat_count, created_by)
       VALUES ($1, $2, $3)
       RETURNING id, name, seat_count AS "seatCount", created_at AS "createdAt"`,
      [name, seatCount, req.user.sub]
    );
    return res.status(201).json({ event: rows[0] });
  }));

  app.post(
    '/events/:eventId/banner-upload',
    requireAuth,
    requireAdmin,
    validate(bannerSchema),
    asyncRoute(async (req, res) => {
      const eventId = Number(req.params.eventId);
      if (!Number.isSafeInteger(eventId) || eventId < 1) {
        return res.status(400).json({ error: 'Invalid event id' });
      }
      const existing = await pool.query('SELECT id FROM events WHERE id = $1', [eventId]);
      if (!existing.rowCount) return res.status(404).json({ error: 'Event not found' });

      const { key, uploadUrl } = await createBannerUpload(
        eventId,
        req.validatedBody.contentType
      );
      await pool.query('UPDATE events SET banner_key = $1 WHERE id = $2', [key, eventId]);
      return res.json({ bannerKey: key, uploadUrl, expiresInSeconds: 300 });
    })
  );

  app.post('/bookings', requireAuth, validate(bookingSchema), asyncRoute(async (req, res) => {
    const { eventId, seatNo } = req.validatedBody;
    const client = await pool.connect();
    let booking;
    try {
      await client.query('BEGIN');
      const event = await client.query(
        'SELECT seat_count FROM events WHERE id = $1 FOR UPDATE',
        [eventId]
      );
      if (!event.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Event not found' });
      }
      if (seatNo > event.rows[0].seat_count) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Seat number is outside this event capacity' });
      }
      const inserted = await client.query(
        `INSERT INTO bookings (event_id, user_id, seat_no)
         VALUES ($1, $2, $3)
         RETURNING id, event_id AS "eventId", seat_no AS "seatNo", status`,
        [eventId, req.user.sub, seatNo]
      );
      booking = inserted.rows[0];
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505' && error.constraint === 'bookings_one_active_seat_per_event') {
        return res.status(409).json({ error: 'Seat is already booked' });
      }
      throw error;
    } finally {
      client.release();
    }

    try {
      await enqueueBookingConfirmation(booking.id);
    } catch (error) {
      await pool.query(
        `UPDATE bookings SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND status = 'pending'`,
        [booking.id]
      );
      const queueError = new Error('Booking could not be queued for confirmation', { cause: error });
      queueError.status = 503;
      throw queueError;
    }
    return res.status(201).json({ booking });
  }));

  app.get('/bookings', requireAuth, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT b.id, b.event_id AS "eventId", e.name AS "eventName",
              b.seat_no AS "seatNo", b.status, b.created_at AS "createdAt"
       FROM bookings b JOIN events e ON e.id = b.event_id
       WHERE b.user_id = $1 ORDER BY b.created_at DESC`,
      [req.user.sub]
    );
    return res.json({ bookings: rows });
  }));

  app.post('/bookings/:bookingId/cancel', requireAuth, asyncRoute(async (req, res) => {
    const bookingId = z.string().uuid().safeParse(req.params.bookingId);
    if (!bookingId.success) {
      return res.status(400).json({ error: 'Invalid booking id' });
    }
    const { rows } = await pool.query(
      `UPDATE bookings
       SET status = 'cancelled', updated_at = NOW()
       WHERE id = $1
         AND ($2 = 'admin' OR user_id = $3)
         AND status IN ('pending', 'confirmed')
       RETURNING id, event_id AS "eventId", seat_no AS "seatNo", status`,
      [bookingId.data, req.user.role, req.user.sub]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Active booking not found' });
    }
    return res.json({ booking: rows[0] });
  }));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error('Request failed', error);
    return res.status(status).json({
      error: status >= 500 ? 'Internal server error' : error.message
    });
  });

  return app;
}
