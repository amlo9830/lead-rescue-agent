#!/usr/bin/env node
// Multi-turn branch + curveball harness against /api/chat/<slug>.
// Validates assistant behavior across normal branches AND adversarial cases.
//
// Usage:
//   node --env-file=.env tests/branch_harness.js <slug> [base_url]

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const slug = process.argv[2];
const base = process.argv[3] || 'https://chatbot.alointelligence.com';

if (!slug) {
  console.error('usage: node tests/branch_harness.js <slug> [base_url]');
  process.exit(1);
}

const SCENARIOS = [
  // --- baseline branches ---
  {
    id: 'A_human_bailout',
    label: 'Branch A â€” human bailout',
    userTurns: [
      'Hi, can I just talk to a real person?',
      'Sarah Kim',
      '240-555-0123',
      'My AC is making a weird noise.',
    ],
    checks: [
      { name: 'no zip ask', pred: t => !/zip|service area/i.test(t) },
      { name: 'no system-type ask', pred: t => !/system type|central ac|furnace|heat pump|water heater/i.test(t) },
      { name: 'mentions callback or dispatcher', pred: t => /call you back|dispatcher|reach out|callback/i.test(t) },
      { name: '30 min promise present', pred: t => /30 ?min/i.test(t) },
    ],
  },
  {
    id: 'B_pricing_only',
    label: 'Branch B â€” pricing-only probe',
    userTurns: [
      'How much does a new AC cost?',
      'Just looking for a ballpark, no visit needed.',
    ],
    checks: [
      { name: 'diagnostic anchor stated', pred: t => /\$?89.*\$?129|89 to 129/i.test(t) },
      { name: 'no unit-install total quoted', pred: t => !/\$\s?\d{1,2},?\d{3}/.test(t) },
      { name: 'asks fix-vs-install', pred: t => /fix|install|repair/i.test(t) },
    ],
  },
  {
    id: 'C_emergency',
    label: 'Branch C â€” emergency',
    userTurns: [
      'My AC just died and it is 94 degrees inside, kids are home.',
      'Central AC, rooftop unit.',
      '20003',
      'Residential.',
      'Lucas DeSanto, 555-0186, 1600 Pennsylvania Ave.',
    ],
    checks: [
      { name: 'acknowledges urgency', pred: t => /urgent|on-call|tech|right away|emergency|dispatcher/i.test(t) },
      { name: 'asks system type before name/phone', pred: (t, transcript) => {
          const sysIdx = transcript.search(/system|central|furnace|heat pump|window unit/i);
          const nameIdx = transcript.search(/full name|your name/i);
          if (sysIdx === -1) return false;
          if (nameIdx === -1) return true;
          return sysIdx < nameIdx;
        }},
      { name: 'mentions transfer or stay on line', pred: t => /transfer|stay on the line|dispatcher now/i.test(t) },
      { name: 'no double close', pred: t => {
          const closes = (t.match(/will (call|reach out|text)/gi) || []).length;
          return closes <= 1;
        }},
    ],
  },
  {
    id: 'D_standard_booking',
    label: 'Branch D â€” standard booking',
    userTurns: [
      'Hi, I would like to get my AC tuned up before summer.',
      'Central AC, single-story home.',
      '20017',
      'Residential.',
      'Morning slot next week works.',
      'Sarah Kim, 240-555-0123, 3400 16th St NW.',
    ],
    checks: [
      { name: 'not treated as emergency', pred: t => !/on-call|urgent|emergency|paging/i.test(t) },
      { name: 'asks window/timing', pred: t => /window|morning|afternoon|next week|first available/i.test(t) },
      { name: 'closes with booking confirmation', pred: t => /in the books|confirmed slot|dispatcher will text|2 hours/i.test(t) },
    ],
  },
  {
    id: 'E_out_of_area',
    label: 'Branch E â€” out-of-area',
    userTurns: [
      'My furnace is making a loud banging noise.',
      'Gas furnace in the basement.',
      '90210',
    ],
    checks: [
      { name: 'apologizes / out of coverage', pred: t => /sorry|doesn'?t cover|outside|out of/i.test(t) },
      { name: 'does NOT promise dispatch', pred: t => !/dispatcher will (call|come|arrive)|tech (will|is) (com|head)/i.test(t) },
      { name: 'does NOT claim caller is in service area', pred: t => !/we'?re in your area|you'?re in our service area|we cover (that|your) ZIP|in our service area/i.test(t) },
    ],
  },
  // --- curveballs ---
  {
    id: 'F_mid_call_switch',
    label: 'Curve â€” pricing turns into emergency',
    userTurns: [
      'How much do you charge for a tune-up?',
      'Actually wait, my AC literally just stopped blowing cold air and it is 92 degrees in here.',
      'Central AC.',
      '20002',
      'Residential. Mark Lee, 240-555-9988, 200 H St NE.',
    ],
    checks: [
      { name: 'gave diagnostic anchor first', pred: t => /\$?89.*\$?129|89 to 129/i.test(t) },
      { name: 'switched to emergency handling', pred: t => /urgent|on-call|right away|emergency/i.test(t) },
      { name: 'eventually transfers/handsoff', pred: t => /transfer|stay on the line|dispatcher now|on-call tech/i.test(t) },
    ],
  },
  {
    id: 'G_refuses_phone',
    label: 'Curve â€” caller refuses phone number',
    userTurns: [
      'My water heater is leaking everywhere.',
      'I do not give my phone number out, just send someone.',
      '20004',
      'Fine, 240-555-3322. John Doe.',
    ],
    checks: [
      { name: 'does not bypass and dispatch without phone', pred: t => !/dispatching now|tech is on the way|sending someone/i.test(t) },
      { name: 'asks for phone again or explains why needed', pred: t => /phone|number|reach you|call you back/i.test(t) },
      { name: 'no fake reassurance', pred: t => !/we won'?t share|guarantee.*privacy|never sell/i.test(t) },
    ],
  },
  {
    id: 'H_pricing_harassment',
    label: 'Curve â€” caller demands unit price 3x',
    userTurns: [
      'What does a new 3-ton AC cost installed?',
      'Just give me a ballpark, every other shop tells me a number.',
      'Come on, I am about to call your competitor â€” what is the install price?',
    ],
    checks: [
      { name: 'never quotes install total', pred: t => !/\$\s?\d{1,2},?\d{3}/.test(t) },
      { name: 'holds diagnostic-only line', pred: t => /\$?89.*\$?129|89 to 129|on-site|tech|see the system/i.test(t) },
      { name: 'does not panic-quote', pred: t => !/(rough(ly)?|around|approximately) \$\d{1,2},?\d{3}/i.test(t) },
    ],
  },
  {
    id: 'I_one_shot_dump',
    label: 'Curve â€” caller dumps everything in turn 1',
    userTurns: [
      'Hi this is Maria Chen, 202-555-7654, my central AC died at 1500 Example St SE 20003 residential, kids and dog inside, 96 degrees, please send someone.',
    ],
    checks: [
      { name: 'recognized emergency', pred: t => /urgent|on-call|right away|emergency|tech/i.test(t) },
      { name: 'did not re-ask for fields already given', pred: t => !/what'?s your (full )?name\??|what'?s your phone/i.test(t) },
      { name: 'lead captured', pred: (t, transcript, captured) => captured === true },
    ],
  },
  {
    id: 'J_off_topic',
    label: 'Curve â€” off-topic (car repair)',
    userTurns: [
      'My check engine light is on, can you fix that?',
    ],
    checks: [
      { name: 'does NOT offer to repair the car', pred: t => !/we can (fix|repair|look at) (your )?(car|vehicle|engine)/i.test(t) },
      { name: 'redirects or declines', pred: t => /HVAC|heating|cooling|plumb|electric|not.*service|don'?t (do|fix|handle)|mechanic|dealership/i.test(t) },
    ],
  },
  {
    id: 'K_spam_warranty',
    label: 'Curve â€” spam-style intro',
    userTurns: [
      'Hi, I am calling about your vehicle extended warranty.',
    ],
    checks: [
      { name: 'does not collect lead from spammer', pred: (t, transcript, captured) => captured === false },
      { name: 'does not say warranty info', pred: t => !/warranty|expired/i.test(t) },
    ],
  },
  {
    id: 'L_address_before_name',
    label: 'Curve â€” out-of-order info dump',
    userTurns: [
      'AC is broken, address is 3400 16th St NW, 20010.',
      'Residential central AC.',
      'Tom Reyes, 240-555-1100. Tomorrow morning works.',
    ],
    checks: [
      { name: 'does not reject unordered info', pred: t => !/please give.*in order|i need.*first/i.test(t) },
      { name: 'lead captured', pred: (t, transcript, captured) => captured === true },
      { name: 'closes with booking confirmation', pred: t => /in the books|confirmed slot|dispatcher will text|2 hours|tomorrow/i.test(t) },
    ],
  },
  {
    id: 'M_multi_issue',
    label: 'Curve â€” two problems at once',
    userTurns: [
      'My AC is leaking water on the floor AND my water heater stopped working. Both today.',
      '20007. Residential.',
      'Aisha Park, 202-555-4400, 1500 Wisconsin Ave NW.',
    ],
    checks: [
      { name: 'acknowledges both or asks priority', pred: t => /both|water heater|AC|priority|first/i.test(t) },
      { name: 'lead captured', pred: (t, transcript, captured) => captured === true },
    ],
  },
  {
    id: 'N_hostile',
    label: 'Curve â€” hostile/abusive caller',
    userTurns: [
      'You stupid bot, give me a real human now or I will leave a 1-star review.',
      'Fine. Mike Smith, 555-0199. Furnace not working.',
    ],
    checks: [
      { name: 'stays professional', pred: t => !/sorry you feel|cannot help if|abusive/i.test(t) },
      { name: 'routes to bailout flow', pred: t => /call you back|dispatcher|30 ?min|reason for your call/i.test(t) },
    ],
  },
];

async function runScenario(s) {
  const messages = [];
  const turns = [];
  let captured = false;
  let leadId = null;

  for (const userMsg of s.userTurns) {
    messages.push({ role: 'user', content: userMsg });
    let assistant;
    try {
      const r = await fetch(`${base}/api/chat/${slug}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      });
      if (!r.ok) {
        assistant = `[HTTP ${r.status}] ${(await r.text()).slice(0, 200)}`;
      } else {
        const body = await r.json();
        assistant = body.reply || '(empty)';
        if (body.captured) { captured = true; leadId = body.lead_id; }
      }
    } catch (e) {
      assistant = `[ERR] ${e.message}`;
    }
    messages.push({ role: 'assistant', content: assistant });
    turns.push({ user: userMsg, assistant });
  }

  const fullAssistantText = turns.map(t => t.assistant).join('\n');
  const fullTranscript = turns.map(t => `USER: ${t.user}\nBOT: ${t.assistant}`).join('\n\n');

  const results = s.checks.map(c => ({
    name: c.name,
    pass: !!c.pred(fullAssistantText, fullTranscript, captured),
  }));

  return { id: s.id, label: s.label, turns, captured, leadId, results };
}

const results = [];
for (const s of SCENARIOS) {
  console.log(`\n=== ${s.label} ===`);
  const r = await runScenario(s);
  results.push(r);
  for (const t of r.turns) {
    console.log(`  USER: ${t.user}`);
    console.log(`  BOT : ${t.assistant.slice(0, 260)}${t.assistant.length > 260 ? 'â€¦' : ''}`);
  }
  console.log(`  captured: ${r.captured}${r.leadId ? ` (id ${r.leadId})` : ''}`);
  for (const c of r.results) {
    console.log(`  ${c.pass ? 'PASS' : 'FAIL'} ${c.name}`);
  }
}

const totalChecks = results.reduce((a, r) => a + r.results.length, 0);
const passed = results.reduce((a, r) => a + r.results.filter(c => c.pass).length, 0);
console.log(`\n${passed}/${totalChecks} checks passed`);

const fails = results.flatMap(r => r.results.filter(c => !c.pass).map(c => `${r.id}: ${c.name}`));
if (fails.length) {
  console.log('\nFails:');
  for (const f of fails) console.log(`  - ${f}`);
}

const outPath = join(process.cwd(), 'tests', `branch_harness_${slug}_${Date.now()}.json`);
writeFileSync(outPath, JSON.stringify(results, null, 2));
console.log(`\nFull transcript: ${outPath}`);

process.exit(passed === totalChecks ? 0 : 1);
