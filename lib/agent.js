// lib/agent.js: daycare booking agent: one engine for texting and website chat.
// Claude runs a small tool loop: get_tour_slots, book_tour, cancel_tour, capture_lead.
// Everything external (Claude, calendar, store, texting, email) is injected so tests run offline.
import { loadSystemPrompt } from './config.js';
import { openSlots, labelFor } from './slots.js';
import { nextSendableTime, normalizePhone } from './sms.js';
import { CONSENT_VERSION, consentQuestion, consentConfirmation } from './messages.js';

const HISTORY_LIMIT = 30;
const CLAIMS_BOOKED = /\b(you'?re (all )?(booked|set)|(tour|visit) is (booked|confirmed|scheduled)|booked (you|your)|i'?ve booked|see you (then|on|tuesday|wednesday|thursday|friday|monday))\b/i;
const MAX_TOOL_ROUNDS = 5;

export const TOOLS = [
  {
    name: 'get_tour_slots',
    description: 'List the next open tour times. Call before offering times. Returns slot_id values to use with book_tour.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'book_tour',
    description: 'Book a tour into an open slot. Ask the texting-consent question BEFORE calling this.',
    input_schema: {
      type: 'object',
      properties: {
        slot_id: { type: 'string', description: 'slot_id (or exact label) from get_tour_slots in THIS turn; if unsure, call get_tour_slots first' },
        parent_name: { type: 'string' },
        phone: { type: 'string', description: 'Parent mobile number' },
        email: { type: 'string' },
        child_first_name: { type: 'string' },
        child_age: { type: 'string', description: 'Age or due date' },
        desired_start: { type: 'string', description: 'When they want care to start' },
        texting_consent: { type: 'boolean', description: 'true only if the parent said yes to reminder and follow-up texts' },
      },
      required: ['slot_id', 'parent_name', 'phone', 'child_first_name', 'child_age', 'texting_consent'],
    },
  },
  {
    name: 'cancel_tour',
    description: "Cancel the parent's upcoming tour (use before rebooking a new time).",
    input_schema: { type: 'object', properties: { phone: { type: 'string' } }, required: ['phone'] },
  },
  {
    name: 'capture_lead',
    description: 'Save a parent inquiry that is NOT a tour booking (hand-off topics, waitlist, questions for the director). Once per conversation.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' }, phone: { type: 'string' },
        system_type: { type: 'string', description: 'Age group asked about' },
        urgency: { type: 'string', enum: ['emergency', 'same_day', 'this_week', 'scheduled', 'unknown'] },
        summary: { type: 'string' },
      },
      required: ['name', 'phone', 'urgency', 'summary'],
    },
  },
];

const tz = cfg => cfg.calendar?.timezone || 'America/New_York';
const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

async function addToIndex(store, key, id) {
  const ids = (await store.get(key)) || [];
  if (!ids.includes(id)) ids.push(id);
  await store.set(key, ids);
}

export async function isOptedOut(store, slug, phone) {
  return Boolean(await store.get(`optout:${slug}:${normalizePhone(phone)}`));
}

export async function scheduleJob(store, job) {
  const id = job.id || `job_${newId()}`;
  await store.set(`job:${id}`, { ...job, id });
  await store.zadd('jobs', job.due, id);
  return id;
}

function localDayAt(ms, days, hhmm, zone, localToUtcFn) {
  return localToUtcFn(new Date(ms + days * 864e5).toISOString().slice(0, 10), hhmm, zone);
}

// "Tuesday, December 1st at 9:30am" -> the one slot with that day-of-month and time (null if ambiguous).
export function fuzzySlot(slots, text, zone) {
  const t = String(text || '').toLowerCase();
  const tm = t.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)/);
  if (!tm) return null;
  let h = Number(tm[1]) % 12; if (tm[3] === 'pm') h += 12;
  const hhmm = `${String(h).padStart(2, '0')}:${tm[2] || '00'}`;
  const rest = t.replace(tm[0], ' ');
  const dm = rest.match(/\b(\d{1,2})(st|nd|rd|th)?\b/);
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const hits = slots.filter(s => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(Date.parse(s.slot_id))).map(x => [x.type, x.value]));
    return `${p.hour}:${p.minute}` === hhmm && (!dm || Number(p.day) === Number(dm[1]));
  });
  return hits.length === 1 ? hits[0] : null;
}

async function upcomingBooking(deps, slug, phone) {
  const ids = (await deps.store.get(`bookings:${slug}:${phone}`)) || [];
  for (const id of [...ids].reverse()) {
    const b = await deps.store.get(`booking:${id}`);
    if (b && b.status === 'booked' && b.slot_start > deps.now()) return b;
  }
  return null;
}

async function toolGetSlots(ctx) {
  const { cfg, deps } = ctx;
  const cal = cfg.calendar || {};
  const horizon = deps.now() + ((cal.days_ahead ?? 14) + 1) * 864e5;
  const busy = await deps.calendar.busy(deps.now(), horizon);
  const slots = openSlots(cal, busy, deps.now());
  return { slots: slots.map(s => ({ slot_id: new Date(s.start).toISOString(), label: s.label })) };
}

