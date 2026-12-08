// public/reviews.js — ALO Intelligence Google-Reviews widget.
// Drop one tag on any client site:
//   <div id="alo-reviews"></div>
//   <script src="https://agent-47-chatbot.vercel.app/reviews.js"
//           data-place-id="ChIJ..."          (required: Google Place ID)
//           data-theme="light"               (light | dark, default light)
//           data-layout="grid"               (grid | list, default grid)
//           data-max="6"                     (max reviews shown, default 6)
//           data-min-rating="4"              (hide reviews below N stars, default 0)
//           data-accent="#111111"            (header/star accent, default ALO ink)
//           data-target="#alo-reviews"></script>  (optional mount selector)
//
// Renders inside a Shadow root so client-site CSS can't touch it. Reviews are
// fetched from ALO's cached proxy — no Google key on the client.

(function () {
  const script = document.currentScript;
  const d = script ? script.dataset : {};

  const placeId = (d.placeId || '').trim();
  if (!placeId) { console.warn('[ALO reviews] missing data-place-id'); return; }

  const apiBase = (() => {
    if (d.api) return d.api.replace(/\/$/, '');
    try { return new URL(script.src).origin; } catch { return 'https://agent-47-chatbot.vercel.app'; }
  })();

  const theme = d.theme === 'dark' ? 'dark' : 'light';
  const layout = ['list', 'row', 'carousel'].includes(d.layout) ? d.layout : 'grid';
  const maxReviews = Math.max(1, Math.min(12, parseInt(d.max, 10) || 6));
  const minRating = Math.max(0, Math.min(5, parseInt(d.minRating, 10) || 0));
  const accent = d.accent || '#111111';

  // Mount point: explicit target, else #alo-reviews, else inject after script.
  const mount = (() => {
    if (d.target) { const el = document.querySelector(d.target); if (el) return el; }
    const byId = document.getElementById('alo-reviews');
    if (byId) return byId;
    const div = document.createElement('div');
    script.parentNode.insertBefore(div, script.nextSibling);
    return div;
  })();

  const host = document.createElement('div');
  mount.appendChild(host);
  const root = host.attachShadow({ mode: 'open' });

  const C = theme === 'dark'
    ? { bg: 'transparent', card: '#111111', cardLine: '#262626', text: '#ffffff',
        muted: 'rgba(255,255,255,.62)', star: '#e7c14b', starOff: '#3a3a3a' }
    : { bg: 'transparent', card: '#ffffff', cardLine: '#e5e5e5', text: '#0a0a0a',
        muted: '#525252', star: '#e7b400', starOff: '#dcdcdc' };

  root.innerHTML = `
    <style>
      :host{ all: initial; }
      *{ box-sizing:border-box; margin:0; padding:0; }
      .alo-rw{
        font-family:'Inter',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
        color:${C.text}; background:${C.bg}; line-height:1.5;
        -webkit-font-smoothing:antialiased; container-type:inline-size;
      }
      .alo-rw__head{
        display:flex; align-items:center; gap:14px; flex-wrap:wrap;
        padding-bottom:18px; margin-bottom:20px;
        border-bottom:1px solid ${C.cardLine};
      }
      .alo-rw__g{ width:34px; height:34px; flex:0 0 auto; }
      .alo-rw__hmeta{ display:flex; flex-direction:column; gap:2px; }
      .alo-rw__score{ display:flex; align-items:baseline; gap:8px; }
      .alo-rw__num{ font-size:1.6rem; font-weight:800; letter-spacing:-.02em; }
      .alo-rw__stars{ display:inline-flex; gap:1px; }
      .alo-rw__sub{
        font-family:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;
        font-size:.72rem; letter-spacing:.02em; color:${C.muted};
      }
      .alo-rw__sub a{ color:inherit; text-decoration:underline; }
      .alo-rw__cta{
        margin-left:auto; align-self:center; font-size:.8rem; font-weight:600;
        text-decoration:none; color:${C.text}; border:1px solid ${C.cardLine};
        padding:9px 16px; border-radius:999px; transition:transform .12s ease, border-color .12s ease; white-space:nowrap;
      }
      .alo-rw__cta:hover{ transform:translateY(-1px); border-color:${accent}; }
      .alo-rw__grid{ display:grid; gap:14px; }
      .alo-rw__grid[data-layout="grid"]{ grid-template-columns:repeat(auto-fill,minmax(260px,1fr)); }
      .alo-rw__grid[data-layout="list"]{ grid-template-columns:1fr; }
      /* row: single horizontal track, scroll-snap, tidy scrollbar */
      .alo-rw__grid[data-layout="row"]{
        display:flex; gap:14px; overflow-x:auto; padding:2px 2px 14px; margin:0 -2px;
        scroll-snap-type:x proximity; -webkit-overflow-scrolling:touch;
        scrollbar-width:thin; scrollbar-color:${C.cardLine} transparent;
      }
      .alo-rw__grid[data-layout="row"]::-webkit-scrollbar{ height:6px; }
      .alo-rw__grid[data-layout="row"]::-webkit-scrollbar-thumb{ background:${C.cardLine}; border-radius:99px; }
      .alo-rw__grid[data-layout="row"]::-webkit-scrollbar-track{ background:transparent; }
      .alo-rw__grid[data-layout="row"] .alo-rw__card{ flex:0 0 300px; max-width:300px; scroll-snap-align:start; }
      @container (max-width:380px){ .alo-rw__grid[data-layout="row"] .alo-rw__card{ flex-basis:84%; max-width:84%; } }
      /* carousel: single track, arrows + dots + autoplay, no visible scrollbar */
      .alo-rw__carwrap{ position:relative; }
      .alo-rw__track{
        display:flex; gap:14px; overflow-x:auto; scroll-snap-type:x mandatory;
        scroll-behavior:smooth; -webkit-overflow-scrolling:touch; padding:2px; scrollbar-width:none;
      }
      .alo-rw__track::-webkit-scrollbar{ display:none; }
      .alo-rw__track .alo-rw__card{ flex:0 0 320px; max-width:320px; scroll-snap-align:start; }
      @container (max-width:400px){ .alo-rw__track .alo-rw__card{ flex-basis:86%; max-width:86%; } }
      .alo-rw__nav{
        position:absolute; top:50%; transform:translateY(-50%); z-index:2;
        width:38px; height:38px; border-radius:50%; border:1px solid ${C.cardLine};
        background:${C.card}; color:${C.text}; cursor:pointer; display:flex; align-items:center; justify-content:center;
        box-shadow:0 4px 14px rgba(0,0,0,.14); transition:transform .12s ease, opacity .2s ease;
        font-size:20px; line-height:0; padding:0 0 3px;
      }
      .alo-rw__nav:hover{ transform:translateY(-50%) scale(1.08); border-color:${accent}; }
      .alo-rw__nav[disabled]{ opacity:0; pointer-events:none; }
      .alo-rw__nav.prev{ left:-8px; } .alo-rw__nav.next{ right:-8px; }
      @container (max-width:560px){ .alo-rw__nav{ display:none; } }
      .alo-rw__dots{ display:flex; gap:7px; justify-content:center; margin-top:16px; }
      .alo-rw__dot{ width:7px; height:7px; border-radius:99px; border:none; padding:0; cursor:pointer;
        background:${C.starOff}; transition:background .2s ease, width .2s ease; }
      .alo-rw__dot.active{ background:${accent}; width:20px; }
      .alo-rw__card{
        background:${C.card}; border:1px solid ${C.cardLine}; border-radius:16px;
        padding:18px; display:flex; flex-direction:column; gap:10px;
      }
      .alo-rw__top{ display:flex; align-items:center; gap:11px; }
      .alo-rw__av{
        width:40px; height:40px; border-radius:50%; flex:0 0 auto; object-fit:cover;
        background:${accent}; color:#fff; display:flex; align-items:center; justify-content:center;
        font-weight:700; font-size:.95rem; text-transform:uppercase;
      }
      .alo-rw__who{ display:flex; flex-direction:column; gap:1px; min-width:0; }
      .alo-rw__name{ font-weight:600; font-size:.92rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
      .alo-rw__when{ font-size:.72rem; color:${C.muted}; }
      .alo-rw__cardstars{ display:inline-flex; gap:1px; }
      .alo-rw__text{ font-size:.9rem; color:${C.text}; opacity:.92; }
      .alo-rw__text.clamp{ display:-webkit-box; -webkit-line-clamp:6; -webkit-box-orient:vertical; overflow:hidden; }
      .alo-rw__more{
        align-self:flex-start; background:none; border:none; cursor:pointer; padding:0;
        font:inherit; font-size:.8rem; font-weight:600; color:${C.muted}; text-decoration:underline;
      }
      .alo-rw__skel{ height:150px; border-radius:16px; background:
        linear-gradient(90deg, ${C.cardLine} 25%, ${theme==='dark'?'#1c1c1c':'#f0f0f0'} 37%, ${C.cardLine} 63%);
        background-size:400% 100%; animation:alo-sh 1.4s ease infinite; }
      @keyframes alo-sh{ 0%{background-position:100% 0} 100%{background-position:-100% 0} }
      .alo-rw__err{ font-size:.85rem; color:${C.muted}; padding:8px 0; }
      svg.alo-star{ width:16px; height:16px; display:block; }
    </style>
    <div class="alo-rw" part="widget"></div>
  `;

  const wrap = root.querySelector('.alo-rw');

  const STAR = (on) =>
    `<svg class="alo-star" viewBox="0 0 24 24" aria-hidden="true">
       <path d="M12 17.3l-6.16 3.7 1.64-7.03L2 9.24l7.19-.61L12 2l2.81 6.63 7.19.61-5.48 4.73 1.64 7.03z"
         fill="${on ? C.star : C.starOff}"/></svg>`;
  const stars = (n) => { let s = ''; for (let i = 1; i <= 5; i++) s += STAR(i <= Math.round(n)); return s; };
  const esc = (str) => String(str).replace(/[&<>"]/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

  function skeleton() {
    wrap.innerHTML = `<div class="alo-rw__grid" data-layout="${layout}">${
      Array.from({ length: Math.min(3, maxReviews) }, () => '<div class="alo-rw__skel"></div>').join('')
    }</div>`;
  }

  function render(data) {
    let revs = (data.reviews || []).filter((r) => r.rating >= minRating);
    revs = revs.slice(0, maxReviews);

    if (!data.rating && revs.length === 0) {
      wrap.innerHTML = `<div class="alo-rw__err">No reviews to display yet.</div>`;
      return;
    }

    const writeUrl = data.url || `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;
    const ratingTxt = data.rating ? data.rating.toFixed(1) : '—';
    const head = `
      <div class="alo-rw__head">
        <svg class="alo-rw__g" viewBox="0 0 48 48" aria-hidden="true">
          <path fill="#4285F4" d="M45.12 24.5c0-1.56-.14-3.06-.4-4.5H24v8.51h11.84c-.51 2.75-2.06 5.08-4.39 6.64v5.52h7.11c4.16-3.83 6.56-9.47 6.56-16.17z"/>
          <path fill="#34A853" d="M24 46c5.94 0 10.92-1.97 14.56-5.33l-7.11-5.52c-1.97 1.32-4.49 2.1-7.45 2.1-5.73 0-10.58-3.87-12.31-9.07H4.34v5.7C7.96 41.07 15.4 46 24 46z"/>
          <path fill="#FBBC05" d="M11.69 28.18C11.25 26.86 11 25.45 11 24s.25-2.86.69-4.18v-5.7H4.34C2.85 17.09 2 20.45 2 24s.85 6.91 2.34 9.88l7.35-5.7z"/>
          <path fill="#EA4335" d="M24 10.75c3.23 0 6.13 1.11 8.41 3.29l6.31-6.31C34.91 4.18 29.93 2 24 2 15.4 2 7.96 6.93 4.34 14.12l7.35 5.7c1.73-5.2 6.58-9.07 12.31-9.07z"/>
        </svg>
        <div class="alo-rw__hmeta">
          <div class="alo-rw__score">
            <span class="alo-rw__num">${ratingTxt}</span>
            <span class="alo-rw__stars">${stars(data.rating || 0)}</span>
          </div>
          <span class="alo-rw__sub">${data.total || 0} Google reviews</span>
        </div>
        <a class="alo-rw__cta" href="${esc(writeUrl)}" target="_blank" rel="noopener">Review us</a>
      </div>`;

    const cards = revs.map((r) => {
      const initial = (r.author || '?').trim().charAt(0) || 'G';
      const av = r.photo
        ? `<img class="alo-rw__av" src="${esc(r.photo)}" alt="" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'alo-rw__av',textContent:'${esc(initial)}'}))">`
        : `<div class="alo-rw__av">${esc(initial)}</div>`;
      const long = (r.text || '').length > 240;
      return `
        <div class="alo-rw__card">
          <div class="alo-rw__top">
            ${av}
            <div class="alo-rw__who">
              <span class="alo-rw__name">${esc(r.author)}</span>
              <span class="alo-rw__when">${esc(r.relative)}</span>
            </div>
          </div>
          <span class="alo-rw__cardstars">${stars(r.rating)}</span>
          <div class="alo-rw__text ${long ? 'clamp' : ''}">${esc(r.text)}</div>
          ${long ? '<button class="alo-rw__more" type="button">Read more</button>' : ''}
        </div>`;
    }).join('');

    if (layout === 'carousel') {
      const dots = revs.map((_, i) => `<button class="alo-rw__dot" type="button" aria-label="Go to review ${i + 1}"></button>`).join('');
      wrap.innerHTML = head + `
        <div class="alo-rw__carwrap">
          <button class="alo-rw__nav prev" type="button" aria-label="Previous reviews">&#8249;</button>
          <div class="alo-rw__track">${cards}</div>
          <button class="alo-rw__nav next" type="button" aria-label="More reviews">&#8250;</button>
        </div>
        <div class="alo-rw__dots">${dots}</div>`;
    } else {
      wrap.innerHTML = head + `<div class="alo-rw__grid" data-layout="${layout}">${cards}</div>`;
    }

    wrap.querySelectorAll('.alo-rw__more').forEach((btn) => {
      btn.addEventListener('click', () => {
        const txt = btn.previousElementSibling;
        txt.classList.remove('clamp');
        btn.remove();
      });
    });

    if (layout === 'carousel') wireCarousel();
  }

  function wireCarousel() {
    const track = wrap.querySelector('.alo-rw__track');
    const prev = wrap.querySelector('.alo-rw__nav.prev');
    const next = wrap.querySelector('.alo-rw__nav.next');
    const dots = Array.from(wrap.querySelectorAll('.alo-rw__dot'));
    const cards = Array.from(track ? track.children : []);
    if (!track || cards.length === 0) return;

    const step = () => cards[0].getBoundingClientRect().width + 14; // card width + gap
    const maxScroll = () => track.scrollWidth - track.clientWidth;
    const lastIdx = () => cards.length - 1;
    const curIdx = () => Math.round(track.scrollLeft / step());

    function go(i) {
      i = Math.max(0, Math.min(lastIdx(), i));
      track.scrollTo({ left: Math.min(i * step(), maxScroll()), behavior: 'smooth' });
    }
    function sync() {
      const i = curIdx();
      dots.forEach((d, k) => d.classList.toggle('active', k === i));
      const atStart = track.scrollLeft <= 2;
      const atEnd = track.scrollLeft >= maxScroll() - 2;
      if (prev) prev.disabled = atStart;
      if (next) next.disabled = atEnd;
    }

    if (prev) prev.addEventListener('click', () => go(curIdx() - 1));
    if (next) next.addEventListener('click', () => go(curIdx() + 1));
    dots.forEach((d, k) => d.addEventListener('click', () => go(k)));
    let raf = 0;
    track.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(sync); }, { passive: true });
    sync();

    // Autoplay: advance every 4.5s, loop, pause on hover/focus/touch. Respect reduced-motion.
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || cards.length < 2) return;
    let timer = null;
    const tick = () => { const i = curIdx(); go(track.scrollLeft >= maxScroll() - 2 ? 0 : i + 1); };
    const start = () => { if (!timer) timer = setInterval(tick, 4500); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    wrap.addEventListener('mouseenter', stop);
    wrap.addEventListener('mouseleave', start);
    wrap.addEventListener('focusin', stop);
    wrap.addEventListener('touchstart', stop, { passive: true });
    start();
  }

  skeleton();
  fetch(`${apiBase}/api/reviews?place_id=${encodeURIComponent(placeId)}`)
    .then((r) => r.ok ? r.json() : Promise.reject(new Error('http_' + r.status)))
    .then(render)
    .catch(() => { wrap.innerHTML = `<div class="alo-rw__err">Reviews are temporarily unavailable.</div>`; });
})();
