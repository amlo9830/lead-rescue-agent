// /api/bookings/:slug: director tools (Basic auth, same passwords as the leads dashboard).
// GET  -> upcoming and recent tours as JSON
// POST {booking_id, action: 'enrolled' | 'closed'} -> enrolled stops follow-ups and queues the one review request
import { loadConfig } from '../../lib/config.js';
import { getStore } from '../../lib/store.js';
import { basicAuthOk } from '../../lib/runtime.js';
import { markEnrolled, markClosed } from '../../lib/jobs.js';
import { rateLimit, clientIp } from '../../lib/ratelimit.js';

export default async function handler(req, res) {
  const { slug } = req.query;
  let cfg;
  try { cfg = loadConfig(slug); } catch { return res.status(404).end(); }
  if (!basicAuthOk(req, cfg)) {
    // Throttle password guessing: 20 failed attempts per IP per 5 minutes.
    const rl = await rateLimit(`auth:${clientIp(req)}`, { limit: 20, windowSec: 300 });
    if (!rl.ok) return res.status(429).end('Too many attempts');
    res.setHeader('WWW-Authenticate', 'Basic realm="ALO bookings"');
    return res.status(401).end();
  }
  const store = await getStore();

  if (req.method === 'GET') {
    const ids = (await store.get(`bookings:${slug}`)) || [];
    const rows = (await Promise.all(ids.slice(-200).map(id => store.get(`booking:${id}`)))).filter(Boolean);
    rows.sort((a, b) => b.slot_start - a.slot_start);
    return res.json(rows.map(b => ({
      id: b.id, when: new Date(b.slot_start).toISOString(), status: b.status, parent: b.parent_name,
      phone: b.phone, email: b.email, child_age: b.child_age, desired_start: b.desired_start, texting_ok: b.texting_consent,
    })));
  }
  if (req.method === 'POST') {
    const { booking_id, action } = req.body || {};
    if (!booking_id) return res.status(400).json({ error: 'booking_id_required' });
    if (action === 'enrolled') return res.json(await markEnrolled(store, cfg, booking_id, Date.now()));
    if (action === 'closed') return res.json(await markClosed(store, cfg, booking_id));
    return res.status(400).json({ error: 'bad_action' });
  }
  res.status(405).end();
}
