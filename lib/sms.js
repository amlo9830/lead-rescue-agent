// lib/sms.js: texting: Twilio REST send, inbound webhook signature check, keywords, quiet hours.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { utcToLocal, localToUtc } from './slots.js';

export const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT', 'REVOKE', 'OPTOUT'];
export const START_WORDS = ['START', 'UNSTOP']; // never "YES": that answers the consent question
export const HELP_WORDS = ['HELP', 'INFO'];

export function keyword(body) {
  const w = String(body || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (STOP_WORDS.includes(w)) return 'stop';
  if (/\b(stop|quit)\s+(texting|messaging|sending)\b|\bunsubscribe\b|\bdon'?t\s+text\b|\bremove\s+me\b|\bopt\s*out\b/i.test(String(body || ''))) return 'stop';
  if (START_WORDS.includes(w)) return 'start';
  if (HELP_WORDS.includes(w)) return 'help';
  return null;
}

// Twilio request validation: base64(HMAC-SHA1(authToken, url + sorted key/value pairs)).
export function validTwilioSignature(authToken, url, params, signature) {
  if (!authToken || !signature) return false;
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const expected = createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
  const a = Buffer.from(expected); const b = Buffer.from(String(signature));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function normalizePhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return d ? `+${d}` : '';
}

// Scheduled texts only go out 9am to 8pm local (inside the federal 8am-9pm window, with margin).
export const QUIET = { startHour: 9, endHour: 20 };
export function nextSendableTime(ms, tz) {
  const loc = utcToLocal(ms, tz);
  if (loc.hour >= QUIET.startHour && loc.hour < QUIET.endHour) return ms;
  const base = loc.hour < QUIET.startHour ? loc.date : new Date(Date.parse(loc.date + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  return localToUtc(base, `${String(QUIET.startHour).padStart(2, '0')}:00`, tz);
}

export function twimlMessage(text) {
  const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  return text ? `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${esc(text)}</Message></Response>`
    : '<?xml version="1.0" encoding="UTF-8"?><Response/>';
}

export function twilioSender({ fetchImpl = fetch, env = process.env } = {}) {
  return async function send(from, to, body) {
    const sid = env.TWILIO_ACCOUNT_SID; const tok = env.TWILIO_AUTH_TOKEN;
    if (!sid || !tok) { console.log(`[SMS-MOCK] ${from} -> ${to}: ${body}`); return { mocked: true }; }
    const r = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: 'Basic ' + Buffer.from(`${sid}:${tok}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: from, To: to, Body: body }),
    });
    if (!r.ok) throw new Error(`twilio_send_failed ${r.status} ${await r.text()}`);
    return r.json();
  };
}
