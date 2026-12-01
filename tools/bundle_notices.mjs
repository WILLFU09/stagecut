import fs from 'node:fs/promises';
import path from 'node:path';

// Use the modules actually included by each bundler, including nested package versions.
export async function bundleNotices(moduleIds) {
  const roots = new Set();
  for (const id of moduleIds) {
    const filename = path.resolve(id.replace(/^\0/, '')).replaceAll('\\', '/');
    const match = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/?]+)\//.exec(filename);
    if (match) roots.add(match[1]);
  }
  const entries = [];
  for (const root of [...roots].sort()) {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
    const names = await fs.readdir(root);
    const licenseFiles = names.filter((name) => /^(?:licen[sc]e|copying|notice|copyright)(?:[.-].*)?$/i.test(name));
    const notices = [];
    for (const name of licenseFiles.sort()) {
      const file = path.join(root, name);
      if ((await fs.stat(file)).isFile()) notices.push((await fs.readFile(file, 'utf8')).trim());
    }
    if (!notices.length) {
      const readme = names.find((name) => /^readme(?:\.md)?$/i.test(name));
      const content = readme && await fs.readFile(path.join(root, readme), 'utf8');
      const section = content && /(?:^|\n)#{1,3}[ \t]+licen[sc]e[^\n]*\n([\s\S]*?)(?=\n#|$)/i.exec(content);
      if (section) notices.push(section[0].trim());
      if (!notices.length) {
        const name = `${pkg.name.replaceAll('/', '_')}@${pkg.version}.txt`;
        notices.push(await fs.readFile(new URL(`../desktop/notices/${name}`, import.meta.url), 'utf8'));
      }
    }
    entries.push(`${pkg.name}@${pkg.version} (${pkg.license || 'see notice'})\n\n${notices.join('\n\n')}`);
  }
  return entries.sort().join('\n\n----------------------------------------\n\n') + '\n';
}
