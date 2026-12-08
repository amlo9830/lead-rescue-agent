// node --test tests/daycare_agent.test.js   (run from chatbot/; fully offline)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { localToUtc, openSlots, utcToLocal } from '../lib/slots.js';
import { keyword, nextSendableTime, validTwilioSignature, normalizePhone, twimlMessage } from '../lib/sms.js';
import { memoryStore } from '../lib/store.js';
import { memoryCalendar } from '../lib/calendar.js';
import { runTurn, compactHistory } from '../lib/agent.js';
import { runDueJobs, markEnrolled } from '../lib/jobs.js';
import { CONSENT_VERSION } from '../lib/messages.js';

const TZ = 'America/New_York';
const cfg = JSON.parse(readFileSync(new URL('../config/demo-daycare.json', import.meta.url)));
cfg.sms = { ...cfg.sms, number: '+12025550000' };

// --- slots and time zones ---------------------------------------------------
test('local time to UTC across DST', () => {
  assert.equal(new Date(localToUtc('2026-11-03', '09:30', TZ)).toISOString(), '2026-11-03T14:30:00.000Z'); // EST
  assert.equal(new Date(localToUtc('2026-07-07', '09:30', TZ)).toISOString(), '2026-07-07T13:30:00.000Z'); // EDT
  assert.equal(utcToLocal(Date.parse('2026-11-03T14:30:00Z'), TZ).time, '09:30');
});

test('open slots respect windows, notice and busy times', () => {
  const now = Date.parse('2026-11-30T15:00:00Z'); // Mon 10am ET
  const all = openSlots(cfg.calendar, [], now, { limit: 20 });
  assert.ok(all.length > 0);
  assert.ok(all.every(s => s.start >= now + 18 * 3600e3), 'min notice');
  assert.ok(all.every(s => ['Tue', 'Thu', 'Fri'].includes(utcToLocal(s.start, TZ).dow)));
  const first = all[0];
  const after = openSlots(cfg.calendar, [{ start: first.start, end: first.end }], now, { limit: 20 });
  assert.ok(!after.some(s => s.start === first.start), 'busy slot removed');
});

// --- texting helpers --------------------------------------------------------
test('keywords: STOP family, plain-language stop, YES is not START', () => {
  assert.equal(keyword('STOP'), 'stop');
  assert.equal(keyword(' stop. '), 'stop');
  assert.equal(keyword('please stop texting me'), 'stop');
  assert.equal(keyword('START'), 'start');
  assert.equal(keyword('help'), 'help');
  assert.equal(keyword('Yes'), null);
  assert.equal(keyword('Do you have infant openings?'), null);
});

test('quiet hours: only 9am to 8pm local', () => {
  const tenPm = localToUtc('2026-12-01', '22:00', TZ);
  assert.equal(nextSendableTime(tenPm, TZ), localToUtc('2026-12-02', '09:00', TZ));
  const sevenAm = localToUtc('2026-12-01', '07:00', TZ);
  assert.equal(nextSendableTime(sevenAm, TZ), localToUtc('2026-12-01', '09:00', TZ));
  const noon = localToUtc('2026-12-01', '12:00', TZ);
  assert.equal(nextSendableTime(noon, TZ), noon);
});

test('Twilio signature check accepts genuine and rejects tampered', () => {
  const url = 'https://x.test/api/sms/demo-daycare';
  const params = { From: '+12025551234', Body: 'hi', To: '+12025550000' };
  const data = url + Object.keys(params).sort().map(k => k + params[k]).join('');
  const sig = createHmac('sha1', 'tok').update(data).digest('base64');
  assert.ok(validTwilioSignature('tok', url, params, sig));
  assert.ok(!validTwilioSignature('tok', url, { ...params, Body: 'hacked' }, sig));
  assert.ok(!validTwilioSignature('tok', url, params, undefined));
});

test('phone normalize and TwiML escaping', () => {
  assert.equal(normalizePhone('(202) 555-1234'), '+12025551234');
  assert.match(twimlMessage('a < b & "c"'), /a &lt; b &amp; &quot;c&quot;/);
});

// --- agent flow with a scripted fake Claude ---------------------------------
function harness(nowIso) {
  let now = Date.parse(nowIso);
  const sent = []; const notes = []; const captures = [];
  const script = [];
  const deps = {
    store: memoryStore(), calendar: memoryCalendar(), now: () => now,
    sendSms: async (from, to, body) => { sent.push({ from, to, body }); },
    notify: async (c, lead) => { notes.push(lead); },
    capture: async (c, lead) => { captures.push(lead); },
    anthropic: { messages: { create: async req => script.shift()(req) } },
  };
  return { deps, sent, notes, captures, script, setNow: iso => { now = Date.parse(iso); } };
}
const lastToolResult = req => JSON.parse(req.messages.at(-1).content[0].content);
const toolUse = (name, input) => ({ content: [{ type: 'tool_use', id: `tu_${name}`, name, input }] });
const say = text => ({ content: [{ type: 'text', text }] });

