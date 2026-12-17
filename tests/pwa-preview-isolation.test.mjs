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
  assert.match(release,/needs: \[preview, preview314\]/);
  assert.match(release,/!cancelled\(\) && needs.preview.result == 'success'/);
  const target='0a2e60a0f73be1ad6729390d4c63667a5efe67eb';
  assert.ok(release.includes("inputs.target_commit == '"+target+"' && needs.preview314.result == 'success' && github.run_attempt == '1'"));
  assert.ok(release.includes("inputs.target_commit != '"+target+"' && needs.preview314.result == 'skipped'"));
  const [legacy,guarded]=preview.split('\n  preview314:\n');
  assert.doesNotMatch(legacy+release,/PWA_314_|pwa-preview-314/);
  assert.equal(legacy.split("steps.touch.outputs.required == 'true' && inputs.target_commit != '"+target+"'").length-1,3);
  for (const requirement of [
    'needs: preview', "github.event_name == 'workflow_dispatch'", "github.ref == 'refs/heads/main'",
    "github.run_attempt == '1'", "github.repository == 'haohaoyu-AI/haoduoyu-web'",
    "github.workflow_ref == 'haohaoyu-AI/haoduoyu-web/.github/workflows/cloudflare-manual-release.yml@refs/heads/main'",
    "needs.preview.outputs.required == 'true' && inputs.local_upload_stopped", "inputs.target_commit == '"+target+"'",
    "inputs.expected_current_version == '75e6b3c1-37d0-42a0-9fce-5dc2a1c12762'",
    "inputs.uploaded_version == '1918ef86-02df-47e0-a91b-1432d09f58fd'", 'environment: pwa-preview-314',
    'permissions:\n      contents: read', '9fef78394bad8759f931402f5a509548a352ff67',
    'npm ci --prefix tests/pwa-browser --ignore-scripts','tests/protected-preview-314.cjs',
    legacy.match(/container: .*/)[0]]) assert.ok(guarded.includes(requirement),requirement);
  assert.equal(guarded.match(/secrets\./g).length,3);
  assert.doesNotMatch(guarded,/PWA_PREVIEW_SUBDOMAIN|upload-artifact|continue-on-error|write:|: write/);
  assert.match(release,/environment: cloudflare-production/);
  assert.doesNotMatch(release,/tests\/browser-pwa-preview|playwright-core|PWA_PREVIEW_SUBDOMAIN/);
  const lock=JSON.parse(readFileSync('tests/pwa-browser/package-lock.json')).packages['node_modules/playwright-core'];
  assert.equal(lock.version,'1.56.0');
  assert.match(lock.integrity,/^sha512-/);
});
