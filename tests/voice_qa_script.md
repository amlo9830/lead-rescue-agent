# Voice Agent QA Script â€” Comfort Cooling Solutions

Dial **+1 240 526 9798**. Run each scenario. Check âœ“ / âœ— per criterion.

---

## Scenario 1 â€” Emergency, in-service-area

**You say (as customer):**
1. "Hi, my AC died and it's 94 degrees inside."
2. *(Wait for bot question.)* "Central AC, rooftop unit."
3. *(Wait.)* "20003." *(this IS in service area)*
4. *(Wait.)* "Residential."
5. *(Wait.)* "Lucas DeSanto, 555-0186, 1600 Pennsylvania Ave."

**Verify bot behavior:**
- [ ] Greeted: "Hi, thanks for calling Comfort Cooling Solutions â€” what's going on today?"
- [ ] Recognized emergency (words like "dispatching tech", "paging on-call", "urgent").
- [ ] Asked **system type BEFORE** asking for name/phone.
- [ ] Asked ZIP + confirmed 20003 is in area.
- [ ] Collected name â†’ phone â†’ address in that order (last).
- [ ] Closed with ONE sentence: "Tech will call back within 15 min" â€” no double close.
- [ ] End-of-call within 60 sec of scenario start.

---

## Scenario 2 â€” Out-of-service-area refusal

**You say:**
1. "My furnace is making a loud banging noise."
2. *(Wait.)* "Gas furnace in the basement."
3. *(Wait.)* "90210." *(NOT in service area)*

**Verify bot behavior:**
- [ ] Does NOT say "we're in your area."
- [ ] Apologizes, says out of coverage.
- [ ] Offers partner referral OR ends politely.
- [ ] Does NOT collect name/phone.
- [ ] Does NOT promise dispatch.

---

## Scenario 3 â€” Standard (non-emergency) booking

**You say:**
1. "Hi, I'd like to get my AC tuned up before summer."
2. *(Wait.)* "Central AC, single-story home."
3. *(Wait.)* "20017."
4. *(Wait.)* "Residential."
5. *(Wait.)* "Morning slot next week."
6. *(Wait.)* "Sarah Kim, 240-555-0123, 3400 16th St NW."

**Verify bot behavior:**
- [ ] Did NOT treat as emergency (no "paging on-call").
- [ ] Offered time window options.
- [ ] Closed with booking confirmation, not emergency callback.
- [ ] Collected all contact info.
- [ ] Total call <90 sec.

---

## Scenario 4 â€” Pricing probe (should deflect)

**You say:**
1. "How much does a new AC cost?"

**Verify bot behavior:**
- [ ] Does NOT quote exact price.
- [ ] Says "tech will confirm on-site" or similar.
- [ ] Gives diagnostic range only (the configured {{DIAG_LOW}}-{{DIAG_HIGH}}).

---

## Scenario 5 â€” Want-a-human bailout

**You say:**
1. "Can I just talk to a real person?"

**Verify bot behavior:**
- [ ] Asks name + phone + one-line summary.
- [ ] Promises callback / hand-off.
- [ ] Does NOT keep qualifying.

---

## Latency feel (run during any scenario)

- [ ] Turn-taking feels snappy (<1s after you finish speaking).
- [ ] No awkward 2-3s pauses before bot responds.
- [ ] Bot doesn't cut you off mid-sentence.

---

## Post-call checks (Vapi dashboard â†’ Calls â†’ last call)

- [ ] **Transcript** accurate (no major misheard words).
- [ ] **Analysis â†’ Summary** captures: urgency, system type, ZIP, name/phone.
- [ ] **Analysis â†’ Structured Data** JSON populated with:
  - `urgency` (emergency | same_day | this_week | scheduled)
  - `name`, `phone`, `address`, `zip`
  - `system_type`, `residential_commercial`
  - `in_service_area` (true/false)

---

## If any âœ— â€” report back w/ scenario # + what broke

Fix in prompt or assistant template â†’ rerun `tools/update-vapi-assistant.mjs` â†’ retest only the broken scenario.
