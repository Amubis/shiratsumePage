import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../admin/app.js', import.meta.url), 'utf8');
const handler = name => {
  const match = source.match(new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, 'm'));
  assert.ok(match, `extract ${name} from admin/app.js`);
  return match[0];
};
function element(tag, attributes = {}, ...children) {
  const listeners = new Map();
  const node = {
    tag, value: attributes.value ?? '', checked: !!attributes.checked, disabled: !!attributes.disabled, hidden: !!attributes.hidden,
    children: children.flat(Infinity).filter(item => item !== null && item !== undefined),
    append(...next) { this.children.push(...next); },
    replaceChildren(...next) { this.children = next; },
    addEventListener(type, cb) { const list = listeners.get(type) || []; list.push(cb); listeners.set(type, list); },
    emit(type) { for (const cb of listeners.get(type) || []) cb({ target: this }); },
  };
  for (const [k, v] of Object.entries(attributes)) {
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node[k] = v;
  }
  return node;
}
const all = root => [root, ...root.children.filter(child => typeof child === 'object').flatMap(all)];
const text = root => root.children.map(child => typeof child === 'object' ? text(child) : child).join('');

test('photo sorting supports all admin views without mutating underlying draft order and keeps modal navigation in sync', () => {
  const media = [
    { id: 'older', enabled: true, takenAt: '2026-01-10T10:00:00', caption: { zh: '雪地合照', ja: '雪の写真' }, worldName: 'Winter Park', worldId: 'wrld_1', originalName: 'IMG_001.png', alt: '', modelIds: ['shiratsume'] },
    { id: 'undated', enabled: true, takenAt: null, caption: { zh: '随手拍', ja: '' }, worldName: 'Secret Beach', worldId: 'wrld_2', originalName: 'VRChat_beach.png', alt: '', modelIds: [] },
    { id: 'newer', enabled: true, takenAt: '2026-11-20T18:00:00', caption: { zh: '夜景', ja: '夜景' }, worldName: 'Sky Harbor', worldId: 'wrld_3', originalName: 'IMG_003.png', alt: '', modelIds: ['milfy'] },
  ];
  const state = { content: { media }, photoFilter: 'published', photoSort: 'taken-desc', photoCohort: 'all', photoSearch: '', selectedPhotos: new Set(['older']), selectedPhoto: null, photoEditSequence: [] };
  const names = ['localizedValue', 'photoName', 'cohortIds', 'matchesCohort', 'filteredPhotos', 'photoCategoryTabs', 'openPhotoEditor', 'photoEditItems', 'movePhotoEditor', 'friendlyValidationError'];
  const controls = runInNewContext(`let photoEditorOpener=null;\n${names.map(handler).join('\n')}\n({${names.join(',')}})`, {
    state, node: element,
    button: (label, action, kind = 'secondary', attrs = {}) => element('button', { class: `button ${kind}`, onclick: action, ...attrs }, label),
    render() {}, syncPhotoEditorModal() {}, document: { activeElement: null }, $: () => null,
  });

  assert.deepEqual(controls.filteredPhotos().map(p => p.id), ['newer', 'older', 'undated']);
  state.photoSort = 'taken-asc';
  assert.deepEqual(controls.filteredPhotos().map(p => p.id), ['older', 'newer', 'undated']);
  state.photoSort = 'undated-first';
  assert.deepEqual(controls.filteredPhotos().map(p => p.id), ['undated', 'newer', 'older']);
  state.photoSort = 'added-desc';
  assert.deepEqual(controls.filteredPhotos().map(p => p.id), ['newer', 'undated', 'older']);
  state.photoSort = 'order';
  assert.deepEqual(controls.filteredPhotos().map(p => p.id), ['older', 'undated', 'newer']);
  assert.deepEqual(media.map(p => p.id), ['older', 'undated', 'newer'], 'sorting never mutates state.content.media');

  // Sorted modal navigation follows sorted sequence
  state.photoSort = 'undated-first';
  controls.openPhotoEditor('undated');
  assert.equal(controls.movePhotoEditor(1), true);
  assert.equal(state.selectedPhoto, 'newer');
  assert.equal(controls.movePhotoEditor(1), true);
  assert.equal(state.selectedPhoto, 'older');

  // Full-field search matches worldName, ja caption, originalName, and takenAt even when zh caption exists
  state.photoSort = 'order';
  for (const [query, expected] of [['winter park', ['older']], ['雪の写真', ['older']], ['vrchat_beach', ['undated']], ['2026-11', ['newer']]]) {
    state.photoSearch = query;
    assert.deepEqual(controls.filteredPhotos().map(p => p.id), expected, `search "${query}"`);
  }

  // Switching inclusion tab clears selection so hidden photos cannot be batch-edited or deleted
  state.photoSearch = '';
  const tabs = controls.photoCategoryTabs();
  all(tabs).filter(n => n.tag === 'button')[1].emit('click');
  assert.equal(state.photoFilter, 'draft');
  assert.equal(state.selectedPhotos.size, 0);

  // Friendly validation errors name actual photos and social fields
  assert.match(controls.friendlyValidationError('media.0.takenAt 的日期不可用。'), /雪地合照.*拍摄时间/);
  assert.match(controls.friendlyValidationError('owner.socials.x 的地址不可用。'), /X \/ Twitter/);
});

test('batch editor retains typed values across selection re-renders and updates visible captions', () => {
  const media = [
    { id: 'a', enabled: true, modelIds: [], caption: { zh: '', ja: '' }, alt: { zh: '', ja: '' } },
    { id: 'b', enabled: true, modelIds: [], caption: { zh: '', ja: '' }, alt: { zh: '', ja: '' } },
  ];
  const state = { content: { media }, selectedPhotos: new Set(['a']), batchDraft: {}, batchExpanded: true };
  const controls = runInNewContext(`${handler('photoModelPicker')}\n${handler('photoBatchEditor')}\n({photoBatchEditor})`, {
    state, node: element, button: (label, action) => element('button', { onclick: action }, label),
    changed() {}, render() {}, toast() {},
  });

  const first = controls.photoBatchEditor();
  const captionZh = all(first).find(n => n.tag === 'input' && n['aria-label'] === '照片说明 · 中文');
  assert.ok(captionZh, 'batch editor exposes visible photo caption');
  captionZh.value = '秋日散步';
  captionZh.emit('input');

  // Selecting another photo rebuilds the batch bar; typed input must survive
  state.selectedPhotos.add('b');
  const second = controls.photoBatchEditor();
  const captionZhAfter = all(second).find(n => n.tag === 'input' && n['aria-label'] === '照片说明 · 中文');
  assert.equal(captionZhAfter.value, '秋日散步');

  const applyBtn = all(second).find(n => n.tag === 'button' && text(n) === '应用填写内容');
  applyBtn.emit('click');
  assert.equal(media[0].caption.zh, '秋日散步');
  assert.equal(media[1].caption.zh, '秋日散步');
  assert.deepEqual(Object.keys(state.batchDraft), []);
});
