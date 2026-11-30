const $ = (id) => document.getElementById(id);
// Everything from the data file goes in through textContent, never innerHTML.
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const stamp = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const num = (x, d = 0) => x.toLocaleString('en-US', { maximumFractionDigits: d });
const money = (x) => (x >= 1e9 ? `$${num(x / 1e9, 2)}B` : x >= 1e6 ? `$${num(x / 1e6, 1)}M` : x >= 1e4 ? `$${num(x / 1e3, 0)}K` : '$' + num(x, x < 100 ? 2 : 0));
const link = (text, href) => {
  const a = el('a', text);
  a.href = href;
  a.rel = 'noopener nofollow';
  a.target = '_blank';
  return a;
};

// US stock market hours: 9:30-16:00 New York time on weekdays. Holidays are not accounted for.
function marketOpen(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now).map((x) => [x.type, x.value]));
  const mins = +p.hour * 60 + +p.minute;
  return !['Sat', 'Sun'].includes(p.weekday) && mins >= 570 && mins < 960;
}
const open = marketOpen();
$('status').textContent = open ? 'US market open' : 'US market closed';
$('status').classList.toggle('open', open);

function spark(hist) {
  const ys = hist.map((h) => h[1]);
  const lo = Math.min(...ys), span = Math.max(...ys) - lo || 1;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 84 24');
  svg.setAttribute('class', 'spark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Supply over the last ${hist.length} days`);
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  line.setAttribute('points', ys.map((y, i) => `${((i / (ys.length - 1)) * 82 + 1).toFixed(1)},${(22 - ((y - lo) / span) * 20).toFixed(1)}`).join(' '));
  svg.append(line);
  return svg;
}

function row(t) {
  const det = el('details'), sum = el('summary');
  let icon = el('span', null, 'noicon');
  if (t.icon.startsWith('https://metadata.coinbase.com/')) {
    icon = el('img');
    icon.src = t.icon;
    icon.alt = '';
    icon.loading = 'lazy';
    icon.width = icon.height = 28;
    icon.onerror = () => icon.replaceWith(el('span', null, 'noicon'));
  }
  const change = t.price
    ? el('span', `${t.chg24 > 0 ? '▲' : t.chg24 < 0 ? '▼' : ''} ${num(Math.abs(t.chg24), 1)}%`, `num ${t.chg24 > 0 ? 'up' : t.chg24 < 0 ? 'down' : 'none'}`)
    : el('span', '', 'num');
  if (t.price) change.setAttribute('aria-label', `${t.chg24 < 0 ? 'down' : 'up'} ${num(Math.abs(t.chg24), 1)} percent in 24 hours`);
  const chart = el('span', null, 'c-spark');
  if (t.hist.length >= 3) chart.append(spark(t.hist));
  sum.append(
    icon,
    el('span', t.symbol, 'sym'),
    el('span', t.name, 'co'),
    el('span', t.price ? '$' + t.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : t.supply ? 'no price' : 'not minted', `num ${t.price ? '' : 'none'}`),
    change,
    el('span', t.value ? money(t.value) : '', 'num c-value'),
    chart,
  );
  const body = el('div', null, 'body');
  body.append(el('p', t.brief), link(`Contract ${t.address}`, 'https://basescan.org/address/' + encodeURIComponent(t.address)));
  if (t.pool.startsWith('https://dexscreener.com/')) body.append(link('Deepest trading pool on DexScreener', t.pool));
  det.append(sum, body);
  return det;
}

fetch('data.json', { cache: 'no-cache' })
  .then((r) => {
    if (!r.ok) throw new Error(r.status);
    return r.json();
  })
  .then((d) => {
    const a = d.analysis;
    $('when').textContent = `${a ? 'Automated brief' : 'Latest brief'} · ${stamp(a ? a.written_at : d.generated_at)}`;
    const points = el('ul');
    points.append(...(a ? a.points : d.lead).map((s) => el('li', s)));
    $('lead').replaceChildren(...(a ? [el('p', a.headline, 'head')] : []), points);
    $('asof').textContent = `· as of ${stamp(d.generated_at)}`;

    $('stats').replaceChildren(
      ...[
        [money(d.totals.value), `value of the ${num(d.counts.valued)} stocks with a price`],
        [money(d.totals.vol24), 'traded on Base in 24 hours'],
        [num(d.counts.live), `of ${num(d.counts.registered)} stocks have tokens`],
        [num(d.counts.traded), 'have a quotable market price'],
      ].map(([n, l]) => {
        const s = el('div');
        s.append(el('dt', l), el('dd', n));
        return s;
      }),
    );

    if (a && (a.notes.length || a.steps.length)) {
      $('notes').replaceChildren(
        ...a.notes.map((n) => {
          const li = el('li'), text = el('span', n.text + ' ');
          if (n.source_url.startsWith('https://')) text.append(link('Source', n.source_url));
          li.append(el('span', n.symbol, 'sym'), text);
          return li;
        }),
      );
      $('steps').replaceChildren(...a.steps.map((s) => el('li', `${s.tool} ${Object.keys(s.input).length ? JSON.stringify(s.input) : ''}`)));
      $('analysis').hidden = false;
    }

    let shown = 8;
    const labels = { listed: 'New', supply: 'Supply', multiplier: 'Shares per token', pause: 'Paused', price: 'Price', gap: 'Price gap' };
    const feed = () => {
      $('feed').replaceChildren(
        ...d.events.slice(0, shown).map((e) => {
          const li = el('li'), when = el('span'), t = el('time', day(e.at));
          t.dateTime = e.at;
          when.append(el('span', labels[e.type] ?? e.type, 'tag'), t);
          li.append(when, el('span', e.text));
          return li;
        }),
      );
      $('more').hidden = shown >= d.events.length;
    };
    $('more').onclick = () => {
      shown += 20;
      feed();
    };
    feed();

    const sorts = {
      value: (x, y) => y.value - x.value,
      volume: (x, y) => y.vol24 - x.vol24,
      movers: (x, y) => Math.abs(y.chg24) - Math.abs(x.chg24),
      newest: (x, y) => (y.first_mint || '').localeCompare(x.first_mint || ''),
    };
    let cap = 25, sort = 'value';
    const list = () => {
      const q = $('q').value.trim().toLowerCase();
      const hit = d.tokens.filter((t) => !q || t.symbol.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)).sort(sorts[sort]);
      $('list').replaceChildren(...(hit.length ? hit.slice(0, cap).map(row) : [el('p', 'No tokenized stock matches that. Try a ticker like TSLA.', 'empty')]));
      $('all').hidden = hit.length <= cap;
      $('all').textContent = `Show all ${hit.length}`;
    };
    $('q').oninput = () => {
      cap = 25;
      list();
    };
    $('all').onclick = () => {
      cap = Infinity;
      list();
    };
    for (const b of document.querySelectorAll('[data-sort]'))
      b.onclick = () => {
        sort = b.dataset.sort;
        for (const o of document.querySelectorAll('[data-sort]')) o.setAttribute('aria-pressed', String(o === b));
        cap = 25;
        list();
      };
    list();
  })
  .catch(() => {
    $('lead').replaceChildren(el('p', 'The latest brief could not be loaded. Refresh in a moment.'));
  });
