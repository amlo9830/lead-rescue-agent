// lib/ratelimit.js — fixed-window per-key rate limiter backed by Upstash Redis.
// Fail-OPEN: if Redis isn't configured or errors, requests are allowed (never break
// the product on infra hiccups). Abuse protection, not a hard security boundary.

function redisUrl() { return process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL; }
function redisToken() { return process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN; }
function hasKV() { return Boolean(redisUrl() && redisToken()); }

let _redis;
async function getKV() {
  if (_redis) return _redis;
  const { Redis } = await import('@upstash/redis');
  _redis = new Redis({ url: redisUrl(), token: redisToken() });
  return _redis;
}

// Pull the client IP from Vercel's forwarded headers.
export function clientIp(req) {
  const xff = req.headers['x-forwarded-for'] || '';
  return xff.split(',')[0].trim() || req.headers['x-real-ip'] || 'unknown';
}

/**
 * @param {string} key  logical bucket, e.g. `chat:1.2.3.4`
 * @param {{limit:number, windowSec:number}} opts
 * @returns {Promise<{ok:boolean, remaining:number, count:number}>}
 */
export async function rateLimit(key, { limit, windowSec }) {
  if (!hasKV()) return { ok: true, remaining: limit, count: 0 }; // fail-open
  try {
    const kv = await getKV();
    const bucket = `rl:${key}:${Math.floor(Date.now() / 1000 / windowSec)}`;
    const count = await kv.incr(bucket);
    if (count === 1) await kv.expire(bucket, windowSec);
    return { ok: count <= limit, remaining: Math.max(0, limit - count), count };
  } catch {
    return { ok: true, remaining: limit, count: 0 }; // fail-open on Redis error
  }
}
