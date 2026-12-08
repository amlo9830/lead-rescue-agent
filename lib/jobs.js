// lib/jobs.js: sends due reminders, follow-ups and review requests. Run by the daily cron.
// Every send re-checks: booking status, consent, opt-out, and quiet hours (9am-8pm local).
import { nextSendableTime } from './sms.js';
import { isOptedOut, scheduleJob } from './agent.js';
import { reminderText, followupText, reviewText } from './messages.js';
import { labelFor } from './slots.js';

const tz = cfg => cfg.calendar?.timezone || 'America/New_York';

function textFor(job, cfg, booking) {
  if (job.type === 'reminder') return booking.status === 'booked' ? reminderText(cfg, booking, labelFor(booking.slot_start, tz(cfg))) : null;
  if (job.type === 'followup') return booking.status === 'booked' ? followupText(cfg, booking, job.step) : null;
  if (job.type === 'review') return booking.status === 'enrolled' && !booking.review_sent ? reviewText(cfg, booking) : null;
  return null;
}

/**
 * @param {{store, now:()=>number, sendSms:(from,to,body)=>Promise, loadCfg:(slug)=>object}} deps
 * @returns {Promise<Array<{id:string, result:string}>>}
 */
export async function runDueJobs(deps) {
  const { store, now, sendSms, loadCfg } = deps;
  const out = [];
  for (const id of await store.zdue('jobs', now())) {
    const job = await store.get(`job:${id}`);
    const done = async result => { await store.zrem('jobs', id); await store.del(`job:${id}`); out.push({ id, result }); };
    if (!job) { await done('missing'); continue; }
    let cfg;
    try { cfg = loadCfg(job.slug); } catch { await done('unknown_slug'); continue; }
    const booking = await store.get(`booking:${job.booking_id}`);
    if (!booking) { await done('no_booking'); continue; }
    if (!booking.texting_consent) { await done('no_consent'); continue; }
    if (await isOptedOut(store, job.slug, booking.phone)) { await done('opted_out'); continue; }
    if (!cfg.sms?.number) { await done('no_sms_number'); continue; }

    const sendable = nextSendableTime(now(), tz(cfg));
    if (sendable > now()) { await store.zadd('jobs', sendable, id); out.push({ id, result: 'deferred_quiet_hours' }); continue; }
    if (job.type === 'reminder' && booking.slot_start - now() < 2 * 3600000) { await done('too_late'); continue; }

    const body = textFor(job, cfg, booking);
    if (!body) { await done(`skipped_${booking.status}`); continue; }
    try {
      await sendSms(cfg.sms.number, booking.phone, body);
      if (job.type === 'review') await store.set(`booking:${booking.id}`, { ...booking, review_sent: true });
      await done('sent');
    } catch (e) {
      console.error(`[jobs] ${id}`, e);
      const tries = (job.tries || 0) + 1;
      if (tries >= 3) { await done('failed'); continue; }
      await store.set(`job:${id}`, { ...job, tries });
      await store.zadd('jobs', now() + 3600000, id);
      out.push({ id, result: 'retry' });
    }
  }
  return out;
}

// Director marks a family enrolled: stops follow-ups and schedules the one review request.
export async function markEnrolled(store, cfg, bookingId, nowMs) {
  const b = await store.get(`booking:${bookingId}`);
  if (!b || b.slug !== cfg.shop_slug) return { ok: false, error: 'not_found' };
  await store.set(`booking:${bookingId}`, { ...b, status: 'enrolled', enrolled_at: new Date(nowMs).toISOString() });
  if (b.texting_consent) {
    const days = cfg.automations?.review_request_days_after_enroll ?? 21;
    await scheduleJob(store, { type: 'review', slug: b.slug, booking_id: bookingId, due: nextSendableTime(nowMs + days * 864e5, tz(cfg)) });
  }
  return { ok: true };
}

export async function markClosed(store, cfg, bookingId) {
  const b = await store.get(`booking:${bookingId}`);
  if (!b || b.slug !== cfg.shop_slug) return { ok: false, error: 'not_found' };
  await store.set(`booking:${bookingId}`, { ...b, status: 'closed' });
  return { ok: true };
}
