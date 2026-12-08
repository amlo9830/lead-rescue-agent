import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const RESEND_FROM = process.env.RESEND_FROM || 'leads@alointelligence.com';
const RESEND_REPLY_TO = process.env.RESEND_REPLY_TO || 'owner@example.com';
const LOCAL_DIR = join('/tmp', 'alo-leads');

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

function leadId(lead) {
  const ts = lead.created_at ? new Date(lead.created_at).getTime() : Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  return `${ts}-${rand}`;
}

export async function persistLead(slug, lead) {
  const id = leadId(lead);
  const stored = { ...lead, id };

  if (hasKV()) {
    const kv = await getKV();
    await kv.set(`lead:${slug}:${id}`, JSON.stringify(stored));
    await kv.lpush(`leads:${slug}`, id);
    await kv.sadd('slugs', slug);
    return stored;
  }

  if (!existsSync(LOCAL_DIR)) mkdirSync(LOCAL_DIR, { recursive: true });
  appendFileSync(join(LOCAL_DIR, `${slug}.jsonl`), JSON.stringify(stored) + '\n');
  return stored;
}

export async function listLeads(slug, { limit = 100 } = {}) {
  if (hasKV()) {
    const kv = await getKV();
    const ids = await kv.lrange(`leads:${slug}`, 0, limit - 1);
    if (!ids?.length) return [];
    const keys = ids.map(id => `lead:${slug}:${id}`);
    const rows = await kv.mget(...keys);
    return rows.filter(Boolean).map(r => typeof r === 'string' ? JSON.parse(r) : r);
  }

  const path = join(LOCAL_DIR, `${slug}.jsonl`);
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf-8').trim().split('\n').filter(Boolean);
  return lines.slice(-limit).reverse().map(l => JSON.parse(l));
}

export async function listSlugs() {
  if (hasKV()) {
    const kv = await getKV();
    return (await kv.smembers('slugs')) || [];
  }
  if (!existsSync(LOCAL_DIR)) return [];
  return readdirSync(LOCAL_DIR).filter(f => f.endsWith('.jsonl')).map(f => f.replace('.jsonl', ''));
}

function renderEmail(cfg, lead) {
  const urgency = (lead.urgency || 'lead').toUpperCase();
  const source = lead.source === 'voice' ? 'voice call' : 'web chat';
  const demoTag = cfg.demo_mode ? '[DEMO] ' : '';
  const subject = `${demoTag}[${cfg.shop_name}] ${urgency} — ${lead.name || 'unknown caller'} (${source})`;

  const lines = [
    `<h2>${urgency} lead via ${source}</h2>`,
    `<p><b>Name:</b> ${lead.name || '—'}</p>`,
    `<p><b>Phone:</b> ${lead.phone || '—'}</p>`,
    lead.address ? `<p><b>Address:</b> ${lead.address}${lead.zip ? ' ' + lead.zip : ''}</p>` : '',
    lead.summary ? `<p><b>Summary:</b><br>${lead.summary}</p>` : '',
    lead.transcript ? `<details><summary>Transcript</summary><pre style="white-space:pre-wrap">${escapeHtml(lead.transcript)}</pre></details>` : '',
    `<hr><p style="color:#888;font-size:12px">Captured ${lead.created_at} · source ${lead.source} · slug ${cfg.shop_slug}</p>`,
  ].filter(Boolean);

  return { subject, html: lines.join('\n') };
}

function escapeHtml(s = '') {
  return s.replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
}

async function sendResend(to, subject, html) {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    console.log(`[RESEND-MOCK] to=${to.join(',')} subject="${subject}"`);
    return { mocked: true };
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: RESEND_FROM, to, subject, html, reply_to: RESEND_REPLY_TO }),
  });
  if (!r.ok) {
    const body = await r.text();
    throw new Error(`resend_failed ${r.status} ${body}`);
  }
  return r.json();
}

async function sendWebhookFallback(cfg, lead) {
  const hook = process.env.NOTIFY_WEBHOOK_URL;
  if (!hook) return;
  try {
    await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: `[${cfg.shop_name}] ${(lead.urgency || 'LEAD').toUpperCase()} — ${lead.name || 'unknown'} @ ${lead.phone || 'no phone'}\n${lead.summary || ''}`,
      }),
    });
  } catch (e) { console.error('notify_webhook_failed', e); }
}

function resolveRecipients(cfg) {
  if (cfg.demo_mode) {
    const fallback = process.env.DEMO_FALLBACK_EMAIL || 'owner@example.com';
    console.warn(`[notify ${cfg.shop_slug}] demo_mode=true → routing to ${fallback}, skipping client inbox`);
    return [fallback];
  }
  return [...new Set([cfg.dispatcher_email, cfg.owner_email].filter(Boolean))];
}

export async function notifyOwner(cfg, lead) {
  const recipients = resolveRecipients(cfg);
  if (recipients.length === 0) {
    console.warn(`[notify ${cfg.shop_slug}] no recipients configured`);
    await sendWebhookFallback(cfg, lead);
    return;
  }
  const { subject, html } = renderEmail(cfg, lead);
  try {
    await sendResend(recipients, subject, html);
  } catch (e) {
    console.error(`[notify ${cfg.shop_slug}]`, e);
    await sendWebhookFallback(cfg, lead);
  }
}

export async function captureLead(cfg, lead) {
  const stored = await persistLead(cfg.shop_slug, lead);
  await notifyOwner(cfg, stored);
  return stored;
}
