const http = require('http');
const fs = require('fs');
const cfgLib = require('./config');
const { describe } = require('./diff');

const MONTH_NAMES = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(cfgLib.resolve(file), 'utf-8'));
  } catch {
    return fallback;
  }
};

// Конфиг читаем на каждый запрос: интервалы и порог подсветки можно менять без перезапуска
function buildData() {
  const config = cfgLib.load();
  const state = readJson(config.stateFile, {});
  const changes = readJson(config.changesFile, []);
  const status = readJson(config.statusFile || 'status.json', {});
  const since = Date.now() - (config.highlightHours || 48) * 3600 * 1000;

  // Подсветка: последнее свежее изменение для каждой даты / фильма
  const dateMark = {};
  const filmMark = {};
  for (const c of changes) {
    if (new Date(c.at).getTime() < since) continue;
    const fk = `${c.site}|${c.filmKey}`;
    if (c.type === 'film_added') filmMark[fk] = 'film';
    else if (c.type === 'location_added') filmMark[fk] = 'location';
    else if (c.date) dateMark[`${fk}|${c.date}`] = c;
  }

  const sites = config.sites.map((s) => {
    // Единица состояния — фильм в одной локации; в UI локации группируются внутри фильма
    const byTitle = new Map();
    for (const [key, f] of Object.entries((state[s.name] && state[s.name].films) || {})) {
      const fk = `${s.name}|${key}`;
      const months = {};
      for (const [date, list] of Object.entries(f.sessions).sort()) {
        const ym = date.slice(0, 7);
        const mark = dateMark[`${fk}|${date}`];
        (months[ym] ||= []).push({
          date,
          day: Number(date.slice(8, 10)),
          count: list.length,
          times: list.map((x) => [x.time, x.avail].filter(Boolean).join(' · ')),
          mark: mark ? { type: mark.type, from: mark.from, to: mark.to, at: mark.at } : null,
        });
      }
      if (!byTitle.has(f.title)) byTitle.set(f.title, { title: f.title, isNew: false, locations: [] });
      const film = byTitle.get(f.title);
      if (filmMark[fk] === 'film') film.isNew = true;
      film.locations.push({
        label: f.location || '',
        isNewLocation: filmMark[fk] === 'location',
        months: Object.entries(months).map(([ym, dates]) => ({ label: `${MONTH_NAMES[Number(ym.slice(5)) - 1]} ${ym.slice(0, 4)}`, dates })),
      });
    }
    const films = [...byTitle.values()];
    films.forEach((f) => f.locations.sort((a, b) => a.label.localeCompare(b.label, 'ru')));
    films.sort((a, b) => a.title.localeCompare(b.title, 'ru'));
    return { name: s.name, url: s.url, updatedAt: state[s.name] && state[s.name].updatedAt, status: (status.sites || {})[s.name] || null, films };
  });

  return {
    serverTime: new Date().toISOString(),
    pollSeconds: config.pageRefreshSeconds || 30,
    highlightHours: config.highlightHours || 48,
    status: { running: !!status.running, lastCheck: status.lastCheck || null, startedAt: status.startedAt || null, intervalMinutes: status.intervalMinutes || config.checkIntervalMinutes },
    mailEnabled: !!config.mail.enabled,
    changes: changes.slice(-100).reverse().map((c) => ({ ...c, text: describe(c) })),
    sites,
  };
}

