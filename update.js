// Обновление программы без git и без авторизации: скачивает zip публичного репозитория GitHub
// и копирует файлы поверх текущих. Настройки клиента (config.local.json), накопленные данные
// и node_modules не трогаются.
const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync, execSync } = require('child_process');

const ROOT = __dirname;
const KEEP = new Set(['config.local.json', 'state.json', 'changes.json', 'status.json', 'node_modules', '.git', '.env']);

function download(url, dest, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, { headers: { 'User-Agent': 'cinema-updater' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          if (!redirects) return reject(new Error('слишком много перенаправлений'));
          return resolve(download(new URL(res.headers.location, url).href, dest, redirects - 1));
        }
        if (res.statusCode !== 200) {
          res.resume();
          const hint = res.statusCode === 404 ? ' (репозиторий не найден или он приватный — нужен публичный)' : '';
          return reject(new Error(`HTTP ${res.statusCode}${hint}`));
        }
        const out = fs.createWriteStream(dest);
        res.pipe(out);
        out.on('finish', () => out.close(resolve));
        out.on('error', reject);
      })
      .on('error', reject);
  });
}

function copyDir(src, dst, top) {
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (top && KEEP.has(e.name)) continue;
    const from = path.join(src, e.name);
    const to = path.join(dst, e.name);
    if (e.isDirectory()) {
      fs.mkdirSync(to, { recursive: true });
      copyDir(from, to, false);
    } else fs.copyFileSync(from, to);
  }
}

async function main() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf-8'));
  let local = {};
  try {
    local = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.local.json'), 'utf-8'));
  } catch {}
  const upd = { ...cfg.update, ...local.update };
  if (!upd.repo) throw new Error('не задан репозиторий: впишите "update": { "repo": "владелец/имя" } в config.json');
  const branch = upd.branch || 'main';

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cinema-update-'));
  try {
    const zip = path.join(tmp, 'src.zip');
    console.log(`Скачиваю ${upd.repo} (${branch})...`);
    await download(`https://codeload.github.com/${upd.repo}/zip/refs/heads/${branch}`, zip);
    const dir = path.join(tmp, 'x');
    fs.mkdirSync(dir);
    // tar есть в Windows 10+ и понимает zip
    execFileSync('tar', ['-xf', zip, '-C', dir], { stdio: 'inherit' });
    const root = fs.readdirSync(dir).map((n) => path.join(dir, n)).find((p) => fs.statSync(p).isDirectory());
    if (!root || !fs.existsSync(path.join(root, 'package.json'))) throw new Error('в архиве нет проекта (package.json)');

    const before = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8');
    copyDir(root, ROOT, true);
    console.log('Файлы обновлены.');
    if (before !== fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8') || !fs.existsSync(path.join(ROOT, 'node_modules'))) {
      console.log('Устанавливаю пакеты...');
      execSync('npm install --no-audit --no-fund', { cwd: ROOT, stdio: 'inherit' });
    }
    console.log('Готово. Перезапустите watch.cmd, если он был запущен.');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error('Ошибка обновления:', e.message);
  process.exit(1);
});
