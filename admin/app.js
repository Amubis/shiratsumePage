import { extractPhotoMetadata } from '../src/photo-metadata.js';
import { emailContactAddress, normalizeGardenContent, validateGardenContent, publicGardenContent, safeGardenURL } from '../src/garden-content.js';
import { EDITOR_COPY_SECTIONS, editorCopySection, readEditorCopy, writeEditorCopy } from '../src/editor-copy-fields.js';
import { closeActiveDateTimePicker, createDateTimeField, formatDisplayDate, localOffsetString, nowLocalIso, timeZoneKind } from './datetime-picker.js';

const $ = (selector) => document.querySelector(selector);
const STORAGE_KEY = 'garden-admin-json-draft-v1';
const MODE_KEY = 'garden-admin-service-mode-v1';
const COHORT_KEY = 'shiratsume-admin-session-additions-v1';
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const MAX_LOCAL_SNAPSHOTS = 2;
const AUTO_SAVE_DELAY_MS = 1100;
const PHOTO_SORT_OPTIONS = [
  ['taken-desc', '拍摄时间 · 由新到旧'],
  ['taken-asc', '拍摄时间 · 由旧到新'],
  ['undated-first', '待补拍摄时间优先'],
  ['added-desc', '导入顺序 · 最新在前'],
  ['order', '草稿原始顺序'],
];
const sections = [
  ['overview', '⌂', '管理概览'], ['texts', '文', '页面文案'], ['owner', '◉', '作者资料'],
  ['outfits', '♧', '服装展示'], ['photos', '▧', '照片相册'], ['journal', '✎', '碎碎念'], ['messages', '◌', '消息中心'], ['settings', '⚙', '连接与备份'],
];
const state = {
  content: null, revision: null, publishedRevision: null, publishedAt: null, snapshots: [], localSnapshots: [],
  authenticated: false, connected: false, session: null,
  csrf: '', mediaBaseUrl: '', cloudAdminUrl: '', dirty: false, conflict: false, busy: false, saving: false, publishing: false, saveError: '',
  section: 'overview',
  selectedOutfit: null, selectedPhoto: null, selectedPost: null, selectedPhotos: new Set(), photoEditSequence: [],
  photoFilter: 'published', photoSort: 'taken-desc', photoSearch: '', batchDraft: {}, batchExpanded: true,
  textGroup: 'navigation', textLanguage: 'zh', textSearch: '',
  photoCohort: 'all', journalCohort: 'all', journalFilter: 'all', journalSearch: '',
  additions: { media: new Set(), journal: new Set() },
  jobs: [], running: 0, preview: false, snapshotMenuOpen: false, localBackup: null, cloudMode: false,
  unreadCount: 0, messageView: 'all', messageType: '', messagesBusy: false, messagesError: '', replyDrafts: {},
};
let uid = 0, localTimer, autoSaveTimer, previewTimer, toastTimer, contentEpoch = 0, viewLocked = false;
let inFlightSave = null, pendingSnapshotLabel = '';
let photoEditorDialog = null, photoEditorOpener = null, photoEditorClosing = false, photoEditorMotion = null;
const activeUploads = new Set();
const previewToken = crypto.randomUUID?.() || `${Date.now()}-${Math.random()}`;
const clone = (value) => JSON.parse(JSON.stringify(value));
const identifier = (prefix) => `${prefix}-${crypto.randomUUID?.() || `${Date.now()}-${++uid}`}`;
const cloudLocked = () => (state.cloudMode || state.session?.mode === 'cloud') && (!state.connected || !state.authenticated);
const staleRequest = () => Object.assign(new Error('请重新登录后继续。'), { stale: true });
function cohortIds(kind) {
  state.additions ||= {};
  return state.additions[kind] ||= new Set();
}
function cohortSnapshot() {
  return { media: [...cohortIds('media')], journal: [...cohortIds('journal')] };
}
function persistCohort() {
  try { sessionStorage.setItem(COHORT_KEY, JSON.stringify(cohortSnapshot())); } catch { /* Labels still work in this editor window. */ }
}
function restoreCohort(value) {
  for (const kind of ['media', 'journal']) {
    for (const id of Array.isArray(value?.[kind]) ? value[kind] : []) if (typeof id === 'string') cohortIds(kind).add(id);
  }
}
function markCreated(kind, id) {
  cohortIds(kind).add(id); persistCohort();
}
function matchesCohort(kind, item, filter = 'all') {
  return filter === 'all' || cohortIds(kind).has(item.id) === (filter === 'new');
}
function cohortBadge(kind, item) {
  const added = cohortIds(kind).has(item.id);
  return node('span', { class: `content-cohort-badge${added ? ' is-new' : ''}` }, added ? '本次新增' : kind === 'media' ? '已有照片' : '已有记录');
}
function cohortTabs(kind, items) {
  const key = kind === 'media' ? 'photoCohort' : 'journalCohort', added = items.filter(item => cohortIds(kind).has(item.id)).length;
  return node('div', { class: 'content-cohort-tabs', role: 'group', 'aria-label': kind === 'media' ? '照片新增分类' : '碎碎念新增分类' },
    ...[['all', '全部', items.length], ['existing', kind === 'media' ? '已有照片' : '已有记录', items.length - added], ['new', '本次新增', added]].map(([value, label, count]) =>
      button([label, node('span', { class: 'content-cohort-count' }, count)], () => { state[key] = value; render(); }, `content-cohort-tab${(state[key] || 'all') === value ? ' active' : ''}`, { 'aria-pressed': String((state[key] || 'all') === value) })));
}
function recordSession(session) {
  if (state.session?.authenticated !== session.authenticated || state.session?.csrfToken !== session.csrfToken) clearMessageCache();
  state.session = session;
  if (session.mode === 'cloud') state.cloudMode = true;
  else if (session.mode === 'local') state.cloudMode = false;
  try { if (state.cloudMode) localStorage.setItem(MODE_KEY, 'cloud'); else localStorage.removeItem(MODE_KEY); } catch { /* Mode is only a local display safeguard. */ }
}
function lockPrivateView() {
  if (!viewLocked) { viewLocked = true; contentEpoch++; }
  clearTimeout(localTimer); clearTimeout(autoSaveTimer); clearTimeout(previewTimer);
  closeActiveDateTimePicker();
  toggleSnapshotMenu(false);
  if ($('#confirm-dialog').open) $('#confirm-dialog').close('cancel');
  closePhotoEditor({ immediate: true, refreshGrid: false });
  $('#dialog-title').textContent = ''; $('#dialog-body').textContent = '';
  clearTimeout(toastTimer); $('#toast').hidden = true; $('#toast').textContent = '';
  state.preview = false; $('#preview-pane').hidden = true; $('.content-layout').classList.remove('with-preview');
  $('#site-preview').removeAttribute('src'); $('#preview-toggle').textContent = '打开预览';
  $('#upload-panel').hidden = true; $('#upload-list').replaceChildren();
  for (const xhr of activeUploads) xhr.abort();
  $('#editor').replaceChildren(empty('请登录后管理内容', state.connected ? '使用管理员账号和密码登录后，才能查看草稿与管理消息。' : '云端管理连接已中断，重新连接并登录后可继续。', ...(!state.connected ? [button('重新连接', connect)] : [])));
}
function clearPrivateContent() {
  contentEpoch++; clearTimeout(localTimer); clearTimeout(autoSaveTimer); clearTimeout(previewTimer);
  pendingSnapshotLabel = '';
  for (const xhr of activeUploads) xhr.abort(); activeUploads.clear();
  state.content = null; state.revision = null; state.publishedRevision = null; state.publishedAt = null;
  state.snapshots = []; state.localSnapshots = [];
  state.localBackup = null; state.dirty = false; state.conflict = false; state.busy = false; state.saving = false; state.publishing = false; state.saveError = '';
  state.selectedOutfit = state.selectedPhoto = state.selectedPost = null; state.selectedPhotos.clear(); state.photoEditSequence = [];
  state.batchDraft = {};
  state.additions = { media: new Set(), journal: new Set() }; state.photoCohort = state.journalCohort = 'all';
  state.journalFilter = 'all'; state.journalSearch = '';
  state.photoSearch = state.textSearch = ''; state.jobs = []; state.running = 0;
  state.replyDrafts = {}; state.unreadCount = 0;
  clearMessageCache();
  $('#json-import').value = '';
  try { localStorage.removeItem(STORAGE_KEY); sessionStorage.removeItem(COHORT_KEY); } catch { /* The page still drops all in-memory references. */ }
  lockPrivateView();
}

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') element.className = value;
    else if (key === 'text') element.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'checked' || key === 'disabled' || key === 'hidden' || key === 'multiple') element[key] = value;
    else if (key === 'value') element.value = value;
    else element.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return element;
}
function button(text, action, kind = 'secondary', attributes = {}) {
  return node('button', { type: 'button', class: `button ${kind}`, onclick: action, ...attributes }, text);
}
function field(label, value, change, options = {}) {
  const tag = options.multiline ? 'textarea' : options.options ? 'select' : 'input';
  const input = node(tag, {
    type: options.type || 'text', value: value ?? '', placeholder: options.placeholder,
    min: options.min, max: options.max, step: options.step,
    autocomplete: options.autocomplete || 'off', spellcheck: options.spellcheck === true ? 'true' : 'false',
    rows: options.rows, 'aria-label': label,
  });
  if (options.options) for (const [optionValue, title] of options.options) input.append(node('option', { value: optionValue }, title));
  input.value = value ?? '';
  input.addEventListener(options.options ? 'change' : 'input', () => {
    const next = options.type === 'number' ? (input.value === '' ? null : Number(input.value)) : input.value;
    change(next, input);
    changed();
  });
  return node('label', { class: `field ${options.class || ''}` }, node('span', {}, label), input, options.help ? node('span', { class: 'help' }, options.help) : null);
}
function check(label, value, change, help = '') {
  const input = node('input', { type: 'checkbox', checked: !!value });
  input.addEventListener('change', () => { change(input.checked); changed(); });
  return node('label', { class: 'field' }, input, node('span', {}, label), help ? node('span', { class: 'help' }, help) : null);
}
function photoModelPicker(value, change, { dirty = true, disabled = false } = {}) {
  const options = [['shiratsume', 'Shiratsume'], ['milfy', 'Milfy']];
  const existing = [...new Set(Array.isArray(value) ? value : [])];
  let otherTags = existing.filter(tag => !options.some(([id]) => id === tag));
  const inputs = [];
  const update = () => {
    change([...inputs.filter(input => input.checked).map(input => input.value), ...otherTags]);
    if (dirty) changed();
  };
  const root = node('fieldset', { class: 'photo-model-field', disabled }, node('legend', {}, '模型标签'));
  const choices = node('div', { class: 'photo-model-options' });
  for (const [id, label] of options) {
    const input = node('input', { type: 'checkbox', value: id, checked: existing.includes(id) });
    input.addEventListener('change', update); inputs.push(input);
    choices.append(node('label', { class: 'photo-model-option' }, input, label));
  }
  root.append(choices, node('span', { class: 'help' }, '可多选；不选择模型的照片仍会显示在「全部照片」。'));
  if (otherTags.length) {
    const legacy = node('div', { class: 'photo-model-legacy' }, node('span', {}, `其他已有标签：${otherTags.join('、')}`));
    legacy.append(button('移除其他标签', () => { otherTags = []; legacy.hidden = true; update(); }, 'secondary small'));
    root.append(legacy);
  }
  return root;
}
function intro(title, description, ...actions) {
  return node('div', { class: 'section-intro' }, node('div', {}, node('h2', {}, title), node('p', {}, description)), actions.length ? node('div', { class: 'section-actions' }, actions) : null);
}
function panel(...children) { return node('section', { class: 'panel' }, children); }
function empty(title, description, ...actions) {
  return node('div', { class: 'empty' }, node('span', { class: 'clover', 'aria-hidden': 'true' }, '✤'), node('h3', {}, title), node('p', {}, description), actions);
}
function toast(message, error = false) {
  const target = $('#toast'); target.textContent = message; target.classList.toggle('error', error); target.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { target.hidden = true; }, error ? 8000 : 4500);
}
function banner(message, error = false, action) {
  $('#banner').replaceChildren(node('span', {}, message), ...(action ? [button(action.label, action.run, 'secondary small')] : []));
  $('#banner').classList.toggle('error', error); $('#banner').hidden = false; appendCloudAdminEntry();
}
async function confirmAction(title, message, label = '确认') {
  $('#dialog-title').textContent = title; $('#dialog-body').textContent = message; $('#dialog-confirm').textContent = label;
  const dialog = $('#confirm-dialog');
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}
function safeImageUrl(reference) {
  if (typeof reference !== 'string' || !reference.trim() || /[\u0000-\u001f\u007f\\]/.test(reference)) return '';
  const value = reference.trim();
  if (/^media\//.test(value)) return `${(state.content?.settings?.mediaBaseUrl || state.mediaBaseUrl || location.origin).replace(/\/$/, '')}/${value}`;
  if (/^(?:\.\/)?assets\//.test(value)) return new URL(value.replace(/^\.\//, ''), new URL('../', location.href)).href;
  try {
    const url = new URL(value, location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}
function image(reference, alt, className) {
  const source = safeImageUrl(reference);
  const img = node('img', { alt: alt || '', class: className, loading: 'lazy', decoding: 'async' });
  if (source) img.src = source;
  img.addEventListener('error', () => { img.classList.add('image-unavailable'); img.alt = alt ? `${alt}（图片暂不可用）` : '图片暂不可用'; }, { once: true });
  return img;
}
function navigation() {
  $('#navigation').replaceChildren(...sections.map(([key, icon, label]) => {
    const amount = cloudLocked() ? undefined : key === 'photos' ? state.content?.media?.length : key === 'outfits' ? state.content?.outfits?.length : key === 'journal' ? state.content?.journal?.length : key === 'messages' ? `${state.unreadCount} 未读` : undefined;
    return node('button', { type: 'button', class: `nav-button${state.section === key ? ' active' : ''}`, 'aria-current': state.section === key ? 'page' : undefined, onclick: () => selectSection(key) }, node('span', { class: 'nav-icon', 'aria-hidden': 'true' }, icon), label, amount !== undefined ? node('span', { class: 'nav-count' }, amount) : null);
  }));
}
function selectSection(key) {
  closeActiveDateTimePicker();
  toggleSnapshotMenu(false);
  state.section = key; state.selectedPhoto = null; state.photoEditSequence = []; navigation(); render();
  if (key === 'messages') refreshMessages();
  $('#page-title').textContent = sections.find(([name]) => name === key)?.[2] || '管理概览';
  if (state.preview) setPreviewTarget(previewSection());
  if (window.innerWidth < 850) $('#editor').scrollIntoView({ block: 'start', behavior: 'smooth' });
}
function recordLocalSnapshot(label = '本地快照') {
  if (!state.content) return;
  const serialized = JSON.stringify(state.content);
  const existing = (state.localSnapshots || []).filter(item => JSON.stringify(item.content) !== serialized);
  state.localSnapshots = [{
    id: identifier('local-snap'), kind: 'manual', label, createdAt: new Date().toISOString(), revision: state.revision || '',
    content: clone(state.content),
    photoCount: state.content.media.length,
    includedPhotoCount: state.content.media.filter(photo => photo.enabled).length,
    journalCount: state.content.journal.length,
    outfitCount: state.content.outfits.length,
  }, ...existing].slice(0, MAX_LOCAL_SNAPSHOTS);
}
function activeSnapshots() {
  return state.connected && state.authenticated ? (state.snapshots || []) : (state.localSnapshots || []);
}
function changed({ snapshotLabel = '' } = {}) {
  if (cloudLocked()) return;
  state.dirty = true; state.saveError = '';
  if (snapshotLabel) pendingSnapshotLabel = snapshotLabel;
  updateChrome();
  clearTimeout(localTimer); localTimer = setTimeout(persistLocal, 450);
  clearTimeout(previewTimer); previewTimer = setTimeout(postPreview, 250);
  scheduleAutoSave();
}
function scheduleAutoSave(delay = AUTO_SAVE_DELAY_MS) {
  clearTimeout(autoSaveTimer);
  if (!state.content || !state.authenticated || !state.connected || state.conflict || state.publishing || !state.dirty) return;
  if (state.jobs.some(job => ['queued', 'running'].includes(job.status))) return;
  autoSaveTimer = setTimeout(() => { void saveDraft({ auto: true }); }, delay);
}
function persistLocal() {
  if (!state.content || cloudLocked()) return;
  try {
    // Draft JSON and local organizing labels only; no passwords, cookies, CSRF tokens, blobs or File objects.
    const backup = { content: clone(state.content), revision: state.revision, savedAt: new Date().toISOString(), mode: state.session?.mode || (state.cloudMode ? 'cloud' : 'static'), cohort: cohortSnapshot() };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(backup)); state.localBackup = backup;
  } catch { toast('浏览器草稿备份空间不足，请导出 JSON 保存当前编辑。', true); }
}
function updateChrome() {
  const locked = cloudLocked();
  if (locked) lockPrivateView(); else viewLocked = false;
  const uploadsActive = state.jobs.some(job => ['queued', 'running'].includes(job.status));
  const online = state.connected && state.authenticated;
  $('#connection-label').textContent = state.connected ? state.authenticated ? (state.session?.mode === 'cloud' ? '云端已连接' : '本地服务已连接') : '等待登录' : locked ? '云端未连接 · 已锁定' : '未连接 API · 仅本地编辑';
  $('#connection-dot').classList.toggle('online', online);
  $('#logout').hidden = locked || !state.authenticated || state.session?.mode === 'local';
  const hasUnpublished = Boolean(online && state.revision && state.publishedRevision && state.revision !== state.publishedRevision);
  const label = locked ? '登录后管理'
    : !state.content ? '尚未载入'
    : state.conflict ? '版本冲突 · 请重新载入'
    : state.publishing ? '正在发布…'
    : state.saving ? '正在自动保存…'
    : state.saveError ? `保存暂停：${state.saveError}`
    : uploadsActive && state.dirty ? '上传完成后将自动保存'
    : state.dirty ? (online ? '等待自动保存…' : '仅浏览器草稿')
    : online ? (hasUnpublished ? '草稿已自动保存 · 有未发布更改' : '已自动保存 · 与网站一致')
    : '仅浏览器草稿';
  $('#save-state').textContent = label;
  $('#save-state').classList.toggle('dirty', state.dirty || state.conflict || Boolean(state.saveError) || hasUnpublished);
  $('#save-state').classList.toggle('error', Boolean(state.saveError) || state.conflict);
  $('#save-draft').hidden = !state.saveError;
  $('#save-draft').disabled = !state.content || !online || state.saving || state.publishing || state.conflict || uploadsActive;
  $('#publish').disabled = !state.content || !online || state.publishing || state.conflict || uploadsActive;
  $('#publish').textContent = state.publishing ? '正在发布…' : '发布到网站';
  const snapList = activeSnapshots();
  const snapToggle = $('#snapshots-toggle');
  if (snapToggle) {
    snapToggle.disabled = locked || !state.content || state.publishing || state.conflict || uploadsActive;
    snapToggle.textContent = `快照撤回 (${snapList.length})`;
    snapToggle.setAttribute('aria-expanded', String(state.snapshotMenuOpen));
  }
  if (state.snapshotMenuOpen) renderSnapshotMenu();
  const photoSaveState = $('#photo-editor-save-state');
  if (photoSaveState) {
    photoSaveState.textContent = label;
    photoSaveState.classList.toggle('dirty', state.dirty || state.conflict || Boolean(state.saveError));
  }
  $('#preview-toggle').disabled = locked || !state.content;
  $('#json-import').disabled = locked;
  let ownerHome = $('#owner-home-entry');
  if (!ownerHome && $('.topbar-actions')) {
    ownerHome = node('a', { id: 'owner-home-entry', class: 'button secondary', href: '../?owner=1', target: '_blank', rel: 'noopener' }, '打开站长主页');
    $('.topbar-actions').append(ownerHome);
  }
  if (ownerHome) ownerHome.hidden = locked || !online;
  navigation();
}
function positionSnapshotMenu() {
  const menu = $('#snapshots-menu'), toggle = $('#snapshots-toggle');
  if (!menu || !toggle || menu.hidden) return;
  const rect = toggle.getBoundingClientRect();
  const vw = window.innerWidth, vh = window.innerHeight, margin = 12;
  const width = Math.min(390, vw - margin * 2);
  menu.style.width = `${Math.round(width)}px`;
  const height = menu.getBoundingClientRect().height || 240;
  let left = rect.right - width;
  if (left < margin) left = margin;
  if (left + width > vw - margin) left = Math.max(margin, vw - width - margin);
  let top = rect.bottom + 8;
  if (top + height > vh - margin && rect.top - height - 8 >= margin) top = rect.top - height - 8;
  else if (top + height > vh - margin) top = Math.max(margin, vh - height - margin);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}
function toggleSnapshotMenu(open = !state.snapshotMenuOpen) {
  const menu = $('#snapshots-menu'), toggle = $('#snapshots-toggle');
  if (!menu || !toggle) return;
  state.snapshotMenuOpen = Boolean(open) && !cloudLocked() && Boolean(state.content);
  menu.hidden = !state.snapshotMenuOpen;
  toggle.setAttribute('aria-expanded', String(state.snapshotMenuOpen));
  if (state.snapshotMenuOpen) {
    renderSnapshotMenu();
    positionSnapshotMenu();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(positionSnapshotMenu);
  }
}
function renderSnapshotItems(target) {
  const list = activeSnapshots();
  const online = state.connected && state.authenticated;
  const header = node('div', { class: 'snapshots-header' },
    node('div', {}, node('strong', {}, '撤回快照（最多保留 2 份）'), node('p', { class: 'small-note' }, online ? '每次编辑前与发布前都会自动留存；撤回不会立即改写线上网站。' : '当前为离线浏览器模式，快照暂存于本次会话。')),
    button('存为快照', () => createManualSnapshot(), 'secondary small', { disabled: !state.content || state.saving || state.publishing || state.conflict }));
  const cards = list.length ? list.map(snap => node('div', { class: 'snapshot-card' },
    node('div', { class: 'snapshot-meta' },
      node('strong', {}, snap.label || '历史快照'),
      node('span', { class: 'small-note' }, `${snap.createdAt ? formatDate(snap.createdAt) : '历史版本'} · 照片 ${snap.photoCount}（纳入 ${snap.includedPhotoCount}）· 碎碎念 ${snap.journalCount}`)),
    button('撤回至此版本', () => restoreSnapshot(snap), 'secondary small', { disabled: state.publishing || state.conflict })))
    : [node('p', { class: 'small-note snapshot-empty' }, '还没有可撤回快照。开始编辑、发布或点击「存为快照」后会自动保留最近 2 份。')];
  target.replaceChildren(header, ...cards);
}
function renderSnapshotMenu() {
  const menu = $('#snapshots-menu');
  if (!menu) return;
  renderSnapshotItems(menu);
  if (state.snapshotMenuOpen) positionSnapshotMenu();
}
async function createManualSnapshot() {
  if (!state.content || cloudLocked()) return;
  if (!state.connected || !state.authenticated) {
    recordLocalSnapshot('手动快照');
    updateChrome();
    if (state.section === 'settings') render();
    toast('已保存一份本地撤回快照。');
    return;
  }
  if (state.dirty) {
    const ok = await saveDraft({ quiet: true });
    if (!ok) return;
  }
  state.busy = true; updateChrome();
  try {
    const result = await api('/api/admin/snapshots', { method: 'POST', body: { revision: state.revision, label: '手动快照' } });
    state.snapshots = Array.isArray(result.snapshots) ? result.snapshots : state.snapshots;
    if (state.section === 'settings') render();
    toast('已保存手动快照（最多保留 2 份）。');
  } catch (error) { reportError(error, '保存快照失败：'); }
  finally { state.busy = false; updateChrome(); }
}
async function restoreSnapshot(snap) {
  if (!snap || !state.content || cloudLocked()) return;
  toggleSnapshotMenu(false);
  const when = snap.createdAt ? formatDate(snap.createdAt) : '历史时间';
  if (!await confirmAction(`撤回至「${snap.label || '历史快照'}」？`, `将草稿恢复到 ${when}（照片 ${snap.photoCount} 张、碎碎念 ${snap.journalCount} 条）。\n\n恢复前的当前草稿会自动留存为一份撤回快照；线上公开网站暂不变动，确认无误后再点「发布到网站」。`, '撤回草稿')) return;
  if (cloudLocked()) return;
  if (!state.connected || !state.authenticated) {
    const found = (state.localSnapshots || []).find(item => item.id === snap.id);
    if (!found) return;
    const previous = clone(state.content);
    state.localSnapshots = (state.localSnapshots || []).filter(item => item.id !== snap.id);
    installContent(found.content, state.revision);
    const serialized = JSON.stringify(previous);
    state.localSnapshots = [{
      id: identifier('local-snap'), kind: 'restore', label: '撤回前快照', createdAt: new Date().toISOString(), revision: state.revision || '',
      content: previous, photoCount: previous.media.length, includedPhotoCount: previous.media.filter(p => p.enabled).length, journalCount: previous.journal.length, outfitCount: previous.outfits.length,
    }, ...state.localSnapshots.filter(item => JSON.stringify(item.content) !== serialized)].slice(0, MAX_LOCAL_SNAPSHOTS);
    state.dirty = true; persistLocal(); updateChrome(); render();
    toast('已撤回至所选本地快照。');
    return;
  }
  if (state.dirty) {
    const ok = await saveDraft({ quiet: true });
    if (!ok) return;
  }
  state.busy = true; updateChrome();
  try {
    const result = await api('/api/admin/snapshots/restore', { method: 'POST', body: { id: snap.id, revision: state.revision } });
    state.snapshots = Array.isArray(result.snapshots) ? result.snapshots : state.snapshots;
    if (result.publishedRevision !== undefined) state.publishedRevision = result.publishedRevision;
    if (result.publishedAt !== undefined) state.publishedAt = result.publishedAt;
    installContent(result.content, result.revision);
    persistLocal();
    toast(`已撤回至「${snap.label || '历史快照'}」。确认预览后可点击「发布到网站」。`);
  } catch (error) { reportError(error, '撤回快照失败：'); }
  finally { state.busy = false; updateChrome(); }
}
function friendlyValidationError(error, content = state.content) {
  const mediaMatch = /^media\.(\d+)\.(takenAt|url|thumbnail) (.+)$/.exec(error);
  if (mediaMatch) {
    const photo = content?.media?.[Number(mediaMatch[1])];
    const title = photo ? photoName(photo) : `第 ${Number(mediaMatch[1]) + 1} 张照片`;
    const fieldLabel = { takenAt: '拍摄时间', url: '展示图地址', thumbnail: '缩略图地址' }[mediaMatch[2]] || mediaMatch[2];
    return `照片「${title}」的${fieldLabel}${mediaMatch[3].replace(/^的/, '')}`;
  }
  const journalMatch = /^journal\.(\d+)\.(createdAt|images\.\d+\.url) (.+)$/.exec(error);
  if (journalMatch) {
    const post = content?.journal?.[Number(journalMatch[1])];
    const title = post ? (localizedValue(post.title) || localizedValue(post.body).slice(0, 18) || `第 ${Number(journalMatch[1]) + 1} 条`) : `第 ${Number(journalMatch[1]) + 1} 条`;
    const fieldLabel = journalMatch[2] === 'createdAt' ? '记录时间' : '配图地址';
    return `碎碎念「${title}」的${fieldLabel}${journalMatch[3].replace(/^的/, '')}`;
  }
  const outfitMatch = /^outfits\.(\d+)\.(front|back) (.+)$/.exec(error);
  if (outfitMatch) {
    const outfit = content?.outfits?.[Number(outfitMatch[1])];
    const title = outfit ? (localizedValue(outfit.label) || `第 ${Number(outfitMatch[1]) + 1} 套`) : `第 ${Number(outfitMatch[1]) + 1} 套`;
    return `服装「${title}」的${outfitMatch[2] === 'front' ? '正面' : '背面'}图片地址不可用。`;
  }
  const socialMatch = /^owner\.socials\.(\w+) (.+)$/.exec(error);
  if (socialMatch) {
    const names = { xiaohongshu: '小红书', x: 'X / Twitter', vrchat: 'VRChat', pixiv: 'Pixiv' };
    return `作者资料中「${names[socialMatch[1]] || socialMatch[1]}」主页地址不可用。`;
  }
  const contactMatch = /^owner\.contacts\.(\d+)\.url (.+)$/.exec(error);
  if (contactMatch) return `第 ${Number(contactMatch[1]) + 1} 条联系方式的链接地址不可用。`;
  if (error.startsWith('owner.avatar ')) return '作者头像地址不可用。';
  if (error.startsWith('owner.journal.url ')) return '外部碎碎念链接地址不可用。';
  if (error.startsWith('settings.publicSiteUrl ')) return '公开网站地址不可用。';
  if (error.startsWith('settings.mediaBaseUrl ')) return '图片基础地址不可用。';
  return error;
}
function friendlyValidationErrors(errors, content = state.content) {
  return errors.map(error => friendlyValidationError(error, content));
}
async function api(path, { method = 'GET', body, csrf = method !== 'GET' } = {}) {
  const epoch = contentEpoch;
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrf) headers['X-Garden-CSRF'] = state.csrf;
  let response;
  try { response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin', cache: 'no-store' }); }
  catch { if (epoch !== contentEpoch) throw staleRequest(); const error = new Error('无法连接同源管理 API。请确认管理服务正在运行。'); error.offline = true; throw error; }
  const type = response.headers.get('Content-Type') || '';
  let data;
  try { if (!type.includes('json')) throw new Error('not-json'); data = await response.json(); }
  catch { if (epoch !== contentEpoch) throw staleRequest(); const error = new Error('此地址尚未连接管理 API，当前只能在浏览器编辑与导出 JSON。'); error.offline = true; throw error; }
  if (epoch !== contentEpoch) throw staleRequest();
  if (!response.ok) {
    const error = new Error(typeof data.error === 'string' ? data.error : typeof data.message === 'string' ? data.message : `请求失败（${response.status}）`);
    error.status = response.status; error.details = data; throw error;
  }
  return data;
}
function reportError(error, context = '') {
  if (error.stale) return;
  if (error.status === 409) {
    state.conflict = true;
    banner('草稿已被另一个窗口修改。当前编辑已保留在浏览器；请先导出备份，再重新载入服务端草稿。为避免覆盖他人编辑，保存和发布已暂停。', true, { label: '导出当前 JSON', run: exportJSON });
  } else if (error.status === 401 || error.status === 403) {
    state.authenticated = false; state.csrf = ''; showAuth();
    banner(`登录或会话验证已失效。当前编辑仍保留，请重新登录后重新载入草稿。${error.message ? ` ${error.message}` : ''}`, true);
  } else {
    toast(`${context}${error.message}`, true);
    if (error.offline) { state.connected = false; if (state.cloudMode) state.authenticated = false; banner(state.cloudMode ? '云端管理连接已中断。当前页面已锁定，请重新连接并登录后继续。' : '管理 API 未连接。当前编辑仅保存在此浏览器；可以导出 JSON 备份，线上网站尚未更改。', true); }
  }
  updateChrome();
}
function installContent(input, revision = null) {
  if (cloudLocked()) return;
  clearTimeout(localTimer); clearTimeout(autoSaveTimer);
  pendingSnapshotLabel = '';
  state.content = normalizeGardenContent(input); state.revision = revision; state.dirty = false; state.conflict = false; state.saveError = '';
  state.selectedPhotos.clear(); state.batchDraft = {}; state.selectedPhoto = null; state.photoEditSequence = []; state.selectedOutfit = null; state.selectedPost = null;
  updateChrome(); render(); postPreview();
}
async function loadContent({ discard = false } = {}) {
  if (cloudLocked()) return;
  if (state.jobs.some(job => ['queued', 'running'].includes(job.status))) { toast('请等待当前导入任务完成，再重新载入内容。', true); return; }
  if (!discard && state.dirty && !await confirmAction('重新载入草稿？', '此操作会用服务端草稿替换当前编辑。你可以先导出 JSON 备份。', '重新载入')) return;
  try {
    const result = await api('/api/admin/content');
    state.mediaBaseUrl = result.mediaBaseUrl || state.session?.mediaBaseUrl || '';
    state.snapshots = Array.isArray(result.snapshots) ? result.snapshots : [];
    state.publishedRevision = result.publishedRevision || null;
    state.publishedAt = result.publishedAt || null;
    if (state.dirty) persistLocal();
    installContent(result.content, result.revision); $('#banner').hidden = true;
    offerBackup(); toast('已载入最新草稿。');
  } catch (error) { reportError(error); }
}
function offerBackup() {
  if (cloudLocked()) return;
  const backup = state.localBackup;
  if (!backup?.content || JSON.stringify(backup.content) === JSON.stringify(state.content)) return;
  banner(`发现此浏览器保存的编辑备份（${formatDate(backup.savedAt)}）。恢复后需再次保存到服务端。`, false, { label: '查看恢复选项', run: restoreBackup });
}
async function restoreBackup() {
  if (cloudLocked() || !state.localBackup?.content) return;
  if (!await confirmAction('恢复浏览器草稿？', '恢复会替换当前编辑。服务端草稿仍保持原样；恢复后请检查内容，再点击「保存草稿」。', '恢复编辑')) return;
  if (cloudLocked()) return;
  const revision = state.revision;
  restoreCohort(state.localBackup.cohort);
  for (const kind of ['media', 'journal']) {
    const existing = new Set((state.content?.[kind] || []).map(item => item.id));
    for (const item of state.localBackup.content[kind] || []) if (!existing.has(item.id)) cohortIds(kind).add(item.id);
  }
  persistCohort();
  installContent(state.localBackup.content, revision); changed(); $('#banner').hidden = true; toast('已恢复浏览器编辑，请检查后保存。');
}
async function connect() {
  try {
    const session = await api('/api/admin/session');
    state.connected = true; recordSession(session); state.authenticated = !!session.authenticated; state.csrf = session.csrfToken || ''; state.mediaBaseUrl = session.mediaBaseUrl || '';
    showAuth(); updateChrome();
    if (state.authenticated) {
      if (state.content && state.dirty) { state.conflict = true; render(); banner('连接已恢复。浏览器编辑仍在，请先导出备份，再载入服务端草稿以检查版本。', false, { label: '重新载入', run: () => loadContent() }); }
      else await loadContent({ discard: true });
      refreshMessages({ quiet: true });
    }
    else {
      if (!session.configured) banner('云端管理尚未配置登录密钥与存储绑定。请完成服务端配置后重新连接并登录。', true);
      await loadSeed();
    }
  } catch (error) {
    if (error.stale) return;
    state.connected = false; state.authenticated = false; state.csrf = ''; showAuth();
    banner(state.cloudMode ? '云端管理暂时无法连接。请重新连接并登录后继续。' : '这个站点尚未连接管理 API。可以编辑打包内容并导出 JSON；上传、保存服务端草稿和发布需要同源的本地或云端管理服务。', false, { label: '重新连接', run: connect });
    await loadSeed();
  }
  updateChrome();
}
async function loadSeed() {
  if (cloudLocked()) { lockPrivateView(); return; }
  if (state.content) return;
  try {
    const response = await fetch('../data/garden.json', { cache: 'no-store' });
    if (cloudLocked()) return;
    if (!response.ok) throw new Error('没有打包内容');
    installContent(await response.json()); offerBackup();
  } catch {
    if (cloudLocked()) { lockPrivateView(); return; }
    if (state.localBackup?.content) { restoreCohort(state.localBackup.cohort); installContent(state.localBackup.content); state.dirty = true; updateChrome(); toast('已打开浏览器里的 JSON 草稿。'); }
    else {
      $('#editor').replaceChildren(empty('还没有可编辑的内容', '连接管理 API，或导入先前导出的内容 JSON 备份。', button('导入 JSON', () => $('#json-import').click())));
    }
  }
}
function showAuth() {
  const target = $('#auth-panel');
  target.hidden = !state.connected || state.authenticated;
  if (target.hidden) return;
  const username = node('input', { type: 'text', name: 'username', autocomplete: 'username', maxlength: 120, required: true, 'aria-label': '管理员账号' });
  const password = node('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true, 'aria-label': '管理员密码' });
  const submit = node('button', { type: 'submit', class: 'button primary', disabled: state.session?.configured === false }, '登录管理');
  const form = node('form', { class: 'auth-form' }, node('label', { class: 'field' }, node('span', {}, '管理员账号'), username), node('label', { class: 'field' }, node('span', {}, '管理员密码'), password), submit);
  form.addEventListener('submit', async event => {
    event.preventDefault(); submit.disabled = true;
    try {
      const session = await api('/api/admin/login', { method: 'POST', body: { username: username.value, password: password.value }, csrf: false });
      password.value = ''; recordSession(session); state.authenticated = !!session.authenticated; state.csrf = session.csrfToken || ''; state.mediaBaseUrl = session.mediaBaseUrl || ''; showAuth();
      if (state.dirty) {
        banner('已登录。当前浏览器编辑尚未关联最新服务端版本，请导出备份，再重新载入服务端草稿以继续。', false, { label: '重新载入', run: () => loadContent() });
        state.conflict = true; updateChrome(); render();
      } else await loadContent({ discard: true });
      refreshMessages({ quiet: true });
    } catch (error) {
      password.value = '';
      if (error.status === 401) toast('账号或密码不正确，请重新输入。', true);
      else reportError(error, '登录失败：');
    }
    finally { submit.disabled = state.session?.configured === false; }
  });
  target.replaceChildren(node('h2', {}, '登录内容管理'), node('p', { class: 'muted' }, '使用管理员账号和密码登录，管理草稿、上传图片与发布内容。'), form);
}
async function saveDraft({ auto = false, quiet = false, snapshotLabel = '' } = {}) {
  clearTimeout(autoSaveTimer);
  if (inFlightSave) {
    const previousOk = await inFlightSave;
    if (!previousOk || !state.dirty) return previousOk;
  }
  if (!state.content || !state.authenticated || !state.connected || state.conflict || state.publishing) return false;
  if (state.jobs.some(job => ['queued', 'running'].includes(job.status))) return false;
  const errors = validateGardenContent(state.content);
  if (errors.length) {
    const friendly = friendlyValidationErrors(errors, state.content);
    state.saveError = friendly[0];
    updateChrome();
    if (!auto) showValidation(friendly);
    return false;
  }
  const label = snapshotLabel || pendingSnapshotLabel;
  pendingSnapshotLabel = '';
  state.saving = true; state.saveError = ''; updateChrome();
  const snapshot = clone(state.content), previousJSON = JSON.stringify(state.content);
  const run = (async () => {
    try {
      const result = await api('/api/admin/content', { method: 'PUT', body: { content: snapshot, revision: state.revision, ...(label ? { snapshotLabel: label } : {}) } });
      state.revision = result.revision;
      if (Array.isArray(result.snapshots)) state.snapshots = result.snapshots;
      if (result.publishedRevision !== undefined) state.publishedRevision = result.publishedRevision;
      if (result.publishedAt !== undefined) state.publishedAt = result.publishedAt;
      // Editing remains possible while saving. Do not overwrite keystrokes typed after the request began.
      if (JSON.stringify(state.content) === previousJSON) {
        state.content = normalizeGardenContent(result.content || snapshot); state.dirty = false; state.saveError = '';
      }
      persistLocal();
      if (!auto && !quiet) toast('草稿已保存。');
      return true;
    } catch (error) {
      if (error.stale) return false;
      state.saveError = error.message || '保存失败';
      if (label) pendingSnapshotLabel ||= label;
      if (auto && error.status !== 409 && error.status !== 401 && error.status !== 403 && !error.offline) {
        toast(`自动保存失败：${error.message}`, true);
      } else {
        reportError(error, auto ? '自动保存失败：' : '保存失败：');
      }
      return false;
    } finally {
      state.saving = false;
      inFlightSave = null;
      updateChrome();
      if (state.dirty && !state.saveError && !state.conflict) scheduleAutoSave(500);
    }
  })();
  inFlightSave = run;
  return run;
}
async function publish() {
  if ($('#publish').disabled) return;
  const errors = validateGardenContent(state.content);
  if (errors.length) { showValidation(typeof friendlyValidationErrors === 'function' ? friendlyValidationErrors(errors, state.content) : errors); return; }
  const totalPhotoCount = state.content.media.length;
  const photoCount = state.content.media.filter(item => item.enabled).length, omittedPhotoCount = totalPhotoCount - photoCount;
  const postCount = state.content.journal.filter(item => item.published).length;
  const omittedNote = omittedPhotoCount ? `另有 ${omittedPhotoCount} 张照片未纳入相册，本次不会显示。若要显示，请先在照片相册中选择它们并点击「纳入相册」。` : '所有照片均已纳入相册。';
  if (!await confirmAction('将当前内容发布到网站？', `相册将显示 ${photoCount} 张照片。${omittedNote}\n\n同时发布全部文案、作者资料、服装及 ${postCount} 条已勾选碎碎念。发布前的线上版本会自动保存为可撤回快照。`, '确认发布')) return;
  if (cloudLocked()) return;
  if ((state.dirty || state.saving) && typeof saveDraft === 'function') {
    const saved = await saveDraft({ quiet: true });
    if (!saved) return;
  }
  state.busy = true; state.publishing = true; updateChrome();
  try {
    const result = await api('/api/admin/publish', { method: 'POST', body: { revision: state.revision } });
    if (result.published !== true) throw new Error('服务端未确认发布成功，请检查后重试。');
    if (result.revision !== undefined) state.revision = result.revision;
    if (result.publishedRevision !== undefined) state.publishedRevision = result.publishedRevision;
    else state.publishedRevision = state.revision;
    if (result.publishedAt !== undefined) state.publishedAt = result.publishedAt;
    if (Array.isArray(result.snapshots)) state.snapshots = result.snapshots;
    const publishedPhotoCount = Array.isArray(result.content?.media) ? result.content.media.length : photoCount;
    const excludedPhotoCount = Math.max(0, totalPhotoCount - publishedPhotoCount);
    persistLocal(); toast(`发布成功：相册 ${publishedPhotoCount} 张照片，${excludedPhotoCount} 张未纳入相册。刷新已打开的网站查看。`);
  } catch (error) { reportError(error, '发布失败：'); }
  finally { state.busy = false; state.publishing = false; updateChrome(); }
}
function showValidation(errors) {
  banner(`内容尚有 ${errors.length} 项需要检查：${errors.slice(0, 4).join('；')}${errors.length > 4 ? '…' : ''}`, true);
  $('#banner').scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function exportJSON() {
  if (!state.content || cloudLocked()) return;
  const blob = new Blob([JSON.stringify(state.content, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob), link = node('a', { href: url, download: `shiratsume-content-${new Date().toISOString().slice(0, 10)}.json` });
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 5000); toast('已导出当前 JSON 草稿。原始图片文件不包含在 JSON 内。');
}
async function importJSON(file) {
  if (!file || cloudLocked()) return;
  if (state.jobs.some(job => ['queued', 'running'].includes(job.status))) { toast('请等待当前导入任务完成，再导入 JSON。', true); return; }
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('JSON 备份超过 5MB，请检查文件。');
    const input = JSON.parse(await file.text());
    if (cloudLocked()) return;
    const errors = validateGardenContent(input);
    if (errors.length) throw new Error(friendlyValidationErrors(errors, input).slice(0, 5).join('；'));
    if (!await confirmAction('导入 JSON 草稿？', '这会替换当前草稿（导入前会自动保留一份撤回快照），不会自动发布到公开网站。图片引用仍需要对应的存储服务。', '导入草稿')) return;
    if (cloudLocked()) return;
    if (!state.connected || !state.authenticated) recordLocalSnapshot('导入前快照');
    const revision = state.revision; installContent(input, revision); changed({ snapshotLabel: '导入 JSON 前' }); toast('JSON 已导入，将自动保存为草稿。');
  } catch (error) { toast(`无法导入：${error.message}`, true); }
}
function formatDate(value) {
  if (!value) return '未填写时间';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? String(value) : date.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function render() {
  if (cloudLocked()) { lockPrivateView(); return; }
  if (!state.content) return;
  const renderers = { overview: renderOverview, texts: renderTexts, owner: renderOwner, outfits: renderOutfits, photos: renderPhotos, journal: renderJournal, settings: renderSettings, messages: renderMessages };
  try { $('#editor').replaceChildren(...renderers[state.section]()); syncPhotoEditorModal(); }
  catch (error) {
    $('#editor').replaceChildren(node('div', { class: 'error-page' }, node('h2', {}, '这部分内容暂时无法显示'), node('p', { class: 'muted' }, '当前编辑仍然保留，可以导出备份或重新载入草稿。'), node('pre', {}, error.message), button('导出 JSON', exportJSON)));
    console.error(error);
  }
}
function renderOverview() {
  const { media, outfits, journal } = state.content;
  return [
    node('section', { class: 'welcome' }, node('h2', {}, '管理你的展示内容'), node('p', {}, '修改页面文案、整理照片与服装、记录碎碎念。编辑会自动保存至草稿并保留 2 份撤回快照，随时可一键发布到网站。'), node('span', { class: 'big-clover', 'aria-hidden': 'true' }, '✤')),
    node('div', { class: 'stats' }, ...[
      ['照片相册', media.length, `${media.filter(item => item.enabled).length} 张纳入相册`, 'photos'], ['服装展示', outfits.length, '正面 · 背面 · 校准', 'outfits'],
      ['碎碎念', journal.length, `${journal.filter(item => item.published).length} 条已勾选发布`, 'journal'],
      ['未读留言', state.unreadCount, state.unreadCount ? '有新访客留言待查看' : '暂无未读留言', 'messages'],
    ].map(([label, amount, detail, section]) => node('section', { class: 'stat' }, node('span', { class: 'stat-label' }, label), node('span', { class: 'stat-number' }, amount), node('div', { class: 'stat-detail' }, detail), node('button', { type: 'button', class: 'text-button', style: 'margin-top:14px', onclick: () => selectSection(section) }, section === 'messages' ? '前往查看 →' : '开始整理 →')))),
    panel(node('h2', {}, '一次轻松的更新'), node('div', { class: 'steps' }, ...[
      ['01 / 整理', '把喜欢的日常放进来', '批量导入照片，自动读取世界与拍摄时间；编辑会自动保存为私有草稿。'],
      ['02 / 检查', '让文字和画面刚刚好', '用日历调整日期时间、整理文案与服装，需要时可通过顶部「快照撤回」回退。'],
      ['03 / 发布', '准备好了，再分享', '确认预览无误后，直接点击「发布到网站」即可更新公开页面。'],
    ].map(([number, heading, description]) => node('div', {}, node('span', { class: 'step-number' }, number), node('h3', {}, heading), node('p', {}, description))))),
    panel(node('h3', {}, '当前连接'), node('p', { class: 'muted' }, state.connected && state.authenticated ? `${state.session?.mode === 'cloud' ? '云端' : '本地'}管理服务已连接。当前草稿版本：${state.revision ?? '未保存'}。` : '管理 API 尚未连接或尚未登录。编辑可以备份为 JSON；线上内容不会改变。'), node('div', { class: 'row-actions' }, button('连接与备份', () => selectSection('settings')), button('导出当前 JSON', exportJSON))),
  ];
}
function renderTexts() {
  const section = editorCopySection(state.textGroup);
  const groupSelect = node('select', { 'aria-label': '页面位置' }, ...EDITOR_COPY_SECTIONS.map(group => node('option', { value: group.id }, group.label)));
  groupSelect.value = state.textGroup;
  groupSelect.addEventListener('change', () => { state.textGroup = groupSelect.value; render(); if (state.preview) setPreviewTarget(previewSection()); });
  const languageTabs = node('div', { class: 'copy-language-tabs', role: 'group', 'aria-label': '文案语言' }, ...[['zh', '中文'], ['ja', '日本語']].map(([language, title]) =>
    button(title, () => { state.textLanguage = language; render(); postPreview(); }, 'secondary small', { 'aria-pressed': String(state.textLanguage === language), class: `copy-language-tab${state.textLanguage === language ? ' active' : ''}` }),
  ));
  const cards = node('div', { class: 'page-copy-fields' }); renderTextCards(cards);
  return [intro('页面文案', '按显示位置修改常用文字。照片说明、服装名和个人资料，请在各自栏目中编辑。'),
    node('div', { class: 'toolbar copy-toolbar' }, groupSelect, languageTabs, button('预览这一页', () => { if (!state.preview) togglePreview(true); else setPreviewTarget(previewSection()); }, 'secondary small')),
    node('p', { class: 'copy-section-note' }, section.description), cards,
  ];
}
function renderTextCards(target) {
  const locale = state.textLanguage, localeName = locale === 'ja' ? '日本語' : '中文';
  target.replaceChildren(...editorCopySection(state.textGroup).fields.map(item => node('section', { class: 'panel translation-card page-copy-card' },
    node('h3', {}, item.label), node('p', { class: 'copy-location' }, item.location),
    field(`${item.label} · ${localeName}`, readEditorCopy(state.content, item.id, locale), value => writeEditorCopy(state.content, item.id, locale, value), { multiline: item.multiline, rows: item.multiline ? 3 : undefined }),
  )));
}
function renderOwner() {
  const owner = state.content.owner;
  const upload = uploadPicker('更换头像', 'image/png,image/jpeg,image/webp', files => {
    queueFiles(files, { kind: 'avatar', onComplete: result => { owner.avatar = result.reference; changed(); if (state.section === 'owner') render(); } });
  });
  const contactList = node('div');
  function renderContacts() {
    contactList.replaceChildren(...owner.contacts.map((contact, index) => {
      const existingAddress = emailContactAddress(contact.url);
      let type = contact.type === 'email' || existingAddress ? 'email' : 'link';
      const addresses = { email: contact.email ?? existingAddress ?? '', link: existingAddress ? '' : contact.url ?? '' };
      const addressField = node('div');
      function setAddress(value) {
        addresses[type] = value;
        if (type === 'email') {
          contact.type = 'email'; contact.email = value; delete contact.url;
        } else {
          contact.url = value; delete contact.type; delete contact.email;
        }
      }
      function renderAddress() {
        const email = type === 'email';
        addressField.replaceChildren(field(email ? '电子邮箱地址' : '链接地址', addresses[type], setAddress,
          email ? { type: 'email', placeholder: 'name@example.com' } : { placeholder: 'https://…' }));
      }
      const typeField = field('联系方式类型', type, value => { type = value; setAddress(addresses[type]); renderAddress(); },
        { options: [['link', '网页链接'], ['email', '电子邮箱']] });
      renderAddress();
      const remove = node('button', { type: 'button', class: 'icon-button', 'aria-label': `删除联系方式 ${index + 1}`,
        onclick: () => { owner.contacts.splice(index, 1); changed(); renderContacts(); } }, '×');
      return node('div', { class: 'contact-row' }, localizedFields('显示名称', contact, 'label'), node('div', {}, typeField, addressField), remove);
    }));
  }
  renderContacts();
  const journalOptions = [['placeholder', '保留占位提示'], ['feed', '展示已发布碎碎念'], ['link', '链接到外部页面'], ['hidden', '隐藏碎碎念入口']];
  const avatarPreview = image(owner.avatar, '作者头像', 'avatar-image');
  const externalJournalField = field('外部碎碎念链接', owner.journal?.url, value => { owner.journal ||= {}; owner.journal.url = value || null; }, { placeholder: 'https://…' });
  const syncExternalJournal = () => { externalJournalField.hidden = (owner.journal?.mode || 'placeholder') !== 'link'; };
  syncExternalJournal();
  return [intro('作者资料', '头像、简介和平台主页会同步到顶部作者资料与个人名片。'),
    panel(node('div', { class: 'avatar-editor' }, avatarPreview, node('div', {}, upload, node('p', { class: 'small-note' }, '建议使用正方形图片。上传后会自动保存草稿，确认后发布即可。'))),
      field('头像图片地址', owner.avatar, value => {
        owner.avatar = value;
        const source = safeImageUrl(value);
        avatarPreview.classList.remove('image-unavailable');
        if (source) avatarPreview.src = source; else avatarPreview.removeAttribute('src');
      }, { placeholder: 'media/… 或 https://…' }),
      node('div', { class: 'field-grid' }, localizedFields('作者名字', owner, 'name'), localizedFields('个人简介', owner, 'bio', { multiline: true }))),
    panel(node('h2', {}, '平台主页'), node('p', { class: 'muted' }, '填写你的个人主页地址；留空的平台不会显示。'), node('div', { class: 'field-grid' }, ...[['xiaohongshu', '小红书'], ['x', 'X / Twitter'], ['vrchat', 'VRChat'], ['pixiv', 'Pixiv']].map(([key, title]) => field(title, owner.socials?.[key], value => { owner.socials ||= {}; owner.socials[key] = value; }, { placeholder: 'https://…' })))),
    panel(node('h2', {}, '其他联系方式'), contactList, button('＋ 添加联系方式', () => { owner.contacts.push({ label: '', url: '' }); changed(); renderContacts(); })),
    panel(node('h2', {}, '碎碎念入口'), field('展示方式', owner.journal?.mode || 'placeholder', value => { owner.journal ||= {}; owner.journal.mode = value; syncExternalJournal(); }, { options: journalOptions }), externalJournalField, button('去编辑碎碎念 →', () => selectSection('journal'))),
  ];
}

function localizedValue(value, locale = 'zh') {
  return typeof value === 'string' ? value : value?.[locale] || value?.zh || value?.ja || '';
}
function localizedFields(label, target, key, options = {}) {
  return node('div', { class: 'localized-fields' }, ...['zh', 'ja'].map(locale => field(`${label} · ${locale === 'zh' ? '中文' : '日本語'}`, typeof target[key] === 'string' ? target[key] : target[key]?.[locale] || '', value => {
    if (typeof target[key] === 'string') target[key] = { zh: target[key], ja: target[key] };
    target[key] ||= { zh: '', ja: '' }; target[key][locale] = value;
  }, options)));
}
function moveItem(list, index, offset) {
  const next = index + offset;
  if (next < 0 || next >= list.length) return;
  [list[index], list[next]] = [list[next], list[index]]; changed(); render();
}
function reorderButtons(list, index, label) {
  return node('div', { class: 'item-reorder' }, button('↑', () => moveItem(list, index, -1), 'secondary small', { disabled: !index, 'aria-label': `上移${label}` }), button('↓', () => moveItem(list, index, 1), 'secondary small', { disabled: index === list.length - 1, 'aria-label': `下移${label}` }));
}
function defaultOutfitId() {
  const { outfits, settings } = state.content;
  return outfits.find(item => item.id === settings?.defaultOutfitId && safeGardenURL(item.front))?.id
    || outfits.find(item => safeGardenURL(item.front))?.id || null;
}
function setDefaultOutfit(id) {
  if (!state.content.outfits.some(item => item.id === id && safeGardenURL(item.front))) return false;
  state.content.settings ||= {};
  if (state.content.settings.defaultOutfitId === id) return true;
  state.content.settings.defaultOutfitId = id;
  changed(); render(); return true;
}
function renderOutfits() {
  const outfits = state.content.outfits;
  const initialOutfit = defaultOutfitId();
  const add = () => { const item = { id: identifier('outfit'), label: { zh: '新服装', ja: '新しい衣装' }, front: '', back: null, imageWidth: 1440, imageHeight: 2560 }; outfits.push(item); state.selectedOutfit = item.id; changed(); render(); };
  const current = outfits.find(item => item.id === state.selectedOutfit) || outfits[0];
  if (current) state.selectedOutfit = current.id;
  const list = node('div', { class: 'item-list' }, ...outfits.map((item, index) => node('div', {}, node('button', { type: 'button', class: `item-button${item === current ? ' active' : ''}`, onclick: () => { state.selectedOutfit = item.id; render(); } }, image(item.front, '', ''), node('span', { class: 'item-label' }, node('strong', {}, localizedValue(item.label) || '未命名服装'), node('small', {}, `${index + 1} / ${outfits.length}${item.id === initialOutfit ? ' · 默认展示' : ''}`))), reorderButtons(outfits, index, '服装'))));
  const result = [intro('每一套，都有不同的心情', '服装可以增删、重排和修改中日名称。上传透明 PNG / WebP 可保留透明背景。', button('＋ 添加服装', add, 'primary'))];
  if (!current) return [...result, empty('还没有服装', '添加服装后上传正面与背面图片。', button('添加第一套服装', add))];
  const sideEditor = side => {
    const label = side === 'front' ? '正面' : '背面';
    return node('div', { class: 'outfit-side' }, node('h3', {}, label), image(current[side], `${localizedValue(current.label)}${label}`, 'outfit-image'), uploadPicker(`上传${label}图片`, 'image/png,image/jpeg,image/webp', files => queueFiles(files.slice(0, 1), { kind: 'outfit', onComplete: result => {
      if (!outfits.includes(current)) return;
      current[side] = result.reference; current[`${side}Size`] = [result.width, result.height];
      if (side === 'front') { current.imageWidth = result.width; current.imageHeight = result.height; }
      changed(); if (state.section === 'outfits') render();
    } })), field(`${label}图片地址`, current[side], value => { current[side] = value || null; }, { placeholder: 'media/… 或 ./assets/…' }),
    side === 'back' ? button('移除背面', () => { current.back = null; delete current.backBounds; delete current.backCalibration; changed(); render(); }, 'danger small', { disabled: !current.back }) : null);
  };
  const boundsEditor = side => {
    const key = `${side}Bounds`, labels = ['左 x', '上 y', '右 x', '下 y'];
    return node('div', {}, node('h3', {}, `${side === 'front' ? '正面' : '背面'}可见范围`), node('p', { class: 'small-note' }, '按原图像素填写；留空则使用整张图。'), node('div', { class: 'field-grid four' }, ...labels.map((label, index) => field(label, current[key]?.[index] ?? '', value => {
      current[key] ||= [0, 0, current.imageWidth, current.imageHeight]; current[key][index] = value ?? 0;
    }, { type: 'number', min: 0, step: 1 }))), button('重置范围', () => { delete current[key]; changed(); render(); }, 'secondary small'));
  };
  const calibration = current.backCalibration || { scale: 1, offsetX: 0, offsetY: 0 };
  const backPreview = image(current.back, '背面校准预览', '');
  const updateCalibrationPreview = () => { backPreview.style.transform = `translate(${(calibration.offsetX / current.imageWidth) * 100}%, ${(calibration.offsetY / current.imageHeight) * 100}%) scale(${calibration.scale})`; };
  updateCalibrationPreview();
  const details = panel(node('div', { class: 'row-actions' }, button(current.id === initialOutfit ? '默认展示立绘' : '设为默认展示立绘', () => setDefaultOutfit(current.id), 'secondary small', { disabled: current.id === initialOutfit || !safeGardenURL(current.front), 'aria-pressed': String(current.id === initialOutfit) })),
    node('p', { class: 'small-note' }, '访客进入第二页时先展示默认立绘；列表排序单独控制切换顺序。保存草稿并发布后生效。'),
    localizedFields('服装名称', current, 'label'), node('div', { class: 'outfit-images' }, sideEditor('front'), sideEditor('back')),
    node('div', { class: 'field-grid' }, field('原图宽度（像素）', current.imageWidth, value => { current.imageWidth = value || 1; updateCalibrationPreview(); }, { type: 'number', min: 1, max: 32768 }), field('原图高度（像素）', current.imageHeight, value => { current.imageHeight = value || 1; updateCalibrationPreview(); }, { type: 'number', min: 1, max: 32768 })),
    node('details', { class: 'calibration-panel' }, node('summary', {}, '裁切范围与背面校准'), node('div', { class: 'field-grid' }, boundsEditor('front'), boundsEditor('back')), node('div', { class: 'calibration-preview' }, image(current.front, '正面校准参考', ''), backPreview), node('div', { class: 'field-grid three' }, ...[['scale', '背面缩放', .1, 5, .01], ['offsetX', '横向偏移（像素）', -32768, 32768, 1], ['offsetY', '纵向偏移（像素）', -32768, 32768, 1]].map(([key, label, min, max, step]) => field(label, calibration[key], value => { calibration[key] = value ?? (key === 'scale' ? 1 : 0); current.backCalibration = calibration; updateCalibrationPreview(); }, { type: 'number', min, max, step }))), button('重置背面校准', () => { delete current.backCalibration; changed(); render(); }, 'secondary small')),
    node('div', { class: 'row-actions' }, button('删除这套服装', async () => { if (!await confirmAction('删除这套服装？', `「${localizedValue(current.label)}」会从草稿移除，图片文件保留。`, '删除服装')) return; outfits.splice(outfits.indexOf(current), 1); state.content.settings.defaultOutfitId = defaultOutfitId(); state.selectedOutfit = null; changed(); render(); }, 'danger')));
  return [...result, node('div', { class: 'collection-layout' }, list, details)];
}
function photoName(item) { return localizedValue(item.caption) || item.worldName || item.originalName || localizedValue(item.alt) || '未命名照片'; }
function filteredPhotos() {
  const query = state.photoSearch.trim().toLowerCase();
  const textOf = value => typeof value === 'string' ? value : `${value?.zh || ''} ${value?.ja || ''}`;
  const matches = state.content.media.map((item, index) => ({ item, index })).filter(({ item }) => {
    if (!(state.photoFilter === 'all' || (state.photoFilter === 'published' ? item.enabled : !item.enabled))) return false;
    if (!matchesCohort('media', item, state.photoCohort)) return false;
    if (!query) return true;
    const haystack = `${photoName(item)} ${textOf(item.caption)} ${textOf(item.alt)} ${item.worldName || ''} ${item.worldId || ''} ${item.originalName || ''} ${item.takenAt || ''} ${(item.modelIds || []).join(' ')}`.toLowerCase();
    return haystack.includes(query);
  });
  const mode = state.photoSort || 'order';
  if (mode === 'order') return matches.map(({ item }) => item);
  const cmpDate = (a, b, dir) => {
    const da = a.item.takenAt || '', db = b.item.takenAt || '';
    if (!da && !db) return a.index - b.index;
    if (!da) return 1;
    if (!db) return -1;
    return dir * da.localeCompare(db) || (a.index - b.index);
  };
  matches.sort((a, b) => {
    if (mode === 'taken-desc') return cmpDate(a, b, -1);
    if (mode === 'taken-asc') return cmpDate(a, b, 1);
    if (mode === 'undated-first') {
      const ua = !a.item.takenAt, ub = !b.item.takenAt;
      if (ua !== ub) return ua ? -1 : 1;
      return cmpDate(a, b, -1);
    }
    if (mode === 'added-desc') return b.index - a.index;
    return a.index - b.index;
  });
  return matches.map(({ item }) => item);
}
function photoCategoryTabs() {
  const included = state.content.media.filter(item => item.enabled).length;
  return node('div', { class: 'photo-category-tabs', role: 'group', 'aria-label': '相册收录分类' },
    ...[['published', '已纳入相册', included], ['draft', '未纳入相册', state.content.media.length - included]].map(([value, label, count]) => button([
      node('span', {}, label), node('span', { class: 'photo-category-count' }, count),
    ], () => { if (state.photoFilter !== value) { state.photoFilter = value; state.selectedPhotos?.clear?.(); render(); } }, `photo-category-tab${state.photoFilter === value ? ' active' : ''}`, { 'aria-pressed': String(state.photoFilter === value) })));
}
function openPhotoEditor(id, sequence = filteredPhotos()) {
  if (!state.content.media.some(item => item.id === id)) return false;
  state.photoEditSequence = sequence.map(item => item.id);
  photoEditorOpener = document.activeElement;
  state.selectedPhoto = id; syncPhotoEditorModal(); return true;
}
function photoEditItems(item) {
  const byId = new Map(state.content.media.map(photo => [photo.id, photo]));
  const useSequenceOrder = Boolean(state.photoSort && state.photoSort !== 'order');
  let items = useSequenceOrder
    ? (state.photoEditSequence || []).map(id => byId.get(id)).filter(Boolean)
    : state.content.media.filter(photo => (state.photoEditSequence || []).includes(photo.id));
  if (!items.some(photo => photo.id === item.id)) {
    const filtered = filteredPhotos();
    items = filtered.some(photo => photo.id === item.id) ? filtered : state.content.media;
    state.photoEditSequence = items.map(photo => photo.id);
  }
  return items;
}
function movePhotoEditor(step) {
  const item = state.content.media.find(photo => photo.id === state.selectedPhoto);
  if (!item || ![-1, 1].includes(step)) return false;
  const sequence = photoEditItems(item), index = sequence.findIndex(photo => photo.id === item.id);
  const next = sequence[index + step];
  if (!next) return false;
  state.selectedPhoto = next.id; syncPhotoEditorModal({ direction: step });
  const nextButton = $(`.photo-detail-navigation [data-photo-step="${step}"]`);
  (nextButton && !nextButton.disabled ? nextButton : $('.photo-detail-position'))?.focus?.({ preventScroll: true });
  return true;
}
function photoDetailNavigation(item) {
  const sequence = photoEditItems(item), index = sequence.findIndex(photo => photo.id === item.id);
  return node('nav', { class: 'photo-detail-navigation', 'aria-label': '逐张编辑照片' },
    button('上一项', () => movePhotoEditor(-1), 'secondary small photo-detail-previous', { 'data-photo-step': '-1', disabled: index <= 0 }),
    node('span', { class: 'photo-detail-position', tabindex: '-1' }, `${index + 1} / ${sequence.length}`),
    button('下一项', () => movePhotoEditor(1), 'secondary small photo-detail-next', { 'data-photo-step': '1', disabled: index < 0 || index >= sequence.length - 1 }));
}
function renderPhotos() {
  if (!['published', 'draft'].includes(state.photoFilter)) state.photoFilter = 'published';
  const picker = uploadPicker('选择照片', 'image/png,image/jpeg,image/webp', files => queueFiles(files, { kind: 'photo' }), true);
  const drop = node('div', { class: 'dropzone' }, node('div', {}, node('h3', {}, '批量导入照片'), node('p', {}, '拖入多张 PNG、JPEG 或 WebP。先读取元数据，再保留私有原图，生成公开展示图与缩略图。', node('br'), '最多同时导入 2 张。新照片默认纳入相册草稿并自动保存，点击「发布到网站」后才会公开。')), picker);
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('dragover'); queueFiles([...event.dataTransfer.files], { kind: 'photo' }); });
  const search = node('input', { type: 'search', value: state.photoSearch, placeholder: '搜索说明、世界、文件名、日期或模型…', 'aria-label': '搜索照片' });
  let debounce; search.addEventListener('input', () => { state.photoSearch = search.value; clearTimeout(debounce); debounce = setTimeout(() => { renderPhotoGrid(grid); refreshSelection(); }, 150); });
  const sortSelect = node('select', { class: 'photo-sort-select', 'aria-label': '照片排序方式' },
    ...PHOTO_SORT_OPTIONS.map(([value, label]) => node('option', { value }, label)));
  sortSelect.value = state.photoSort || 'taken-desc';
  sortSelect.addEventListener('change', () => { state.photoSort = sortSelect.value; renderPhotoGrid(grid); refreshSelection(); });
  const all = node('input', { type: 'checkbox', checked: filteredPhotos().length > 0 && filteredPhotos().every(item => state.selectedPhotos.has(item.id)), 'aria-label': '选择当前筛选的全部照片' });
  all.addEventListener('change', () => { for (const item of filteredPhotos()) all.checked ? state.selectedPhotos.add(item.id) : state.selectedPhotos.delete(item.id); render(); });
  const grid = node('div', { class: 'photo-grid' }); renderPhotoGrid(grid);
  const summary = node('span', { class: 'small-note photo-selection-summary' });
  const refreshSelection = () => {
    const visible = filteredPhotos(), visibleIds = new Set(visible.map(item => item.id));
    const hiddenSelected = [...state.selectedPhotos].filter(id => !visibleIds.has(id)).length;
    all.checked = visible.length > 0 && visible.every(item => state.selectedPhotos.has(item.id));
    summary.textContent = `当前列表显示 ${visible.length} 张 · 已选择 ${state.selectedPhotos.size} 张${hiddenSelected ? `（另有 ${hiddenSelected} 张被当前搜索隐藏）` : ''}`;
  };
  refreshSelection();
  return [intro('让照片留下旅途的温度', '拍摄日期与世界信息可逐张调整，也可选中后批量编辑。这里的排序仅方便管理整理，公开相册仍按拍摄时间分组展示。'), drop, photoCategoryTabs(), cohortTabs('media', state.content.media.filter(item => state.photoFilter === 'draft' ? !item.enabled : item.enabled)), node('div', { class: 'toolbar photo-filter-bar' }, search, sortSelect), node('div', { class: 'photo-toolbar' }, node('label', { class: 'selection-label' }, all, '选择当前列表全部'), summary), ...(state.selectedPhotos.size ? [photoBatchEditor()] : []), grid];
}
function renderPhotoGrid(grid) {
  const photos = filteredPhotos();
  const showDate = value => typeof formatDisplayDate === 'function' ? formatDisplayDate(value, { empty: '待补拍摄时间', showOffset: false }) : (value || '待补拍摄时间');
  grid.replaceChildren(...photos.map(item => {
    const select = node('input', { type: 'checkbox', class: 'photo-select', checked: state.selectedPhotos.has(item.id), 'aria-label': `选择照片：${photoName(item)}` });
    select.addEventListener('change', () => { select.checked ? state.selectedPhotos.add(item.id) : state.selectedPhotos.delete(item.id); render(); });
    return node('article', { class: `photo-card${state.selectedPhotos.has(item.id) ? ' selected' : ''}` }, select, node('span', { class: `pill photo-status ${item.enabled ? 'published' : 'draft'}` }, item.enabled ? '已纳入相册' : '未纳入相册'), node('button', { type: 'button', 'data-photo-editor-id': item.id, 'aria-label': `编辑照片：${photoName(item)}`, onclick: () => openPhotoEditor(item.id) }, image(item.thumbnail || item.url, localizedValue(item.alt), 'photo-image'), node('div', { class: 'photo-info' }, node('strong', {}, photoName(item)), node('small', { class: 'photo-info-meta' }, showDate(item.takenAt), cohortBadge('media', item)))));
  }));
  if (!photos.length) grid.append(empty(state.photoSearch ? '这个分类没有匹配照片' : state.photoCohort && state.photoCohort !== 'all' ? '这个新增分类暂无照片' : state.photoFilter === 'draft' ? '暂无未纳入相册的照片' : '暂无已纳入相册的照片', state.photoSearch ? '换一个关键词，或切换到另一个收录分类。' : state.photoFilter === 'draft' ? '从相册移出的照片会集中显示在这里，仍可继续编辑。' : '导入新照片，或在「未纳入相册」中选择照片并纳入相册。'));
}
function photoBatchEditor() {
  const values = state.batchDraft ||= {};
  const selected = () => state.content.media.filter(item => state.selectedPhotos.has(item.id));
  const batchField = (key, label, help = '') => {
    const input = node('input', { type: 'text', value: values[key] || '', placeholder: '留空不修改', 'aria-label': label });
    input.addEventListener('input', () => { values[key] = input.value; });
    return node('label', { class: 'field' }, node('span', {}, label), input, help ? node('span', { class: 'help' }, help) : null);
  };
  const dateField = typeof createDateTimeField === 'function'
    ? createDateTimeField('拍摄时间', values.takenAt || null, next => { values.takenAt = next || ''; }, { placeholder: '留空不修改…', help: '选择后将统一应用到所选照片' })
    : batchField('takenAt', '拍摄时间', 'YYYY-MM-DD 或 YYYY-MM-DDTHH:mm:ss；无时区时保留原值');
  let pickedModelTags = Array.isArray(values._pickedModels) ? [...values._pickedModels] : [];
  const editModels = node('input', { type: 'checkbox', checked: Boolean(values._editModels) });
  const models = photoModelPicker(pickedModelTags, tags => {
    pickedModelTags = [...tags]; values._pickedModels = [...tags];
    if (editModels.checked) values.modelIds = [...tags];
  }, { dirty: false, disabled: !editModels.checked });
  editModels.addEventListener('change', () => {
    values._editModels = editModels.checked;
    models.disabled = !editModels.checked;
    if (editModels.checked) values.modelIds = [...pickedModelTags]; else delete values.modelIds;
  });
  const modelField = node('div', { class: 'photo-model-batch' }, node('label', { class: 'photo-model-mode' }, editModels, '修改模型标签（覆盖原有选择）'), models);
  const apply = () => {
    for (const item of selected()) {
      for (const key of ['takenAt', 'worldName', 'worldId']) if (values[key]?.trim()) {
        item[key] = values[key].trim();
        if (key === 'takenAt') item.timeZone = typeof timeZoneKind === 'function' ? timeZoneKind(item.takenAt) : '';
      }
      if (Array.isArray(values.modelIds)) item.modelIds = [...values.modelIds];
      for (const fieldKey of ['caption', 'alt']) {
        for (const locale of ['zh', 'ja']) if (values[`${fieldKey}_${locale}`]?.trim()) {
          if (typeof item[fieldKey] === 'string') item[fieldKey] = { zh: item[fieldKey], ja: item[fieldKey] };
          item[fieldKey] ||= {}; item[fieldKey][locale] = values[`${fieldKey}_${locale}`];
        }
      }
    }
    state.batchDraft = {};
    changed({ snapshotLabel: '批量修改照片前' }); render(); toast('已应用批量编辑，将自动保存草稿。');
  };
  const body = node('div', { class: 'batch-fields', hidden: state.batchExpanded === false },
    dateField, batchField('worldName', '世界名称'), batchField('worldId', '世界 ID'),
    batchField('caption_zh', '照片说明 · 中文', '展示在相册播放器中的说明'), batchField('caption_ja', '照片说明 · 日本語'),
    batchField('alt_zh', '图片描述（辅助阅读）· 中文'), batchField('alt_ja', '图片描述（辅助阅读）· 日本語'),
    modelField);
  const toggleFields = button(state.batchExpanded === false ? '展开批量表单' : '收起批量表单', () => { state.batchExpanded = state.batchExpanded === false; body.hidden = state.batchExpanded === false; toggleFields.textContent = state.batchExpanded === false ? '展开批量表单' : '收起批量表单'; }, 'secondary small');
  return node('section', { class: 'batch-bar' },
    node('div', { class: 'batch-bar-head' }, node('h3', {}, `已选择 ${state.selectedPhotos.size} 张照片`), toggleFields),
    body,
    node('div', { class: 'row-actions' },
      button('取消选择', () => { state.selectedPhotos.clear(); state.batchDraft = {}; render(); }),
      button('纳入相册', () => { selected().forEach(item => { item.enabled = true; }); changed(); render(); }),
      button('移出相册', () => { selected().forEach(item => { item.enabled = false; }); changed(); render(); }),
      button('清空拍摄时间', () => { selected().forEach(item => { item.takenAt = null; item.timeZone = ''; }); changed({ snapshotLabel: '清空拍摄时间前' }); render(); }),
      button('应用填写内容', apply, 'primary'),
      button('删除所选', async () => { if (!await confirmAction('删除所选照片？', `将移除 ${state.selectedPhotos.size} 张照片的内容引用（删除前会自动留存撤回快照），图片文件保留。`, '删除所选')) return; state.content.media = state.content.media.filter(item => !state.selectedPhotos.has(item.id)); state.selectedPhotos.clear(); state.batchDraft = {}; changed({ snapshotLabel: '批量删除照片前' }); render(); }, 'danger')));
}
function ensurePhotoEditorDialog() {
  if (photoEditorDialog) return photoEditorDialog;
  const dialog = node('dialog', { id: 'photo-editor-dialog', class: 'photo-editor-dialog', 'aria-labelledby': 'photo-editor-title' });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closePhotoEditor(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) closePhotoEditor(); });
  dialog.addEventListener('keydown', event => {
    if (event.target.closest?.('input,textarea,select,[contenteditable="true"],.datetime-popover')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); movePhotoEditor(event.key === 'ArrowLeft' ? -1 : 1); }
  });
  document.body.append(dialog); photoEditorDialog = dialog;
  return dialog;
}
function closePhotoEditor({ immediate = false, refreshGrid = true } = {}) {
  closeActiveDateTimePicker();
  const dialog = photoEditorDialog;
  if (!dialog?.open || photoEditorClosing && !immediate) return;
  const selected = state.selectedPhoto, opener = photoEditorOpener, top = window.scrollY;
  photoEditorClosing = true; photoEditorMotion?.cancel();
  const finish = () => {
    photoEditorMotion?.cancel(); photoEditorMotion = null; photoEditorClosing = false;
    state.selectedPhoto = null; state.photoEditSequence = []; photoEditorOpener = null;
    if (dialog.open) dialog.close();
    dialog.replaceChildren(); document.body.classList.remove('photo-editor-open');
    if (refreshGrid && state.section === 'photos' && !cloudLocked()) {
      render();
      const target = opener?.isConnected ? opener : [...document.querySelectorAll('[data-photo-editor-id]')].find(item => item.dataset.photoEditorId === selected);
      target?.focus?.({ preventScroll: true }); window.scrollTo({ top, behavior: 'instant' });
    }
  };
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (immediate || reduced || !dialog.animate) { finish(); return; }
  photoEditorMotion = dialog.animate([{ opacity: 1, transform: 'translateY(0) scale(1)' }, { opacity: 0, transform: 'translateY(7px) scale(.98)' }], { duration: 160, easing: 'cubic-bezier(.4,0,.6,1)', fill: 'both' });
  const motion = photoEditorMotion;
  motion.finished.then(() => { if (photoEditorMotion === motion) finish(); }, () => {});
}
function syncPhotoEditorModal({ direction = 0 } = {}) {
  closeActiveDateTimePicker();
  const item = state.section === 'photos' && state.content?.media.find(photo => photo.id === state.selectedPhoto);
  if (!item || cloudLocked()) { closePhotoEditor({ immediate: true, refreshGrid: false }); return; }
  const dialog = ensurePhotoEditorDialog(), wasOpen = dialog.open;
  const previousId = dialog.dataset.photoId, previousScroll = previousId === item.id ? dialog.querySelector('.photo-editor-fields')?.scrollTop || 0 : 0;
  photoEditorMotion?.cancel(); photoEditorMotion = null; photoEditorClosing = false;
  dialog.dataset.photoId = item.id;
  const close = button('×', () => closePhotoEditor(), 'secondary photo-editor-close', { 'aria-label': '关闭照片编辑' });
  const header = node('header', { class: 'photo-editor-header' }, node('div', {}, node('h2', { id: 'photo-editor-title' }, '整理照片'), node('p', { class: 'small-note' }, '逐张整理，修改会自动保存至私有草稿。')), close);
  const preview = node('section', { class: 'photo-editor-preview', 'aria-label': '照片与逐张切换' }, image(item.url, localizedValue(item.alt), 'detail-image'), photoDetailNavigation(item));
  const fields = renderPhotoDetail(item); fields.scrollTop = previousScroll;
  const actions = node('div', { class: 'photo-editor-actions' }, node('span', { class: 'small-note', id: 'photo-editor-save-state' }, $('#save-state')?.textContent || '草稿已自动保存'), button('完成', () => closePhotoEditor(), 'primary'));
  const details = node('section', { class: 'photo-editor-details', 'aria-label': '照片信息' }, fields, actions);
  const layout = node('div', { class: 'photo-editor-layout' }, preview, details);
  dialog.replaceChildren(header, layout);
  if (!wasOpen) { dialog.showModal(); document.body.classList.add('photo-editor-open'); }
  fields.scrollTop = previousScroll;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (!reduced && dialog.animate) {
    if (!wasOpen) photoEditorMotion = dialog.animate([{ opacity: 0, transform: 'translateY(15px) scale(.97)' }, { opacity: 1, transform: 'translateY(-2px) scale(1.003)' }, { opacity: 1, transform: 'translateY(0) scale(1)' }], { duration: 340, easing: 'cubic-bezier(.2,.76,.28,1)' });
    else if (direction && layout.animate) photoEditorMotion = layout.animate([{ opacity: .55, transform: `translateX(${direction * 7}px)` }, { opacity: 1, transform: 'translateX(0)' }], { duration: 190, easing: 'cubic-bezier(.2,.76,.28,1)' });
  }
  if (!wasOpen) close.focus({ preventScroll: true });
}
function renderPhotoDetail(item) {
  const titleEl = node('h3', {}, photoName(item));
  const syncTitle = () => { titleEl.textContent = photoName(item); };
  const dateField = createDateTimeField('拍摄时间', item.takenAt, next => {
    item.takenAt = next || null;
    item.timeZone = timeZoneKind(next || '');
    changed();
  }, {
    placeholder: '点击选择拍摄日期与时间…',
    help: '可选择「仅日期」或「日期 + 时间」，无日期照片在公开相册会排在末尾。',
    referenceDate: item.metadataSource?.fileModifiedAt || null,
  });
  const worldField = field('世界名称', item.worldName, value => { item.worldName = value; syncTitle(); });
  const captionFields = localizedFields('照片说明', item, 'caption', { multiline: true });
  captionFields.addEventListener('input', syncTitle);
  const fileModifiedLine = item.metadataSource?.fileModifiedAt ? `\n文件修改时间：${formatDate(item.metadataSource.fileModifiedAt)}` : '';
  return node('div', { class: 'photo-editor-fields' },
    node('div', { class: 'detail-top' }, node('div', {}, titleEl, node('p', { class: 'small-note' }, `${item.width || '?'} × ${item.height || '?'}`, cohortBadge('media', item))), check('纳入相册', item.enabled, value => { item.enabled = value; })),
    node('div', { class: 'field-grid' }, dateField, photoModelPicker(item.modelIds, tags => { item.modelIds = tags; }), worldField, field('世界 ID', item.worldId, value => { item.worldId = value; }, { placeholder: 'wrld_…' })), captionFields, localizedFields('图片描述（辅助阅读）', item, 'alt', { multiline: true }),
    node('details', {}, node('summary', {}, '图片地址与导入信息'), field('展示图', item.url, value => { item.url = value; }), field('缩略图', item.thumbnail, value => { item.thumbnail = value; }), node('p', { class: 'metadata-note' }, `原文件：${item.originalName || '无'}\n时间来源：${item.metadataSource?.takenAt || '手动或未知'}\n世界来源：${item.metadataSource?.world || '手动或未知'}\n时区：${item.timeZone || '未提供'}${fileModifiedLine}`), item.warnings?.length ? node('p', { class: 'metadata-note metadata-warning' }, item.warnings.join('\n')) : null),
    node('div', { class: 'photo-detail-footer' }, node('div', { class: 'row-actions' }, item.originalKey && state.authenticated ? node('a', { class: 'button secondary', href: `/api/admin/original?key=${encodeURIComponent(item.originalKey)}`, download: item.originalName || '' }, '下载私有原图') : null, button('删除这张照片', async () => { if (!await confirmAction('删除这张照片？', '从草稿移除内容引用，原图与展示图文件保留。', '删除照片')) return; state.content.media.splice(state.content.media.indexOf(item), 1); state.selectedPhotos.delete(item.id); closePhotoEditor({ immediate: true }); changed({ snapshotLabel: '删除照片前' }); render(); }, 'danger'))));
}
function journalImageCard(current, entry) {
  const index = current.images.indexOf(entry);
  return node('div', { class: 'journal-image' }, image(entry.url, localizedValue(entry.alt), ''), localizedFields('图片描述', entry, 'alt'), reorderButtons(current.images, index, '图片'), button('移除图片', () => { const at = current.images.indexOf(entry); if (at < 0) return; current.images.splice(at, 1); changed(); render(); }, 'danger small'));
}
function clipboardImages(event) {
  const data = event.clipboardData;
  if (!data) return [];
  // Clipboard implementations expose the same file in both collections.
  // Prefer image items and use files only as a fallback, never merge them.
  const items = [...data.items || []].filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(file => file && /^image\//i.test(file.type));
  return items.length ? items : [...data.files || []].filter(file => /^image\//i.test(file.type));
}
function queueJournalImages(current, files) {
  if (!files.length) return;
  queueFiles(files, { kind: 'journal', onComplete: result => {
    if (!state.content?.journal.includes(current)) throw new Error('原碎碎念已被移除，图片未加入其他内容。可移除此导入任务。');
    const entry = { url: result.reference, alt: '' };
    current.images.push(entry); changed();
    const images = state.section === 'journal' ? $('#editor .journal-images') : null;
    if (images?.getAttribute('data-journal-id') !== current.id) return;
    // Upload completion must not rebuild the text fields: their focus,
    // selection, composition and unsaved edits stay exactly where they are.
    images.append(journalImageCard(current, entry));
    for (const [index, card] of [...images.children].entries()) {
      const down = card.querySelector('button[aria-label="下移图片"]');
      if (down) down.disabled = index === current.images.length - 1;
    }
    $('#editor .journal-empty-warning')?.remove();
  } });
}
function pasteJournalImages(event, current) {
  const files = clipboardImages(event);
  if (!files.length) return;
  queueJournalImages(current, files);
  // Textareas already ignore image payloads. Keep the native paste so plain
  // text (including mixed text/image clipboards) retains normal cursor rules.
}
function renderJournal() {
  const journal = state.content.journal;
  const add = () => {
    const item = { id: identifier('note'), title: '', body: '', images: [], createdAt: nowLocalIso(), published: false };
    journal.unshift(item); markCreated('journal', item.id);
    state.journalCohort = 'new'; state.journalFilter = 'all'; state.journalSearch = ''; state.selectedPost = item.id;
    changed(); render();
  };
  const statusMatches = item => state.journalFilter === 'all' || (state.journalFilter === 'published' ? item.published : !item.published);
  const textOf = value => typeof value === 'string' ? value : `${value?.zh || ''} ${value?.ja || ''}`;
  const timeStampOf = item => {
    if (!item?.createdAt) return -Infinity;
    const parsed = Date.parse(item.createdAt);
    return Number.isFinite(parsed) ? parsed : -Infinity;
  };
  const publishedCount = journal.filter(item => item.published).length;
  const statusTabs = node('div', { class: 'photo-category-tabs', role: 'group', 'aria-label': '碎碎念发布状态' },
    ...[['all', '全部碎碎念', journal.length], ['published', '已勾选发布', publishedCount], ['draft', '仅草稿', journal.length - publishedCount]].map(([value, label, count]) =>
      button([node('span', {}, label), node('span', { class: 'photo-category-count' }, count)], () => {
        if (state.journalFilter !== value) { state.journalFilter = value; render(); }
      }, `photo-category-tab${state.journalFilter === value ? ' active' : ''}`, { 'aria-pressed': String(state.journalFilter === value) })));
  const bodyHost = node('div', { class: 'journal-body-host' });
  const renderBody = () => {
    const query = (state.journalSearch || '').trim().toLowerCase();
    const visible = journal
      .filter(item => matchesCohort('journal', item, state.journalCohort) && statusMatches(item) && (!query || `${textOf(item.title)} ${textOf(item.body)} ${item.createdAt || ''}`.toLowerCase().includes(query)))
      .sort((a, b) => timeStampOf(b) - timeStampOf(a));
    const current = visible.find(item => item.id === state.selectedPost) || visible[0];
    if (current) state.selectedPost = current.id;
    if (!current) {
      bodyHost.replaceChildren(empty(journal.length ? '当前筛选下没有碎碎念' : '还没有碎碎念', journal.length ? '换一个筛选条件或搜索词，也可以新建一条。' : '不必准备长篇，留下一句话或一张图就好。', button('写一条', add)));
      return;
    }
    const list = node('div', { class: 'item-list' }, ...visible.map(item =>
      node('button', { type: 'button', class: `item-button journal-item${item === current ? ' active' : ''}`, onclick: () => { state.selectedPost = item.id; renderBody(); } },
        item.images[0] ? image(item.images[0].url, '', '') : node('span', { class: 'nav-icon', 'aria-hidden': 'true' }, '✎'),
        node('span', { class: 'item-label' },
          node('strong', {}, localizedValue(item.title) || localizedValue(item.body).slice(0, 24) || '图片碎碎念'),
          node('small', { class: 'journal-item-meta' }, formatDisplayDate(item.createdAt, { empty: '未设时间', convertUtcToLocal: true, showOffset: false }), ' · ', item.published ? '已勾选发布' : '草稿', cohortBadge('journal', item))))));
    const images = node('div', { class: 'journal-images', 'data-journal-id': current.id }, ...current.images.map(entry => journalImageCard(current, entry)));
    const hasBodyText = () => ['zh', 'ja'].some(locale => localizedValue(current.body, locale).trim());
    const emptyWarning = node('p', { class: 'metadata-warning small-note journal-empty-warning', hidden: hasBodyText() || current.images.length > 0 }, '这条还没有正文或图片，公开页面会暂时略过。');
    const bodyFields = localizedFields('正文', current, 'body', { multiline: true, rows: 7 });
    bodyFields.addEventListener('input', () => { emptyWarning.hidden = hasBodyText() || current.images.length > 0; });
    const dateField = createDateTimeField('记录时间', current.createdAt, next => {
      current.createdAt = next || null;
      changed();
    }, {
      placeholder: '点击选择记录日期与时间…',
      help: '按本地时间显示；公开页面按记录时间由新到旧排序。',
      convertUtcToLocal: true,
      defaultOffset: localOffsetString(),
    });
    const details = panel(
      check('勾选发布这条碎碎念', current.published, value => { current.published = value; }),
      localizedFields('标题（可留空）', current, 'title'),
      bodyFields,
      dateField,
      node('h3', {}, '图片'), images,
      uploadPicker('＋ 添加图片', 'image/png,image/jpeg,image/webp', files => queueJournalImages(current, files), true),
      node('p', { class: 'small-note' }, '也可以在此编辑区直接粘贴截图或复制的图片，上传完成后会自动保存至草稿；公开展示仍需点击「发布到网站」。'),
      emptyWarning,
      node('div', { class: 'row-actions' }, button('删除这条碎碎念', async () => { if (!await confirmAction('删除这条碎碎念？', '从草稿移除这条内容（删除前会自动留存撤回快照），已上传图片仍保留。', '删除碎碎念')) return; journal.splice(journal.indexOf(current), 1); state.selectedPost = null; changed({ snapshotLabel: '删除碎碎念前' }); render(); }, 'danger')));
    details.addEventListener('paste', event => pasteJournalImages(event, current));
    bodyHost.replaceChildren(node('div', { class: 'collection-layout' }, list, details));
  };
  const search = node('input', { type: 'search', value: state.journalSearch || '', placeholder: '搜索标题、正文或日期…', 'aria-label': '搜索碎碎念' });
  let searchTimer;
  search.addEventListener('input', () => { state.journalSearch = search.value; clearTimeout(searchTimer); searchTimer = setTimeout(renderBody, 150); });
  renderBody();
  return [
    intro('把小小的心情放在这里', '可以不写标题：纯文字、纯图片，或一起留下。公开页面按记录时间由新到旧展示。', button('＋ 写一条碎碎念', add, 'primary')),
    statusTabs,
    cohortTabs('journal', journal.filter(statusMatches)),
    node('div', { class: 'toolbar' }, search),
    bodyHost,
  ];
}
function renderSettings() {
  const settings = state.content.settings;
  const snapshotsPanel = panel();
  renderSnapshotItems(snapshotsPanel);
  return [intro('让内容安心地住下来', '管理 API 必须与管理页面同源。修改会自动保存为私有草稿并保留 2 份撤回快照，点击「发布到网站」后公开。'),
    panel(node('h2', {}, '连接状态'), node('p', { class: 'settings-status' }, node('span', { class: `connection-dot${state.connected && state.authenticated ? ' online' : ''}` }), state.connected ? state.authenticated ? '管理服务已连接并通过认证' : '管理服务已连接，等待登录' : '未连接管理 API · 浏览器编辑模式'), node('p', { class: 'muted' }, `页面来源：${location.origin}\n草稿版本：${state.revision ?? '尚未关联'}${state.publishedAt ? `\n最近发布：${formatDate(state.publishedAt)}` : ''}`), node('div', { class: 'row-actions' }, button('重新连接', connect), button('载入服务端草稿', () => loadContent(), 'secondary', { disabled: !state.connected || !state.authenticated }), state.localBackup?.content ? button('恢复浏览器备份', restoreBackup) : null, !state.connected && state.cloudAdminUrl ? node('a', { class: 'button primary', href: state.cloudAdminUrl, target: '_blank', rel: 'noopener' }, '打开云端管理页') : null, state.authenticated && state.session?.mode === 'cloud' ? button('退出登录', () => $('#logout').click()) : null)),
    snapshotsPanel,
    panel(node('h2', {}, '网站与图片域名'), field('公开网站地址', settings.publicSiteUrl, value => { settings.publicSiteUrl = value; }, { placeholder: 'https://…', help: '用于记录网站入口，预览始终使用同源页面' }), field('图片基础地址', settings.mediaBaseUrl, value => { settings.mediaBaseUrl = value; }, { placeholder: 'https://media.example.com', help: '留空使用后端当前域名。图片保存为 media/… 键，换域名无需逐张改写。' })),
    panel(node('h2', {}, 'JSON 备份'), node('p', { class: 'muted' }, '导出包含当前草稿文案与图片引用，不包含图片文件、登录信息或 Cookie。导入后会自动保存为草稿，确认后可发布。'), node('div', { class: 'row-actions' }, button('导出当前 JSON', exportJSON, 'primary'), button('导入 JSON', () => $('#json-import').click()))),
    panel(node('h2', {}, '关于图片删除'), node('p', { class: 'muted' }, '删除照片、服装或碎碎念只会移除内容中的引用。存储中的文件继续保留，私有原图不会出现在公开内容接口中。'))];
}

function uploadPicker(label, accept, acceptFiles, multiple = false) {
  const input = node('input', { type: 'file', accept, multiple, 'aria-label': label });
  input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; if (files.length) acceptFiles(files); });
  return node('label', { class: 'upload-inline button secondary' }, label, input);
}
function queueFiles(files, options) {
  if (!state.connected || !state.authenticated) { toast('上传需要先连接并登录同源管理服务。当前内容仍可编辑与导出。', true); return; }
  for (const file of files) {
    if (!file.size || file.size > MAX_FILE_SIZE) { toast(`${file.name}：图片为空或超过 25MiB，未加入队列。`, true); continue; }
    state.jobs.push({ id: identifier('upload'), file, options, status: 'queued', progress: 0, note: '等待导入', cache: {}, photoId: options.kind === 'photo' ? identifier('photo') : null });
  }
  renderUploads(); pumpUploads();
}
function renderUploads() {
  if (cloudLocked()) { $('#upload-panel').hidden = true; $('#upload-list').replaceChildren(); return; }
  $('#upload-panel').hidden = !state.jobs.length;
  const done = state.jobs.filter(job => job.status === 'done').length, failed = state.jobs.filter(job => job.status === 'error').length;
  $('#upload-summary').textContent = `导入任务 · ${done}/${state.jobs.length} 已完成${failed ? ` · ${failed} 项待重试` : ''}`;
  $('#upload-list').replaceChildren(...state.jobs.map(job => node('div', { class: `upload-job ${job.status}` }, node('div', { class: 'upload-job-name' }, job.file.name, node('span', { class: 'upload-job-note' }, job.note)), node('progress', { max: 100, value: job.progress, 'aria-label': `${job.file.name}导入进度` }), node('div', { class: 'row-actions' }, job.status === 'error' ? button('重试', () => { job.status = 'queued'; job.note = '等待重试'; job.progress = 0; renderUploads(); pumpUploads(); }, 'secondary small', { disabled: !state.authenticated || !state.connected }) : null, job.status === 'queued' || job.status === 'error' ? button('移除', () => { state.jobs = state.jobs.filter(item => item !== job); renderUploads(); updateChrome(); }, 'secondary small') : job.status === 'done' ? node('span', { class: 'pill published' }, '已导入草稿') : node('span', { class: 'small-note' }, '处理中')))));
  updateChrome();
}
async function pumpUploads() {
  if (!state.authenticated || !state.connected) return;
  while (state.running < 2) {
    const job = state.jobs.find(item => item.status === 'queued'); if (!job) break;
    state.running++; job.status = 'running'; renderUploads();
    runUpload(job).then(result => {
      job.status = 'done'; job.progress = 100; job.note = result || '已加入草稿，将自动保存。';
      // Completed jobs no longer retain the full-resolution file or browser derivative blobs.
      job.file = { name: job.file.name }; job.cache = {};
    }).catch(error => { job.status = 'error'; job.note = error.message; if ([401, 403].includes(error.status) || error.offline && state.cloudMode) reportError(error); }).finally(() => {
      state.running = Math.max(0, state.running - 1);
      renderUploads();
      pumpUploads();
      if (state.running === 0 && !state.jobs.some(item => item.status === 'queued') && state.dirty) scheduleAutoSave(350);
    });
  }
}
function setJobProgress(job, note, progress) { job.note = note; job.progress = progress; renderUploads(); }
async function detectedMime(file) {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216) return 'image/jpeg';
  if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  throw new Error('仅支持内容有效的 PNG、JPEG 与 WebP 图片。');
}
async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* Fall back to an HTML image on Safari. */ }
  }
  const url = URL.createObjectURL(file), img = new Image(); img.decoding = 'async';
  try { await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('浏览器无法解码此图片。')); img.src = url; }); }
  finally { URL.revokeObjectURL(url); }
  return { width: img.naturalWidth, height: img.naturalHeight, source: img, close() {} };
}
async function derivative(decoded, max, mime = 'image/jpeg', quality = .9) {
  const ratio = Math.min(1, max / Math.max(decoded.width, decoded.height));
  const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(decoded.width * ratio)); canvas.height = Math.max(1, Math.round(decoded.height * ratio));
  const context = canvas.getContext('2d'); if (!context) throw new Error('浏览器无法生成图片，请使用支持 Canvas 的浏览器。');
  if (mime === 'image/jpeg') { context.fillStyle = '#fffef9'; context.fillRect(0, 0, canvas.width, canvas.height); }
  context.drawImage(decoded.source || decoded, 0, 0, canvas.width, canvas.height);
  try { return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('生成图片失败，请重试。')), mime, quality)); }
  finally { canvas.width = 1; canvas.height = 1; }
}
function uploadBlob(job, blob, role, name, start, end, mime = blob.type) {
  if (cloudLocked() || !state.jobs.includes(job)) return Promise.reject(staleRequest());
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    activeUploads.add(xhr); xhr.addEventListener('loadend', () => activeUploads.delete(xhr), { once: true });
    xhr.open('POST', `/api/admin/upload?role=${encodeURIComponent(role)}&name=${encodeURIComponent(name)}`);
    xhr.withCredentials = true; xhr.timeout = 180000; xhr.setRequestHeader('Content-Type', mime); xhr.setRequestHeader('X-Garden-CSRF', state.csrf); xhr.setRequestHeader('Accept', 'application/json');
    xhr.upload.onprogress = event => { if (event.lengthComputable) { job.progress = Math.round(start + (end - start) * event.loaded / event.total); const row = [...$('#upload-list').children][state.jobs.indexOf(job)]; if (row) row.querySelector('progress').value = job.progress; } };
    xhr.onload = () => {
      let result; try { result = JSON.parse(xhr.responseText); } catch { reject(new Error('上传端点未返回 JSON，请确认同源管理服务。')); return; }
      if (xhr.status < 200 || xhr.status >= 300) { const error = new Error(result.error || `上传失败（${xhr.status}）`); error.status = xhr.status; reject(error); return; }
      const expected = role === 'original' ? /^private\/originals\/[a-f\d]{64}\.(?:png|jpe?g|webp)$/ : /^media\/[a-f\d]{64}\.(?:png|jpe?g|webp)$/;
      if (!expected.test(result.key || '')) { reject(new Error('上传结果缺少有效图片存储键，未修改草稿。')); return; }
      resolve(result);
    };
    xhr.onerror = () => reject(Object.assign(new Error('上传连接中断。已完成的步骤会保留，可独立重试这一项。'), { offline: true }));
    xhr.ontimeout = () => reject(new Error('上传超时，可独立重试这一项。'));
    xhr.onabort = () => reject(staleRequest());
    xhr.send(blob);
  });
}
async function runUpload(job) {
  const cache = job.cache, { file, options } = job;
  cache.mime ||= await detectedMime(file);
  if (options.kind === 'photo') {
    if (!cache.metadata) { setJobProgress(job, '读取原图元数据…', 2); cache.metadata = await extractPhotoMetadata(file); }
    const metadata = cache.metadata;
    if (!cache.displayBlob || !cache.thumbnailBlob) {
      setJobProgress(job, '元数据已读取，生成展示图与缩略图…', 8);
      const decoded = await decodeImage(file);
      try { cache.width = decoded.width; cache.height = decoded.height; cache.displayBlob = await derivative(decoded, 2048); cache.thumbnailBlob = await derivative(decoded, 480, 'image/jpeg', .82); }
      finally { decoded.close?.(); }
    }
    if (!cache.original) { setJobProgress(job, '上传私有原图…', 15); cache.original = await uploadBlob(job, file, 'original', file.name, 15, 70, cache.mime); }
    if (!cache.display) { setJobProgress(job, '上传公开展示图…', 70); cache.display = await uploadBlob(job, cache.displayBlob, 'display', `${file.name}-display.jpg`, 70, 90); }
    if (!cache.thumbnail) { setJobProgress(job, '上传公开缩略图…', 90); cache.thumbnail = await uploadBlob(job, cache.thumbnailBlob, 'thumbnail', `${file.name}-thumb.jpg`, 90, 99); }
    if (cloudLocked() || !state.content || !state.jobs.includes(job)) throw staleRequest();
    // Include only this new reference in the next explicit publication. Uploading
    // never saves or publishes the draft, or changes existing exclusion choices.
    const item = { id: job.photoId, url: cache.display.key, thumbnail: cache.thumbnail.key, alt: { zh: '', ja: '' }, caption: { zh: '', ja: '' }, modelIds: [], takenAt: metadata.takenAt, timeZone: metadata.timeZone || '', worldName: metadata.worldName || '', worldId: metadata.worldId || '', sourceKind: 'photo', enabled: true, width: cache.width, height: cache.height, originalKey: cache.original.key, originalName: file.name, metadataSource: { ...metadata.source, fileModifiedAt: metadata.fileModifiedAt }, warnings: metadata.warnings || [] };
    const following = state.jobs.slice(state.jobs.indexOf(job) + 1).find(other => other.photoId && state.content.media.some(photo => photo.id === other.photoId));
    const insertAt = following ? state.content.media.findIndex(photo => photo.id === following.photoId) : state.content.media.length;
    state.content.media.splice(insertAt, 0, item); markCreated('media', item.id); changed();
    if (state.section === 'photos' && !state.selectedPhoto) { state.photoFilter = 'published'; state.photoCohort = 'new'; state.photoSearch = ''; render(); }
    return `已加入相册草稿，保存后发布到网站${metadata.takenAt ? ` · 拍摄时间 ${metadata.takenAt}` : ' · 请补充拍摄时间'}${metadata.fileModifiedAt && !metadata.takenAt ? `；文件修改时间仅供参考：${formatDate(metadata.fileModifiedAt)}` : ''}`;
  }
  if (!cache.width) { const decoded = await decodeImage(file); cache.width = decoded.width; cache.height = decoded.height; decoded.close?.(); }
  if (!cache.uploaded) { setJobProgress(job, '上传图片…', 10); cache.uploaded = await uploadBlob(job, file, options.kind, file.name, 10, 99, cache.mime); }
  if (cloudLocked() || !state.content || !state.jobs.includes(job)) throw staleRequest();
  options.onComplete?.({ reference: cache.uploaded.key, width: cache.width, height: cache.height });
  return '图片已加入草稿，保存后可发布。';
}