const PAGE = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Киноафиша — изменения</title>
<style>
body{font-family:system-ui,sans-serif;background:#111;color:#eee;max-width:1000px;margin:24px auto;padding:0 16px}
a{color:#7cc4ff}h1{margin-bottom:4px}h2{margin-top:32px;border-bottom:1px solid #333;padding-bottom:6px}
.muted{color:#888}.bar{display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:14px}
.pill{padding:2px 10px;border-radius:12px;font-size:12px;background:#333}
.ok{background:#1d4d2b}.warn{background:#6b4e00}.err{background:#6b1d1d}
.banner{display:none;margin:12px 0;padding:10px 14px;border-radius:8px;background:#6b1d1d}.banner.on{display:block}
.banner.warn{background:#6b4e00}
.change{display:grid;grid-template-columns:150px 120px 1fr;gap:8px;padding:7px 0;border-bottom:1px solid #2a2a2a;font-size:14px}
.t-film_added,.t-date_added,.t-location_added{border-left:4px solid #3fb950;padding-left:8px}
.t-count_changed{border-left:4px solid #d29922;padding-left:8px}
.t-date_removed,.t-film_removed,.t-location_removed{border-left:4px solid #f85149;padding-left:8px}
.loc{margin:8px 0 10px 8px;padding-left:10px;border-left:2px solid #333}.locname{font-weight:600;color:#cfd8dc;font-size:14px}
details{margin:8px 0;background:#181818;border-radius:8px;padding:8px 12px}summary{cursor:pointer;font-weight:600}
.film{margin:10px 0 14px}.film h4{margin:6px 0}.month{margin:6px 0 2px;color:#aaa;font-size:13px}
.dates{display:flex;gap:6px;flex-wrap:wrap}
.d{min-width:46px;text-align:center;padding:4px 8px;border-radius:8px;background:#262626;border:1px solid #333;font-size:13px;cursor:default}
.d b{font-size:15px}.d small{display:block;color:#999}
.d.added{background:#1d4d2b;border-color:#3fb950}.d.count_changed{background:#5a4300;border-color:#d29922}
.badge{font-size:11px;background:#3fb950;color:#000;padding:1px 6px;border-radius:8px;margin-left:6px}
.siteerr{color:#ff8a80;font-size:13px}
</style></head><body>
<h1>Киноафиша — изменения</h1>
<div class="bar"><span id="check" class="pill">…</span><span id="next" class="muted"></span><span id="upd" class="muted"></span><span id="mail" class="pill"></span></div>
<div id="banner" class="banner"></div>
<h2>Последние изменения</h2><div id="changes"></div>
<h2>Афиши по сайтам</h2><div id="sites"></div>
<script>
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt=iso=>iso?new Date(iso).toLocaleString('ru-RU'):'—';
const MON=['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
const open=new Set(JSON.parse(localStorage.getItem('open')||'[]'));
let timer=null,failures=0;
function typeLabel(t){return {film_added:'Новый фильм',film_removed:'Фильм убран',date_added:'Новая дата',date_removed:'Дата удалена',count_changed:'Сеансов стало'}[t]||t}
function render(d){
  const s=d.status,age=s.lastCheck?(Date.now()-new Date(s.lastCheck))/60000:null;
  const stale=age!==null&&age>s.intervalMinutes*2.5&&!s.running;
  const c=document.getElementById('check');
  c.textContent=s.running?'Идёт проверка…':'Последняя проверка: '+fmt(s.lastCheck);
  c.className='pill '+(s.running?'warn':stale||!s.lastCheck?'err':'ok');
  document.getElementById('next').textContent=s.lastCheck&&!s.running?'Следующая ≈ '+fmt(new Date(new Date(s.lastCheck).getTime()+s.intervalMinutes*60000)):'';
  document.getElementById('upd').textContent='Страница обновлена: '+new Date().toLocaleTimeString('ru-RU')+' (каждые '+d.pollSeconds+' с)';
  const m=document.getElementById('mail');m.textContent=d.mailEnabled?'Почта: вкл':'Почта: выкл';m.className='pill '+(d.mailEnabled?'ok':'');
  const b=document.getElementById('banner');
  if(stale||!s.lastCheck){b.className='banner warn on';b.textContent=s.lastCheck?'Парсер давно не обновлял данные (последняя проверка '+Math.round(age)+' мин назад). Проверьте, запущен ли watch.cmd.':'Данных ещё нет — парсер не запускался. Запустите watch.cmd.'}
  else if(failures===0){b.className='banner'}
  document.getElementById('changes').innerHTML=d.changes.length?d.changes.map(x=>'<div class="change t-'+x.type+'"><span class="muted">'+fmt(x.at)+'</span><span>'+esc(x.site)+'</span><span><b>'+esc(x.film)+'</b>'+((x.location||x.city)?' <span class="muted">· '+esc(x.location||x.city)+'</span>':'')+' — '+esc(x.text)+'</span></div>').join(''):'<p class="muted">Изменений пока не было (первый запуск только запоминает афишу).</p>';
  document.getElementById('sites').innerHTML=d.sites.map(st=>{
    const err=st.status&&!st.status.ok?'<div class="siteerr">Последняя проверка не удалась: '+esc(st.status.error)+'</div>':'';
    const monthsHtml=months=>months.length?months.map(mo=>'<div class="month">'+esc(mo.label)+'</div><div class="dates">'+mo.dates.map(x=>{
        const mk=x.mark;let cls='d',tip=x.times.join('\\n');
        if(mk){cls+=' '+(mk.type==='count_changed'?'count_changed':'added');tip+='\\n'+(mk.type==='count_changed'?'Было '+mk.from+' → стало '+mk.to:'Новая дата')+' ('+fmt(mk.at)+')'}
        return '<div class="'+cls+'" title="'+esc(tip)+'"><b>'+x.day+'</b><small>'+x.count+' сеанс.'+(mk&&mk.type==='count_changed'?' (было '+mk.from+')':'')+'</small></div>'}).join('')+'</div>').join(''):'<span class="muted">Нет предстоящих сеансов</span>';
    const films=st.films.map(f=>'<div class="film"><h4>'+esc(f.title)+(f.isNew?'<span class="badge">NEW</span>':'')+'</h4>'+
      f.locations.map(l=>'<div class="loc">'+(l.label?'<div class="locname">'+esc(l.label)+(l.isNewLocation?'<span class="badge">новая локация</span>':'')+'</div>':'')+monthsHtml(l.months)+'</div>').join('')+'</div>').join('');
    return '<details data-k="'+esc(st.name)+'"'+(open.has(st.name)?' open':'')+'><summary>'+esc(st.name)+' — '+st.films.length+' фильм(ов) <a href="'+esc(st.url)+'" target="_blank">сайт</a> <span class="muted">· обновлено '+fmt(st.updatedAt)+'</span></summary>'+err+films+'</details>'}).join('');
}
document.getElementById('sites').addEventListener('toggle',e=>{const k=e.target.dataset&&e.target.dataset.k;if(!k)return;e.target.open?open.add(k):open.delete(k);localStorage.setItem('open',JSON.stringify([...open]))},true);
async function load(){
  try{
    const r=await fetch('/api/data',{cache:'no-store'});if(!r.ok)throw new Error('HTTP '+r.status);
    const d=await r.json();failures=0;render(d);schedule(d.pollSeconds)
  }catch(e){
    failures++;const b=document.getElementById('banner');b.className='banner on';b.textContent='Нет связи с сервером ('+e.message+'). Повторная попытка через 10 с…';schedule(10)
  }
}
function schedule(s){clearTimeout(timer);timer=setTimeout(load,s*1000)}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});
load();
</script></body></html>`;

function start() {
  const port = cfgLib.load().port || 3000;
  http
    .createServer((req, res) => {
      const url = req.url.split('?')[0];
      const headers = { 'Cache-Control': 'no-store' };
      if (url === '/api/data') {
        try {
          res.writeHead(200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify(buildData()));
        } catch (e) {
          res.writeHead(500, headers);
          return res.end(String(e.message));
        }
      }
      if (url !== '/') {
        res.writeHead(404, headers);
        return res.end('Not found');
      }
      res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
      res.end(PAGE);
    })
    .on('error', (e) => console.error(`Веб-страница не запущена: ${e.message}`))
    .listen(port, () => console.log(`Страница с результатами: http://localhost:${port}`));
}

if (require.main === module) start();
module.exports = { start, buildData };
