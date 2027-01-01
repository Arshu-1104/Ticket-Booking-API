import { Queue } from 'bullmq';
import { redis } from './redis.js';

export const bookingQueue = new Queue('booking-confirmations', {
  connection: redis
});

export async function enqueueBookingConfirmation(bookingId) {
  return bookingQueue.add(
    'confirm-booking',
    { bookingId },
    {
      jobId: `booking-${bookingId}`,
      attempts: 5,
      backoff: { type: 'exponential', delay: 1000 },
      removeOnComplete: 1000,
      removeOnFail: 1000
    }
  );
}
