import { loadConfig } from '../../../lib/config.js';
import { captureLead } from '../../../lib/leads.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  const { slug } = req.query;
  let cfg;
  try { cfg = loadConfig(slug); }
  catch { return res.status(404).json({ error: 'unknown_slug' }); }

  // Fail closed: a webhook with no secret configured accepts nothing.
  const secret = cfg.webhook_secret || process.env.VAPI_WEBHOOK_SECRET;
  if (!secret || req.headers['x-vapi-secret'] !== secret) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const evt = req.body?.message;
  const type = evt?.type;

  if (type === 'end-of-call-report') {
    const analysis = evt.analysis || {};
    const sd = analysis.structuredData || {};
    const lead = {
      shop_slug: slug,
      source: 'voice',
      call_id: evt.call?.id,
      caller: evt.call?.customer?.number,
      duration_s: evt.durationSeconds,
      summary: analysis.summary,
      transcript: evt.transcript,
      structured: sd,
      urgency: sd.urgency || 'unknown',
      name: sd.name,
      phone: sd.phone || evt.call?.customer?.number,
      address: sd.address,
      zip: sd.zip,
      created_at: new Date().toISOString(),
    };
    await captureLead(cfg, lead);
  }

  res.json({ ok: true });
}
