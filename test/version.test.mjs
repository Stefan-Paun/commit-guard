import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lies = (datei) => readFileSync(new URL(`../${datei}`, import.meta.url), 'utf8');

test('Version: package.json, Plugin und Änderungsliste nennen dieselbe', () => {
  const { version } = JSON.parse(lies('package.json'));
  assert.equal(JSON.parse(lies('.claude-plugin/plugin.json')).version, version);
  assert.ok(lies('CHANGELOG.md').split(/\r?\n/).includes(`## ${version}`), `CHANGELOG.md hat keinen Abschnitt ${version}`);
});
