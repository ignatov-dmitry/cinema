const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(page, url, cfg) {
  await page.goto(url, { waitUntil: 'networkidle2', timeout: cfg.timeout });
  await sleep(cfg.waitAfterLoad);
}

// Каждый скрапер возвращает [{ key, title, city?, url?, sessions: [{ date: 'YYYY-MM-DD', time, avail, place }] }]

async function movietaste(page, site, cfg) {
  await open(page, site.url, cfg);
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('#event .film-card')].map((c, i) => ({
      i,
      city: c.closest('[data-city-panel]')?.getAttribute('data-city-panel') || '',
      alt: (c.querySelector('img')?.getAttribute('alt') || '').replace(/^Постер фильма\s*/i, '').replace(/^[«"]|[»"]$/g, '').trim(),
    }))
  );
  if (!cards.length) throw new Error('блок #event не найден или пуст');

  const films = [];
  for (const card of cards) {
    await page.evaluate((i) => document.querySelectorAll('#event .film-card')[i].click(), card.i);
    await page.waitForSelector('.modal.open', { timeout: 10000 });
    await sleep(500);
    const info = await page.evaluate(() => {
      const m = document.querySelector('.modal.open');
      const sessions = [...m.querySelectorAll('.date-chip')]
        .filter((c) => !c.hidden)
        .map((c) => ({
          date: ((c.dataset.event || '').match(/(\d{4}-\d{2}-\d{2})$/) || [])[1],
          time: c.querySelector('.time')?.textContent.trim() || '',
          avail: c.querySelector('.avail')?.textContent.trim() || '',
        }))
        .filter((s) => s.date);
      return { title: m.querySelector('.modal-title')?.textContent.trim() || '', sessions };
    });
    await page.evaluate(() => {
      document.querySelectorAll('.modal.open').forEach((m) => {
        const x = m.querySelector('.modal-close');
        x ? x.click() : m.classList.remove('open');
      });
    });
    await page.waitForFunction(() => !document.querySelector('.modal.open'), { timeout: 5000 }).catch(() => {});
    await sleep(300);

    const title = info.title || card.alt;
    if (!title) throw new Error(`не удалось определить название карточки #${card.i}`);
    films.push({ key: `${card.city}|${title}`, title, city: card.city, sessions: info.sessions });
  }
  return films;
}

async function cinemer(page, site, cfg) {
  // Календарь cinemer — iframe с JSON API; открываем его напрямую, чтобы запросы шли с того же origin
  await open(page, 'https://tickets.cinemer.ru/calendar.php?parent_origin=' + encodeURIComponent('https://cinemer.ru'), cfg);
  const data = await page.evaluate(async (monthsAhead) => {
    const shows = [];
    let month = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date()).slice(0, 7);
    for (let i = 0; i < monthsAhead; i++) {
      const r = await fetch('api/calendar.php?month=' + month, { cache: 'no-store' });
      const d = await r.json();
      if (!d.ok || !Array.isArray(d.shows)) throw new Error('API cinemer вернул ошибку для месяца ' + month);
      shows.push(...d.shows);
      const [y, m] = month.split('-').map(Number);
      const next = new Date(Date.UTC(y, m, 1));
      month = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    return shows;
  }, cfg.monthsAhead || 6);

  const films = new Map();
  for (const s of data) {
    if (s.status && s.status !== 'active') continue;
    const key = String(s.film_id);
    if (!films.has(key)) films.set(key, { key, title: s.title, sessions: [] });
    films.get(key).sessions.push({
      date: s.session_date,
      time: String(s.session_time || '').slice(0, 5),
      avail: Number(s.available_tables) > 0 ? `свободно столов: ${s.available_tables}` : 'Мест нет',
      place: s.hall || s.venue || '',
    });
  }
  return [...films.values()];
}

async function filmdujour(page, site, cfg) {
  await open(page, site.url, cfg);
  const films = await page.evaluate(() => {
    const map = new Map();
    document.querySelectorAll('[data-cal-panel]').forEach((panel) => {
      const date = panel.getAttribute('data-cal-panel');
      panel.querySelectorAll('article.pick').forEach((a) => {
        const link = a.querySelector('.pick__film a');
        if (!link) return;
        const key = (link.getAttribute('href') || '').replace(/^\/kino\//, '') || link.textContent.trim();
        if (!map.has(key)) map.set(key, { key, title: link.textContent.trim(), sessions: [] });
        const dt = a.querySelector('time')?.getAttribute('datetime') || '';
        map.get(key).sessions.push({
          date,
          time: dt.slice(11, 16),
          avail: a.querySelector('.pick__left')?.textContent.trim() || '',
          place: a.querySelector('.pick__where .nobr')?.textContent.trim() || '',
        });
      });
    });
    return [...map.values()];
  });
  if (!films.length) throw new Error('на странице афиши не найдено ни одного сеанса');
  return films;
}

module.exports = { movietaste, cinemer, filmdujour };
