// lib/slots.js: tour slot math in the center's local time zone, no date library.
// Tour windows come from cfg.calendar.tour_slots: [{ day: 'Tue', start: '09:30', end: '11:00' }].

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Offset (ms) of `tz` from UTC at instant `utcMs`.
function tzOffsetMs(tz, utcMs) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const g = t => Number(parts.find(p => p.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return asUtc - utcMs;
}

// Local wall time (YYYY-MM-DD + HH:MM in tz) -> UTC ms. Handles DST by re-checking the offset.
export function localToUtc(dateStr, timeStr, tz) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  const [h, mi] = timeStr.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let ms = guess - tzOffsetMs(tz, guess);
  ms = guess - tzOffsetMs(tz, ms);
  return ms;
}

// UTC ms -> { date: 'YYYY-MM-DD', time: 'HH:MM', dow: 'Tue', hour: 13 } in tz.
export function utcToLocal(utcMs, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(utcMs));
  const g = t => parts.find(p => p.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour')}:${g('minute')}`, dow: g('weekday'), hour: Number(g('hour')) };
}

// Friendly label for parents: "Tue Dec 8, 10:00am".
export function labelFor(utcMs, tz) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(utcMs)).replace(' AM', 'am').replace(' PM', 'pm');
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * Open tour slots.
 * @param {object} cal  cfg.calendar: { timezone, tour_slots, tour_length_minutes, min_notice_hours, days_ahead }
 * @param {Array<{start:number,end:number}>} busy  busy intervals in UTC ms
 * @param {number} nowMs
 * @returns {Array<{start:number,end:number,label:string}>}
 */
export function openSlots(cal, busy, nowMs, { limit = 6 } = {}) {
  const tz = cal.timezone || 'America/New_York';
  const len = (cal.tour_length_minutes || 30) * 60000;
  const earliest = nowMs + (cal.min_notice_hours ?? 18) * 3600000;
  const daysAhead = cal.days_ahead ?? 14;
  const today = utcToLocal(nowMs, tz).date;
  const out = [];
  for (let i = 0; i <= daysAhead && out.length < limit; i++) {
    const date = addDays(today, i);
    const dow = utcToLocal(localToUtc(date, '12:00', tz), tz).dow;
    for (const w of cal.tour_slots || []) {
      if (w.day !== dow) continue;
      const winEnd = localToUtc(date, w.end, tz);
      for (let s = localToUtc(date, w.start, tz); s + len <= winEnd; s += len) {
        if (s < earliest) continue;
        if (busy.some(b => s < b.end && s + len > b.start)) continue;
        out.push({ start: s, end: s + len, label: labelFor(s, tz) });
        if (out.length >= limit) break;
      }
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function isValidDay(day) { return DAYS.includes(day); }
