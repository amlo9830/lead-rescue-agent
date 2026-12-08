// lib/reviews.js
// Fetch Google reviews for a place_id via Places Details API, with Redis caching.
// One Google key (server-side, hidden) serves unlimited client sites.
//
// Env: GOOGLE_MAPS_API_KEY  (Places API enabled on the project)
// Cache: Upstash Redis if configured, else in-process memory. TTL default 6h.

const TTL_SECONDS = Number(process.env.REVIEWS_CACHE_TTL || 21600); // 6h
const DETAILS_URL = 'https://maps.googleapis.com/maps/api/place/details/json';

function redisUrl() {
  return process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
}
function redisToken() {
  return process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
}
function hasKV() {
  return Boolean(redisUrl() && redisToken());
}

let _redis;
async function getKV() {
  if (_redis) return _redis;
  const { Redis } = await import('@upstash/redis');
  _redis = new Redis({ url: redisUrl(), token: redisToken() });
  return _redis;
}

// In-process fallback cache (per warm lambda).
const _mem = new Map(); // key -> { exp, data }
function memGet(key) {
  const hit = _mem.get(key);
  if (!hit) return null;
  if (Date.now() > hit.exp) { _mem.delete(key); return null; }
  return hit.data;
}
function memSet(key, data) {
  _mem.set(key, { exp: Date.now() + TTL_SECONDS * 1000, data });
}

async function cacheGet(key) {
  if (hasKV()) {
    try {
      const kv = await getKV();
      const raw = await kv.get(key); // Upstash auto-deserializes JSON
      if (raw) return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch { /* fall through to mem */ }
  }
  return memGet(key);
}

async function cacheSet(key, data) {
  memSet(key, data);
  if (hasKV()) {
    try {
      const kv = await getKV();
      await kv.set(key, JSON.stringify(data), { ex: TTL_SECONDS });
    } catch { /* mem already set */ }
  }
}

// Normalize a Google Place Details response into a stable widget shape.
function normalize(result) {
  const reviews = Array.isArray(result.reviews) ? result.reviews : [];
  return {
    name: result.name || '',
    rating: typeof result.rating === 'number' ? result.rating : null,
    total: typeof result.user_ratings_total === 'number' ? result.user_ratings_total : 0,
    url: result.url || '',
    reviews: reviews.map((r) => ({
      author: r.author_name || 'Google user',
      author_url: r.author_url || '',
      photo: r.profile_photo_url || '',
      rating: typeof r.rating === 'number' ? r.rating : 0,
      text: r.text || '',
      relative: r.relative_time_description || '',
      time: r.time || 0,
    })),
    fetched_at: new Date().toISOString(),
  };
}

/**
 * Get cached/normalized reviews for a place_id.
 * @param {string} placeId
 * @param {{ force?: boolean }} [opts]
 * @returns {Promise<{ data: object, cached: boolean }>}
 */
export async function getReviews(placeId, opts = {}) {
  if (!placeId || typeof placeId !== 'string') {
    const err = new Error('place_id_required');
    err.status = 400;
    throw err;
  }
  const key = `reviews:${placeId}`;

  if (!opts.force) {
    const cached = await cacheGet(key);
    if (cached) return { data: cached, cached: true };
  }

  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) {
    const err = new Error('missing_google_key');
    err.status = 500;
    throw err;
  }

  const params = new URLSearchParams({
    place_id: placeId,
    fields: 'name,rating,user_ratings_total,reviews,url',
    reviews_sort: 'newest',
    reviews_no_translations: 'true',
    key: apiKey,
  });

  let json;
  try {
    const resp = await fetch(`${DETAILS_URL}?${params}`);
    json = await resp.json();
  } catch {
    const err = new Error('google_fetch_failed');
    err.status = 502;
    throw err;
  }

  // Google returns status in the body, not HTTP code.
  if (json.status !== 'OK') {
    // Serve stale cache on transient failures (e.g. OVER_QUERY_LIMIT) if we have any.
    const stale = memGet(key) || (await cacheGet(key));
    if (stale) return { data: stale, cached: true };
    const err = new Error(`google_${(json.status || 'error').toLowerCase()}`);
    err.status = json.status === 'INVALID_REQUEST' ? 400 : 502;
    err.detail = json.error_message || '';
    throw err;
  }

  const data = normalize(json.result || {});
  await cacheSet(key, data);
  return { data, cached: false };
}
