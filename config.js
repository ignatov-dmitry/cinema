const fs = require('fs');
const path = require('path');

const read = (file) => JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf-8'));

// config.local.json (в .gitignore) переопределяет config.json — туда кладём пароль почты
function load() {
  const base = read('config.json');
  let local = {};
  try {
    local = read('config.local.json');
  } catch {}
  const cfg = { ...base, ...local, mail: { ...base.mail, ...local.mail } };
  if (process.env.MAIL_PASS) cfg.mail.pass = process.env.MAIL_PASS;
  return cfg;
}

module.exports = { load, resolve: (f) => path.resolve(__dirname, f) };
