import 'dotenv/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const enabled = Boolean(
  process.env.DATABASE_URL &&
  process.env.REDIS_URL &&
  process.env.ADMIN_EMAIL &&
  process.env.ADMIN_PASSWORD &&
  process.env.JWT_SECRET
);

test('only one active booking wins, and a cancelled seat can be rebooked', {
  skip: enabled ? false : 'Set DATABASE_URL, REDIS_URL, ADMIN_EMAIL, ADMIN_PASSWORD, and JWT_SECRET'
}, async (t) => {
  const [{ createApp }, { processBookingConfirmation }, { pool }, { migrate },
    { seedAdmin }, { bookingQueue }, { redis }] = await Promise.all([
    import('../src/app.js'),
    import('../src/booking-worker.js'),
    import('../src/db/pool.js'),
    import('../src/db/migrate.js'),
    import('../src/db/seed-admin.js'),
    import('../src/booking-queue.js'),
    import('../src/redis.js')
  ]);
  await migrate();
  await seedAdmin();

  const originalRateLimitMax = process.env.RATE_LIMIT_MAX;
  process.env.RATE_LIMIT_MAX = '1';
  const healthTestApp = createApp();
  if (originalRateLimitMax === undefined) {
    delete process.env.RATE_LIMIT_MAX;
  } else {
    process.env.RATE_LIMIT_MAX = originalRateLimitMax;
  }

  const healthTestServer = createServer(healthTestApp);
  await new Promise((resolve) => healthTestServer.listen(0, '127.0.0.1', resolve));
  const healthAddress = healthTestServer.address();
  try {
    const responses = await Promise.all([
      fetch(`http://127.0.0.1:${healthAddress.port}/health`),
      fetch(`http://127.0.0.1:${healthAddress.port}/health`)
    ]);
    await Promise.all(responses.map((response) => response.arrayBuffer()));
    assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  } finally {
    await new Promise((resolve, reject) => healthTestServer.close(
      (error) => error ? reject(error) : resolve()
    ));
  }

  const server = createServer(createApp());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const request = (route, options = {}) => fetch(`${baseUrl}${route}`, options);
  let eventId;
  let userId;

  t.after(async () => {
    if (eventId) await pool.query('DELETE FROM events WHERE id = $1', [eventId]);
    if (userId) await pool.query('DELETE FROM users WHERE id = $1', [userId]);
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await bookingQueue.close();
    await redis.quit();
    await pool.end();
  });

  const health = await request('/health');
  assert.equal(health.status, 200);

  const adminLogin = await request('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD
    })
  });
  assert.equal(adminLogin.status, 200);
  const { token: adminToken } = await adminLogin.json();

  const userEmail = `booking-${Date.now()}@example.test`;
  const registered = await request('/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: userEmail,
      password: 'valid-test-password'
    })
  });
  assert.equal(registered.status, 201);
  const { user } = await registered.json();
  userId = user.id;

  const createdEvent = await request('/events', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${adminToken}`
    },
    body: JSON.stringify({ name: `Concurrency ${Date.now()}`, seatCount: 2 })
  });
  assert.equal(createdEvent.status, 201);
  eventId = (await createdEvent.json()).event.id;

  const userLogin = await request('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      email: userEmail,
      password: 'valid-test-password'
    })
  });
  assert.equal(userLogin.status, 200);
  const { token: userToken } = await userLogin.json();

  const invalidCancelId = await request('/bookings/not-a-uuid/cancel', {
    method: 'POST',
    headers: { authorization: `Bearer ${userToken}` }
  });
  assert.equal(invalidCancelId.status, 400);
  assert.deepEqual(await invalidCancelId.json(), { error: 'Invalid booking id' });

  const attempts = await Promise.all(Array.from({ length: 20 }, () => request('/bookings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${userToken}`
    },
    body: JSON.stringify({ eventId, seatNo: 1 })
  })));
  const statuses = await Promise.all(attempts.map((response) => response.status));
  assert.equal(statuses.filter((status) => status === 201).length, 1);
  assert.equal(statuses.filter((status) => status === 409).length, 19);

  const firstSeat = await request('/bookings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${userToken}`
    },
    body: JSON.stringify({ eventId, seatNo: 2 })
  });
  assert.equal(firstSeat.status, 201);
  const { booking } = await firstSeat.json();
  await processBookingConfirmation({ bookingId: booking.id });
  await processBookingConfirmation({ bookingId: booking.id });
  const confirmed = await pool.query('SELECT status FROM bookings WHERE id = $1', [booking.id]);
  assert.equal(confirmed.rows[0].status, 'confirmed');

  const cancelled = await request(`/bookings/${booking.id}/cancel`, {
    method: 'POST',
    headers: { authorization: `Bearer ${userToken}` }
  });
  assert.equal(cancelled.status, 200);

  const rebooked = await request('/bookings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${userToken}`
    },
    body: JSON.stringify({ eventId, seatNo: 2 })
  });
  assert.equal(rebooked.status, 201);
  assert.equal((await rebooked.json()).booking.seatNo, 2);
});
