(() => {
  const d = document.documentElement;
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const store = (k, v) => { try { v === undefined ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
  const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };

  // Language
  const syncLang = () => $$('[data-set-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.setLang === d.dataset.lang)));
  $$('[data-set-lang]').forEach((b) => b.addEventListener('click', () => { d.dataset.lang = b.dataset.setLang; store('lang', b.dataset.setLang); syncLang(); }));
  syncLang();

  // Theme: auto → dark → light → auto
  $$('[data-toggle-theme]').forEach((b) => b.addEventListener('click', () => {
    const dark = d.dataset.theme === 'dark' || (d.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = dark ? 'light' : 'dark';
    d.dataset.theme = next; store('theme', next);
  }));

  // Read tracking: a card counts as read once its explanation is opened or a link is followed.
  const readSet = new Set(JSON.parse(read('read') || '[]'));
  const markRead = (id) => { if (!id || readSet.has(id)) return; readSet.add(id); store('read', JSON.stringify([...readSet].slice(-2000))); };
  const cards = $$('.card');
  cards.forEach((c) => {
    if (readSet.has(c.dataset.id) && !document.body.querySelector('.paper-page')) c.classList.add('is-read');
    c.addEventListener('toggle', (e) => { if (e.target.open) markRead(c.dataset.id); }, true);
    c.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => markRead(c.dataset.id)));
  });

  // Feed tools
  const expand = document.querySelector('[data-expand-all]');
  expand?.addEventListener('click', () => {
    const open = expand.dataset.open !== '1';
    $$('.card details.explain').forEach((x) => { x.open = open; });
    expand.dataset.open = open ? '1' : '0';
    expand.textContent = open ? 'Collapse all' : 'Expand all';
  });
  const hide = document.querySelector('[data-hide-read]');
  if (hide) {
    const apply = (on) => { document.body.classList.toggle('hide-read', on); hide.textContent = on ? 'Show read' : 'Hide read'; };
    apply(read('hideRead') === '1');
    hide.addEventListener('click', () => { const on = !document.body.classList.contains('hide-read'); store('hideRead', on ? '1' : '0'); apply(on); });
  }

  // Share
  $$('[data-share]').forEach((b) => b.addEventListener('click', async () => {
    const url = new URL(b.dataset.share, location.origin).toString();
    const title = b.closest('.card')?.querySelector('.card-title')?.textContent || document.title;
    try {
      if (navigator.share) await navigator.share({ title, url });
      else { await navigator.clipboard.writeText(url); b.textContent = 'Link copied'; setTimeout(() => (b.textContent = 'Share'), 1500); }
    } catch {}
  }));

  // Keyboard: j/k move, o open arXiv, e toggle explanation, Enter open paper
  let idx = -1;
  const focus = (i) => {
    const visible = cards.filter((c) => c.offsetParent !== null);
    if (!visible.length) return;
    idx = Math.max(0, Math.min(visible.length - 1, i));
    cards.forEach((c) => c.classList.remove('kb'));
    const c = visible[idx];
    c.classList.add('kb'); c.focus({ preventScroll: true });
    c.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
    const visible = cards.filter((c) => c.offsetParent !== null);
    const cur = visible[idx];
    if (e.key === 'j') focus(idx + 1);
    else if (e.key === 'k') focus(idx - 1);
    else if (e.key === 'o' && cur) { markRead(cur.dataset.id); window.open(cur.querySelector('[data-open]').href, '_blank', 'noopener'); }
    else if (e.key === 'e' && cur) { const x = cur.querySelector('details.explain'); if (x) x.open = !x.open; }
    else if (e.key === 'Enter' && cur && document.activeElement === cur) location.href = cur.querySelector('.card-title a').href;
    else return;
    e.preventDefault();
  });

  // Owner feedback
  $$('[data-fb]').forEach((g) => g.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-signal]');
    if (!btn) return;
    const res = await fetch('/admin/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: g.dataset.fb, signal: Number(btn.dataset.signal) }) });
    if (!res.ok) return;
    const { signal } = await res.json();
    g.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.signal) === signal));
  }));

  // On-demand Persian: generate once, then swap the card (or briefing) in place.
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-fa-gen]');
    if (!btn) return;
    const box = btn.closest('.card, .weekly-banner');
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = 'در حال ترجمه…';
    try {
      const res = await fetch(btn.dataset.faGen, { method: 'POST' });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'failed');
      const tpl = document.createElement('template');
      tpl.innerHTML = (await res.text()).trim();
      const fresh = tpl.content.firstElementChild;
      if (d.dataset.lang === 'en') fresh.classList.add('show-fa');
      box.replaceWith(fresh);
    } catch (err) {
      btn.disabled = false;
      btn.textContent = label;
      btn.title = String(err.message || err);
      alert('Persian version unavailable: ' + (err.message || err));
    }
  });

  // Hide figures that fail to load instead of showing a broken image.
  $$('.card-fig img').forEach((img) => {
    const drop = () => img.closest('.card-fig')?.remove();
    if (img.complete && img.naturalWidth === 0) drop();
    else img.addEventListener('error', drop);
  });

  // Offline support
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
