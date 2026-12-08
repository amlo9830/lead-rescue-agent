// lib/store.js: tiny KV facade for the daycare agent.
// Upstash Redis when configured, otherwise an in-process Map (local dev + tests).
// Values are JSON. Scheduled jobs live in one sorted set scored by due time (ms).

function redisUrl() { return process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL; }
function redisToken() { return process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN; }

export function memoryStore() {
  const kv = new Map();
  const zsets = new Map();
  const z = name => { if (!zsets.has(name)) zsets.set(name, new Map()); return zsets.get(name); };
  return {
    kind: 'memory',
    async get(key) { return kv.has(key) ? structuredClone(kv.get(key)) : null; },
    async set(key, value) { kv.set(key, structuredClone(value)); },
    async del(key) { kv.delete(key); },
    async zadd(name, score, member) { z(name).set(member, score); },
    async zrem(name, member) { z(name).delete(member); },
    async zdue(name, maxScore) {
      return [...z(name).entries()].filter(([, s]) => s <= maxScore).sort((a, b) => a[1] - b[1]).map(([m]) => m);
    },
    async zall(name) { return [...z(name).entries()].sort((a, b) => a[1] - b[1]).map(([m, s]) => ({ member: m, score: s })); },
  };
}

export function redisStore(redis) {
  const parse = v => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);
  return {
    kind: 'redis',
    async get(key) { return parse(await redis.get(key)); },
    async set(key, value) { await redis.set(key, JSON.stringify(value)); },
    async del(key) { await redis.del(key); },
    async zadd(name, score, member) { await redis.zadd(name, { score, member }); },
    async zrem(name, member) { await redis.zrem(name, member); },
    async zdue(name, maxScore) { return redis.zrange(name, 0, maxScore, { byScore: true }); },
    async zall(name) {
      const flat = await redis.zrange(name, 0, -1, { withScores: true });
      const out = [];
      for (let i = 0; i < flat.length; i += 2) out.push({ member: flat[i], score: Number(flat[i + 1]) });
      return out;
    },
  };
}

let _default;
export async function getStore() {
  if (_default) return _default;
  if (redisUrl() && redisToken()) {
    const { Redis } = await import('@upstash/redis');
    _default = redisStore(new Redis({ url: redisUrl(), token: redisToken() }));
  } else {
    _default = memoryStore();
  }
  return _default;
}
