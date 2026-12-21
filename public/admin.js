(() => {
  const $$ = (s) => [...document.querySelectorAll(s)];

  // Confirm dangerous actions
  $$('[data-confirm]').forEach((el) => el.addEventListener('click', (e) => { if (!confirm(el.dataset.confirm)) { e.preventDefault(); e.stopImmediatePropagation(); } }));

  // Range sliders show their value
  $$('input[type="range"][data-out]').forEach((r) => r.addEventListener('input', () => { r.nextElementSibling.textContent = Number(r.value).toFixed(1); }));

  // Run now: call the tick endpoint repeatedly, showing progress, until the run settles.
  const status = document.getElementById('run-status');
  const line = document.getElementById('run-line');
  const logEl = document.getElementById('run-log');
  const render = (r) => {
    const stages = ['fetch', 'embed', 'rerank', 'classics', 'summarize', 'weekly', 'deliver', 'done'];
    const idx = stages.indexOf(r.stage);
    $$('.stage').forEach((el) => {
      const i = stages.indexOf(el.dataset.stage);
      el.className = 'stage ' + (r.status === 'failed' && i === idx ? 'err' : i < idx || r.status === 'done' ? 'ok' : i === idx ? 'now' : '');
    });
    const s = r.stats || {};
    line.textContent = `Status: ${r.status} · stage: ${r.stage} · candidates: ${s.candidates ?? '–'} · picked: ${s.selected ?? '–'} · cost $${(r.cost || 0).toFixed(4)}${r.error ? ' · last error: ' + r.error : ''}${r.busy ? ' · (another tick is running)' : ''}`;
    if (r.log?.length) { logEl.hidden = false; logEl.textContent = r.log.map((l) => `${l.t.slice(11, 19)}  ${l.m}`).join('\n'); logEl.scrollTop = logEl.scrollHeight; }
  };
  $$('[data-run]').forEach((btn) => btn.addEventListener('click', async () => {
    $$('[data-run]').forEach((b) => (b.disabled = true));
    let mode = btn.dataset.run;
    const date = mode === 'backfill' ? document.getElementById('backfill-date').value : undefined;
    if (mode === 'backfill' && !date) { line.textContent = 'Pick a day first.'; $$('[data-run]').forEach((b) => (b.disabled = false)); return; }
    try {
      for (let i = 0; i < 60; i++) {
        const res = await fetch('/admin/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, date }) });
        const r = await res.json();
        if (!res.ok) { line.textContent = r.error || 'Request failed'; break; }
        render(r);
        mode = 'continue';
        if (['done', 'skipped', 'failed'].includes(r.status)) break;
        if (r.status === 'pending' && r.stats?.retryAt) {
          line.textContent += ` · waiting for arXiv, next automatic check at ${r.stats.retryAt.slice(11, 16)} UTC`;
          break;
        }
        if (r.busy) await new Promise((ok) => setTimeout(ok, 4000));
      }
    } finally {
      $$('[data-run]').forEach((b) => (b.disabled = false));
    }
  }));

  // Test delivery
  const out = document.getElementById('test-out');
  $$('[data-test]').forEach((btn) => btn.addEventListener('click', async () => {
    btn.disabled = true; out.textContent = 'Sending…';
    try {
      const res = await fetch('/admin/api/test/' + btn.dataset.test, { method: 'POST' });
      const r = await res.json();
      out.textContent = (r.ok ? '✓ ' : '✗ ') + r.message;
    } catch (e) { out.textContent = '✗ ' + e.message; }
    btn.disabled = false;
  }));
  void status;
})();