async function bookViaSms(h, consent) {
  h.script.push(
    () => toolUse('get_tour_slots', {}),
    req => toolUse('book_tour', {
      slot_id: lastToolResult(req).slots[0].slot_id, parent_name: 'Jane Doe', phone: '(202) 555-1234',
      child_first_name: 'Maya', child_age: '14 months', desired_start: 'Feb 2027', texting_consent: consent,
    }),
    req => { assert.equal(lastToolResult(req).ok, true); return say('You are booked!'); },
  );
  return runTurn({ cfg, slug: 'demo-daycare', channel: 'sms', phone: '+12025551234', deps: h.deps,
    messages: [{ role: 'user', content: 'Can I tour next week?' }] });
}

test('booking with consent: calendar, consent log, jobs, director note, confirmation text', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  const { reply, messages } = await bookViaSms(h, true);
  assert.match(reply, /^Hi, this is the virtual assistant .*You are booked!$/);
  assert.equal(h.deps.calendar.events.size, 1);
  const consent = await h.deps.store.get('consent:demo-daycare:+12025551234');
  assert.equal(consent.granted, true);
  assert.equal(consent.version, CONSENT_VERSION);
  assert.match(consent.wording, /Reply YES to agree/);
  const jobs = await h.deps.store.zall('jobs');
  assert.equal(jobs.length, 3, 'reminder + 2 follow-ups');
  for (const j of jobs) {
    const hour = utcToLocal(j.score, TZ).hour;
    assert.ok(hour >= 9 && hour < 20, 'scheduled inside quiet-hours window');
  }
  assert.equal(h.notes.length, 1);
  assert.match(h.notes[0].summary, /TOUR BOOKED/);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0].body, /signed up for tour texts/);
  assert.deepEqual(compactHistory(messages).map(m => m.role), ['user', 'assistant']);
});

test('booking without consent: no jobs, no texts', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  await bookViaSms(h, false);
  assert.equal((await h.deps.store.zall('jobs')).length, 0);
  assert.equal(h.sent.length, 0);
  assert.equal((await h.deps.store.get('consent:demo-daycare:+12025551234')).granted, false);
});

test('a taken slot is refused', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  await bookViaSms(h, false);
  let refused;
  h.script.push(
    req => toolUse('book_tour', { slot_id: [...h.deps.calendar.events.values()][0] && new Date([...h.deps.calendar.events.values()][0].start).toISOString(),
      parent_name: 'Sam', phone: '2025559999', child_first_name: 'Leo', child_age: '3', texting_consent: false }),
    req => { refused = lastToolResult(req); return say('That time just filled up.'); },
  );
  await runTurn({ cfg, slug: 'demo-daycare', channel: 'web', phone: null, deps: h.deps, messages: [{ role: 'user', content: 'book it' }] });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'slot_taken_or_invalid');
});

// --- scheduled texts --------------------------------------------------------
test('jobs: reminder sends, opt-out blocks, cancel stops follow-ups, enroll sends one review without child name', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  await bookViaSms(h, true);
  h.sent.length = 0;
  const jobDeps = () => ({ store: h.deps.store, now: h.deps.now, sendSms: h.deps.sendSms, loadCfg: () => cfg });
  const [reminder] = await h.deps.store.zall('jobs');
  h.setNow(new Date(reminder.score).toISOString());
  let r = await runDueJobs(jobDeps());
  assert.deepEqual(r.map(x => x.result), ['sent']);
  assert.match(h.sent[0].body, /Reminder: your tour is/);
  assert.ok(!/Maya/.test(h.sent[0].body), 'no child name in automated text');

  // parent opts out: next follow-up is dropped
  await h.deps.store.set('optout:demo-daycare:+12025551234', { at: 'x' });
  const [fu1] = await h.deps.store.zall('jobs');
  h.setNow(new Date(fu1.score).toISOString());
  r = await runDueJobs(jobDeps());
  assert.deepEqual(r.map(x => x.result), ['opted_out']);
  await h.deps.store.del('optout:demo-daycare:+12025551234');

  // enrolled: last follow-up skipped, one review request goes out once
  const bookingId = (await h.deps.store.get('bookings:demo-daycare'))[0];
  await markEnrolled(h.deps.store, cfg, bookingId, h.deps.now());
  const all = await h.deps.store.zall('jobs');
  h.setNow(new Date(Math.max(...all.map(j => j.score))).toISOString());
  h.sent.length = 0;
  r = await runDueJobs(jobDeps());
  assert.deepEqual(r.map(x => x.result).sort(), ['sent', 'skipped_enrolled']);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0].body, /Google review/);
  assert.ok(!/Maya/.test(h.sent[0].body));
  assert.equal((await h.deps.store.zall('jobs')).length, 0);
});

