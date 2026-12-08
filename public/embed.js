// widget/embed.js
// Drop-in script. One tag on client site:
//   <script src="https://your-deployment.example.com/embed.js"
//           data-slug="acme-hvac"
//           data-shop="Acme HVAC"></script>
// Optional: data-api overrides default, data-accent overrides brand color.
//
// Renders floating chat bubble → panel with Claude-backed qualification bot.

(function () {
  const script = document.currentScript;
  const slug = script?.dataset?.slug;
  const scriptOrigin = (() => {
    try { return new URL(script.src).origin; } catch { return null; }
  })();
  const api = script?.dataset?.api || scriptOrigin || 'https://agent-47-chatbot.vercel.app';
  const shopName = script?.dataset?.shop || 'our team';
  const accent = script?.dataset?.accent || '#0f172a';

  if (!slug) {
    console.warn('[ALO] missing data-slug');
    return;
  }

  const STORE_KEY = `alo_chat_${slug}`;
  const load = () => {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; }
    catch { return []; }
  };
  const save = (msgs) => localStorage.setItem(STORE_KEY, JSON.stringify(msgs.slice(-40)));

  let messages = load();
  let open = false;
  let sending = false;

  const css = `
    .alo-btn{position:fixed;bottom:20px;right:20px;z-index:999999;width:60px;height:60px;border-radius:50%;border:none;background:${accent};color:#fff;box-shadow:0 10px 25px rgba(0,0,0,.18);cursor:pointer;font-size:26px;transition:transform .15s}
    .alo-btn:hover{transform:scale(1.05)}
    .alo-panel{position:fixed;bottom:92px;right:20px;z-index:999999;width:360px;max-width:calc(100vw - 40px);height:520px;max-height:calc(100vh - 120px);background:#fff;border-radius:16px;box-shadow:0 20px 50px rgba(0,0,0,.2);display:none;flex-direction:column;overflow:hidden;font-family:system-ui,-apple-system,Segoe UI,sans-serif}
    .alo-panel.open{display:flex}
    .alo-header{padding:14px 18px;background:${accent};color:#fff;font-weight:600;font-size:15px;display:flex;justify-content:space-between;align-items:center}
    .alo-close{background:none;border:none;color:#fff;font-size:22px;cursor:pointer;opacity:.7}
    .alo-close:hover{opacity:1}
    .alo-body{flex:1;overflow-y:auto;padding:16px;background:#f8fafc;display:flex;flex-direction:column;gap:10px}
    .alo-msg{max-width:80%;padding:9px 13px;border-radius:14px;font-size:14px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}
    .alo-msg.user{align-self:flex-end;background:${accent};color:#fff;border-bottom-right-radius:4px}
    .alo-msg.bot{align-self:flex-start;background:#fff;color:#0f172a;border:1px solid #e2e8f0;border-bottom-left-radius:4px}
    .alo-msg.typing{color:#64748b;font-style:italic}
    .alo-form{display:flex;border-top:1px solid #e2e8f0;background:#fff}
    .alo-input{flex:1;border:none;padding:14px;font-size:14px;outline:none;font-family:inherit}
    .alo-send{background:${accent};color:#fff;border:none;padding:0 18px;cursor:pointer;font-weight:600;font-size:14px}
    .alo-send:disabled{opacity:.5;cursor:not-allowed}
    .alo-footer{text-align:center;padding:6px;font-size:11px;color:#94a3b8;background:#fff;border-top:1px solid #f1f5f9}
  `;

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  const btn = document.createElement('button');
  btn.className = 'alo-btn';
  btn.setAttribute('aria-label', 'Open chat');
  btn.innerHTML = '&#128172;';
  document.body.appendChild(btn);

  const panel = document.createElement('div');
  panel.className = 'alo-panel';
  panel.innerHTML = `
    <div class="alo-header">
      <span>${escapeHtml(shopName)} · 24/7 Assistant</span>
      <button class="alo-close" aria-label="Close">&times;</button>
    </div>
    <div class="alo-body" id="alo-body"></div>
    <form class="alo-form" id="alo-form">
      <input class="alo-input" id="alo-input" placeholder="Describe your issue..." autocomplete="off" />
      <button class="alo-send" type="submit" id="alo-send">Send</button>
    </form>
    <div class="alo-footer">Powered by ALO Intelligence</div>
  `;
  document.body.appendChild(panel);

  const body = panel.querySelector('#alo-body');
  const form = panel.querySelector('#alo-form');
  const input = panel.querySelector('#alo-input');
  const sendBtn = panel.querySelector('#alo-send');

  btn.addEventListener('click', () => toggle(true));
  panel.querySelector('.alo-close').addEventListener('click', () => toggle(false));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || sending) return;
    input.value = '';
    push('user', text);
    await sendToApi();
  });

  function toggle(on) {
    open = on;
    panel.classList.toggle('open', open);
    if (open) {
      if (messages.length === 0) {
        push('bot', `Hi, ${shopName} 24/7 line — what's going on today?`);
      }
      input.focus();
    }
  }

  function push(role, content) {
    messages.push({ role, content });
    save(messages);
    render();
  }

  function render() {
    body.innerHTML = '';
    for (const m of messages) {
      const el = document.createElement('div');
      el.className = `alo-msg ${m.role === 'user' ? 'user' : 'bot'}`;
      el.textContent = m.content;
      body.appendChild(el);
    }
    body.scrollTop = body.scrollHeight;
  }

  async function sendToApi() {
    sending = true;
    sendBtn.disabled = true;
    const typing = document.createElement('div');
    typing.className = 'alo-msg bot typing';
    typing.textContent = '...';
    body.appendChild(typing);
    body.scrollTop = body.scrollHeight;

    try {
      const payload = {
        messages: messages.map(m => ({
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
        })),
      };
      const r = await fetch(`${api}/api/chat/${encodeURIComponent(slug)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await r.json();
      typing.remove();
      if (data?.reply) push('bot', data.reply);
      else push('bot', 'Sorry, something went wrong. Try again or call us directly.');
    } catch (err) {
      typing.remove();
      push('bot', 'Connection issue. Try again in a moment.');
      console.error('[ALO]', err);
    } finally {
      sending = false;
      sendBtn.disabled = false;
      input.focus();
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }
})();
