const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

function validateSiteLinkUrl(value) {
  const url = String(value || '').trim();
  if (!url) return '#';
  if (url.startsWith('/') || url.startsWith('#')) return url;
  try {
    const parsed = new URL(url);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return url;
  } catch {}
  return '';
}


function base64urlBytes(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function base64urlText(text) { return base64urlBytes(new TextEncoder().encode(text)); }
function fromBase64url(value) {
  const s = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = s + '='.repeat((4 - (s.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
async function sessionKey(env) {
  const secret = `${String(env.LIVE_SCREEN_ADMIN_PIN || '')}\0${String(env.LIVE_SCREEN_OPERATOR_PIN || '')}\0live-screen-session-v2`;
  return crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function issueSessionToken(role, env) {
  const payload = base64urlText(JSON.stringify({ role, exp: Date.now() + SESSION_TTL_MS, nonce: crypto.randomUUID() }));
  const key = await sessionKey(env);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)));
  return `${payload}.${base64urlBytes(sig)}`;
}
async function verifySessionToken(token, env) {
  try {
    const [payload, signature] = String(token || '').split('.');
    if (!payload || !signature) return '';
    const key = await sessionKey(env);
    const valid = await crypto.subtle.verify('HMAC', key, fromBase64url(signature), new TextEncoder().encode(payload));
    if (!valid) return '';
    const data = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    if (!data?.role || !['admin', 'operator'].includes(data.role) || Number(data.exp) < Date.now()) return '';
    return data.role;
  } catch { return ''; }
}

export class LiveRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map();
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/connect') return this.connect(request);
    if (url.pathname === '/state' && request.method === 'GET') return this.getState();
    if (url.pathname === '/history' && request.method === 'GET') { if((await this.authRole(request))!=='admin') return Response.json({error:'Administrator PIN required'},{status:403}); return Response.json({ok:true,history:await this.getHistory()}); }
    if (url.pathname.startsWith('/history/') && request.method === 'GET') { if((await this.authRole(request))!=='admin') return Response.json({error:'Administrator PIN required'},{status:403}); const h=await this.getHistoryItem(decodeURIComponent(url.pathname.slice('/history/'.length))); return h?Response.json({ok:true,service:h.service}):Response.json({error:'History item not found'},{status:404}); }
    if (url.pathname === '/state' && request.method === 'PUT') return this.putState(request);
    if (url.pathname === '/theme' && request.method === 'PUT') return this.putTheme(request);
    if (url.pathname === '/theme' && request.method === 'DELETE') return this.deleteTheme(request);
    if (url.pathname === '/site' && request.method === 'PUT') return this.putSite(request);
    if (url.pathname === '/blank' && request.method === 'PUT') return this.putBlank(request);
    if (url.pathname === '/media/cleanup' && request.method === 'POST') return this.cleanupMedia(request);
    return new Response('Not found', { status: 404 });
  }

  async getStored() { return (await this.state.storage.get('service')) || null; }
  async getState() { return Response.json({ ok: true, service: await this.getStored() }); }
  async getHistory() { const history=[]; for(let i=0;i<3;i++){ const h=await this.state.storage.get('history:'+i); if(h) history.push(h); } return history; }
  async getHistoryItem(id) { const history=await this.getHistory(); return history.find(h=>h.id===id)||null; }

  async authRole(request) {
    const token = new URL(request.url).searchParams.get('auth') || request.headers.get('X-Live-Screen-Auth') || '';
    return verifySessionToken(token, this.env);
  }

  async authorised(request) { return !!(await this.authRole(request)); }

  async putState(request) {
    const role = await this.authRole(request);
    if (!role) return Response.json({ error: 'Unauthorised' }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    if (!body?.service) return Response.json({ error: 'service required' }, { status: 400 });
    const previous = await this.getStored();
    if (!previous) return Response.json({ error: 'No current service is stored.' }, { status: 409 });
    let service;
    if (role === 'admin') {
      service = structuredClone(body.service);
      if (previous?.id && service?.id && previous.id === service.id) service = preserveMediaSettings(previous, service);
      service = normalizeMediaState(service);
      if (previous.id !== service.id) {
        const history = await this.getHistory();
        const entry = { id: previous.id, title: previous.title || 'Untitled service', savedAt: new Date().toISOString(), service: previous };
        const deduped = [entry, ...history.filter(h=>h.id!==previous.id)].slice(0,3);
        for(let i=0;i<3;i++){ if(deduped[i]) await this.state.storage.put('history:'+i,deduped[i]); else await this.state.storage.delete('history:'+i); }
        service = preserveImportedSettings(previous, service);
      }
    } else {
      if (!body.service?.id || body.service.id !== previous.id) return Response.json({ error: 'Operator access cannot import or replace a service.' }, { status: 403 });
      service = mergeOperatorState(previous, body.service);
    }
    service.current ||= {};
    service.current.startedAt = Date.now();
    await this.state.storage.put('service', service);
    this.broadcast({ type: 'state', service });
    return Response.json({ ok: true, service });
  }

  async deleteTheme(request) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({ error: 'Administrator PIN required' }, { status: 403 });
    try {
      const body = await request.json().catch(() => ({}));
      const previous = await this.getStored();
      const themeId = String(body?.themeId || '');
      if (!previous || !body?.serviceId || previous.id !== body.serviceId) {
        return Response.json({ error: 'Service has changed; reload before deleting the theme.' }, { status: 409 });
      }
      const themes = Array.isArray(previous.themes) ? structuredClone(previous.themes) : [];
      if (themes.length < 2) return Response.json({ error: 'At least one theme must remain.' }, { status: 400 });
      if (!themes.some(t => t?.id === themeId)) return Response.json({ error: 'Theme no longer exists on this service.' }, { status: 404 });
      const remaining = themes.filter(t => t?.id !== themeId);
      const fallback = remaining[0];
      const service = structuredClone(previous);
      service.themes = remaining;
      service.themeAssignments ||= {};
      if (service.themeAssignments.text === themeId) service.themeAssignments.text = fallback.id;
      if (service.themeAssignments.bible === themeId) service.themeAssignments.bible = fallback.id;
      if (service.theme?.id === themeId) service.theme = structuredClone(fallback);
      service.sequence = (Number(service.sequence) || 0) + 1;
      service.current ||= {};
      service.current.startedAt = Date.now();
      await this.state.storage.put('service', service);
      this.broadcast({ type: 'state', service });
      return Response.json({ ok: true, service });
    } catch (err) {
      return Response.json({ error: `Theme deletion failed: ${err?.message || String(err)}` }, { status: 500 });
    }
  }

  async putTheme(request) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({ error: 'Unauthorised' }, { status: 401 });
    try {
      const body = await request.json();
      const previous = await this.getStored();
      const incoming = body?.theme;
      if (!previous || !incoming || !body?.serviceId || previous.id !== body.serviceId) {
        return Response.json({ error: 'Service has changed; reload before saving the theme.' }, { status: 409 });
      }
      const themes = Array.isArray(previous.themes) ? structuredClone(previous.themes) : [];
      const idx = themes.findIndex(t => t?.id === incoming.id);
      const existing = idx >= 0 ? themes[idx] : null;

      // The uploaded media URL is already known-good at this point. Save the
      // exact theme object supplied by the editor; do not rebuild its media URL.
      // A newly-created theme is allowed here because the editor creates it
      // locally first and then persists it with this request.
      const saved = structuredClone(incoming);
      const old = existing || {};
      const clearBackgroundImage = !!body.clearBackgroundImage;
      delete saved._clearBackgroundImage;
      if (clearBackgroundImage) {
        saved.backgroundImage = '';
        saved.backgroundImageKey = '';
      } else {
        if (!saved.backgroundImage && old.backgroundImage) saved.backgroundImage = old.backgroundImage;
        if (!saved.backgroundImageKey && old.backgroundImageKey) saved.backgroundImageKey = old.backgroundImageKey;
      }
      if (idx >= 0) themes[idx] = saved;
      else themes.push(saved);

      const service = structuredClone(previous);
      service.themes = themes;
      // Editing a theme must not silently make it the active/general theme.
      // Preserve the active theme unless this was the active theme already.
      if (previous.theme?.id === saved.id) service.theme = structuredClone(saved);
      service.sequence = (Number(service.sequence) || 0) + 1;
      service.current ||= {};
      service.current.startedAt = Date.now();
      await this.state.storage.put('service', service);
      this.broadcast({ type: 'state', service });
      return Response.json({ ok: true, service });
    } catch (err) {
      return Response.json({ error: `Theme save failed: ${err?.message || String(err)}` }, { status: 500 });
    }
  }

  async putSite(request) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({ error: 'Unauthorised' }, { status: 401 });
    try {
      const body = await request.json();
      const previous = await this.getStored();
      if (!previous || !body?.serviceId || previous.id !== body.serviceId) return Response.json({ error: 'Service has changed; reload before saving website settings.' }, { status: 409 });
      const site = structuredClone(body.site || {});
      site.links = Array.isArray(site.links) ? site.links : [];
      for (const link of site.links) {
        const safeUrl = validateSiteLinkUrl(link?.url);
        if (!safeUrl) return Response.json({ error: `Invalid landing-page link URL: ${String(link?.url || '')}` }, { status: 400 });
        link.url = safeUrl;
      }
      const siteThemes = Array.isArray(body.siteThemes) && body.siteThemes.length
        ? structuredClone(body.siteThemes)
        : structuredClone(previous.siteThemes || [{ id: 'default-site', name: 'Default Landing Page', site: structuredClone(site) }]);
      const siteThemeId = String(body.siteThemeId || previous.siteThemeId || siteThemes[0]?.id || '');
      // Landing-page themes never own the church logo or favicon. Those are site-wide identity settings.
      for (const saved of siteThemes) {
        if (!saved || typeof saved !== 'object') continue;
        const themedSite = saved.site && typeof saved.site === 'object' ? saved.site : {};
        themedSite.links = Array.isArray(themedSite.links) ? themedSite.links : [];
        for (const link of themedSite.links) {
          const safeUrl = validateSiteLinkUrl(link?.url);
          if (!safeUrl) return Response.json({ error: `Invalid landing-page theme link URL: ${String(link?.url || '')}` }, { status: 400 });
          link.url = safeUrl;
        }
        delete themedSite.logo; delete themedSite.logoKey;
        delete themedSite.favicon; delete themedSite.faviconKey;
        saved.site = themedSite;
      }
      const old = previous.site || {};
      const clearBackgroundImage = !!body.clearBackgroundImage;
      if (!clearBackgroundImage) {
        for (const key of ['logo','favicon','backgroundImage','logoKey','faviconKey','backgroundImageKey']) {
          if (!site[key] && old[key]) site[key] = old[key];
        }
      } else {
        site.backgroundImage = '';
        site.backgroundImageKey = '';
      }
      const oldLinks = new Map((old.links || []).map(x => [x.id, x]));
      for (const link of site.links) {
        const prior = oldLinks.get(link.id);
        if (prior?.image && !link.image) link.image = prior.image;
        if (prior?.imageKey && !link.imageKey) link.imageKey = prior.imageKey;
      }
      const service = structuredClone(previous);
      service.site = site;
      service.siteThemes = siteThemes;
      service.siteThemeId = siteThemeId;
      service.sequence = (Number(service.sequence) || 0) + 1;
      service.current ||= {};
      service.current.startedAt = Date.now();
      await this.state.storage.put('service', service);
      this.broadcast({ type: 'state', service });
      return Response.json({ ok: true, service });
    } catch (err) {
      return Response.json({ error: `Website settings save failed: ${err?.message || String(err)}` }, { status: 500 });
    }
  }

  async cleanupMedia(request) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({ error: 'Administrator PIN required' }, { status: 403 });
    if (!this.env.MEDIA) return Response.json({ error: 'Media storage is not configured.' }, { status: 503 });

    const current = await this.getStored();
    if (!current) return Response.json({ error: 'No current service is stored.' }, { status: 409 });

    const services = [current];
    const history = await this.getHistory();
    for (const entry of history) if (entry?.service) services.push(entry.service);

    const referenced = new Set();
    for (const service of services) collectServiceMediaKeys(service, referenced);

    const unused = [];
    let recent = 0;
    const recentCutoff = Date.now() - 30 * 60 * 1000;
    let cursor;
    do {
      const page = await this.env.MEDIA.list({ cursor });
      for (const object of page.objects || []) {
        if (referenced.has(object.key)) continue;
        const uploadedAt = object.uploaded instanceof Date ? object.uploaded.getTime() : Date.parse(String(object.uploaded || ''));
        if (Number.isFinite(uploadedAt) && uploadedAt >= recentCutoff) { recent++; continue; }
        unused.push(object.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);

    for (let i = 0; i < unused.length; i += 500) {
      await this.env.MEDIA.delete(unused.slice(i, i + 500));
    }

    return Response.json({
      ok: true,
      deleted: unused.length,
      retained: referenced.size,
      protectedRecent: recent,
      scannedServices: services.length
    });
  }

  async putBlank(request) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({ error: 'Unauthorised' }, { status: 401 });
    try {
      const body = await request.json();
      const previous = await this.getStored();
      if (!previous || !body?.serviceId || previous.id !== body.serviceId) return Response.json({ error: 'Service has changed; reload before saving blank-screen settings.' }, { status: 409 });
      const service = structuredClone(previous);
      service.blankMode = String(body.blankMode || 'black');
      service.blankText = String(body.blankText || '');
      service.blankTextModes = structuredClone(body.blankTextModes || { black:false, theme:true, image:false });
      if (body.clearBlankImage) {
        service.blankImage = '';
        service.blankImageKey = '';
      } else {
        if (body.blankImage) service.blankImage = String(body.blankImage);
        if (body.blankImageKey) service.blankImageKey = String(body.blankImageKey);
      }
      service.sequence = (Number(service.sequence) || 0) + 1;
      service.current ||= {};
      service.current.startedAt = Date.now();
      await this.state.storage.put('service', service);
      this.broadcast({ type: 'state', service });
      return Response.json({ ok: true, service });
    } catch (err) {
      return Response.json({ error: `Blank-screen save failed: ${err?.message || String(err)}` }, { status: 500 });
    }
  }

  async connect(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const sessionRole = await this.authRole(request);
    const canWrite = !!sessionRole;
    const id = crypto.randomUUID();
    server.accept();
    this.sessions.set(id, server);
    const cleanup = () => this.sessions.delete(id);
    server.addEventListener('close', cleanup);
    server.addEventListener('error', cleanup);
    server.send(JSON.stringify({ type: 'hello', service: await this.getStored() }));
    server.addEventListener('message', async event => {
      try {
        if (!canWrite) return;
        const msg = JSON.parse(event.data);
        if (msg.type !== 'state' || !msg.service) return;
        const previous = await this.getStored();
        const incoming = structuredClone(msg.service);
        if (!previous) return;
        if (sessionRole === 'admin') {
          let service = (previous?.id && incoming?.id && previous.id === incoming.id)
            ? preserveMediaSettings(previous, incoming)
            : preserveImportedSettings(previous, incoming);
          service = normalizeMediaState(service);
          service.current ||= {};
          service.current.startedAt = Date.now();
          await this.state.storage.put('service', service);
          this.broadcast({ type: 'state', service });
          return;
        }
        if (incoming.id !== previous.id) return;
        const service = mergeOperatorState(previous, incoming);
        await this.state.storage.put('service', service);
        this.broadcast({ type: 'state', service });
      } catch (_) {}
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(message) {
    const payload = JSON.stringify(message);
    for (const [id, ws] of this.sessions) {
      try { ws.send(payload); } catch (_) { this.sessions.delete(id); }
    }
  }
}


function collectServiceMediaKeys(service, out) {
  if (!service || !out) return;
  const add = (key, url) => {
    const k = String(key || '');
    if (k) { out.add(k); return; }
    const fromUrl = mediaKeyFromUrl(url);
    if (fromUrl) out.add(fromUrl);
  };

  // Explicitly retain the application's own uploaded settings media.
  for (const theme of service.themes || []) {
    add(theme?.backgroundImageKey, theme?.backgroundImage);
  }
  add(service.blankImageKey, service.blankImage);

  const collectSite = (site) => {
    const x = site || {};
    add(x.logoKey, x.logo);
    add(x.faviconKey, x.favicon);
    add(x.backgroundImageKey, x.backgroundImage);
    for (const link of x.links || []) add(link?.imageKey, link?.image);
  };
  collectSite(service.site || {});
  for (const saved of service.siteThemes || []) collectSite(saved?.site || {});

  // Imported OpenLP image/video service items also live in R2. Their URLs
  // are stored on the individual slides, e.g. /api/media/<service-id>/... .
  // Walk the service object so cleanup cannot accidentally delete media
  // belonging to an imported service item. This also covers any future
  // media-bearing fields without needing another cleanup patch.
  const seen = new WeakSet();
  const walk = (value) => {
    if (typeof value === 'string') {
      const key = mediaKeyFromUrl(value);
      if (key) out.add(key);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
    } else {
      for (const item of Object.values(value)) walk(item);
    }
  };
  walk(service.items || []);
}


function mergeOperatorState(previous, incoming) {
  const service = structuredClone(previous);
  service.maxFontSize = Math.max(40, Math.min(140, Number(incoming.maxFontSize) || Number(previous.maxFontSize) || 90));
  service.current = structuredClone(incoming.current || previous.current || {});
  service.current.item = Math.max(0, Math.min(Number(service.current.item) || 0, Math.max(0, service.items.length - 1)));
  const currentItem = service.items[service.current.item];
  service.current.slide = currentItem?.slides?.length ? Math.max(0, Math.min(Number(service.current.slide) || 0, currentItem.slides.length - 1)) : 0;
  const incomingItems = Array.isArray(incoming.items) ? incoming.items : [];
  for (let i = 0; i < service.items.length; i++) {
    const src = incomingItems[i];
    const dst = service.items[i];
    if (!src || !dst) continue;
    if (Array.isArray(src.slides) && Array.isArray(dst.slides) && src.slides.length === dst.slides.length) {
      dst.slides = structuredClone(src.slides);
    }
    if (Array.isArray(src.verseBlocks)) dst.verseBlocks = structuredClone(src.verseBlocks);
    if (Array.isArray(src.verseOrder)) dst.verseOrder = structuredClone(src.verseOrder);
    if (src.type === 'bible' && src.wordsPerSlide != null) dst.wordsPerSlide = Number(src.wordsPerSlide) || dst.wordsPerSlide || 45;
    if (src.type === 'bible' && typeof src.sourceText === 'string') dst.sourceText = src.sourceText;
    if (src.type === 'image') {
      dst.autoPlay = Boolean(src.autoPlay);
      dst.loop = Boolean(src.loop);
      dst.interval = Math.max(1, Math.min(3600, Number(src.interval) || 7));
    }
    if (dst.openlpEntry && src.openlpEntry) {
      const entry = structuredClone(dst.openlpEntry);
      const srcEntry = src.openlpEntry;
      if (Array.isArray(entry.data) && Array.isArray(srcEntry.data)) {
        for (let j = 0; j < entry.data.length && j < srcEntry.data.length; j++) {
          if (srcEntry.data[j]?.raw_slide !== undefined) entry.data[j].raw_slide = srcEntry.data[j].raw_slide;
        }
      }
      const srcHeader = srcEntry.header || {};
      const dstHeader = entry.header || (entry.header = {});
      for (const key of ['verseOrder', 'verse_order', 'live_screen_verse_order']) {
        if (srcHeader[key] !== undefined) dstHeader[key] = srcHeader[key];
      }
      dst.openlpEntry = entry;
    }
  }
  service.sequence = Math.max(Number(previous.sequence) || 0, Number(incoming.sequence) || 0) + 1;
  service.current.startedAt = Date.now();
  return service;
}

function preserveImportedSettings(previous, incoming) {
  if (!previous || !incoming) return incoming;
  incoming.ccliLicense = String(previous.ccliLicense || '');
  incoming.maxFontSize = Math.max(40, Math.min(140, Number(previous.maxFontSize) || 90));
  incoming.themes = structuredClone(previous.themes || [previous.theme || { id: 'default', name: 'Default' }]);
  incoming.theme = structuredClone(previous.theme || incoming.themes[0]);
  incoming.themeAssignments = structuredClone(previous.themeAssignments || {
    text: incoming.theme?.id || incoming.themes[0]?.id,
    bible: incoming.theme?.id || incoming.themes[0]?.id
  });
  incoming.blankMode = previous.blankMode || 'black';
  incoming.blankText = String(previous.blankText || '');
  incoming.blankTextModes = structuredClone(previous.blankTextModes || { black: false, theme: true, image: false });
  incoming.blankImage = String(previous.blankImage || '');
  incoming.blankImageKey = String(previous.blankImageKey || '');
  incoming.site = structuredClone(previous.site || {});
  incoming.siteThemes = structuredClone(previous.siteThemes || [{
    id: 'default-site',
    name: 'Default Landing Page',
    site: structuredClone(previous.site || {})
  }]);
  incoming.siteThemeId = String(previous.siteThemeId || incoming.siteThemes[0]?.id || '');
  return incoming;
}

function preserveMediaSettings(previous, incoming) {
  if (!previous || !incoming) return incoming;
  // Image uploads are stored separately in R2. A service PUT should never
  // accidentally erase an already-saved media URL just because the client
  // submitted a stale/incomplete copy of the service.
  if (previous.site && incoming.site) {
    for (const key of ['logo', 'favicon', 'backgroundImage']) {
      if (!incoming.site[key] && previous.site[key]) incoming.site[key] = previous.site[key];
    }
    const oldLinks = new Map((previous.site.links || []).map(x => [x.id, x]));
    for (const link of incoming.site.links || []) {
      const old = oldLinks.get(link.id);
      if (old?.image && !link.image) link.image = old.image;
    }
  }
  if (!incoming.blankImage && previous.blankImage) incoming.blankImage = previous.blankImage;
  const oldThemes = new Map((previous.themes || []).map(x => [x.id, x]));
  for (const t of incoming.themes || []) {
    const old = oldThemes.get(t.id);
    if (old?.backgroundImage && !t.backgroundImage) t.backgroundImage = old.backgroundImage;
  }
  if (previous.theme?.backgroundImage && incoming.theme && !incoming.theme.backgroundImage) {
    incoming.theme.backgroundImage = previous.theme.backgroundImage;
  }
  return incoming;
}

function mediaKeyFromUrl(value='') {
  const s=String(value||''); const marker='/api/media/'; const i=s.indexOf(marker);
  if(i<0)return '';
  try{return decodeURIComponent(s.slice(i+marker.length));}catch{return s.slice(i+marker.length);}
}
function normaliseMediaKeys(service) {
  for(const t of service.themes||[]) { if(!t.backgroundImageKey && t.backgroundImage) t.backgroundImageKey=mediaKeyFromUrl(t.backgroundImage); }
  if(!service.blankImageKey && service.blankImage) service.blankImageKey=mediaKeyFromUrl(service.blankImage);
  if(service.site) {
    if(!service.site.logoKey && service.site.logo) service.site.logoKey=mediaKeyFromUrl(service.site.logo);
    if(!service.site.faviconKey && service.site.favicon) service.site.faviconKey=mediaKeyFromUrl(service.site.favicon);
    if(!service.site.backgroundImageKey && service.site.backgroundImage) service.site.backgroundImageKey=mediaKeyFromUrl(service.site.backgroundImage);
    for(const l of service.site.links||[]) if(!l.imageKey && l.image) l.imageKey=mediaKeyFromUrl(l.image);
  }
  return service;
}
function normalizeMediaState(service) {
  if (!service) return service;
  service = normaliseMediaKeys(service);
  service.themes = Array.isArray(service.themes) ? service.themes : [];
  if (!service.theme && service.themes.length) service.theme = service.themes[0];
  if (service.theme) {
    const id = service.theme.id;
    let active = service.themes.find(t => id && t?.id === id);
    if (!active) {
      active = service.themes[0];
      if (active) service.theme = active;
    }
    if (active) {
      // The theme list is the canonical store. The active theme is always
      // replaced by the exact object from that list, including its media URL.
      service.theme = structuredClone(active);
    }
  }
  return service;
}

function jsonError(message, status=400) { return Response.json({ error: message }, { status }); }

async function api(request, env, url) {
  if (url.pathname === '/api/health') return Response.json({ ok: true, time: Date.now() });

  if (url.pathname === '/api/auth' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const supplied = String(body.pin || '');
    const adminPin = String(env.LIVE_SCREEN_ADMIN_PIN || '');
    const operatorPin = String(env.LIVE_SCREEN_OPERATOR_PIN || '');
    if (!adminPin && !operatorPin) return jsonError('No Live Screen PINs are configured', 503);
    const role = adminPin && supplied === adminPin ? 'admin' : operatorPin && supplied === operatorPin ? 'operator' : '';
    if (!role) return jsonError('Invalid PIN', 401);
    const token = await issueSessionToken(role, env);
    return Response.json({ ok: true, role, token });
  }

  if (url.pathname.startsWith('/api/media/') && request.method === 'GET') {
    const key = decodeURIComponent(url.pathname.slice('/api/media/'.length));
    const obj = await env.MEDIA.get(key);
    if (!obj) return new Response('Not found', { status: 404 });
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new Response(obj.body, { headers });
  }

  if (url.pathname === '/api/media' && request.method === 'POST') {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    if ((await verifySessionToken(token, env)) !== 'admin') return jsonError('Administrator PIN required', 403);
    const form = await request.formData();
    const file = form.get('file');
    const key = String(form.get('key') || '');
    if (!(file instanceof File) || !key) return jsonError('file and key required');
    const type = String(file.type || '').toLowerCase();
    const isImage = type.startsWith('image/');
    const isVideo = type.startsWith('video/');
    if (!isImage && !isVideo) return jsonError('Only image and video uploads are allowed.', 415);
    if (type === 'image/svg+xml') return jsonError('SVG uploads are not supported.', 415);
    const limit = isVideo ? 500 * 1024 * 1024 : 50 * 1024 * 1024;
    if (Number(file.size) > limit) return jsonError(`File is too large. Maximum size is ${isVideo ? '500 MB' : '50 MB'}.`, 413);
    const safe = key.replace(/[^a-zA-Z0-9_./-]/g, '_');
    await env.MEDIA.put(safe, file.stream(), { httpMetadata: { contentType: type } });
    return Response.json({ ok: true, key: safe, url: `/api/media/${encodeURIComponent(safe)}` });
  }

  if (url.pathname === '/api/media/cleanup' && request.method === 'POST') {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    if ((await verifySessionToken(token, env)) !== 'admin') return jsonError('Administrator PIN required', 403);
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url);
    sub.pathname = '/media/cleanup';
    return stub.fetch(new Request(sub, { method: 'POST', headers: { 'X-Live-Screen-Auth': token } }));
  }

  if (url.pathname === '/api/history' || url.pathname.startsWith('/api/history/')) {
    const token=request.headers.get('X-Live-Screen-Auth')||'';
    if((await verifySessionToken(token,env))!=='admin') return jsonError('Administrator PIN required',403);
    const id=env.LIVE_ROOMS.idFromName('live'); const stub=env.LIVE_ROOMS.get(id); const sub=new URL(request.url);
    sub.pathname=url.pathname==='/api/history'?'/history':'/history/'+url.pathname.slice('/api/history/'.length);
    return stub.fetch(new Request(sub,{method:'GET',headers:{'X-Live-Screen-Auth':token}}));
  }

  if (url.pathname === '/api/theme' && request.method === 'PUT') {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    const body = await request.json().catch(() => null);
    if (!body) return jsonError('Invalid theme request body', 400);
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url);
    sub.pathname = '/theme';
    return stub.fetch(new Request(sub, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'X-Live-Screen-Auth': token },
      body: JSON.stringify(body)
    }));
  }

  if ((url.pathname === '/api/site' || url.pathname === '/api/blank') && request.method === 'PUT') {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    const body = await request.json().catch(() => null);
    if (!body) return jsonError('Invalid settings request body', 400);
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url);
    sub.pathname = url.pathname === '/api/site' ? '/site' : '/blank';
    return stub.fetch(new Request(sub, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'X-Live-Screen-Auth': token },
      body: JSON.stringify(body)
    }));
  }

  if (url.pathname === '/api/service') {
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url);
    sub.pathname = request.method === 'GET' ? '/state' : request.method === 'PUT' ? '/state' : '/connect';
    return stub.fetch(new Request(sub, request));
  }
  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/robots.txt') {
      return new Response('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' }
      });
    }
    if (url.pathname.startsWith('/api/')) {
      const result = await api(request, env, url);
      if (result) return result;
    }
    if (url.pathname === '/ws') {
      const id = env.LIVE_ROOMS.idFromName('live');
      const stub = env.LIVE_ROOMS.get(id);
      const sub = new URL(request.url); sub.pathname = '/connect';
      return stub.fetch(new Request(sub, request));
    }
    const assetResponse = await env.ASSETS.fetch(request);
    const headers = new Headers(assetResponse.headers);
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
    return new Response(assetResponse.body, { status: assetResponse.status, statusText: assetResponse.statusText, headers });
  }
};
