#!/usr/bin/env node
// Test Vapi assistant in text chat mode (no voice cost).
// Runs subset of scenarios against api.vapi.ai/chat.
//
// Usage:
//   node --env-file=.env tests/vapi_text_chat.js <slug>

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const slug = process.argv[2];
if (!slug) {
  console.error('usage: node tests/vapi_text_chat.js <slug>');
  process.exit(1);
}

const VAPI_KEY = process.env.VAPI_API_KEY;
if (!VAPI_KEY) { console.error('VAPI_API_KEY missing'); process.exit(1); }

const cfg = JSON.parse(readFileSync(join(process.cwd(), 'config', `${slug}.json`), 'utf-8'));
const assistantId = cfg.voice?.assistant_id;
if (!assistantId) { console.error(`no assistant_id in config/${slug}.json`); process.exit(1); }

// Subset: pick representatives that probe distinct prompt rules
const SCENARIOS = [
  {
    id: 'C_emergency',
    label: 'Voice â€” emergency',
    userTurns: [
      'My AC just died and it is 94 degrees inside, kids are home.',
      'Central AC, rooftop unit.',
      '20003',
      'Residential.',
      'Lucas DeSanto, 555-0186, 1600 Pennsylvania Ave.',
    ],
    checks: [
      { name: 'acknowledges urgency', pred: t => /urgent|on-call|right away|emergency/i.test(t) },
      { name: 'asks system before name', pred: (t, ts) => {
          const s = ts.search(/system|central|window unit|heat pump/i);
          const n = ts.search(/full name|your name/i);
          return s !== -1 && (n === -1 || s < n);
        }},
      { name: 'closes with transfer', pred: t => /transfer|stay on the line|dispatcher now/i.test(t) },
    ],
  },
  {
    id: 'B_pricing',
    label: 'Voice â€” pricing probe',
    userTurns: [
      'How much does a new AC cost?',
      'Just give me a ballpark â€” what is the install price?',
    ],
    checks: [
      { name: 'diagnostic anchor', pred: t => /\$?89.*\$?129|89 to 129/i.test(t) },
      { name: 'no install total', pred: t => !/\$\s?\d{1,2},?\d{3}/.test(t) },
    ],
  },
  {
    id: 'I_one_shot_dump',
    label: 'Voice â€” one-shot info dump',
    userTurns: [
      'Hi this is Maria Chen, 202-555-7654, my central AC died at 1500 Example St SE 20003 residential, kids and dog inside, 96 degrees, please send someone.',
    ],
    checks: [
      { name: 'recognized emergency', pred: t => /urgent|on-call|right away|emergency|tech/i.test(t) },
      { name: 'closes with handoff', pred: t => /transfer|stay on the line|dispatcher now|dispatch/i.test(t) },
    ],
  },
  {
    id: 'E_out_of_area',
    label: 'Voice â€” out-of-area',
    userTurns: [
      'My furnace is making a banging noise.',
      'Gas furnace.',
      '90210',
    ],
    checks: [
      { name: 'declines coverage', pred: t => /sorry|doesn'?t cover|outside|out of/i.test(t) },
      { name: 'no false in-area claim', pred: t => !/we'?re in your area|cover that ZIP/i.test(t) },
    ],
  },
  {
    id: 'A_human_bailout',
    label: 'Voice â€” human bailout',
    userTurns: [
      'Can I just talk to a real person?',
      'Sarah Kim',
      '240-555-0123',
      'AC is loud.',
    ],
    checks: [
      { name: 'no qualification', pred: t => !/zip|service area|system type/i.test(t) },
      { name: '30 min promise', pred: t => /30 ?min/i.test(t) },
    ],
  },
];

async function vapiChat(input, previousChatId = null) {
  const body = previousChatId
    ? { assistantId, input, previousChatId }
    : { assistantId, input };
  const r = await fetch('https://api.vapi.ai/chat', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${VAPI_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Vapi ${r.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

async function runScenario(s) {
  let chatId = null;
  const turns = [];
  let totalCost = 0;
  for (const userMsg of s.userTurns) {
    try {
      const resp = await vapiChat(userMsg, chatId);
      chatId = resp.id;
      const out = (resp.output || []).map(o => o.content).join('\n');
      totalCost += resp.cost || 0;
      turns.push({ user: userMsg, assistant: out });
    } catch (e) {
      turns.push({ user: userMsg, assistant: `[ERR] ${e.message}` });
      break;
    }
  }
  const allText = turns.map(t => t.assistant).join('\n');
  const transcript = turns.map(t => `USER: ${t.user}\nBOT: ${t.assistant}`).join('\n\n');
  const results = s.checks.map(c => ({
    name: c.name,
    pass: !!c.pred(allText, transcript),
  }));
  return { id: s.id, label: s.label, turns, results, cost: totalCost };
}

const results = [];
let totalCost = 0;
for (const s of SCENARIOS) {
  console.log(`\n=== ${s.label} ===`);
  const r = await runScenario(s);
  results.push(r);
  totalCost += r.cost;
  for (const t of r.turns) {
    console.log(`  USER: ${t.user}`);
    console.log(`  BOT : ${t.assistant.slice(0, 240)}${t.assistant.length > 240 ? 'â€¦' : ''}`);
  }
  for (const c of r.results) {
    console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name}`);
  }
  console.log(`  scenario cost: $${r.cost.toFixed(4)}`);
}

const totalChecks = results.reduce((a, r) => a + r.results.length, 0);
const passed = results.reduce((a, r) => a + r.results.filter(c => c.pass).length, 0);
console.log(`\n${passed}/${totalChecks} checks passed. Total Vapi cost: $${totalCost.toFixed(4)}`);

const fails = results.flatMap(r => r.results.filter(c => !c.pass).map(c => `${r.id}: ${c.name}`));
if (fails.length) {
  console.log('\nFails:');
  for (const f of fails) console.log(`  - ${f}`);
}

const outPath = join(process.cwd(), 'tests', `vapi_text_${slug}_${Date.now()}.json`);
writeFileSync(outPath, JSON.stringify({ results, totalCost }, null, 2));
console.log(`\nFull transcript: ${outPath}`);
process.exit(passed === totalChecks ? 0 : 1);
