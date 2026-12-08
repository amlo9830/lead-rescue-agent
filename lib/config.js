import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Slugs are client identifiers; only lowercase letters, digits, and hyphens.
// This guard blocks path traversal (e.g. "../../etc/foo") before any fs read.
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function loadConfig(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    const err = new Error('invalid_slug');
    err.status = 400;
    throw err;
  }
  const path = join(process.cwd(), 'config', `${slug}.json`);
  return JSON.parse(readFileSync(path, 'utf-8'));
}

export function loadSystemPrompt(slug, cfgIn) {
  const cfg = cfgIn || loadConfig(slug);
  // vertical picks the prompt file; default hvac keeps every existing client unchanged
  const vertical = /^[a-z]+$/.test(cfg.vertical || '') ? cfg.vertical : 'hvac';
  const base = readFileSync(join(process.cwd(), 'prompts', `${vertical}_system_prompt.md`), 'utf-8');
  let out = base
    .replaceAll('{{SHOP_NAME}}', cfg.shop_name)
    .replaceAll('{{REGION}}', cfg.region || 'our service area')
    .replaceAll('{{SERVICES}}', (cfg.services || []).join(', '))
    .replaceAll('{{SERVICE_AREA}}', (cfg.service_area || []).join(', '))
    .replaceAll('{{HOURS}}', cfg.hours || '');
  // daycare agent fields: any {{KEY}} matching an uppercased cfg.center key is filled
  for (const [k, v] of Object.entries(cfg.center || {})) {
    out = out.replaceAll(`{{${k.toUpperCase()}}}`, Array.isArray(v) ? v.join('; ') : String(v));
  }
  out = out.replaceAll('{{AGENT_NAME}}', cfg.agent_name || 'the virtual assistant');
  return out;
}
