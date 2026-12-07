const puppeteer = require('puppeteer');
const fs = require('fs');
const cfgLib = require('./config');
const scrapers = require('./sites');
const { diffFilms, describe } = require('./diff');
const { sendChanges } = require('./mailer');

const config = cfgLib.load();
const STATE_FILE = cfgLib.resolve(config.stateFile);
const CHANGES_FILE = cfgLib.resolve(config.changesFile);
const STATUS_FILE = cfgLib.resolve(config.statusFile || 'status.json');
const MAX_CHANGES = 1000;
const STATE_SCHEMA = 2;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toLocaleString('ru-RU');
const moscowToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' }).format(new Date());

const loadJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return fallback;
  }
};
// Пишем через временный файл, чтобы веб-страница не прочитала недописанный JSON
const saveJson = (file, data) => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(file + '.tmp', file);
};

// [{key,title,location,sessions:[...]}] -> { key: {title, location, sessions: {date: [...]}} }, только будущие даты
function normalize(list, today) {
  const films = {};
  for (const f of list) {
    const sessions = {};
    for (const s of f.sessions) {
      if (!s.date || s.date < today) continue;
      (sessions[s.date] ||= []).push({ time: s.time || '', avail: s.avail || '', place: s.place || '' });
    }
    for (const d of Object.keys(sessions)) sessions[d].sort((a, b) => a.time.localeCompare(b.time));
    films[f.key] = { title: f.title, location: f.location || '', sessions };
  }
  return films;
}
const prune = (films, today) => {
  const out = {};
  for (const [k, f] of Object.entries(films || {})) {
    out[k] = { ...f, sessions: Object.fromEntries(Object.entries(f.sessions).filter(([d]) => d >= today)) };
  }
  return out;
};
const totalSessions = (films) => Object.values(films).reduce((n, f) => n + Object.values(f.sessions).reduce((m, l) => m + l.length, 0), 0);

async function scrapeSite(browser, site) {
  const attempts = config.retryAttempts || 3;
  let lastError = 'unknown';
  for (let i = 1; i <= attempts; i++) {
    const page = await browser.newPage();
    try {
      await page.setUserAgent(config.userAgent);
      await page.setViewport({ width: 1366, height: 900 });
      const list = await scrapers[site.scraper](page, site, config);
      if (!list || !list.length) throw new Error('фильмы не найдены');
      return { films: list };
    } catch (e) {
      lastError = e.message;
      console.error(`[${ts()}] ${site.name}: попытка ${i}/${attempts} — ${e.message}`);
      if (i < attempts) await sleep(config.retryDelay);
    } finally {
      await page.close().catch(() => {});
    }
  }
  return { error: lastError };
}

async function notify(changes) {
  const m = config.mail;
  if (!m.enabled) return;
  const recipients = [].concat(m.to);
  for (const r of recipients) {
    const pending = changes.filter((c) => c.notified === false && !(c.sentTo || []).includes(r));
    if (!pending.length) continue;
    try {
      await sendChanges(pending, { ...config, mail: { ...m, to: [r] } });
      pending.forEach((c) => (c.sentTo = [...(c.sentTo || []), r]));
      console.log(`[${ts()}] Письмо отправлено (${pending.length} изм.) → ${r}`);
    } catch (e) {
      // получатель остаётся неотмеченным — повтор при следующей проверке
      console.error(`[${ts()}] Не удалось отправить письмо ${r}: ${e.message.split('\n')[0].slice(0, 200)}`);
    }
  }
  changes.forEach((c) => {
    if (c.notified === false && recipients.every((r) => (c.sentTo || []).includes(r))) c.notified = true;
  });
}

async function runOnce() {
  const startedAt = new Date().toISOString();
  const prevStatus = loadJson(STATUS_FILE, {});
  saveJson(STATUS_FILE, { ...prevStatus, running: true, startedAt, intervalMinutes: config.checkIntervalMinutes });

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-position=-32000,-32000'],
  });
  const state = loadJson(STATE_FILE, {});
  const changes = loadJson(CHANGES_FILE, []);
  const siteStatus = {};
  const today = moscowToday();

  try {
    for (const site of config.sites) {
      const res = await scrapeSite(browser, site);
      const at = new Date().toISOString();
      if (res.error) {
        console.error(`[${ts()}] ${site.name}: ошибка, состояние не изменено`);
        siteStatus[site.name] = { ok: false, error: res.error, at };
        continue;
      }
      const next = normalize(res.films, today);
      // Состояние старой схемы (без локаций) не сравниваем — иначе все фильмы выглядели бы новыми
      const prevFilms = state[site.name] && state[site.name].schema === STATE_SCHEMA ? state[site.name].films : null;

      // Пустой результат при непустом прошлом — вероятно сбой вёрстки/загрузки, а не «все сеансы отменены»
      if (prevFilms && totalSessions(next) === 0 && totalSessions(prune(prevFilms, today)) > 0) {
        const error = 'сайт вернул фильмы без единого сеанса — результат отброшен';
        console.error(`[${ts()}] ${site.name}: ${error}`);
        siteStatus[site.name] = { ok: false, error, at };
        continue;
      }

      let found = [];
      if (prevFilms) {
        found = diffFilms(site.name, prune(prevFilms, today), next).map((c) => ({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          at,
          ...c,
          notified: config.mail.enabled ? false : null,
        }));
      }
      changes.push(...found);
      state[site.name] = { schema: STATE_SCHEMA, films: next, updatedAt: at };
      siteStatus[site.name] = { ok: true, at, films: Object.keys(next).length, sessions: totalSessions(next) };

      console.log(`[${ts()}] ${site.name}: фильмов ${Object.keys(next).length}, сеансов ${totalSessions(next)}, изменений ${found.length}${prevFilms ? '' : ' (первый запуск, сохранён список)'}`);
      found.forEach((c) => console.log(`   • ${c.film}: ${describe(c)}`));
    }
  } finally {
    await browser.close();
  }

  await notify(changes);
  saveJson(STATE_FILE, state);
  saveJson(CHANGES_FILE, changes.slice(-MAX_CHANGES));
  const lastCheck = new Date().toISOString();
  saveJson(STATUS_FILE, { running: false, startedAt, lastCheck, intervalMinutes: config.checkIntervalMinutes, sites: siteStatus });
}

(async () => {
  const watch = process.argv.includes('--watch');
  if (watch) require('./server').start();
  do {
    try {
      await runOnce();
    } catch (e) {
      console.error(`[${ts()}] Ошибка: ${e.message}`);
      saveJson(STATUS_FILE, { ...loadJson(STATUS_FILE, {}), running: false });
    }
    if (watch) await sleep(config.checkIntervalMinutes * 60 * 1000);
  } while (watch);
})();
