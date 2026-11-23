const http = require('http');
const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8'));
const read = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.resolve(__dirname, file), 'utf-8'));
  } catch {
    return fallback;
  }
};
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (iso) => (iso ? new Date(iso).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' }) : '—');

function render() {
  const state = read(config.stateFile, {});
  const news = read(config.newFilmsFile, []).slice().reverse();
  const status = read('status.json', {});
  const refresh = config.pageRefreshSeconds || 60;

  const newRows = news.length
    ? news.map((n) => `<tr><td>${fmt(n.foundAt)}</td><td>${esc(n.site)}</td><td><a href="${esc(n.url)}" target="_blank">${esc(n.title)}</a></td></tr>`).join('')
    : '<tr><td colspan="3" class="muted">Новых фильмов пока нет</td></tr>';

  const sites = config.sites
    .map((s) => {
      const films = state[s.name] || [];
      return `<details><summary>${esc(s.name)} — ${films.length} фильмов</summary><ul>${films
        .map((f) => `<li>${esc(f.title)}${f.extra && f.extra.city ? ` <span class="muted">(${esc(f.extra.city)})</span>` : ''}</li>`)
        .join('')}</ul></details>`;
    })
    .join('');

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="${refresh}">
<title>Новые фильмы</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;max-width:900px;margin:30px auto;padding:0 16px}
a{color:#7cc4ff}table{width:100%;border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #333;text-align:left}
.muted{color:#888}details{margin:8px 0}summary{cursor:pointer}</style></head><body>
<h1>Новые фильмы</h1>
<p class="muted">Последняя проверка: ${fmt(status.lastCheck)} · страница обновляется каждые ${refresh} с</p>
<table><tr><th>Найдено</th><th>Сайт</th><th>Фильм</th></tr>${newRows}</table>
<h2>Все известные фильмы</h2>${sites}</body></html>`;
}

function start() {
  const port = config.port || 3000;
  http
    .createServer((req, res) => {
      if (req.url.split('?')[0] !== '/') {
        res.writeHead(404);
        return res.end('Not found');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(render());
    })
    .on('error', (e) => console.error(`Веб-страница не запущена: ${e.message}`))
    .listen(port, () => console.log(`Страница с результатами: http://localhost:${port}`));
}

if (require.main === module) start();
module.exports = { start };