async function toolBook(ctx, input) {
  const { cfg, slug, deps, channel } = ctx;
  const phone = normalizePhone(input.phone || ctx.phone);
  if (!phone) return { ok: false, error: 'need_phone' };
  const existing = await upcomingBooking(deps, slug, phone);
  if (existing) return { ok: false, error: 'already_booked', when: labelFor(existing.slot_start, tz(cfg)), message: 'They already have a tour. To change it, call cancel_tour first, then book_tour.' };
  const { slots } = await toolGetSlots(ctx);
  // slot_ids live only in tool results, which are not kept between texts; accept the label too.
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const match = slots.find(s => Date.parse(s.slot_id) === Date.parse(input.slot_id))
    || slots.find(s => norm(s.label) === norm(input.slot_id))
    || fuzzySlot(slots, input.slot_id, tz(cfg));
  if (!match) return { ok: false, error: 'slot_taken_or_invalid', open_slots: slots, message: 'Use a slot_id from open_slots.' };
  const start = Date.parse(match.slot_id);
  const end = start + (cfg.calendar?.tour_length_minutes || 30) * 60000;

  const ev = await deps.calendar.createEvent({
    start, end,
    summary: `Tour: ${input.parent_name} (${input.child_first_name}, ${input.child_age})`,
    description: [`Parent: ${input.parent_name}`, `Mobile: ${phone}`, input.email && `Email: ${input.email}`,
      `Child: ${input.child_first_name}, ${input.child_age}`, input.desired_start && `Wants to start: ${input.desired_start}`,
      `Texting OK: ${input.texting_consent ? 'yes' : 'no'}`, `Booked by the virtual assistant via ${channel}`].filter(Boolean).join('\n'),
    attendees: [cfg.owner_email, input.email],
  });

  const booking = {
    id: `bk_${newId()}`, slug, channel, phone, parent_name: input.parent_name, email: input.email || null,
    child_first_name: input.child_first_name, child_age: input.child_age, desired_start: input.desired_start || null,
    slot_start: start, slot_end: end, event_id: ev.id, texting_consent: Boolean(input.texting_consent),
    status: 'booked', created_at: new Date(deps.now()).toISOString(),
  };
  await deps.store.set(`booking:${booking.id}`, booking);
  await addToIndex(deps.store, `bookings:${slug}:${phone}`, booking.id);
  await addToIndex(deps.store, `bookings:${slug}`, booking.id);
  // Consent log: kept at least 5 years (never deleted with conversation records).
  const consent = { granted: booking.texting_consent, at: booking.created_at, source: channel, booking_id: booking.id,
    version: CONSENT_VERSION, wording: consentQuestion(cfg) };
  await deps.store.set(`consent:${slug}:${phone}`, consent);
  await addToIndex(deps.store, `consentlog:${slug}`, `${phone}|${booking.created_at}|${consent.granted ? 'yes' : 'no'}|${CONSENT_VERSION}`);
  if (booking.texting_consent && cfg.sms?.number && deps.sendSms && !(await isOptedOut(deps.store, slug, phone))) {
    try { await deps.sendSms(cfg.sms.number, phone, consentConfirmation(cfg)); }
    catch (e) { console.error('[agent] consent confirmation failed', e); }
  }

  if (booking.texting_consent && !(await isOptedOut(deps.store, slug, phone))) {
    const zone = tz(cfg);
    const auto = cfg.automations || {};
    const remindAt = nextSendableTime(start - (auto.tour_reminder_hours_before ?? 24) * 3600000, zone);
    if (remindAt < start - 2 * 3600000 && remindAt > deps.now()) {
      await scheduleJob(deps.store, { type: 'reminder', slug, booking_id: booking.id, due: remindAt });
    }
    const { localToUtc } = await import('./slots.js');
    for (const d of auto.followup_days_after_tour || [2, 7]) {
      const due = nextSendableTime(localDayAt(end, d, '10:00', zone, localToUtc), zone);
      await scheduleJob(deps.store, { type: 'followup', step: d, slug, booking_id: booking.id, due });
    }
  }

  await deps.notify(cfg, {
    shop_slug: slug, source: channel, name: booking.parent_name, phone, urgency: 'this_week',
    system_type: booking.child_age,
    summary: `TOUR BOOKED ${labelFor(start, tz(cfg))}: ${booking.child_first_name} (${booking.child_age})` +
      `${booking.desired_start ? `, start ${booking.desired_start}` : ''}, texting ${booking.texting_consent ? 'OK' : 'NO'}` +
      `${booking.email ? `, ${booking.email}` : ''}`,
    created_at: booking.created_at,
  });
  ctx.booked = true;
  return { ok: true, booking_id: booking.id, when: labelFor(start, tz(cfg)), address: cfg.center?.address || '' };
}