function previewSection() {
  return state.section === 'texts' ? editorCopySection(state.textGroup).section : { owner: 'collection', outfits: 'hello', photos: 'moments', journal: 'collection' }[state.section] || 'home';
}
function previewLanguage() { return state.section === 'texts' ? state.textLanguage : 'zh'; }
function setPreviewTarget(target) {
  if (cloudLocked()) return;
  $('#preview-target').value = target;
  const frame = $('#site-preview');
  const url = new URL('../', location.href); url.searchParams.set('editor-preview', previewToken); url.searchParams.set('lang', previewLanguage()); url.hash = target;
  if (!frame.src || new URL(frame.src).hash !== url.hash || new URL(frame.src).searchParams.get('editor-preview') !== previewToken) frame.src = url.href;
  postPreview();
}
function togglePreview(open = !state.preview) {
  if (open && cloudLocked()) return;
  state.preview = open; $('#preview-pane').hidden = !open; $('.content-layout').classList.toggle('with-preview', open); $('#preview-toggle').textContent = open ? '关闭预览' : '打开预览';
  if (open) setPreviewTarget(previewSection());
}
function postPreview() {
  if (cloudLocked() || !state.preview || !state.content || !$('#site-preview').contentWindow) return;
  const content = publicGardenContent(state.content, { mediaBaseUrl: state.content.settings.mediaBaseUrl || state.mediaBaseUrl || location.origin });
  $('#site-preview').contentWindow.postMessage({ type: 'garden-preview', token: previewToken, content, ...(state.section === 'texts' ? { language: previewLanguage() } : {}) }, location.origin);
}

