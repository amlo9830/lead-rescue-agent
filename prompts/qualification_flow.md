# Qualification flow

Used by both web chat + Vapi voice agent. Same logic, different medium.

```
┌────────────────────────────────────────────────────────┐
│ GREETING                                               │
│ "Hi, [Shop] 24/7 line — what's going on today?"        │
└────────────────────────────────────────────────────────┘
                        ↓
┌────────────────────────────────────────────────────────┐
│ DETECT EMERGENCY KEYWORDS                              │
│ "no heat" + cold weather / "flood" / "leak" / "spark"  │
│ / "gas smell" / "no power" / "burst pipe"              │
└────────────────────────────────────────────────────────┘
            ↓ YES                           ↓ NO
┌──────────────────────────┐  ┌────────────────────────────┐
│ EMERGENCY BRANCH         │  │ STANDARD BRANCH             │
│ 1. Get address + ZIP     │  │ 1. What service? (install,  │
│ 2. Get phone             │  │    repair, maintenance)     │
│ 3. Alert dispatcher NOW  │  │ 2. Residential/commercial?  │
│ 4. Tell caller ETA range │  │ 3. Address + ZIP            │
└──────────────────────────┘  │ 4. Preferred time window    │
                              │ 5. Name + phone             │
                              │ 6. Offer Cal booking link   │
                              └────────────────────────────┘
                        ↓
┌────────────────────────────────────────────────────────┐
│ LOG LEAD                                                │
│ POST → lead DB (shop_slug, name, phone, address, type, │
│ urgency, preferred_time, raw_transcript)               │
└────────────────────────────────────────────────────────┘
                        ↓
┌────────────────────────────────────────────────────────┐
│ NOTIFY DISPATCHER                                       │
│ SMS + email → owner's configured contact               │
│ Include: summary, urgency tag, next-step               │
└────────────────────────────────────────────────────────┘
```

## Data captured per lead

```json
{
  "shop_slug": "acme-hvac",
  "name": "",
  "phone": "",
  "email": "",
  "address": "",
  "zip": "",
  "service_type": "install | repair | maintenance | quote",
  "system_type": "ac | heat | water_heater | drain | panel | other",
  "residential_commercial": "residential | commercial",
  "urgency": "emergency | same_day | this_week | scheduled",
  "preferred_window": "",
  "raw_transcript": "",
  "created_at": "ISO8601"
}
```

## Escalation matrix

| Urgency | Action |
|---------|--------|
| `emergency` | Voice warm-transfer to dispatcher + email within 60 sec |
| `same_day` | Email + push to dispatcher within 5 min |
| `this_week` | Email summary, no interrupt |
| `scheduled` | Calendar invite to owner, no interrupt |
