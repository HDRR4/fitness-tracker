import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const root = new URL('../dist/', import.meta.url);
const read = name => readFile(new URL(name, root), 'utf8');

test('the application shell installs with all referenced assets under a project path', async () => {
  const listeners = new Map();
  let cached;
  let installation;
  runInNewContext(await read('sw.js'), {
    self: {
      addEventListener: (name, listener) => listeners.set(name, listener),
      skipWaiting() {}
    },
    caches: { open: async () => ({ addAll: async paths => { cached = paths; } }) }
  });
  listeners.get('install')({ waitUntil: promise => { installation = promise; } });
  await installation;

  for (const path of cached) {
    assert.ok(path.startsWith('./'), path);
    await access(new URL(path, root));
  }

  const index = await read('index.html');
  assert.match(index, /<html lang="he" dir="rtl">/);
  for (const match of index.matchAll(/(?:href|src)="(\.\/[^"]+)"/g)) {
    assert.ok(cached.includes(match[1]), match[1]);
  }
  const manifest = JSON.parse(await read('manifest.webmanifest'));
  const project = new URL('https://example.com/fitness-tracker/');
  for (const path of [manifest.start_url, manifest.scope, ...manifest.icons.map(icon => icon.src)]) {
    assert.ok(new URL(path, project).href.startsWith(project.href), path);
  }
});
