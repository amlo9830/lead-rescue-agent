import Anthropic from '@anthropic-ai/sdk';
import { loadConfig, loadSystemPrompt } from '../../lib/config.js';
import { captureLead } from '../../lib/leads.js';
import { rateLimit, clientIp } from '../../lib/ratelimit.js';
import { agentDeps } from '../../lib/runtime.js';
import { runTurn, compactHistory } from '../../lib/agent.js';

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*').split(',').map(s => s.trim());

function cors(req, res) {
  const origin = req.headers.origin || '';
  const allow = ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin)
    ? (ALLOWED_ORIGINS[0] === '*' ? '*' : origin)
    : ALLOWED_ORIGINS[0];
  res.setHeader('Access-Control-Allow-Origin', allow);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

const CAPTURE_TOOL = {
  name: 'capture_lead',
  description: 'Save a qualified lead once name + phone + issue are collected. Call exactly once per conversation when you have enough info to dispatch.',
  input_schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Caller full name' },
      phone: { type: 'string', description: 'Callback phone number' },
      address: { type: 'string', description: 'Street address if provided' },
      zip: { type: 'string', description: '5-digit ZIP if provided' },
      system_type: { type: 'string', description: 'AC, furnace, water heater, drain, panel, other' },
      urgency: { type: 'string', enum: ['emergency', 'same_day', 'this_week', 'scheduled', 'unknown'] },
      summary: { type: 'string', description: 'One-sentence problem description for dispatcher' },
    },
    required: ['name', 'phone', 'urgency', 'summary'],
  },
};

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

  // Rate limit per IP: protects the Anthropic bill from scripted abuse (CORS only stops browsers).
  const rl = await rateLimit(`chat:${clientIp(req)}`, { limit: 20, windowSec: 60 });
  if (!rl.ok) { res.setHeader('Retry-After', '60'); return res.status(429).json({ error: 'rate_limited' }); }

  const { slug } = req.query;
  const { messages } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'messages_required' });
  }

  let cfg;
  try { cfg = loadConfig(slug); }
  catch { return res.status(404).json({ error: 'unknown_slug' }); }

  // Daycare centers run the booking agent (tour slots, booking, consent); HVAC path below is unchanged.
  if (cfg.vertical === 'daycare') {
    try {
      const deps = await agentDeps(cfg);
      const history = compactHistory(messages.slice(-30));
      if (!history.length) return res.status(400).json({ error: 'messages_required' });
      const { reply } = await runTurn({ cfg, slug, channel: 'web', phone: null, messages: history, deps });
      return res.json({ reply, captured: false, lead_id: null });
    } catch (e) {
      console.error(`[chat ${slug}] daycare`, e);
      return res.status(500).json({ error: 'chat_failed' });
    }
  }

  try {
    const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5-20251001';
    const system = [{ type: 'text', text: loadSystemPrompt(slug), cache_control: { type: 'ephemeral' } }];

    const reply = await anthropic.messages.create({
      model,
      max_tokens: 512,
      system,
      tools: [CAPTURE_TOOL],
      messages,
    });

    let captured = null;
    let textOut = '';
    const toolUses = [];
    for (const block of reply.content) {
      if (block.type === 'text') textOut += block.text;
      if (block.type === 'tool_use' && block.name === 'capture_lead') {
        toolUses.push(block);
        const input = block.input || {};
        const lead = {
          shop_slug: slug,
          source: 'web',
          name: input.name,
          phone: input.phone,
          address: input.address,
          zip: input.zip,
          system_type: input.system_type,
          urgency: input.urgency || 'unknown',
          summary: input.summary,
          transcript: messages.map(m => `${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`).join('\n'),
          created_at: new Date().toISOString(),
        };
        captured = await captureLead(cfg, lead);
      }
    }

    // If tool fired but model emitted no text, force a follow-up to get the
    // branch-specific close line. Without this, the user sees a generic
    // fallback and Branches C / D lose their verbatim close.
    if (toolUses.length > 0 && !textOut.trim()) {
      try {
        const followup = await anthropic.messages.create({
          model,
          max_tokens: 200,
          system,
          tools: [CAPTURE_TOOL],
          messages: [
            ...messages,
            { role: 'assistant', content: reply.content },
            { role: 'user', content: toolUses.map(b => ({
              type: 'tool_result',
              tool_use_id: b.id,
              content: 'lead_saved',
            })) },
          ],
        });
        for (const block of followup.content) {
          if (block.type === 'text') textOut += block.text;
        }
      } catch (e) {
        console.error(`[chat ${slug}] follow-up after tool_use failed`, e);
      }
    }

    res.json({
      reply: textOut || (captured ? 'Got it — dispatcher will reach out shortly.' : ''),
      captured: Boolean(captured),
      lead_id: captured?.id || null,
    });
  } catch (e) {
    console.error(`[chat ${slug}]`, e);
    res.status(500).json({ error: 'chat_failed' });
  }
}
