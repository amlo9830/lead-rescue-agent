// GET /api/cron/jobs: daily Vercel cron: sends due reminders, follow-ups, review requests.
// Vercel sends `Authorization: Bearer $CRON_SECRET`; anything else is refused.
import { loadConfig } from '../../lib/config.js';
import { getStore } from '../../lib/store.js';
import { twilioSender } from '../../lib/sms.js';
import { runDueJobs } from '../../lib/jobs.js';

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).end();
  const results = await runDueJobs({
    store: await getStore(), now: () => Date.now(), sendSms: twilioSender(), loadCfg: loadConfig,
  });
  res.json({ ran: results.length, results });
}
