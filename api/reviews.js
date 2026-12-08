// api/reviews.js
// Public, cached Google-reviews proxy. One key serves unlimited client sites.
//   GET /api/reviews?place_id=ChIJ...        -> { name, rating, total, url, reviews[] }
// CORS open (read-only public data). Cached server-side + at the edge.

import { getReviews } from '../lib/reviews.js';
import { rateLimit, clientIp } from '../lib/ratelimit.js';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });

  // Rate limit per IP: protects the Google Places bill from uncached-place_id spam.
  const rl = await rateLimit(`reviews:${clientIp(req)}`, { limit: 30, windowSec: 60 });
  if (!rl.ok) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'rate_limited' }); }

  const placeId = (req.query.place_id || req.query.placeId || '').trim();
  if (!placeId) return res.status(400).json({ error: 'place_id_required' });

  try {
    const { data, cached } = await getReviews(placeId);
    // Edge/CDN cache: 6h fresh, 24h stale-while-revalidate. Cuts Google calls hard.
    res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=21600, stale-while-revalidate=86400');
    res.setHeader('X-Cache', cached ? 'HIT' : 'MISS');
    return res.status(200).json(data);
  } catch (err) {
    const status = err.status || 500;
    return res.status(status).json({ error: err.message, detail: err.detail || undefined });
  }
}
