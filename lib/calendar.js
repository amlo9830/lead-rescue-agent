// lib/calendar.js: tour calendar adapters.
// google: ALO-owned OAuth refresh token (GOOGLE_CAL_CLIENT_ID / _SECRET / _REFRESH_TOKEN) with the
//         calendar scope; each center gets its own calendar (cfg.calendar.calendar_id) and the
//         director is invited to every tour as an attendee.
// memory: in-process fake for tests and demos without credentials.

export function memoryCalendar() {
  const events = new Map();
  let n = 0;
  return {
    kind: 'memory',
    events,
    async busy(fromMs, toMs) {
      return [...events.values()].filter(e => e.start < toMs && e.end > fromMs).map(e => ({ start: e.start, end: e.end }));
    },
    async createEvent(ev) { const id = `evt${++n}`; events.set(id, { ...ev, id }); return { id }; },
    async deleteEvent(id) { events.delete(id); },
  };
}

export function googleCalendar(calendarId, { fetchImpl = fetch, env = process.env } = {}) {
  let token = null;
  let tokenExp = 0;
  async function accessToken() {
    if (token && Date.now() < tokenExp - 60000) return token;
    const r = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CAL_CLIENT_ID, client_secret: env.GOOGLE_CAL_CLIENT_SECRET,
        refresh_token: env.GOOGLE_CAL_REFRESH_TOKEN, grant_type: 'refresh_token',
      }),
    });
    if (!r.ok) throw new Error(`gcal_token_failed ${r.status}`);
    const j = await r.json();
    token = j.access_token; tokenExp = Date.now() + (j.expires_in || 3600) * 1000;
    return token;
  }
  async function api(method, path, body) {
    const r = await fetchImpl(`https://www.googleapis.com/calendar/v3${path}`, {
      method,
      headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok && !(method === 'DELETE' && (r.status === 404 || r.status === 410))) {
      throw new Error(`gcal_${method}_failed ${r.status} ${await r.text()}`);
    }
    return r.status === 204 ? null : r.json().catch(() => null);
  }
  const cal = encodeURIComponent(calendarId);
  return {
    kind: 'google',
    async busy(fromMs, toMs) {
      const j = await api('POST', '/freeBusy', {
        timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(), items: [{ id: calendarId }],
      });
      return (j?.calendars?.[calendarId]?.busy || []).map(b => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
    },
    async createEvent({ start, end, summary, description, attendees = [] }) {
      const j = await api('POST', `/calendars/${cal}/events?sendUpdates=all`, {
        summary, description,
        start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(end).toISOString() },
        attendees: attendees.filter(Boolean).map(email => ({ email })),
      });
      return { id: j.id };
    },
    async deleteEvent(id) { await api('DELETE', `/calendars/${cal}/events/${encodeURIComponent(id)}?sendUpdates=all`); },
  };
}

export function calendarFor(cfg, opts) {
  const id = cfg.calendar?.calendar_id;
  if (id && process.env.GOOGLE_CAL_REFRESH_TOKEN) return googleCalendar(id, opts);
  return memoryCalendar();
}
