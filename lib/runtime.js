// lib/runtime.js: real dependencies for the daycare agent (tests build their own).
import Anthropic from '@anthropic-ai/sdk';
import { getStore } from './store.js';
import { calendarFor } from './calendar.js';
import { twilioSender } from './sms.js';
import { captureLead, notifyOwner } from './leads.js';

let _anthropic;
export async function agentDeps(cfg) {
  _anthropic ||= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return {
    anthropic: _anthropic,
    store: await getStore(),
    calendar: calendarFor(cfg),
    sendSms: twilioSender(),
    notify: notifyOwner,
    capture: captureLead,
    now: () => Date.now(),
  };
}

// Constant-time-ish password check shared by director endpoints (master or per-center).
export function basicAuthOk(req, cfg) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Basic ')) return false;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf-8');
  const pwd = decoded.includes(':') ? decoded.split(':').slice(1).join(':') : decoded;
  const ok = [process.env.DASHBOARD_PASSWORD, cfg?.dashboard_password].filter(p => p && p !== 'SET-UNIQUE-PER-CLIENT');
  return ok.some(p => p.length === pwd.length && p === pwd);
}
