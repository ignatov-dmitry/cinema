const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, 'config.json');
const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
const STATE_FILE = path.resolve(__dirname, config.stateFile);
const NEW_FILE = path.resolve(__dirname, config.newFilmsFile);
const STATUS_FILE = path.resolve(__dirname, 'status.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toLocaleString('ru-RU');

// Каждый экстрактор выполняется внутри страницы и возвращает [{ key, title, extra }]
const extractors = {
  movietaste: () => {
    const root = document.querySelector('#event');
    if (!root) return null;
    const res = [];
    root.querySelectorAll('[data-city-panel]').forEach((panel) => {
      const city = panel.getAttribute('data-city-panel');
      panel.querySelectorAll('.film-card').forEach((card) => {
        const alt = (card.querySelector('img')?.getAttribute('alt') || '').trim();
        const title = alt.replace(/^Постер фильма\s*/i, '').replace(/^[«"]|[»"]$/g, '').trim();
        if (title) res.push({ key: `${city}|${title}`, title, extra: { city } });
      });
    });
    return res;
  },
  kinomania: () => {
    // Раскрывающийся блок «Все фильмы» (<details>) уже есть в DOM, поэтому h3 внутри секции покрывают и его
    const root = document.querySelector('#movie-dinners');
    if (!root) return null;
    const res = [];
    root.querySelectorAll('h3').forEach((h) => {
      const title = h.textContent.trim();
      const a = h.closest('a');
      const slug = (a?.getAttribute('href') || '').replace(/^\/movies\//, '') || title;
      const info = (h.nextElementSibling?.textContent || '').trim();
      if (title) res.push({ key: slug, title, extra: { info, inAllFilms: !!h.closest('details') } });
    });
    return res;
  },
  cinemer: () => {
    // #tickets — якорь Tilda (<a name="tickets">), афиша лежит в следующем блоке #poster
    const root = document.querySelector('#poster') || document.querySelector('.cinemer-poster');
    if (!root) return null;
    const res = [];
    root.querySelectorAll('.cinemer-poster__card').forEach((card) => {
      const title = (card.querySelector('.cinemer-poster__card-title')?.textContent || '').trim();
      const status = (card.querySelector('.cinemer-poster__availability')?.textContent || '').trim();
      if (title) res.push({ key: title, title, extra: { status } });
    });
    return res;
  },
};

async function scrapeSite(browser, site) {
  const attempts = config.retryAttempts || 3;
  for (let i = 1; i <= attempts; i++) {
    const page = await browser.newPage();
    try {
      await page.setUserAgent(config.userAgent);
      await page.setViewport({ width: 1366, height: 900 });
      await page.goto(site.url, { waitUntil: 'networkidle2', timeout: config.timeout });
      await sleep(config.waitAfterLoad);
      const items = await page.evaluate(extractors[site.extractor]);
      if (!items) throw new Error(`блок не найден на странице ${site.url}`);
      if (!items.length) throw new Error('блок найден, но фильмов нет');
      return items;
    } catch (e) {
      console.error(`[${ts()}] ${site.name}: попытка ${i}/${attempts} — ${e.message}`);
      if (i < attempts) await sleep(config.retryDelay);
    } finally {
      await page.close().catch(() => {});
    }
  }
  return null;
}

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return fallback;
  }
}

async function runOnce() {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-position=-32000,-32000'],
  });
  const state = loadJson(STATE_FILE, {});
  const newLog = loadJson(NEW_FILE, []);
  let found = 0;

  try {
    for (const site of config.sites) {
      const items = await scrapeSite(browser, site);
      if (!items) {
        console.error(`[${ts()}] ${site.name}: не удалось получить данные, состояние не изменено`);
        continue;
      }
      const first = !state[site.name];
      const known = new Set((state[site.name] || []).map((f) => f.key));
      const fresh = items.filter((f) => !known.has(f.key));

      // Известные фильмы не удаляем, чтобы временное исчезновение не давало ложных «новинок»
      const merged = [...(state[site.name] || []), ...fresh.map((f) => ({ ...f, firstSeen: new Date().toISOString() }))];
      state[site.name] = merged;

      console.log(`[${ts()}] ${site.name}: на сайте ${items.length}, новых ${first ? 0 : fresh.length}${first ? ' (первый запуск, сохранён список)' : ''}`);
      if (!first) {
        for (const f of fresh) {
          found++;
          console.log(`  НОВЫЙ ФИЛЬМ [${site.name}]: ${f.title} ${JSON.stringify(f.extra)}`);
          newLog.push({ site: site.name, url: site.url, ...f, foundAt: new Date().toISOString() });
        }
      }
    }
  } finally {
    await browser.close();
  }

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  fs.writeFileSync(NEW_FILE, JSON.stringify(newLog, null, 2));
  fs.writeFileSync(STATUS_FILE, JSON.stringify({ lastCheck: new Date().toISOString(), intervalMinutes: config.checkIntervalMinutes }));
  return found;
}

(async () => {
  const watch = process.argv.includes('--watch');
  if (watch) require('./server').start();
  do {
    try {
      await runOnce();
    } catch (e) {
      console.error(`[${ts()}] Ошибка: ${e.message}`);
    }
    if (watch) await sleep(config.checkIntervalMinutes * 60 * 1000);
  } while (watch);
})();
