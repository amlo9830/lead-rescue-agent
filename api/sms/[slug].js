// POST /api/sms/:slug: Twilio inbound text webhook for a daycare center.
// Verifies Twilio's signature, handles STOP/START/HELP before the model, then replies via TwiML.
import { loadConfig } from '../../lib/config.js';
import { agentDeps } from '../../lib/runtime.js';
import { runTurn, compactHistory } from '../../lib/agent.js';
import { keyword, validTwilioSignature, normalizePhone, twimlMessage } from '../../lib/sms.js';
import { STOP_CONFIRM, START_CONFIRM, helpText } from '../../lib/messages.js';
import { rateLimit } from '../../lib/ratelimit.js';

function send(res, text) {
  res.setHeader('Content-Type', 'text/xml');
  res.status(200).end(twimlMessage(text));
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  const { slug } = req.query;
  let cfg;
  try { cfg = loadConfig(slug); } catch { return res.status(404).end(); }
  if (cfg.vertical !== 'daycare') return res.status(404).end();

  const params = req.body || {};
  const base = (process.env.PUBLIC_API_URL || `https://${req.headers.host}`).replace(/\/$/, '');
  const url = `${base}${req.url}`;
  if (process.env.TWILIO_SKIP_SIGNATURE !== '1' &&
      !validTwilioSignature(process.env.TWILIO_AUTH_TOKEN, url, params, req.headers['x-twilio-signature'])) {
    return res.status(403).end('bad signature');
  }

  const from = normalizePhone(params.From);
  const body = String(params.Body || '').slice(0, 1600);
  if (!from) return send(res, '');

  const deps = await agentDeps(cfg);
  const optKey = `optout:${slug}:${from}`;
  const kw = keyword(body);
  if (kw === 'stop') {
    await deps.store.set(optKey, { at: new Date().toISOString(), text: body.slice(0, 160) });
    return send(res, STOP_CONFIRM);
  }
  if (kw === 'start') { await deps.store.del(optKey); return send(res, START_CONFIRM); }
  if (kw === 'help') return send(res, helpText(cfg));
  if (await deps.store.get(optKey)) return send(res, ''); // opted out: stay silent

  const rl = await rateLimit(`sms:${slug}:${from}`, { limit: 15, windowSec: 600 });
  if (!rl.ok) return send(res, '');

  const convKey = `conv:${slug}:sms:${from}`;
  const history = (await deps.store.get(convKey))?.messages || [];
  try {
    const { reply, messages } = await runTurn({
      cfg, slug, channel: 'sms', phone: from, deps,
      messages: [...history, { role: 'user', content: body }],
    });
    await deps.store.set(convKey, { messages: compactHistory(messages), updated: new Date().toISOString() });
    return send(res, reply);
  } catch (e) {
    console.error(`[sms ${slug}]`, e);
    return send(res, `Sorry, I'm having trouble right now. The ${cfg.shop_name} team will get back to you.`);
  }
}
