import { emailContactAddress, emailContactURL, MAX_OWNER_CONTACTS, normalizeGardenContent, publicGardenContent, validateGardenContent } from '../src/garden-content.js';
import { inspectImage } from './image-format.mjs';
import { createCommentsApi, isCommentsPath } from './comments-api.mjs';
import { createPhotoLikesApi } from './photo-likes-api.mjs';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const COOKIE_NAME = '__Host-garden_session';
const SESSION_SECONDS = 12 * 60 * 60;
const IMAGE_KEY = /^media\/([a-f0-9]{64})\.(png|jpg|webp)$/;
const ORIGINAL_KEY = /^private\/originals\/([a-f0-9]{64})\.(png|jpg|webp)$/;
const ROLES = new Set(['original', 'display', 'thumbnail', 'outfit', 'avatar', 'journal']);
const LIVE_TEXT_LOCALES = ['zh', 'ja'];
const MAX_SNAPSHOTS = 2;
const encoder = new TextEncoder();

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}

export async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
}

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers } });
}

async function readBytes(request, limit) {
  const announced = request.headers.get('content-length');
  if (announced && (!/^\d+$/.test(announced) || Number(announced) > limit)) throw new HttpError(413, 'Request body is too large.');
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) { await reader.cancel(); throw new HttpError(413, 'Request body is too large.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function readJson(request) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'Use application/json.');
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readBytes(request, MAX_JSON_BYTES)));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object');
    return value;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'Invalid JSON request.');
  }
}

function equalStrings(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  let mismatch = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index++) mismatch |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  return mismatch === 0;
}