async function toolCancel(ctx, input) {
  const { slug, deps } = ctx;
  const phone = normalizePhone(input.phone || ctx.phone);
  const ids = (await deps.store.get(`bookings:${slug}:${phone}`)) || [];
  for (const id of [...ids].reverse()) {
    const b = await deps.store.get(`booking:${id}`);
    if (b && b.status === 'booked' && b.slot_start > deps.now()) {
      await deps.calendar.deleteEvent(b.event_id);
      await deps.store.set(`booking:${id}`, { ...b, status: 'cancelled' });
      return { ok: true, cancelled: labelFor(b.slot_start, tz(ctx.cfg)) };
    }
  }
  return { ok: false, error: 'no_upcoming_tour' };
}

async function toolCapture(ctx, input) {
  if (ctx.captured) return { ok: true, note: 'already_saved' };
  ctx.captured = true;
  await ctx.deps.capture(ctx.cfg, {
    shop_slug: ctx.slug, source: ctx.channel, name: input.name, phone: normalizePhone(input.phone || ctx.phone),
    system_type: input.system_type, urgency: input.urgency || 'unknown', summary: input.summary,
    created_at: new Date(ctx.deps.now()).toISOString(),
  });
  return { ok: true };
}

const HANDLERS = { get_tour_slots: toolGetSlots, book_tour: toolBook, cancel_tour: toolCancel, capture_lead: toolCapture };

function contextNote(ctx) {
  const today = new Intl.DateTimeFormat('en-US', { timeZone: tz(ctx.cfg), weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(ctx.deps.now()));
  return `\n\n## This conversation\n- Channel: ${ctx.channel === 'sms' ? 'text message' : 'website chat'}\n- Today: ${today}` +
    (ctx.phone ? `\n- Parent's mobile number (from their text): ${ctx.phone}` : '') +
    `\n- Texting consent question. Ask it word for word before book_tour. Only a clear yes from the person who holds the number counts; anything unclear is no:\n  "${consentQuestion(ctx.cfg)}"`;
}

/**
 * One parent turn. `messages` is the full history ending with the parent's latest message.
 * @returns {Promise<{reply:string, messages:Array}>}
 */
export async function runTurn({ cfg, slug, channel, phone, messages, deps }) {
  const ctx = { cfg, slug, channel, phone: phone ? normalizePhone(phone) : null, deps, captured: false };
  // A confirmation already in the history only happens after a real booking (see guard below).
  ctx.booked = messages.some(m => m.role === 'assistant' && typeof m.content === 'string' && CLAIMS_BOOKED.test(m.content))
    || (ctx.phone ? Boolean(await upcomingBooking(deps, slug, ctx.phone)) : false);
  const system = [{ type: 'text', text: loadSystemPrompt(slug, cfg), cache_control: { type: 'ephemeral' } },
    { type: 'text', text: contextNote(ctx) }];
  const convo = [...messages];
  let reply = '';
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const res = await deps.anthropic.messages.create({
      model: process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5-20251001', max_tokens: 600, system, tools: TOOLS, messages: convo,
    });
    const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
    const uses = res.content.filter(b => b.type === 'tool_use');
    convo.push({ role: 'assistant', content: res.content });
    if (!uses.length) {
      // Guard: never let the model tell a parent a tour is booked unless book_tour succeeded.
      if (!ctx.booked && !ctx.guarded && CLAIMS_BOOKED.test(text)) {
        ctx.guarded = true;
        convo.push({ role: 'user', content: '[System note, not from the parent] You told the parent the tour is booked, but book_tour has not succeeded in this conversation. Call book_tour now with the details you have, or, if something is missing, ask for it instead of confirming.' });
        continue;
      }
      reply = text; break;
    }
    const results = [];
    for (const u of uses) {
      let out;
      try { out = HANDLERS[u.name] ? await HANDLERS[u.name](ctx, u.input || {}) : { ok: false, error: 'unknown_tool' }; }
      catch (e) { console.error(`[agent ${slug}] tool ${u.name}`, e); out = { ok: false, error: 'tool_failed' }; }
      results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) });
    }
    convo.push({ role: 'user', content: results });
    reply = text;
  }
  if (!reply.trim()) reply = "Thanks! I've passed this along to the director, who will be in touch soon.";
  reply = finalizeReply(reply, cfg, messages);
  if (convo.at(-1)?.role === 'assistant') convo[convo.length - 1] = { role: 'assistant', content: reply };
  else convo.push({ role: 'assistant', content: reply });
  return { reply, messages: convo };
}

// Deterministic last pass: AI disclosure on the first reply, no dashes, no markdown symbols.
export function finalizeReply(text, cfg, history) {
  let out = String(text)
    .replace(/\s*[\u2014\u2013]\s*/g, ', ')
    .replace(/\*\*|__/g, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[ \t]+\n/g, '\n').trim();
  const first = !history.some(m => m.role === 'assistant');
  if (first && !/virtual assistant/i.test(out)) {
    out = `Hi, this is the virtual assistant for ${cfg.shop_name}. ${out}`;
  }
  return out;
}

// Text-only history for storage (tool blocks are dropped; the calendar/store hold the facts).
export function compactHistory(messages) {
  const out = [];
  for (const m of messages) {
    const text = typeof m.content === 'string' ? m.content
      : (m.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    if (!text.trim()) continue;
    const last = out.at(-1);
    if (last && last.role === m.role) last.content += '\n' + text; else out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out.slice(-HISTORY_LIMIT);
}