const MESSAGE_LIMIT = 200;
let messagesRequest = 0;
const messageCache = new Map();
const messageActions = new Set();
function clearMessageCache() {
  messageCache.clear(); messagesRequest++;
  state.messagesError = ''; state.messagesRefreshQueued = false; state.messagesForceQueued = false;
  state.unreadCount = 0;
}
function messageQuery() {
  const list = state.section === 'messages';
  const query = new URLSearchParams({ limit: String(list ? MESSAGE_LIMIT : 1), unread: list && state.messageView === 'all' ? 'all' : 'true' });
  if (list && state.messageType) query.set('targetType', state.messageType);
  return query.toString();
}
async function refreshMessages({ quiet = false, force = false } = {}) {
  if (!state.authenticated || !state.connected) return;
  const query = messageQuery();
  const renderCurrentList = () => {
    if (state.section === 'messages' && query === messageQuery() && !(quiet && document.activeElement?.closest('.message-reply'))) renderMessagesBody();
  };
  state.messagesError = '';
  if (!force || !messageCache.has(query)) renderCurrentList();
  if (!force && messageCache.has(query)) return;
  if (state.messagesBusy) {
    state.messagesRefreshQueued = true;
    state.messagesForceQueued ||= force;
    return;
  }
  if (force) messageCache.clear();
  state.messagesBusy = true; const request = ++messagesRequest;
  try {
    const result = await api(`/api/admin/notifications?${query}`);
    if (request !== messagesRequest) return;
    messageCache.set(query, result.notifications || []);
    state.unreadCount = Number(result.unreadCount) || 0;
    navigation();
    renderCurrentList();
  } catch (error) {
    if (request !== messagesRequest) return;
    if (query === messageQuery()) state.messagesError = error.message;
    if ([401, 403].includes(error.status) || error.offline && state.cloudMode) reportError(error);
    else if (!quiet) toast(`读取消息失败：${error.message}`, true);
    renderCurrentList();
  } finally {
    state.messagesBusy = false;
    if (state.messagesRefreshQueued) {
      const force = Boolean(state.messagesForceQueued); state.messagesRefreshQueued = state.messagesForceQueued = false;
      refreshMessages({ quiet: true, force });
    }
  }
}
function renderMessages() {
  if (!state.authenticated) return [intro('消息中心', '登录后可查看照片和碎碎念的留言通知。'), empty('登录后查看消息', '先连接管理服务并登录管理员账号。', button('连接与登录', () => selectSection('settings')))];
  const container = node('div', { id: 'message-content' });
  queueMicrotask(() => renderMessagesBody());
  return [intro('留言通知', '查看并回复照片与碎碎念收到的留言。', button('刷新消息', () => refreshMessages({ force: true }))), container];
}
function renderMessagesBody() {
  if (cloudLocked()) return;
  const container = $('#message-content'); if (!container) return;
  const focusedFilter = container.contains(document.activeElement) ? document.activeElement?.dataset?.messageFilter : '';
  const view = node('div', { class: 'message-tabs', role: 'group', 'aria-label': '已读状态' }, ...[['all', '所有通知'], ['unread', `未读通知（${state.unreadCount}）`]].map(([key, label]) => button(label, () => {
    if (state.messageView !== key) { state.messageView = key; void refreshMessages(); }
  }, state.messageView === key ? 'primary' : 'secondary', { 'aria-pressed': String(state.messageView === key), 'data-message-filter': key })));
  const types = node('div', { class: 'row-actions', role: 'group', 'aria-label': '留言来源' }, ...[['photo', '照片留言'], ['note', '碎碎念留言']].map(([key, label]) => button(label, () => {
    state.messageType = state.messageType === key ? '' : key;
    void refreshMessages();
  }, state.messageType === key ? 'primary small' : 'secondary small', { 'aria-pressed': String(state.messageType === key), 'data-message-filter': key })));
  const filters = node('div', { class: 'message-summary' }, types, button('将全部通知标为已读', () => mutateMessages('notifications', () => api('/api/admin/notifications/read', { method: 'POST', body: { all: true } })), 'secondary small', { disabled: !state.unreadCount || messageActions.has('notifications') }));
  const records = messageCache.get(messageQuery());
  container.replaceChildren(...[view, filters,
    state.messagesError ? panel(node('p', { class: 'metadata-warning' }, `消息暂时无法读取：${state.messagesError}`), button('重试', () => refreshMessages({ force: true }))) : null,
    ...(records || []).map(commentCard),
    !state.messagesError && !records?.length ? empty(records ? '暂无通知' : '正在读取消息', records ? '当前筛选下没有留言通知。' : '请稍候。') : null,
    records?.length >= MESSAGE_LIMIT ? node('p', { class: 'small-note' }, `当前最多展示 ${MESSAGE_LIMIT} 条。可按来源或未读筛选。`) : null].filter(Boolean));
  if (focusedFilter) container.querySelector(`[data-message-filter="${focusedFilter}"]`)?.focus({ preventScroll: true });
}
function targetContext(comment) {
  const photo = comment.targetType === 'photo' ? state.content.media.find(item => item.id === comment.targetId) : null;
  const note = comment.targetType === 'note' ? state.content.journal.find(item => item.id === comment.targetId) : null;
  const label = photo ? photoName(photo) : note ? localizedValue(note.title) || localizedValue(note.body).slice(0, 50) || '图片碎碎念' : '内容已从当前草稿移除';
  return node('div', { class: 'comment-context' }, photo ? image(photo.thumbnail || photo.url, '', '') : note?.images?.[0] ? image(note.images[0].url, '', '') : null, node('div', {}, node('span', { class: 'small-note' }, comment.targetType === 'photo' ? '相册照片' : '碎碎念'), node('p', {}, label), photo || note ? button('查看内容', () => {
    if (photo) {
      state.photoFilter = photo.enabled ? 'published' : 'draft';
      state.photoCohort = 'all'; state.photoSearch = '';
      selectSection('photos');
      openPhotoEditor(photo.id);
    } else {
      state.journalCohort = 'all'; state.journalFilter = 'all'; state.journalSearch = '';
      selectSection('journal');
      state.selectedPost = note.id;
      render();
    }
  }, 'secondary small') : node('small', {}, comment.targetId)));
}
function commentCard(comment) {
  const busy = messageActions.has(comment.id);
  const patch = body => mutateMessages(comment.id, () => api(`/api/admin/comments/${encodeURIComponent(comment.id)}`, { method: 'PATCH', body }));
  const reply = node('textarea', { value: state.replyDrafts[comment.id] || '', rows: 3, maxlength: 2000, placeholder: '以管理员身份回复这条留言…', 'aria-label': `回复 ${comment.nickname || '访客'}`, disabled: busy });
  reply.addEventListener('input', () => { state.replyDrafts[comment.id] = reply.value; });
  const replySubmit = node('button', { type: 'submit', class: 'button primary small', disabled: busy }, '发送管理员回复');
  const replyForm = node('form', { class: 'message-reply' }, node('label', { class: 'field' }, node('span', {}, '管理员回复'), reply), replySubmit);
  replyForm.addEventListener('submit', async event => {
    event.preventDefault(); if (!reply.value.trim()) { reply.focus(); return; }
    replySubmit.disabled = true; const draft = reply.value;
    const sent = await mutateMessages(comment.id, () => api(`/api/admin/comments/${encodeURIComponent(comment.id)}/reply`, { method: 'POST', body: { body: reply.value.trim() } }));
    if (sent) { if (state.replyDrafts[comment.id] === draft) delete state.replyDrafts[comment.id]; renderMessagesBody(); }
    else replySubmit.disabled = false;
  });
  return panel(node('div', { class: 'comment-heading' }, node('strong', {}, comment.nickname || '访客'), !comment.readAt ? node('span', { class: 'pill published' }, '未读') : null, node('time', { datetime: comment.createdAt, class: 'small-note' }, formatDate(comment.createdAt))),
    comment.parentId ? node('p', { class: 'small-note' }, `回复于留言 ${comment.parentId}`) : null,
    node('p', { class: 'comment-body' }, comment.body), targetContext(comment),
    node('div', { class: 'row-actions comment-actions' }, !comment.readAt ? button('标为已读', () => patch({ read: true }), 'secondary small', { disabled: busy }) : null,
      button('删除', async () => {
        if (await confirmAction('删除这条留言？', '留言将从公开页面和消息中心移除。', '删除留言')) await patch({ status: 'deleted' });
      }, 'danger small', { disabled: busy })),
    replyForm);
}
async function mutateMessages(id, action) {
  if (cloudLocked() || messageActions.has(id)) return false;
  messageActions.add(id);
  // Keep unsent reply text in place until the server confirms success.
  try {
    const result = await action();
    if (result.unreadCount !== undefined) state.unreadCount = Number(result.unreadCount) || 0;
    messageActions.delete(id); toast('消息处理已保存。'); await refreshMessages({ force: true }); return true;
  } catch (error) {
    if ([401, 403].includes(error.status) || error.offline && state.cloudMode) reportError(error); else if (!error.stale) toast(`消息处理失败：${error.message}`, true);
    return false;
  } finally { messageActions.delete(id); navigation(); }
}

