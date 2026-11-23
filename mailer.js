const nodemailer = require('nodemailer');
const { describe } = require('./diff');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function buildMessage(changes, cfg) {
  const bySite = {};
  for (const c of changes) ((bySite[c.site] ||= {})[`${c.film}${c.city ? ` (${c.city})` : ''}`] ||= []).push(c);

  const text = [];
  const html = [];
  for (const [site, films] of Object.entries(bySite)) {
    const url = (cfg.sites.find((s) => s.name === site) || {}).url || '';
    text.push(`== ${site} ${url}`);
    html.push(`<h3>${esc(site)} — <a href="${esc(url)}">${esc(url)}</a></h3>`);
    for (const [film, list] of Object.entries(films)) {
      text.push(`  ${film}`);
      html.push(`<p><b>${esc(film)}</b></p><ul>`);
      for (const c of list) {
        text.push(`    - ${describe(c)}`);
        html.push(`<li>${esc(describe(c))}</li>`);
      }
      html.push('</ul>');
    }
    text.push('');
  }
  const m = cfg.mail;
  return {
    from: m.from || m.user,
    to: Array.isArray(m.to) ? m.to.join(', ') : m.to,
    subject: `${m.subjectPrefix || 'Киноафиша'}: изменений — ${changes.length}`,
    text: text.join('\n'),
    html: html.join('\n'),
  };
}

async function sendChanges(changes, cfg) {
  const m = cfg.mail;
  const transport = nodemailer.createTransport({
    host: m.host,
    port: m.port,
    secure: !!m.secure,
    auth: m.user ? { user: m.user, pass: m.pass } : undefined,
  });
  await transport.sendMail(buildMessage(changes, cfg));
}

module.exports = { sendChanges, buildMessage };
