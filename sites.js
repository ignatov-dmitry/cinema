const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(page, url, cfg) {
  await page.goto(url, { waitUntil: 'networkidle2', timeout: cfg.timeout });
  await sleep(cfg.waitAfterLoad);
}

// Каждый скрапер возвращает «показы фильма в одной локации»:
// [{ key, title, location, sessions: [{ date: 'YYYY-MM-DD', time, avail }] }]

async function movietaste(page, site, cfg) {
  // «Москва, Покровский бульвар, 8, стр. 2А» -> «Покровский бульвар 8»
  const street = (addr) => {
    const parts = String(addr || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) return '';
    const house = (parts[2] || '').match(/^\d+[а-яa-z]?(?:\/\d+)*/i);
    return `${parts[1]}${house ? ' ' + house[0] : ''}`;
  };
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
      // Ресторан: у карточек «любой ресторан» — метка в каждом сеансе, у остальных — строка «Место»
      const placeRow = [...m.querySelectorAll('.event-meta .row')].find((r) => /^Место/i.test(r.querySelector('.k')?.textContent.trim() || ''));
      const placeParts = (placeRow?.querySelector('.v')?.textContent || '').split('·').map((x) => x.trim());
      const placeText = (placeParts[0] || '').replace(/^\s*Ресторан\s*/i, '').replace(/[«»"]/g, '').trim();
      const placeAddr = placeParts.slice(1).join(' ');
      const sessions = [...m.querySelectorAll('.date-chip')]
        .filter((c) => !c.hidden)
        .map((c) => ({
          date: ((c.dataset.event || '').match(/(\d{4}-\d{2}-\d{2})$/) || [])[1],
          time: c.querySelector('.time')?.textContent.trim() || '',
          avail: c.querySelector('.avail')?.textContent.trim() || '',
          venue: c.querySelector('.venue-tag')?.textContent.trim() || placeText,
        }))
        .filter((s) => s.date);
      return { title: m.querySelector('.modal-title')?.textContent.trim() || '', placeText, placeAddr, sessions };
    });
    // «Movie Taste» — это сам организатор, а не ресторан: подписываем площадку улицей и домом
    const own = (v) => (/^movie\s*taste$/i.test(v) ? street(info.placeAddr) || v : v);
    info.placeText = own(info.placeText);
    info.sessions.forEach((s) => (s.venue = own(s.venue)));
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
    // Один фильм в одной карточке может идти в нескольких ресторанах — каждый ресторан отдельной локацией
    const byVenue = new Map();
    if (!info.sessions.length) byVenue.set(info.placeText, []);
    for (const s of info.sessions) {
      if (!byVenue.has(s.venue)) byVenue.set(s.venue, []);
      byVenue.get(s.venue).push({ date: s.date, time: s.time, avail: s.avail });
    }
    for (const [venue, sessions] of byVenue) {
      const location = venue ? `${card.city} (${venue})` : card.city;
      const key = `${title}|${location}`;
      const existing = films.find((f) => f.key === key);
      if (existing) existing.sessions.push(...sessions);
      else films.push({ key, title, location, sessions });
    }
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

  // «Москва · ул. Пятницкая 27, стр. 1» -> «Москва, Пятницкая 27»
  const shortVenue = (venue) => {
    const [city, ...rest] = String(venue || '').split('·').map((x) => x.trim());
    const addr = rest
      .join(' ')
      .replace(/,\s*(стр|корп|эт)[.\s].*$/i, '')
      .replace(/^(ул\.|улица)\s*/i, '')
      .replace(/,\s*(?=\d)/g, ' ')
      .trim();
    return [city, addr].filter(Boolean).join(', ');
  };

  const films = new Map();
  for (const s of data) {
    if (s.status && s.status !== 'active') continue;
    const location = shortVenue(s.venue) || s.hall || '';
    const key = `${s.film_id}|${location}`;
    if (!films.has(key)) films.set(key, { key, title: s.title, location, sessions: [] });
    films.get(key).sessions.push({
      date: s.session_date,
      time: String(s.session_time || '').slice(0, 5),
      avail: Number(s.available_tables) > 0 ? `свободно столов: ${s.available_tables}` : 'Мест нет',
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
        const slug = (link.getAttribute('href') || '').replace(/^\/kino\//, '') || link.textContent.trim();
        const location = (a.querySelector('.pick__where .nobr')?.textContent || '').replace(/[«»"]/g, '').trim();
        const key = `${slug}|${location}`;
        if (!map.has(key)) map.set(key, { key, title: link.textContent.trim(), location, sessions: [] });
        const dt = a.querySelector('time')?.getAttribute('datetime') || '';
        map.get(key).sessions.push({
          date,
          time: dt.slice(11, 16),
          avail: a.querySelector('.pick__left')?.textContent.trim() || '',
        });
      });
    });
    return [...map.values()];
  });
  if (!films.length) throw new Error('на странице афиши не найдено ни одного сеанса');
  return films;
}

async function oblikspace(page, site, cfg) {
  await open(page, site.url, cfg);
  const location = site.location || 'Москва (Облик)';
  const films = await page.evaluate((location) => {
    const map = new Map();
    document.querySelectorAll('#dates a.cv2-film[data-day]').forEach((a) => {
      const title = a.querySelector('strong')?.textContent.trim();
      const date = a.getAttribute('data-day');
      if (!title || !date) return;
      const key = `${title}|${location}`;
      if (!map.has(key)) map.set(key, { key, title, location, sessions: [] });
      map.get(key).sessions.push({
        date,
        time: a.getAttribute('data-start') || '',
        avail: a.hasAttribute('data-sold-out') ? 'sold out' : '',
      });
    });
    return [...map.values()];
  }, location);
  if (!films.length) throw new Error('на странице не найдено ни одного сеанса');
  return films;
}

module.exports = { movietaste, cinemer, filmdujour, oblikspace };