$('#save-draft').addEventListener('click', () => { void saveDraft({ auto: false }); });
$('#snapshots-toggle').addEventListener('click', () => toggleSnapshotMenu());
document.addEventListener('pointerdown', event => {
  if (!state.snapshotMenuOpen) return;
  if (!$('#snapshots-wrap')?.contains(event.target)) toggleSnapshotMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && state.snapshotMenuOpen) { event.preventDefault(); toggleSnapshotMenu(false); $('#snapshots-toggle')?.focus(); }
});
window.addEventListener('resize', () => { if (state.snapshotMenuOpen) positionSnapshotMenu(); });
window.addEventListener('scroll', () => { if (state.snapshotMenuOpen) positionSnapshotMenu(); }, true);
$('#publish').addEventListener('click', publish);
$('#preview-toggle').addEventListener('click', () => togglePreview());
$('#preview-close').addEventListener('click', () => togglePreview(false));
$('#preview-target').addEventListener('change', event => setPreviewTarget(event.target.value));
$('#site-preview').addEventListener('load', postPreview);
window.addEventListener('message', event => { if (event.origin === location.origin && event.source === $('#site-preview').contentWindow && event.data?.token === previewToken && event.data.type === 'garden-preview-ready') postPreview(); });
$('#clear-uploads').addEventListener('click', () => { state.jobs = state.jobs.filter(job => job.status !== 'done'); renderUploads(); });
$('#json-import').addEventListener('change', event => { importJSON(event.target.files[0]); event.target.value = ''; });
$('#logout').addEventListener('click', async () => {
  if (state.busy || state.saving || state.publishing || state.running || state.jobs.some(job => ['queued', 'running'].includes(job.status))) { toast('请等待保存、发布或图片导入结束后再退出登录。', true); return; }
  if (state.dirty && state.connected && state.authenticated) {
    const saved = await saveDraft({ quiet: true });
    if (!saved && !await confirmAction('退出管理登录？', '当前修改尚未同步到服务端，退出后会清除本机草稿缓存。', '清除并退出')) return;
  } else if ((state.dirty || Object.values(state.replyDrafts).some(value => value.trim())) && !await confirmAction('退出管理登录？', '当前未保存的编辑和本机草稿备份会清除。需要保留时，请先取消并导出 JSON。', '清除并退出')) return;
  if (state.busy || state.saving || state.publishing || state.running || state.jobs.some(job => ['queued', 'running'].includes(job.status))) return;
  try { await api('/api/admin/logout', { method: 'POST' }); state.authenticated = false; state.csrf = ''; clearPrivateContent(); showAuth(); updateChrome(); render(); toast('已退出管理登录，本机草稿缓存已清除。'); }
  catch (error) { reportError(error); }
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.dirty && state.connected && state.authenticated && !state.conflict) void saveDraft({ auto: true, quiet: true });
});
window.addEventListener('beforeunload', event => {
  if (Object.values(state.replyDrafts).some(value => value.trim()) || state.dirty || state.saving || state.jobs.some(job => ['queued', 'running', 'error'].includes(job.status))) { persistLocal(); event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('offline', () => { if (state.cloudMode) reportError(Object.assign(new Error('网络连接已中断。'), { offline: true })); });
try { restoreCohort(JSON.parse(sessionStorage.getItem(COHORT_KEY) || 'null')); } catch { /* Optional session labels never block content loading. */ }
try {
  state.localBackup = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
  state.cloudMode = state.localBackup?.mode === 'cloud' || localStorage.getItem(MODE_KEY) === 'cloud';
} catch { /* Invalid old backup never replaces the server draft. */ }
navigation(); loadAdminRuntime(); connect();

async function loadAdminRuntime() {
  try {
    const response = await fetch('../data/runtime.json', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return;
    const runtime = await response.json();
    if (runtime?.schemaVersion !== 1 || typeof runtime.adminUrl !== 'string' || /[\u0000-\u0020\u007f]/.test(runtime.adminUrl)) return;
    const url = new URL(runtime.adminUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href === location.href) return;
    state.cloudAdminUrl = url.href; appendCloudAdminEntry();
    if (state.section === 'settings') render();
  } catch { /* Optional public configuration never changes same-origin admin API access. */ }
}
function appendCloudAdminEntry() {
  if (state.connected || !state.cloudAdminUrl || $('#banner').hidden || $('#cloud-admin-entry')) return;
  $('#banner').append(node('a', { id: 'cloud-admin-entry', class: 'button primary', href: state.cloudAdminUrl, target: '_blank', rel: 'noopener' }, '打开云端管理页'));
}
