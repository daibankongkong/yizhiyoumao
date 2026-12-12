const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '../..');
const fixed = ['.dockerignore', 'admin/package.json', 'admin/package-lock.json',
  'cloudfunctions/yzym_volunteerGateway/package.json', 'cloudfunctions/yzym_volunteerGateway/package-lock.json',
  'cloudfunctions/yzym_aiRecognize/package.json', 'cloudfunctions/yzym_aiRecognize/package-lock.json',
  'cloudfunctions/yzym_submissions/package.json', 'cloudfunctions/yzym_submissions/package-lock.json',
  'miniprogram/config/campus-map.js', 'miniprogram/config/campus-places.js', 'miniprogram/config/release-notes.js',
  'miniprogram/assets/maps/campus-confirmed.jpg'];
const trees = ['admin/lib', 'admin/public', 'admin/deploy', 'cloud-shared', 'cloudfunctions/yzym_volunteerGateway/lib', 'cloudfunctions/yzym_aiRecognize/lib', 'cloudfunctions/yzym_participation/lib', 'cloudfunctions/yzym_submissions/lib', 'cloudfunctions/yzym_publicData/lib'];
async function sourceFiles(root = ROOT) {
  const files = [...fixed];
  async function visit(relative) {
    for (const name of (await fs.readdir(path.join(root, relative))).sort()) {
      if (name === 'node_modules' || name === '.local' || name === '.git' || name === '.env.server' || /[\r\n]/.test(name)) continue;
      const item = path.posix.join(relative, name), stat = await fs.lstat(path.join(root, item));
      if (stat.isSymbolicLink()) throw Error('Deployment source contains a symbolic link');
      if (stat.isDirectory()) await visit(item);
      else if (/\.(js|css|html|json|md|yml)$/.test(name) || name === 'Dockerfile' || name === 'Caddyfile' || name === '.env.server.example') files.push(item);
    }
  }
  for (const tree of trees) await visit(tree);
  for (const name of await fs.readdir(path.join(root, 'admin'))) if (name.endsWith('.js')) files.push('admin/' + name);
  for (const file of fixed) { const stat = await fs.lstat(path.join(root, file)); if (!stat.isFile()) throw Error('Invalid deployment file'); }
  return [...new Set(files)].sort();
}
async function release(output = path.join(ROOT, 'verification/admin-online-release')) {
  const files = await sourceFiles(), manifest = [];
  await fs.mkdir(output, { recursive: true });
  for (const file of files) manifest.push({ path: file, sha256: crypto.createHash('sha256').update(await fs.readFile(path.join(ROOT, file))).digest('hex') });
  const listFile = path.join(output, 'source-files.txt'), archive = path.join(output, 'yzym-admin-source.tar.gz');
  await fs.writeFile(listFile, files.join('\n') + '\n');
  execFileSync('tar', ['-czf', archive, '-T', listFile], { cwd: ROOT, env: { ...process.env, COPYFILE_DISABLE: '1' }, stdio: 'pipe' });
  const checksum = crypto.createHash('sha256').update(await fs.readFile(archive)).digest('hex');
  await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify({ files: manifest, archiveSha256: checksum, containsPrivateConfiguration: false }, null, 2) + '\n');
  return { archive, checksum, files: files.length };
}
if (require.main === module) release().then(result => console.log(JSON.stringify(result))).catch(() => { console.error('Deployment archive preparation failed'); process.exitCode = 1; });
module.exports = { sourceFiles, release };
