import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

// One manifest.json serves Chrome, Edge and Firefox: each browser reads the keys it knows and ignores the rest.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = file => JSON.parse(readFileSync(join(ROOT, file), 'utf8'));
const manifest = readJson('manifest.json');
const exists = file => existsSync(join(ROOT, file));

describe('manifest.json for Chrome, Edge and Firefox', () => {
  it('is Manifest V3 with a plain x.y.z version that package.json repeats', () => {
    assert.equal(manifest.manifest_version, 3);
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.equal(readJson('package.json').version, manifest.version);
  });

  it('names the worker for Chrome (service_worker) and for Firefox (scripts), as the same module file', () => {
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.deepEqual(manifest.background.scripts, ['background.js']);
    assert.equal(manifest.background.type, 'module');
  });

  it('uses options_ui, which both browsers support, and not Chrome-only options_page', () => {
    assert.deepEqual(manifest.options_ui, { page: 'options.html', open_in_tab: true });
    assert.equal(manifest.options_page, undefined);
  });

  it('gives Firefox an add-on ID, a minimum version and no data collection', () => {
    const gecko = manifest.browser_specific_settings.gecko;
    assert.match(gecko.id, /^[^@\s]+@[^@\s]+$/);
    assert.ok(parseInt(gecko.strict_min_version, 10) >= 140, gecko.strict_min_version);
    assert.deepEqual(gecko.data_collection_permissions, { required: ['none'] });
  });

  it('is not tied to any one ServiceNow instance: the host is chosen by the user at run time', () => {
    assert.equal(manifest.host_permissions, undefined);
    assert.deepEqual(manifest.optional_host_permissions, ['https://*/*']);
    assert.deepEqual([...manifest.permissions].sort(), ['alarms', 'notifications', 'scripting', 'storage', 'tabs']);
  });

  it('refers only to files that exist', () => {
    const files = [
      manifest.background.service_worker, ...manifest.background.scripts,
      manifest.action.default_popup, manifest.options_ui.page,
      ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon),
    ];
    for (const file of files) assert.ok(exists(file), file);
  });

  it('has pages whose scripts and styles all exist', () => {
    for (const page of [manifest.action.default_popup, manifest.options_ui.page]) {
      const html = readFileSync(join(ROOT, page), 'utf8');
      for (const [, ref] of html.matchAll(/(?:src|href)="([^"#]+)"/g)) {
        if (!/^(https?:|data:)/.test(ref)) assert.ok(exists(ref), `${page} -> ${ref}`);
      }
    }
  });
});