function matchesEtag(request, etag) {
  return (request.headers.get('if-none-match') || '').split(',').some(value => value.trim().replace(/^W\//, '') === etag || value.trim() === '*');
}

function publicHeaders(headers = {}) {
  return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag, Content-Length', 'X-Content-Type-Options': 'nosniff', ...headers };
}

function cookieValue(request) {
  return (request.headers.get('cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1) || '';
}

function sessionCookie(value, maxAge = SESSION_SECONDS) {
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

function assertSameOrigin(request, { required = false } = {}) {
  const origin = request.headers.get('origin');
  if ((required && !origin) || (origin && origin !== new URL(request.url).origin) || request.headers.get('sec-fetch-site') === 'cross-site') throw new HttpError(403, 'This action requires a same-origin request.');
}

function revisionFrom(request, body) {
  const header = request.headers.get('if-match')?.replace(/^W\//, '').replace(/^"|"$/g, '');
  if (body.revision && header && body.revision !== header) throw new HttpError(400, 'Revision and If-Match do not agree.');
  const revision = body.revision || header;
  if (typeof revision !== 'string' || !revision) throw new HttpError(428, 'A saved draft revision is required.');
  return revision;
}

function assertRevision(actual, expected) {
  if (actual !== expected) throw new HttpError(409, 'The draft changed in another session. Reload before saving.', { revision: actual });
}

function liveContentPatch(body) {
  const allowed = body?.targetType === 'photo' ? { caption: 5000 } : body?.targetType === 'journal' ? { title: 500, body: 50000 } : null;
  if (!allowed || typeof body.targetId !== 'string' || !body.targetId.trim() || body.targetId.length > 120) throw new HttpError(422, 'Choose a published photo or journal entry.');
  const patch = body.patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length || Object.keys(patch).some(key => !Object.hasOwn(allowed, key))) throw new HttpError(422, 'Only the displayed text fields can be changed here.');
  const localized = Object.values(patch).every(value => value && typeof value === 'object' && !Array.isArray(value));
  if ((!localized || body.locale !== undefined) && !LIVE_TEXT_LOCALES.includes(body.locale)) throw new HttpError(422, 'Choose a language for this text edit.');
  const clean = value => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  const fields = {};
  for (const [key, value] of Object.entries(patch)) {
    if (localized) {
      const translations = Object.entries(value);
      const minimum = body.targetType === 'photo' ? LIVE_TEXT_LOCALES.length : 1;
      if (translations.length < minimum || translations.some(([locale, text]) => !LIVE_TEXT_LOCALES.includes(locale) || typeof text !== 'string' || text.length > allowed[key])) throw new HttpError(422, `Each translation of ${key} must be Chinese or Japanese text of no more than ${allowed[key]} characters.`);
      fields[key] = Object.fromEntries(translations.map(([locale, text]) => [locale, clean(text)]));
      continue;
    }
    if (typeof value !== 'string' || value.length > allowed[key]) throw new HttpError(422, `${key} must be text of no more than ${allowed[key]} characters.`);
    fields[key] = clean(value);
  }
  return { targetType: body.targetType, targetId: body.targetId.trim(), locale: body.locale, fields };
}

function applyLiveText(record, locale, fields) {
  for (const [key, value] of Object.entries(fields)) {
    const previous = record[key];
    const legacyEdit = typeof value === 'string';
    // A legacy string displays in both languages. Keep that fallback when
    // only its source text changed and no separate translation was added.
    if (typeof previous === 'string' && !legacyEdit && !Object.hasOwn(value, 'ja')) {
      record[key] = value.zh;
      continue;
    }
    const existing = typeof previous === 'string'
      ? { zh: previous, ja: legacyEdit ? previous : '' }
      : previous && typeof previous === 'object' && !Array.isArray(previous) ? previous : { zh: '', ja: '' };
    record[key] = { ...existing, ...(legacyEdit ? { [locale]: value } : value) };
  }
}

function appendOwnerEmail(content, address, url) {
  const owner = content.owner || {};
  const contacts = Array.isArray(owner.contacts) ? owner.contacts : [];
  const mailbox = address.toLowerCase();
  if (contacts.some(contact => {
    const recipient = typeof contact?.url === 'string' ? emailContactAddress(contact.url.split(/[?#]/, 1)[0]) : null;
    return recipient?.toLowerCase() === mailbox;
  })) return content;
  if (contacts.length >= MAX_OWNER_CONTACTS) throw new HttpError(422, 'Remove a contact before adding another email address.');
  return { ...content, owner: { ...owner, contacts: [...contacts, { label: address, url }] } };
}

/** Portable Fetch API handler. Storage adapters implement conditional state writes and immutable objects. */
export function createAdminApi({ storage, commentsStore = null, photoLikesStore = null, seed, mode = 'cloud', adminUsername = 'Amubis', adminPassword = '', sessionSecret = '', mediaBaseUrl = '', publicSiteOrigins = '', now = () => Date.now(), clientAddress = request => request.headers.get('cf-connecting-ip') || 'unknown', onNewComment, onError = () => {} }) {
  if (!storage || !seed) throw new Error('Storage and seed content are required.');
  const local = mode === 'local';
  const loginName = typeof adminUsername === 'string' ? adminUsername.trim().toLowerCase() : '';
  const validName = Boolean(loginName && loginName.length <= 120 && !/[\u0000-\u001f\u007f]/.test(loginName));
  const configured = local || (validName && typeof adminPassword === 'string' && adminPassword.length > 0 && typeof sessionSecret === 'string' && sessionSecret.length >= 32);
  const localCsrf = randomToken();
  const attempts = new Map();
  let keyPromise;
  let seedPromise;
  let passwordHashPromise;
  let usernameHashPromise;
  let credentialBindingPromise;

  const hmac = async value => {
    keyPromise ||= crypto.subtle.importKey('raw', encoder.encode(sessionSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    credentialBindingPromise ||= sha256(encoder.encode(JSON.stringify([loginName,adminPassword])));
    const signature = await crypto.subtle.sign('HMAC', await keyPromise, encoder.encode(`garden-auth-v2:${await credentialBindingPromise}:${value}`));
    return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const initialState = () => seedPromise ||= (async () => {
    const content = normalizeGardenContent(seed);
    const revision = `seed-${await sha256(encoder.encode(JSON.stringify(content)))}`;
    return { schemaVersion: 1, draft: { content, revision }, published: { content, revision }, previousPublished: null };
  })();
  const readState = async () => {
    const stored = await storage.readState();
    return { state: stored?.state || await initialState(), version: stored?.version ?? null };
  };
  const baseUrl = (request, content) => {
    const candidate = mediaBaseUrl || content?.settings?.mediaBaseUrl || new URL(request.url).origin;
    return candidate.replace(/\/$/, '');
  };
  const authenticate = async request => {
    if (local) return { csrfToken: localCsrf };
    if (!configured) return null;
    const token = cookieValue(request);
    if (token.length > 300) return null;
    const match = /^(v1\.([0-9]{10,13})\.[a-f0-9]{48})\.([a-f0-9]{64})$/.exec(token);
    if (!match) return null;
    const expiry = Number(match[2]);
    if (expiry <= now() || expiry > now() + (SESSION_SECONDS + 60) * 1000 || !equalStrings(match[3], await hmac(match[1]))) return null;
    return { csrfToken: await hmac(`csrf:${match[1]}`) };
  };
  const requireAuth = async request => {
    const session = await authenticate(request);
    if (!session) throw new HttpError(configured ? 401 : 503, configured ? 'Sign in to manage this garden.' : 'Set ADMIN_PASSWORD and a SESSION_SECRET of at least 32 characters on the server.');
    return session;
  };
  const requireWrite = async request => {
    assertSameOrigin(request, { required: true });
    const session = await requireAuth(request);
    if (!equalStrings(request.headers.get('x-garden-csrf'), session.csrfToken)) throw new HttpError(403, 'Invalid CSRF token. Reload the management page.');
    return session;
  };
  const sessionBody = async (request, session) => ({ authenticated: Boolean(session), configured, ...(session ? { csrfToken: session.csrfToken } : {}), mode, mediaBaseUrl: baseUrl(request) });
  const writeState = async (state, version) => {
    if (!await storage.writeState(state, version)) throw new HttpError(409, 'The draft changed in another session. Reload before saving.');
  };
  const nextRevision = async content => `r-${await sha256(encoder.encode(`${JSON.stringify(content)}:${randomToken()}`))}`;
  const normalizeSnapshots = state => {
    const raw = Array.isArray(state?.snapshots) ? state.snapshots : [];
    const list = raw.filter(item => item && typeof item.id === 'string' && item.content && typeof item.content === 'object').slice(0, MAX_SNAPSHOTS);
    if (!list.length && state?.previousPublished?.content) {
      list.push({ id: 'previous-published', kind: 'published', label: '上次发布版本', createdAt: state.previousPublished.publishedAt || null, revision: state.previousPublished.revision || '', content: state.previousPublished.content });
    }
    return list;
  };
  const recordSnapshot = (state, entry, { excludeId = null } = {}) => {
    const serialized = JSON.stringify(entry.content);
    const existing = normalizeSnapshots(state).filter(item => item.id !== excludeId && JSON.stringify(item.content) !== serialized);
    return [{ id: `snap-${randomToken().slice(0, 12)}`, kind: entry.kind || 'manual', label: String(entry.label || '历史快照').trim().slice(0, 60) || '历史快照', createdAt: entry.createdAt || new Date(now()).toISOString(), revision: entry.revision || '', content: structuredClone(entry.content) }, ...existing].slice(0, MAX_SNAPSHOTS);
  };
  const summarizeSnapshots = state => normalizeSnapshots(state).map(item => ({
    id: item.id, kind: item.kind || 'manual', label: item.label || '历史快照', createdAt: item.createdAt || null, revision: item.revision || '',
    photoCount: Array.isArray(item.content?.media) ? item.content.media.length : 0,
    includedPhotoCount: Array.isArray(item.content?.media) ? item.content.media.filter(photo => photo.enabled).length : 0,
    journalCount: Array.isArray(item.content?.journal) ? item.content.journal.length : 0,
    outfitCount: Array.isArray(item.content?.outfits) ? item.content.outfits.length : 0,
  }));
  const handleComments = createCommentsApi({
    store: commentsStore,
    getPublishedContent: async () => publicGardenContent((await readState()).state.published.content),
    requireAuth: async request => { assertSameOrigin(request); return requireAuth(request); },
    requireWrite, publicSiteOrigins, now, clientAddress, rateLimitSecret: sessionSecret, onNewComment, onError,
  });
  const handlePhotoLikes = createPhotoLikesApi({
    store: photoLikesStore, getPublishedContent: async () => publicGardenContent((await readState()).state.published.content),
    mode, identitySecret: sessionSecret, now, onError,
  });

  return async function handle(request, context) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (isCommentsPath(path)) return handleComments(request, context);
    if (path === '/api/photo-likes') return handlePhotoLikes(request);
    const publicRoute = path === '/api/content' || path.startsWith('/media/');
    if (!publicRoute && !path.startsWith('/api/admin/')) return null;
    try {
      if (publicRoute && request.method === 'OPTIONS') return new Response(null, { status: 204, headers: publicHeaders({ 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'If-None-Match', 'Access-Control-Max-Age': '86400' }) });
      if (path === '/api/content' && ['GET', 'HEAD'].includes(request.method)) {
        const { state } = await readState();
        const publication = state.published;
        const content = publicGardenContent(publication.content, { mediaBaseUrl: baseUrl(request, publication.content) });
        const etag = `"${await sha256(encoder.encode(JSON.stringify(content)))}"`;
        const headers = publicHeaders({ ETag: etag, 'Cache-Control': 'public, max-age=0, must-revalidate' });
        if (matchesEtag(request, etag)) return new Response(null, { status: 304, headers });
        const response = json(content, 200, headers);
        return request.method === 'HEAD' ? new Response(null, { status: 200, headers: response.headers }) : response;
      }
      if (path.startsWith('/media/') && ['GET', 'HEAD'].includes(request.method)) {
        const key = path.slice(1);
        const match = IMAGE_KEY.exec(key);
        if (!match) throw new HttpError(404, 'Image not found.');
        const object = request.method === 'HEAD' && storage.headObject ? await storage.headObject(key) : await storage.getObject(key);
        if (!object) throw new HttpError(404, 'Image not found.');
        const etag = `"${match[1]}"`;
        const headers = publicHeaders({ 'Content-Type': object.mime, 'Content-Length': String(object.size), 'Cache-Control': 'public, max-age=31536000, immutable', ETag: etag });
        if (matchesEtag(request, etag)) { await object.body?.cancel?.(); return new Response(null, { status: 304, headers }); }
        if (request.method === 'HEAD') await object.body?.cancel?.();
        return new Response(request.method === 'HEAD' ? null : object.body, { headers });
      }
      if (publicRoute) throw new HttpError(405, 'Method not allowed.');
      assertSameOrigin(request);
      if (path === '/api/admin/session' && request.method === 'GET') return json(await sessionBody(request, await authenticate(request)));
      if (path === '/api/admin/login' && request.method === 'POST') {
        assertSameOrigin(request, { required: true });
        if (!configured) throw new HttpError(503, 'Cloud authentication has not been configured.');
        if (local) return json(await sessionBody(request, { csrfToken: localCsrf }));
        const address = clientAddress(request).slice(0, 200);
        const current = now();
        for (const [key, entry] of attempts) if (entry.resetAt <= current) attempts.delete(key);
        if (attempts.size > 10000) throw new HttpError(429, 'Too many sign-in attempts. Try again later.');
        const entry = attempts.get(address) || { count: 0, resetAt: current + 15 * 60 * 1000 };
        if (entry.count >= 5) throw new HttpError(429, 'Too many sign-in attempts. Try again later.', { retryAfter: Math.ceil((entry.resetAt - current) / 1000) });
        const { username, password } = await readJson(request);
        passwordHashPromise ||= sha256(encoder.encode(adminPassword));
        usernameHashPromise ||= sha256(encoder.encode(loginName));
        const supplied = typeof password === 'string' && password.length <= 1024 ? password : '';
        const suppliedName = typeof username === 'string' && username.length <= 120 ? username.trim().toLowerCase() : '';
        const [passwordHash, usernameHash, expectedPassword, expectedUsername] = await Promise.all([sha256(encoder.encode(supplied)),sha256(encoder.encode(suppliedName)),passwordHashPromise,usernameHashPromise]);
        const passwordMatches=equalStrings(passwordHash,expectedPassword), usernameMatches=equalStrings(usernameHash,expectedUsername);
        if (!usernameMatches || !passwordMatches) {
          entry.count++;
          attempts.set(address, entry);
          throw new HttpError(401, 'Incorrect username or password.');
        }
        attempts.delete(address);
        const payload = `v1.${current + SESSION_SECONDS * 1000}.${randomToken()}`;
        const token = `${payload}.${await hmac(payload)}`;
        return json(await sessionBody(request, { csrfToken: await hmac(`csrf:${payload}`) }), 200, { 'Set-Cookie': sessionCookie(token) });
      }
      if (path === '/api/admin/logout' && request.method === 'POST') {
        await requireWrite(request);
        return json({ authenticated: local }, 200, { 'Set-Cookie': sessionCookie('', 0) });
      }
      if (path === '/api/admin/content' && request.method === 'GET') {
        await requireAuth(request);
        const { state } = await readState();
        return json({ ...state.draft, mediaBaseUrl: baseUrl(request, state.draft.content), snapshots: summarizeSnapshots(state), publishedRevision: state.published.revision, publishedAt: state.published.publishedAt || null }, 200, { ETag: `"${state.draft.revision}"` });
      }
      if (path === '/api/admin/content' && request.method === 'PUT') {
        await requireWrite(request);
        const body = await readJson(request);
        const expectedRevision = revisionFrom(request, body);
        const errors = validateGardenContent(body.content);
        if (errors.length) throw new HttpError(422, 'Content validation failed.', { errors });
        const content = normalizeGardenContent(body.content);
        const { state, version } = await readState();
        assertRevision(state.draft.revision, expectedRevision);
        const draft = { content, revision: await nextRevision(content) };
        const changedFromDraft = JSON.stringify(content) !== JSON.stringify(state.draft.content);
        const explicitLabel = typeof body.snapshotLabel === 'string' && body.snapshotLabel.trim() ? body.snapshotLabel.trim().slice(0, 60) : '';
        let snapshots = normalizeSnapshots(state);
        if (changedFromDraft && (explicitLabel || state.draft.revision === state.published.revision)) {
          snapshots = recordSnapshot(state, { kind: 'auto', label: explicitLabel || '编辑前快照', revision: state.draft.revision, content: state.draft.content });
        }
        const nextState = { ...state, draft, snapshots };
        await writeState(nextState, version);
        return json({ ...draft, snapshots: summarizeSnapshots(nextState), publishedRevision: state.published.revision, publishedAt: state.published.publishedAt || null }, 200, { ETag: `"${draft.revision}"` });
      }
      if (path === '/api/admin/snapshots' && request.method === 'POST') {
        await requireWrite(request);
        const body = await readJson(request);
        const { state, version } = await readState();
        assertRevision(state.draft.revision, revisionFrom(request, body));
        const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 60) : '手动快照';
        const snapshots = recordSnapshot(state, { kind: 'manual', label, revision: state.draft.revision, content: state.draft.content });
        const nextState = { ...state, snapshots };
        await writeState(nextState, version);
        return json({ snapshots: summarizeSnapshots(nextState), revision: state.draft.revision });
      }
      if (path === '/api/admin/snapshots/restore' && request.method === 'POST') {
        await requireWrite(request);
        const body = await readJson(request);
        const { state, version } = await readState();
        assertRevision(state.draft.revision, revisionFrom(request, body));
        const targetId = typeof body.id === 'string' ? body.id.trim() : '';
        const target = normalizeSnapshots(state).find(item => item.id === targetId);
        if (!target) throw new HttpError(404, 'Snapshot not found.');
        const restoredContent = normalizeGardenContent(target.content);
        const draft = { content: restoredContent, revision: await nextRevision(restoredContent) };
        const snapshots = JSON.stringify(state.draft.content) === JSON.stringify(restoredContent)
          ? normalizeSnapshots(state)
          : recordSnapshot(state, { kind: 'restore', label: '撤回前快照', revision: state.draft.revision, content: state.draft.content }, { excludeId: target.id });
        const nextState = { ...state, draft, snapshots };
        await writeState(nextState, version);
        return json({ ...draft, snapshots: summarizeSnapshots(nextState), publishedRevision: state.published.revision, publishedAt: state.published.publishedAt || null }, 200, { ETag: `"${draft.revision}"` });
      }
      if (path === '/api/admin/owner/contact' && request.method === 'POST') {
        await requireWrite(request);
        const body = await readJson(request);
        const url = emailContactURL(body.email);
        if (!url || Object.keys(body).length !== 1) throw new HttpError(422, 'Provide a single email address.');
        const email = body.email.trim();
        const { state, version } = await readState();
        const publicContent = appendOwnerEmail(state.published.content, email, url);
        const draftContent = appendOwnerEmail(state.draft.content, email, url);
        const publicChanged = publicContent !== state.published.content;
        const draftChanged = draftContent !== state.draft.content;
        if (!publicChanged && !draftChanged) return json({ email, updated: false });
        const published = publicChanged
          ? { content: publicContent, revision: await nextRevision(publicContent), publishedAt: new Date(now()).toISOString() }
          : state.published;
        const draft = draftChanged
          ? { content: draftContent, revision: JSON.stringify(draftContent) === JSON.stringify(publicContent) ? published.revision : await nextRevision(draftContent) }
          : state.draft;
        await writeState({ ...state, draft, published, previousPublished: publicChanged ? state.published : state.previousPublished }, version);
        return json({ email, updated: true });
      }
      if (path === '/api/admin/live-content' && request.method === 'PATCH') {
        await requireWrite(request);
        const { targetType, targetId, locale, fields } = liveContentPatch(await readJson(request));
        const { state, version } = await readState();
        const collection = targetType === 'photo' ? 'media' : 'journal';
        if (!publicGardenContent(state.published.content)[collection].some(item => item.id === targetId)) throw new HttpError(404, 'This published photo or journal entry could not be found.');
        const content = structuredClone(state.published.content);
        const target = content[collection].find(item => item.id === targetId);
        applyLiveText(target, locale, fields);
        if (targetType === 'journal' && !publicGardenContent(content).journal.some(item => item.id === targetId)) throw new HttpError(422, 'A published journal entry needs text or an image.');
        const revision = await nextRevision(content);
        const publication = { content, revision, publishedAt: new Date(now()).toISOString() };
        // A live text edit is deliberately narrower than publishing the draft.
        // In-progress uploads, exclusions and unrelated edits stay private.
        const draftContent = structuredClone(state.draft.content);
        const draftTarget = draftContent[collection].find(item => item.id === targetId);
        let draft = state.draft;
        if (draftTarget) {
          applyLiveText(draftTarget, locale, fields);
          draft = { ...state.draft, content: draftContent, revision: JSON.stringify(draftContent) === JSON.stringify(content) ? revision : await nextRevision(draftContent) };
        }
        await writeState({ ...state, draft, published: publication, previousPublished: state.published }, version);
        return json({ published: true, revision, content: publicGardenContent(content, { mediaBaseUrl: baseUrl(request, content) }) });
      }
      if (path === '/api/admin/publish' && request.method === 'POST') {
        await requireWrite(request);
        const body = await readJson(request);
        const { state, version } = await readState();
        assertRevision(state.draft.revision, revisionFrom(request, body));
        const errors = validateGardenContent(state.draft.content);
        if (errors.length) throw new HttpError(422, 'Content validation failed.', { errors });
        const publication = { ...state.draft, publishedAt: new Date(now()).toISOString() };
        const snapshots = JSON.stringify(state.published.content) !== JSON.stringify(state.draft.content)
          ? recordSnapshot(state, { kind: 'published', label: '上次发布版本', revision: state.published.revision, content: state.published.content, createdAt: state.published.publishedAt || new Date(now()).toISOString() })
          : normalizeSnapshots(state);
        const nextState = { ...state, published: publication, previousPublished: state.published, snapshots };
        await writeState(nextState, version);
        return json({ published: true, revision: publication.revision, publishedRevision: publication.revision, publishedAt: publication.publishedAt, snapshots: summarizeSnapshots(nextState), content: publicGardenContent(publication.content, { mediaBaseUrl: baseUrl(request, publication.content) }) });
      }
      if (path === '/api/admin/upload' && request.method === 'POST') {
        await requireWrite(request);
        const role = url.searchParams.get('role');
        if (!ROLES.has(role)) throw new HttpError(400, 'Choose a supported image role.');
        const bytes = await readBytes(request, MAX_UPLOAD_BYTES);
        let information;
        try { information = inspectImage(bytes, request.headers.get('content-type') || ''); }
        catch (error) { throw new HttpError(415, error.message || 'Use a valid PNG, JPEG, or WebP image.'); }
        const digest = await sha256(bytes);
        const key = `${role === 'original' ? 'private/originals/' : 'media/'}${digest}.${information.extension}`;
        const deduplicated = !await storage.putObject(key, bytes, { mime: information.mime });
        return json({ key, url: role === 'original' ? `/api/admin/original?key=${encodeURIComponent(key)}` : `${baseUrl(request)}/${key}`, bytes: bytes.byteLength, sha256: digest, width: information.width, height: information.height, deduplicated }, 201);
      }
      if (path === '/api/admin/original' && ['GET', 'HEAD'].includes(request.method)) {
        await requireAuth(request);
        const key = url.searchParams.get('key') || '';
        if (!ORIGINAL_KEY.test(key)) throw new HttpError(400, 'Invalid original image key.');
        const object = request.method === 'HEAD' && storage.headObject ? await storage.headObject(key) : await storage.getObject(key);
        if (!object) throw new HttpError(404, 'Original image not found.');
        if (request.method === 'HEAD') await object.body?.cancel?.();
        return new Response(request.method === 'HEAD' ? null : object.body, { headers: { 'Content-Type': object.mime, 'Content-Length': String(object.size), 'Content-Disposition': `attachment; filename="${key.split('/').at(-1)}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
      }
      if (path === '/api/admin/export' && request.method === 'GET') {
        await requireAuth(request);
        const { state } = await readState();
        return json(state.draft.content, 200, { 'Content-Disposition': 'attachment; filename="garden-draft.json"' });
      }
      throw new HttpError(404, 'API endpoint not found.');
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (status === 500) onError(error);
      const headers = publicRoute ? publicHeaders() : {};
      if (error.extra?.retryAfter) headers['Retry-After'] = String(error.extra.retryAfter);
      return json({ error: status === 500 ? 'Storage operation failed. Please retry.' : error.message, ...(error instanceof HttpError ? error.extra : {}) }, status, headers);
    }
  };
}
