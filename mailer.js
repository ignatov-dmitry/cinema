const nodemailer = require('nodemailer');
const dns = require('dns').promises;
const os = require('os');
const { describe } = require('./diff');

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function buildMessage(changes, cfg) {
  const bySite = {};
  for (const c of changes) ((bySite[c.site] ||= {})[`${c.film}${c.location || c.city ? ` · ${c.location || c.city}` : ''}`] ||= []).push(c);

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

// Без SMTP-аккаунта: доставка напрямую на MX-сервер домена получателя (порт 25)
async function sendDirect(message, cfg) {
  const recipients = [].concat(cfg.mail.to);
  const byDomain = {};
  for (const r of recipients) (byDomain[r.split('@')[1].toLowerCase()] ||= []).push(r);

  const errors = [];
  for (const [domain, rcpts] of Object.entries(byDomain)) {
    let mx;
    try {
      mx = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority);
    } catch (e) {
      errors.push(`${domain}: нет MX (${e.code || e.message})`);
      continue;
    }
    let sent = false;
    for (const { exchange } of mx) {
      try {
        const t = nodemailer.createTransport({
          host: exchange,
          port: 25,
          secure: false,
          name: cfg.mail.heloName || os.hostname(),
          connectionTimeout: 15000,
          greetingTimeout: 15000,
          tls: { rejectUnauthorized: false },
        });
        await t.sendMail({ ...message, to: rcpts.join(', '), envelope: { from: message.from, to: rcpts } });
        sent = true;
        break;
      } catch (e) {
        errors.push(`${domain} (${exchange}): ${e.message}`);
      }
    }
    if (!sent) continue;
    delete byDomain[domain];
  }
  if (Object.keys(byDomain).length) throw new Error(errors.join('; '));
}

async function sendChanges(changes, cfg) {
  const m = cfg.mail;
  if (!m.host) return sendDirect(buildMessage(changes, cfg), cfg);
  const transport = nodemailer.createTransport({
    host: m.host,
    port: m.port,
    secure: !!m.secure,
    auth: m.user ? { user: m.user, pass: m.pass } : undefined,
  });
  await transport.sendMail(buildMessage(changes, cfg));
}

module.exports = { sendChanges, buildMessage };