test('jobs: inside quiet hours a due text is deferred, not sent', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  await bookViaSms(h, true);
  h.sent.length = 0;
  const [reminder] = await h.deps.store.zall('jobs');
  const late = localToUtc(utcToLocal(reminder.score, TZ).date, '21:30', TZ);
  h.setNow(new Date(late).toISOString());
  const r = await runDueJobs({ store: h.deps.store, now: h.deps.now, sendSms: h.deps.sendSms, loadCfg: () => cfg });
  assert.ok(r.some(x => x.result === 'deferred_quiet_hours'));
  assert.equal(h.sent.length, 0);
});

test('guard: a "you are booked" reply without a real booking forces book_tour', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  let sawNote = false;
  h.script.push(
    () => say("Great, you're booked for Tuesday at 9:30am. See you then!"),
    req => { sawNote = /System note/.test(req.messages.at(-1).content); return toolUse('get_tour_slots', {}); },
    req => toolUse('book_tour', { slot_id: lastToolResult(req).slots[0].label, parent_name: 'Jane Doe', phone: '2025551234',
      child_first_name: 'Maya', child_age: '14 months', texting_consent: false }),
    req => { assert.equal(lastToolResult(req).ok, true); return say("You're booked for Tue, Dec 1, 9:30am."); },
  );
  const { reply } = await runTurn({ cfg, slug: 'demo-daycare', channel: 'web', phone: null, deps: h.deps, messages: [{ role: 'user', content: 'book me' }] });
  assert.ok(sawNote, 'system note injected');
  assert.equal(h.deps.calendar.events.size, 1, 'booking really happened');
  assert.match(reply, /booked/);
});

test('no double booking: a parent with an upcoming tour must cancel first', async () => {
  const h = harness('2026-11-30T12:00:00Z');
  await bookViaSms(h, false);
  let res;
  h.script.push(
    () => toolUse('get_tour_slots', {}),
    req => toolUse('book_tour', { slot_id: lastToolResult(req).slots[1].slot_id, parent_name: 'Jane Doe', phone: '+12025551234',
      child_first_name: 'Maya', child_age: '14 months', texting_consent: false }),
    req => { res = lastToolResult(req); return say('You already have a tour on Tuesday.'); },
  );
  await runTurn({ cfg, slug: 'demo-daycare', channel: 'sms', phone: '+12025551234', deps: h.deps, messages: [{ role: 'user', content: 'book another' }] });
  assert.equal(res.error, 'already_booked');
  assert.equal(h.deps.calendar.events.size, 1);
});

test('fuzzy slot matching from natural wording', async () => {
  const { fuzzySlot } = await import('../lib/agent.js');
  const slots = openSlots(cfg.calendar, [], Date.parse('2026-11-30T12:00:00Z'), { limit: 6 })
    .map(s => ({ slot_id: new Date(s.start).toISOString(), label: s.label }));
  assert.equal(fuzzySlot(slots, 'Tuesday, December 1st at 9:30am', TZ)?.slot_id, '2026-12-01T14:30:00.000Z');
  assert.equal(fuzzySlot(slots, 'Thu Dec 3 10am', TZ)?.slot_id, '2026-12-03T15:00:00.000Z');
  assert.equal(fuzzySlot(slots, '9:30am', TZ), null, 'ambiguous without a day');
  assert.equal(fuzzySlot(slots, 'whenever', TZ), null);
});

test('finalizeReply: disclosure on first reply, no dashes or markdown', async () => {
  const { finalizeReply } = await import('../lib/agent.js');
  const first = finalizeReply('We have **1 spot**: want a tour?', cfg, [{ role: 'user', content: 'hi' }]);
  assert.match(first, /^Hi, this is the virtual assistant for /);
  assert.ok(!/[\u2014\u2013*]/.test(first));
  const later = finalizeReply('Sure.', cfg, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello' }]);
  assert.equal(later, 'Sure.');
});
