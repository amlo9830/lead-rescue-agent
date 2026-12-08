#!/usr/bin/env node
// Usage: node tests/smoke.js <slug> [base_url]
// Default base_url = http://localhost:3000

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const slug = process.argv[2];
const base = process.argv[3] || process.env.SMOKE_BASE_URL || 'http://localhost:3000';

if (!slug) {
  console.error('usage: node tests/smoke.js <slug> [base_url]');
  process.exit(1);
}

let slugCfg = {};
try {
  slugCfg = JSON.parse(readFileSync(join(process.cwd(), 'config', `${slug}.json`), 'utf-8'));
} catch { /* optional */ }

if (slugCfg.shop_slug && slugCfg.demo_mode !== true && !process.env.SMOKE_ALLOW_LIVE) {
  console.error(`REFUSED: slug "${slug}" is not demo_mode. Smoke would dispatch real emails to ${slugCfg.owner_email || 'owner'}.`);
  console.error(`Set demo_mode:true in config, or export SMOKE_ALLOW_LIVE=1 to override (NOT recommended).`);
  process.exit(2);
}

const VAPI_SECRET = slugCfg.webhook_secret || process.env.VAPI_WEBHOOK_SECRET || '';

let passed = 0, failed = 0;

function ok(name) { console.log(`  PASS ${name}`); passed++; }
function fail(name, err) { console.log(`  FAIL ${name}\n    ${err}`); failed++; }

async function testChat() {
  console.log('\n[chat endpoint]');
  try {
    const r = await fetch(`${base}/api/chat/${slug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: 'My name is Test User, phone 555-0100. AC stopped working, no cool air. Emergency.' }],
      }),
    });
    if (!r.ok) return fail('chat returns 200', `status ${r.status}: ${await r.text()}`);
    const body = await r.json();
    ok('chat returns 200');
    if (typeof body.reply !== 'string') return fail('chat returns reply string', JSON.stringify(body));
    ok('chat returns reply string');
    if (body.captured) ok(`chat captured lead (id ${body.lead_id})`);
    else console.log('  WARN chat did not auto-capture lead — model judgment, not always failing');
  } catch (e) { fail('chat endpoint reachable', e.message); }
}

async function testVapiWebhook() {
  console.log('\n[vapi webhook]');
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (VAPI_SECRET) headers['x-vapi-secret'] = VAPI_SECRET;
    const payload = {
      message: {
        type: 'end-of-call-report',
        call: { id: `smoke-${Date.now()}`, customer: { number: '+15555550100' } },
        durationSeconds: 42,
        transcript: 'AI: Hi, what\'s going on?\nUser: AC broken. Emergency.\nAI: Got name + phone?\nUser: Test Smoke, 555-0100.',
        analysis: {
          summary: 'Smoke test lead — AC down, emergency, Test Smoke 555-0100',
          structuredData: {
            urgency: 'emergency',
            name: 'Test Smoke',
            phone: '+15555550100',
            address: '1 Test St',
            zip: '20001',
          },
        },
      },
    };
    const r = await fetch(`${base}/api/webhook/vapi/${slug}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!r.ok) return fail('vapi webhook returns 200', `status ${r.status}: ${await r.text()}`);
    ok('vapi webhook returns 200');
    const body = await r.json();
    if (body.ok !== true) return fail('vapi webhook returns ok:true', JSON.stringify(body));
    ok('vapi webhook returns ok:true');
  } catch (e) { fail('vapi webhook reachable', e.message); }
}

async function testAdminAuth() {
  console.log('\n[admin dashboard auth]');
  try {
    const r = await fetch(`${base}/api/admin/${slug}`);
    if (r.status !== 401) return fail('admin requires auth', `expected 401, got ${r.status}`);
    ok('admin requires auth (401 without creds)');

    const pwd = process.env.DASHBOARD_PASSWORD;
    if (!pwd) {
      console.log('  SKIP admin auth check — DASHBOARD_PASSWORD env not set locally');
      return;
    }
    const auth = 'Basic ' + Buffer.from(`admin:${pwd}`).toString('base64');
    const r2 = await fetch(`${base}/api/admin/${slug}`, { headers: { Authorization: auth } });
    if (!r2.ok) return fail('admin renders with auth', `status ${r2.status}`);
    const html = await r2.text();
    if (!html.includes('Lead dashboard')) return fail('admin renders dashboard', 'missing "Lead dashboard"');
    ok('admin renders dashboard with valid creds');
  } catch (e) { fail('admin endpoint reachable', e.message); }
}

(async () => {
  console.log(`Smoke test → ${base}  slug=${slug}`);
  await testChat();
  await testVapiWebhook();
  await testAdminAuth();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
