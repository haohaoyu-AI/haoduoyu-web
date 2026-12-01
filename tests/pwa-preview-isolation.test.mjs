import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('candidate browser runs on a separate read-only runner with pinned tools before a production release', () => {
  const workflow=readFileSync('.github/workflows/cloudflare-manual-release.yml','utf8');
  const [preview,release]=workflow.split('\n  preview:\n')[1].split('\n  release:\n');
  assert.match(preview,/permissions:\n      contents: read/);
  assert.match(preview,/container: mcr\.microsoft\.com\/playwright:v1\.56\.0-noble@sha256:[a-f0-9]{64}/);
  assert.match(preview,/npm ci --prefix tests\/pwa-browser --ignore-scripts/);
  assert.doesNotMatch(preview,/environment: cloudflare-production|CLOUDFLARE_API_TOKEN|sudo|install --with-deps/);
  assert.match(release,/needs: preview/);
  assert.match(release,/environment: cloudflare-production/);
  assert.doesNotMatch(release,/tests\/browser-pwa-preview|playwright-core|PWA_PREVIEW_SUBDOMAIN/);
  const lock=JSON.parse(readFileSync('tests/pwa-browser/package-lock.json')).packages['node_modules/playwright-core'];
  assert.equal(lock.version,'1.56.0');
  assert.match(lock.integrity,/^sha512-/);
});
