import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createAdminApi } from '../server/admin-api.mjs';
import { normalizeGardenContent } from '../src/garden-content.js';

function memoryStorage(initial = null) {
  let stored = initial ? structuredClone(initial) : null;
  let version = initial ? 1 : 0;
  return {
    async readState() { return stored ? { state: structuredClone(stored), version: String(version) } : null; },
    async writeState(next, expected) {
      if (expected !== (stored ? String(version) : null)) return false;
      stored = structuredClone(next); version++; return true;
    },
    get raw() { return stored; },
  };
}

test('server captures up to 2 undoable snapshots across auto-save, publish, manual save and restore', async () => {
  const seed = normalizeGardenContent({
    schemaVersion: 1,
    owner: { name: 'V1' },
    media: [{ id: 'p1', url: 'media/a.jpg', enabled: true }],
    journal: [{ id: 'n1', body: 'first', published: true }],
  });
  const storage = memoryStorage();
  const origin = 'https://snapshots.example';
  let clock = 1_800_000_000_000;
  const api = createAdminApi({ storage, seed, mode: 'local', now: () => (clock += 60_000) });
  const req = (path, init = {}) => api(new Request(origin + path, init));
  const session = await (await req('/api/admin/session')).json();
  const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Garden-CSRF': session.csrfToken };

  const initial = await (await req('/api/admin/content')).json();
  assert.deepEqual(initial.snapshots, []);
  assert.equal(initial.publishedRevision, initial.revision);

  // First auto-save diverging from published automatically captures V1 as pre-edit snapshot
  const v2 = structuredClone(initial.content); v2.owner.name = 'V2';
  const saved2 = await (await req('/api/admin/content', { method: 'PUT', headers, body: JSON.stringify({ content: v2, revision: initial.revision }) })).json();
  assert.equal(saved2.snapshots.length, 1);
  assert.equal(saved2.snapshots[0].label, '编辑前快照');

  // Subsequent auto-save does NOT overwrite the pre-edit snapshot
  const v2b = structuredClone(v2); v2b.owner.name = 'V2b';
  const saved2b = await (await req('/api/admin/content', { method: 'PUT', headers, body: JSON.stringify({ content: v2b, revision: saved2.revision }) })).json();
  assert.equal(saved2b.snapshots.length, 1);
  assert.equal(saved2b.snapshots[0].id, saved2.snapshots[0].id);

  // Manual snapshot adds a 2nd snapshot; a 3rd snapshot keeps only the newest 2
  const manual1 = await (await req('/api/admin/snapshots', { method: 'POST', headers, body: JSON.stringify({ revision: saved2b.revision, label: '手动快照 A' }) })).json();
  assert.equal(manual1.snapshots.length, 2);
  assert.equal(manual1.snapshots[0].label, '手动快照 A');

  // Publish V2b -> records old published (V1) and caps total snapshots at 2
  const pub = await (await req('/api/admin/publish', { method: 'POST', headers, body: JSON.stringify({ revision: saved2b.revision }) })).json();
  assert.equal(pub.published, true);
  assert.equal(pub.snapshots.length, 2);
  assert.equal(pub.snapshots[0].label, '上次发布版本');

  // Edit again -> V3, then restore '上次发布版本' (V1)
  const v3 = structuredClone(v2b); v3.owner.name = 'V3';
  const saved3 = await (await req('/api/admin/content', { method: 'PUT', headers, body: JSON.stringify({ content: v3, revision: pub.revision }) })).json();
  assert.equal(saved3.snapshots.length, 2);
  const v1Snap = saved3.snapshots.find(s => s.label === '上次发布版本');
  assert.ok(v1Snap);

  const restored = await (await req('/api/admin/snapshots/restore', { method: 'POST', headers, body: JSON.stringify({ id: v1Snap.id, revision: saved3.revision }) })).json();
  assert.equal(restored.content.owner.name, 'V1');
  assert.equal(restored.snapshots.length, 2);
  assert.equal(restored.snapshots[0].label, '撤回前快照');
  // Restoring a snapshot only updates the draft, never the live published site
  const publicNow = await (await req('/api/content')).json();
  assert.equal(publicNow.owner.name, 'V2b');
});

test('legacy stored state without snapshots array synthesizes a rollback entry from previousPublished', async () => {
  const seed = normalizeGardenContent({ schemaVersion: 1, owner: { name: 'Seed' } });
  const prev = normalizeGardenContent({ schemaVersion: 1, owner: { name: 'Old Live' } });
  const curr = normalizeGardenContent({ schemaVersion: 1, owner: { name: 'New Live' } });
  const storage = memoryStorage({
    schemaVersion: 1,
    draft: { content: curr, revision: 'r-curr' },
    published: { content: curr, revision: 'r-curr', publishedAt: '2026-12-01T00:00:00.000Z' },
    previousPublished: { content: prev, revision: 'r-prev', publishedAt: '2026-11-01T00:00:00.000Z' },
  });
  const origin = 'https://legacy.example';
  const api = createAdminApi({ storage, seed, mode: 'local' });
  const loaded = await (await api(new Request(`${origin}/api/admin/content`))).json();
  assert.equal(loaded.snapshots.length, 1);
  assert.equal(loaded.snapshots[0].id, 'previous-published');
  assert.equal(loaded.snapshots[0].label, '上次发布版本');
});

test('publish automatically flushes pending dirty draft before publishing', async () => {
  const source = await readFile(new URL('../admin/app.js', import.meta.url), 'utf8');
  const publishFn = source.match(/^async function publish\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(publishFn);
  const events = [];
  const state = { content: { media: [{ enabled: true }], journal: [] }, revision: 'r-old', dirty: true };
  await runInNewContext(`(${publishFn})()`, {
    state, $: () => ({ disabled: false }), validateGardenContent: () => [], cloudLocked: () => false,
    confirmAction: async () => true,
    saveDraft: async opts => { events.push(['save', opts]); state.revision = 'r-saved'; state.dirty = false; return true; },
    api: async (path, options) => { events.push(['api', path, options.body]); return { published: true, revision: state.revision, content: { media: [{}] } }; },
    updateChrome() {}, persistLocal() {}, toast() {}, reportError: e => { throw e; },
  });
  assert.deepEqual(structuredClone(events[0]), ['save', { quiet: true }]);
  assert.deepEqual(structuredClone(events[1]), ['api', '/api/admin/publish', { revision: 'r-saved' }]);
});
