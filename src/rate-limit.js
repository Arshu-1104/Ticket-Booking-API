import { redis } from './redis.js';

const incrementScript = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
  end
  return count
`;

export function redisRateLimit({ windowSeconds, maxRequests }) {
  return async (req, res, next) => {
    if (req.method === 'GET' && req.path === '/health') {
      return next();
    }

    try {
      const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
      const key = `rate-limit:${req.ip}:${bucket}`;
      const count = Number(await redis.eval(incrementScript, 1, key, windowSeconds));
      res.set('RateLimit-Limit', String(maxRequests));
      res.set('RateLimit-Remaining', String(Math.max(0, maxRequests - count)));
      if (count > maxRequests) {
        return res.status(429).json({ error: 'Too many requests' });
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}
