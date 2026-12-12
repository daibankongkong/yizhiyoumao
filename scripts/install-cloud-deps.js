// Restore locked dependencies for local cloud-function tests on macOS/Windows/Linux.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..', 'cloudfunctions');
for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
  const cwd = path.join(root, entry.name);
  if (!entry.isDirectory() || !fs.existsSync(path.join(cwd, 'package-lock.json'))) continue;
  console.log('Installing cloud dependencies: ' + entry.name);
  const result = process.platform === 'win32'
    ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm ci'], { cwd, stdio: 'inherit' })
    : spawnSync('npm', ['ci'], { cwd, stdio: 'inherit' });
  if (result.error) { console.error(result.error.message); process.exit(1); }
  if (result.status !== 0) process.exit(result.status || 1);
}
