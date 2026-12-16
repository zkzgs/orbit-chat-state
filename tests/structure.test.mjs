import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sources = ['proxy-server.js', 'web-server.js', 'web-search-server.js', 'cloudflare-worker-search.js'];

for (const file of sources) {
  test(`${file} only requires Node builtins`, async () => {
    const source = await readFile(path.join(root, file), 'utf8');
    const specifiers = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((match) => match[1]);
    const external = specifiers.filter((name) => !name.startsWith('node:'));
    assert.deepEqual(external, [], `${file} 不应依赖第三方模块：${external.join(', ')}`);
  });

  test(`${file} carries no deployment specifics`, async () => {
    const source = await readFile(path.join(root, file), 'utf8');
    for (const pattern of [/\/Users\//, /deployment\//, /overlays\//, /ORBIT_RELEASE_DIR/]) {
      assert.equal(pattern.test(source), false, `${file} 不应包含部署侧路径或变量：${pattern}`);
    }
  });
}

test('proxy public guard is opt-in and stays in the product code', async () => {
  const source = await readFile(path.join(root, 'proxy-server.js'), 'utf8');
  assert.match(source, /ORBIT_PUBLIC_MODE === '1'/);
  assert.match(source, /function publicLookup/);
  assert.match(source, /ORBIT_PROXY_IMAGE_TIMEOUT_MS/);
});