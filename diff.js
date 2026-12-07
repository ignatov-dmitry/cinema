const countsOf = (film) => {
  const o = {};
  for (const [d, list] of Object.entries(film.sessions || {})) o[d] = list.length;
  return o;
};

// prev/next: { unitKey: { title, location, sessions: { 'YYYY-MM-DD': [...] } } }
// Единица сравнения — фильм в одной локации. Если у уже известного фильма появилась/исчезла локация,
// это отдельные события location_added / location_removed, а не «новый фильм».
function diffFilms(site, prev, next) {
  const out = [];
  const base = (key, f) => ({ site, filmKey: key, film: f.title, location: f.location || '' });
  const titles = (films) => new Set(Object.values(films).map((f) => f.title));
  const prevTitles = titles(prev);
  const nextTitles = titles(next);

  for (const [key, f] of Object.entries(next)) {
    const p = prev[key];
    if (!p) {
      out.push({ ...base(key, f), type: prevTitles.has(f.title) ? 'location_added' : 'film_added', dates: countsOf(f) });
      continue;
    }
    const a = countsOf(p);
    const b = countsOf(f);
    for (const d of Object.keys(b).sort()) {
      if (!(d in a)) out.push({ ...base(key, f), type: 'date_added', date: d, to: b[d] });
      else if (a[d] !== b[d]) out.push({ ...base(key, f), type: 'count_changed', date: d, from: a[d], to: b[d] });
    }
    for (const d of Object.keys(a).sort()) {
      if (!(d in b)) out.push({ ...base(key, f), type: 'date_removed', date: d, from: a[d] });
    }
  }
  for (const [key, p] of Object.entries(prev)) {
    if (!next[key]) out.push({ ...base(key, p), type: nextTitles.has(p.title) ? 'location_removed' : 'film_removed', dates: countsOf(p) });
  }
  return out;
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const fmtDate = (iso) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const plural = (n, [a, b, c]) => {
  const m = Math.abs(n) % 100;
  const m1 = m % 10;
  return m > 10 && m < 20 ? c : m1 > 1 && m1 < 5 ? b : m1 === 1 ? a : c;
};
const sessions = (n) => `${n} ${plural(n, ['сеанс', 'сеанса', 'сеансов'])}`;

function describe(c) {
  const dates = (o) => Object.entries(o || {}).map(([d, n]) => `${fmtDate(d)} (${sessions(n)})`).join(', ') || 'нет дат';
  switch (c.type) {
    case 'film_added': return `Новый фильм. Даты: ${dates(c.dates)}`;
    case 'film_removed': return `Фильм пропал с афиши (были: ${dates(c.dates)})`;
    case 'location_added': return `Новая локация. Даты: ${dates(c.dates)}`;
    case 'location_removed': return `Локация пропала с афиши (были: ${dates(c.dates)})`;
    case 'date_added': return `Добавлена дата ${fmtDate(c.date)} — ${sessions(c.to)}`;
    case 'date_removed': return `Дата ${fmtDate(c.date)} удалена (было ${sessions(c.from)})`;
    case 'count_changed': return `${fmtDate(c.date)}: число сеансов ${c.from} → ${c.to}`;
    default: return c.type;
  }
}

module.exports = { diffFilms, describe, fmtDate, sessions, countsOf };
