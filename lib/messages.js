// lib/messages.js: fixed wording for compliance-sensitive texts (not written by the model).
// CONSENT_VERSION is logged with every consent record; bump it whenever the wording changes.

export const CONSENT_VERSION = 'exhibit-a-2026-11-18';

export function consentQuestion(cfg) {
  return `Can ${cfg.shop_name} text this number about your tour? That's a reminder the day before, up to 2 follow-ups after your visit, and, if you enroll, one request to review us. Texts may be automated, and saying yes isn't required to book or enroll. Up to 4 msgs. Msg & data rates may apply. Reply STOP anytime to opt out, HELP for help. Reply YES to agree.`;
}

export function consentConfirmation(cfg) {
  return `${cfg.shop_name}: You're signed up for tour texts (up to 4). Msg & data rates may apply. HELP for help, STOP to opt out.${cfg.privacy_url ? ` Privacy: ${cfg.privacy_url}` : ''}`;
}

export function helpText(cfg) {
  const contact = cfg.business_phone || cfg.owner_email || '';
  return `${cfg.shop_name} virtual assistant. Questions about tours or enrollment: just reply here.${contact ? ` To reach the center: ${contact}.` : ''} Reply STOP to opt out.`;
}

export const STOP_CONFIRM = 'You are unsubscribed and will not receive more texts. Reply START to resubscribe.';
export const START_CONFIRM = 'You are resubscribed. Reply STOP anytime to opt out.';

const first = name => String(name || '').trim().split(/\s+/)[0] || 'there';

// Automated texts never include a child's name or health details.
export function reminderText(cfg, booking, whenLabel) {
  return `Hi ${first(booking.parent_name)}, this is ${cfg.shop_name}'s virtual assistant. Reminder: your tour is ${whenLabel} at ${cfg.center?.address || 'the center'}. Reply here to reschedule. Reply STOP to opt out.`;
}

export function followupText(cfg, booking, step) {
  if (step <= 2) return `Hi ${first(booking.parent_name)}, thanks for visiting ${cfg.shop_name}! Any questions about enrolling I can answer? Reply STOP to opt out.`;
  return `Hi ${first(booking.parent_name)}, checking in from ${cfg.shop_name}. If you'd like to talk about enrollment or a start date, reply here and I'll connect you with ${cfg.center?.director_name || 'the director'}. Reply STOP to opt out.`;
}

export function reviewText(cfg, booking) {
  const link = cfg.automations?.google_review_link;
  return `Hi ${first(booking.parent_name)}, thank you for choosing ${cfg.shop_name}! If you have a minute, a Google review helps other families find us${link ? `: ${link}` : '.'} Reply STOP to opt out.`;
}
