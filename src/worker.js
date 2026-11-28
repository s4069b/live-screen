import { zlibSync, unzlibSync, strToU8, strFromU8 } from 'fflate';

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
  const secret = `${String(env.LIVE_SCREEN_ADMIN_PIN || '')}\0${String(env.LIVE_SCREEN_OPERATOR_PIN || '')}\0${String(env.LIVE_SCREEN_OWNER_PIN || '')}\0live-screen-session-v3`;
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

async function readStoredValue(storage, key) {
  const value = await storage.get(key);
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    try {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      return JSON.parse(strFromU8(unzlibSync(bytes)));
    } catch {}
  }
  return value || null;
}
async function writeStoredValue(storage, key, value) {
  const json = JSON.stringify(value);
  const compressed = zlibSync(strToU8(json), { level: 6 });
  await storage.put(key, compressed);
}
async function readRequestJson(request) {
  try {
    const encoding=String(request.headers.get('Content-Encoding')||'').toLowerCase();
    if (encoding==='gzip') {
      const bytes=new Uint8Array(await request.arrayBuffer());
      return JSON.parse(strFromU8(unzlibSync(bytes)));
    }
    return await request.json();
  } catch { return {}; }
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
    if (url.pathname === '/live-state' && request.method === 'GET') return this.getState();
    if (url.pathname === '/history' && request.method === 'GET') { if((await this.authRole(request)) !== 'admin') return Response.json({error:'Administrator access required'},{status:403}); return Response.json({ok:true,history:await this.getHistory()}); }
    if (url.pathname.startsWith('/history/') && request.method === 'GET') { if((await this.authRole(request)) !== 'admin') return Response.json({error:'Administrator access required'},{status:403}); const h=await this.getHistoryItem(decodeURIComponent(url.pathname.slice('/history/'.length))); return h?Response.json({ok:true,service:h.service}):Response.json({error:'History item not found'},{status:404}); }
    if (url.pathname.startsWith('/history/') && request.method === 'DELETE') return this.deleteHistoryItem(request, decodeURIComponent(url.pathname.slice('/history/'.length)));
    if (url.pathname === '/state' && request.method === 'PUT') return this.putState(request);
    if (url.pathname === '/selection' && request.method === 'PUT') return this.putSelection(request);
    if (url.pathname === '/theme' && request.method === 'PUT') return this.putTheme(request);
    if (url.pathname === '/theme' && request.method === 'DELETE') return this.deleteTheme(request);
    if (url.pathname === '/site' && request.method === 'PUT') return this.putSite(request);
    if (url.pathname === '/blank' && request.method === 'PUT') return this.putBlank(request);
    if (url.pathname === '/media/cleanup' && request.method === 'POST') return this.cleanupMedia(request);
    return new Response('Not found', { status: 404 });
  }

  async getStored() { return readStoredValue(this.state.storage, 'service'); }
  async getState() { const response = Response.json({ ok: true, service: await this.getStored() }); response.headers.set('Cache-Control','no-store, no-cache, must-revalidate'); return response; }
  async getHistory() { const history=[]; for(let i=0;i<3;i++){ const h=await readStoredValue(this.state.storage,'history:'+i); if(h) history.push(h); } return history; }
  async getHistoryItem(id) { const history=await this.getHistory(); return history.find(h=>h.id===id)||null; }

  async deleteHistoryItem(request, id) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({error:'Administrator access required'},{status:403});
    if (!id) return Response.json({error:'History item ID required'},{status:400});
    const history = await this.getHistory();
    if (!history.some(entry => entry.id === id)) return Response.json({error:'History item not found'},{status:404});
    const remaining = history.filter(entry => entry.id !== id);
    for (let i=0; i<3; i++) {
      if (remaining[i]) await writeStoredValue(this.state.storage, 'history:'+i, remaining[i]);
      else await this.state.storage.delete('history:'+i);
    }
    return Response.json({ok:true,deletedId:id,remaining:remaining.length});
  }

  async authRole(request) {
    const token = new URL(request.url).searchParams.get('auth') || request.headers.get('X-Live-Screen-Auth') || '';
    return verifySessionToken(token, this.env);
  }

  async authorised(request) { return !!(await this.authRole(request)); }

  async putState(request) {
    const role = await this.authRole(request);
    if (!role) return Response.json({ error: 'Unauthorised' }, { status: 401 });
    const body = await readRequestJson(request);
    if (!body?.service) return Response.json({ error: 'service required' }, { status: 400 });
    const previous = await this.getStored();
    const isReplacement = request.headers.get('X-Live-Screen-Replace') === 'true';
    if (!previous && !(role === 'admin' && isReplacement)) return Response.json({ error: 'No current service is stored; an explicit admin import is required.' }, { status: 409 });
    let service;
    if (role === 'admin') {
      service = structuredClone(body.service);
      if (previous && String(previous.id||'') !== String(service.id||'') && !isReplacement) return Response.json({ error: 'Service replacement must use the explicit import operation.' }, { status: 409 });
      if (previous?.id && service?.id && previous.id === service.id) service = preserveMediaSettings(previous, service);
      service = normalizeMediaState(service);
      if (previous && previous.id !== service.id) {
        const history = await this.getHistory();
        const previousHasItems = Array.isArray(previous.items) && previous.items.length > 0;
        const entry = previousHasItems ? { id: previous.id, title: previous.title || 'Untitled service', savedAt: new Date().toISOString(), service: previous } : null;
        const deduped = [...(entry ? [entry] : []), ...history.filter(h=>h.id!==previous.id)].slice(0,3);
        for(let i=0;i<3;i++){ if(deduped[i]) { try { await writeStoredValue(this.state.storage,'history:'+i,deduped[i]); } catch (historyError) { console.warn('History save skipped:', historyError); } } else await this.state.storage.delete('history:'+i); }
        service = preserveImportedSettings(previous, service);
      }
    } else {
      if (!body.service?.id || body.service.id !== previous.id) return Response.json({ error: 'Operator access cannot import or replace a service.' }, { status: 403 });
      service = mergeOperatorState(previous, body.service);
    }
    // The live presentation is changed only by /selection. A normal service
    // write is for service contents/settings and must never overwrite the
    // shared presentation with a stale controller copy. The sole exception is
    // replacing an empty room with a newly imported service (different ID).
    if (previous && String(service.id||'') === String(previous.id||'')) {
      service.current = structuredClone(previous.current || service.current || {});
    } else {
      service.current ||= {};
      service.current.startedAt = Number(service.current.startedAt) > 0 ? Number(service.current.startedAt) : Date.now();
      service.current.presentationId = String(service.current.presentationId || crypto.randomUUID());
      service.current.itemId = String(service.current.itemId || service.items?.[Number(service.current.item)||0]?.id || '');
    }
    await writeStoredValue(this.state.storage, 'service', service);
    // Service edits can change an active image presentation's autoplay, loop,
    // or interval settings. Keep the server-side slideshow clock aligned with
    // the saved settings even when the live presentation itself did not change.
    await this.scheduleImageAlarm(service);
    this.broadcast({ type: 'state', service });
    return Response.json({ ok: true, service });
  }

  async scheduleImageAlarm(service) {
    const item = service?.items?.[Number(service?.current?.item) || 0];
    const current = service?.current || {};
    if (item?.type === 'image' && item?.autoPlay && item?.slides?.length && current.presentationId) {
      const interval = Math.max(1, Math.min(3600, Number(item.interval) || 7));
      await this.state.storage.setAlarm(Date.now() + interval * 1000);
    } else {
      try { await this.state.storage.deleteAlarm(); } catch {}
    }
  }

  async alarm() {
    const previous = await this.getStored();
    if (!previous) return;
    const current = previous.current || {};
    const itemIndex = Number(current.item) || 0;
    const item = previous.items?.[itemIndex];
    if (item?.type !== 'image' || !item.autoPlay || !item.slides?.length || !current.presentationId) {
      try { await this.state.storage.deleteAlarm(); } catch {}
      return;
    }
    let next = (Number(current.slide) || 0) + 1;
    if (next >= item.slides.length) {
      if (!item.loop) {
        try { await this.state.storage.deleteAlarm(); } catch {}
        return;
      }
      next = 0;
    }
    const service = structuredClone(previous);
    service.current = {
      ...structuredClone(previous.current || {}),
      item: itemIndex,
      itemId: String(item.id || previous.current?.itemId || ''),
      slide: next,
      startedAt: Date.now(),
      presentationId: crypto.randomUUID()
    };
    service.sequence = (Number(previous.sequence) || 0) + 1;
    await writeStoredValue(this.state.storage, 'service', service);
    this.broadcast({ type: 'state', service });
    await this.scheduleImageAlarm(service);
  }

  async putSelection(request) {
    const role = await this.authRole(request);
    if (!role) return Response.json({ error: 'Unauthorised' }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    const previous = await this.getStored();
    if (!previous) return Response.json({ error: 'No current service is stored.' }, { status: 409 });
    if (!body?.serviceId || body.serviceId !== previous.id) return Response.json({ error: 'Service has changed; reload before selecting a live item.' }, { status: 409 });
    const incoming = body.current || {};
    const expectedPresentationId = String(body.expectedPresentationId || '');
    if (expectedPresentationId && expectedPresentationId !== String(previous.current?.presentationId || '')) {
      return Response.json({ error: 'Presentation changed; refresh live state before advancing.' }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
    }
    const requestedItemId = String(incoming.itemId || '');
    const idIndex = requestedItemId ? (previous.items || []).findIndex(x => String(x?.id || '') === requestedItemId) : -1;
    const item = idIndex >= 0 ? idIndex : Math.max(0, Math.min(Number(incoming.item) || 0, Math.max(0, (previous.items?.length || 1) - 1)));
    const itemData = previous.items?.[item];
    const slide = itemData?.slides?.length ? Math.max(0, Math.min(Number(incoming.slide) || 0, itemData.slides.length - 1)) : 0;
    const service = structuredClone(previous);
    const previousCurrent = previous.current || {};
    const incomingBlank = Boolean(incoming.blank);
    const previousBlank = Boolean(previousCurrent.blank);
    const samePresentation = String(incoming.presentationId || '') &&
      String(incoming.presentationId || '') === String(previousCurrent.presentationId || '') &&
      item === Number(previousCurrent.item) && slide === Number(previousCurrent.slide);
    const now = Date.now();
    if (samePresentation && incomingBlank !== previousBlank) {
      // BLANK/SHOW is display state only. The shared presentation clock keeps
      // running while blank, so SHOW always reveals whatever point the video has
      // reached by then. Never rewrite startedAt or create a pausedAt clock.
      service.current = {
        ...structuredClone(previousCurrent),
        item,
        itemId: String(previousCurrent.itemId || itemData?.id || ''),
        slide,
        blank: incomingBlank,
        startedAt: Number(previousCurrent.startedAt || now),
        presentationId: String(previousCurrent.presentationId || incoming.presentationId || crypto.randomUUID())
      };
      delete service.current.pausedAt;
    } else {
      // A new item/presentation is the explicit restart point. Selecting the
      // video again therefore gets a new presentationId and starts at now.
      service.current = {
        item, itemId: String(incoming.itemId || itemData?.id || ''), slide, blank: incomingBlank,
        startedAt: now, presentationId: String(incoming.presentationId || crypto.randomUUID())
      };
      delete service.current.pausedAt;
    }
    service.sequence = (Number(previous.sequence) || 0) + 1;
    await writeStoredValue(this.state.storage, 'service', service);
    await this.scheduleImageAlarm(service);
    this.broadcast({ type: 'state', service });
    return Response.json({ ok: true, service });
  }

  async deleteTheme(request) {
    if ((await this.authRole(request)) !== 'admin') return Response.json({ error: 'Administrator PIN required' }, { status: 403 });
    try {
      const body = await request.json().catch(() => ({}));
      const previous = await this.getStored();
      const themeId = String(body?.themeId || '');
      const themeName = String(body?.themeName || '').trim();
      if (!previous || !body?.serviceId || previous.id !== body.serviceId) {
        return Response.json({ error: 'Service has changed; reload before deleting the theme.' }, { status: 409 });
      }
      const themes = Array.isArray(previous.themes) ? structuredClone(previous.themes) : [];
      if (themes.length < 2) return Response.json({ error: 'At least one theme must remain.' }, { status: 400 });
      const idMatches = themes.filter(t => String(t?.id || '') === themeId);
      const target = idMatches.find(t => String(t?.name || '').trim() === themeName) ||
        (idMatches.length === 1 ? idMatches[0] : null);
      if (!target) return Response.json({ error: 'The selected theme could not be identified unambiguously. Refresh the theme list and try again.' }, { status: 409 });
      // Delete the selected theme object, not every theme sharing its ID.
      // Older data can contain duplicate IDs; name + ID identifies the chosen
      // dropdown option while retaining any other theme with the same ID.
      const remaining = themes.filter(t => t !== target);
      const fallback = remaining[0];
      const service = structuredClone(previous);
      service.themes = remaining;
      service.themeAssignments ||= {};
      const sameIdStillExists = remaining.some(t => String(t?.id || '') === themeId);
      // Only move ID-based assignments if no remaining theme still uses this ID.
      if (!sameIdStillExists) {
        if (service.themeAssignments.text === themeId) service.themeAssignments.text = fallback.id;
        if (service.themeAssignments.bible === themeId) service.themeAssignments.bible = fallback.id;
        if (service.themeAssignments.all === themeId) service.themeAssignments.all = fallback.id;
        if (service.theme?.id === themeId) service.theme = structuredClone(fallback);
      }
      service.sequence = (Number(service.sequence) || 0) + 1;
      service.current ||= {};
      service.current.startedAt = Date.now();
      await writeStoredValue(this.state.storage, 'service', service);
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
      await writeStoredValue(this.state.storage, 'service', service);
      this.broadcast({ type: 'state', service });
      return Response.json({ ok: true, service });
    } catch (err) {
      return Response.json({ error: `Theme save failed: ${err?.message || String(err)}` }, { status: 500 });
    }
  }

  async putSite(request) {
    const role = await this.authRole(request);
    if (role !== 'admin') return Response.json({ error: 'Administrator sign-in required' }, { status: 401 });
    try {
      const body = await request.json();
      const previous = await this.getStored();
      if (!previous || !body?.serviceId || previous.id !== body.serviceId) return Response.json({ error: 'Service has changed; reload before saving website settings.' }, { status: 409 });
      let site = structuredClone(body.site || {});
      if (role === 'admin') {
        // Legacy landing-page endpoint retained for backward-compatible stored data; the UI no longer exposes it. Admin may activate an existing saved design but may not
        // edit the design itself. Site-wide identity and other live-site
        // settings remain under Owner control.
        const requestedThemeId = String(body.siteThemeId || previous.siteThemeId || '');
        const savedThemes = Array.isArray(previous.siteThemes) ? previous.siteThemes : [];
        const selected = savedThemes.find(t => t?.id === requestedThemeId) || savedThemes.find(t => t?.id === previous.siteThemeId) || savedThemes[0];
        if (selected?.site) {
          const identity = {
            logo: previous.site?.logo || '',
            logoKey: previous.site?.logoKey || '',
            favicon: previous.site?.favicon || '',
            faviconKey: previous.site?.faviconKey || ''
          };
          const submitted = structuredClone(body.site || previous.site || {});
          const selectedSite = structuredClone(selected.site);
          // Admin may edit landing-page content only. All owner-controlled
          // design fields are taken from the saved design, while site-wide
          // identity remains taken from the existing service below.
          for (const key of ['name','liveName','fontFamily','fontWeight','textColor','headingColor','linkColor','socialColor','cardBackground','background','backgroundImage','backgroundImageKey']) {
            submitted[key] = selectedSite[key] ?? previous.site?.[key] ?? '';
          }
          site = submitted;
          Object.assign(site, identity);
        } else {
          site = structuredClone(previous.site || {});
        }
      }
      site.blocks = Array.isArray(site.blocks) ? site.blocks : [];
      const legacySiteLinks = Array.isArray(site.links) ? site.links : [];
      if (!site.blocks.length && legacySiteLinks.length) site.blocks = legacySiteLinks.map(link => ({ type: 'link', ...structuredClone(link) }));
      site.links = site.blocks.length
        ? site.blocks.filter(block => block?.type !== 'heading').map(block => structuredClone(block))
        : legacySiteLinks;
      for (const link of site.links) {
        const safeUrl = validateSiteLinkUrl(link?.url);
        if (!safeUrl) return Response.json({ error: `Invalid landing-page link URL: ${String(link?.url || '')}` }, { status: 400 });
        link.url = safeUrl;
      }
      site.socials = Array.isArray(site.socials) ? site.socials : [];
      for (const social of site.socials) {
        const safeUrl = validateSiteLinkUrl(social?.url);
        if (!safeUrl || safeUrl === '#') return Response.json({ error: `Invalid social link URL: ${String(social?.url || '')}` }, { status: 400 });
        social.url = safeUrl;
      }
      const siteThemes = role === 'admin'
        ? structuredClone(previous.siteThemes || [{ id: 'default-site', name: 'Default Landing Page', site: structuredClone(site) }])
        : (Array.isArray(body.siteThemes) && body.siteThemes.length
          ? structuredClone(body.siteThemes)
          : structuredClone(previous.siteThemes || [{ id: 'default-site', name: 'Default Landing Page', site: structuredClone(site) }]));
      const siteThemeId = String(body.siteThemeId || previous.siteThemeId || siteThemes[0]?.id || '');
      // Keep the selected saved design's content (including uploaded link image
      // keys) aligned with the active site. Admins may edit content but not its
      // visual design, so preserve the theme's owner-controlled visual fields.
      const activeTheme = siteThemes.find(t => t?.id === siteThemeId);
      if (activeTheme && activeTheme.site && site && Array.isArray(site.blocks)) {
        const themed = structuredClone(activeTheme.site);
        themed.blocks = structuredClone(site.blocks);
        themed.links = structuredClone(site.links || site.blocks.filter(b => b?.type === 'link'));
        themed.socials = structuredClone(site.socials || themed.socials || []);
        if (site.socialHeader !== undefined) themed.socialHeader = site.socialHeader;
        // Owner design edits (including image upload/removal) must be stored
        // in the active saved design as well as the currently published site.
        // Admins remain restricted to content-only edits above.
        if (false) {
          for (const key of ['name','liveName','fontFamily','fontWeight','textColor','headingColor','linkColor','socialColor','cardBackground','background','backgroundImage','backgroundImageKey']) {
            if (Object.prototype.hasOwnProperty.call(site, key)) themed[key] = site[key];
          }
        }
        activeTheme.site = themed;
      }
      // Landing-page themes never own the church logo or favicon. Those are site-wide identity settings.
      for (const saved of siteThemes) {
        if (!saved || typeof saved !== 'object') continue;
        const themedSite = saved.site && typeof saved.site === 'object' ? saved.site : {};
        themedSite.blocks = Array.isArray(themedSite.blocks) ? themedSite.blocks : [];
        const legacyThemeLinks = Array.isArray(themedSite.links) ? themedSite.links : [];
        if (!themedSite.blocks.length && legacyThemeLinks.length) themedSite.blocks = legacyThemeLinks.map(link => ({ type: 'link', ...structuredClone(link) }));
        themedSite.links = themedSite.blocks.length
          ? themedSite.blocks.filter(block => block?.type !== 'heading').map(block => structuredClone(block))
          : legacyThemeLinks;
        for (const link of themedSite.links) {
          const safeUrl = validateSiteLinkUrl(link?.url);
          if (!safeUrl) return Response.json({ error: `Invalid landing-page theme link URL: ${String(link?.url || '')}` }, { status: 400 });
          link.url = safeUrl;
        }
        themedSite.socials = Array.isArray(themedSite.socials) ? themedSite.socials : [];
        for (const social of themedSite.socials) {
          const safeUrl = validateSiteLinkUrl(social?.url);
          if (!safeUrl || safeUrl === '#') return Response.json({ error: `Invalid landing-page theme social URL: ${String(social?.url || '')}` }, { status: 400 });
          social.url = safeUrl;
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
        // Clear it in the selected saved design too, otherwise loading that
        // design later would restore the image the user just removed.
        const selectedTheme = siteThemes.find(t => t?.id === siteThemeId);
        if (selectedTheme?.site) {
          selectedTheme.site.backgroundImage = '';
          selectedTheme.site.backgroundImageKey = '';
        }
      }
      const oldLinks = new Map([...(old.links || []), ...(old.blocks || []).filter(x => x?.type === 'link')].map(x => [x.id, x]));
      for (const link of site.links) {
        const prior = oldLinks.get(link.id);
        if (prior?.image && link.image == null) link.image = prior.image;
        if (prior?.imageKey && link.imageKey == null) link.imageKey = prior.imageKey;
      }
      const service = structuredClone(previous);
      service.site = site;
      service.siteThemes = siteThemes;
      service.siteThemeId = siteThemeId;
      service.sequence = (Number(service.sequence) || 0) + 1;
      service.current ||= {};
      service.current.startedAt = Date.now();
      await writeStoredValue(this.state.storage, 'service', service);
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
      await writeStoredValue(this.state.storage, 'service', service);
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
          // WebSocket state messages are autosaves from an already-open
          // controller, not service-import commands. Never let a stale tab
          // replace the authoritative service ID (and its items) over a
          // newer import. Imports/replacements go through PUT /api/service.
          if (!previous?.id || !incoming?.id || incoming.id !== previous.id) return;
          let service = preserveMediaSettings(previous, incoming);
          service = normalizeMediaState(service);
          // Full service messages from a controller are content/settings
          // updates. They must not overwrite the authoritative presentation;
          // /selection is the only path allowed to change item/slide/blank.
          if (String(service.id||'') === String(previous.id||'')) {
            service.current = structuredClone(previous.current || service.current || {});
          } else {
            service.current ||= {};
            service.current.startedAt=Number(service.current.startedAt)>0?Number(service.current.startedAt):Date.now();
            service.current.presentationId=String(service.current.presentationId||crypto.randomUUID());
            service.current.itemId=String(service.current.itemId||service.items?.[Number(service.current.item)||0]?.id||'');
          }
          await writeStoredValue(this.state.storage, 'service', service);
          this.broadcast({ type: 'state', service });
          return;
        }
        if (incoming.id !== previous.id) return;
        const service = mergeOperatorState(previous, incoming);
        await writeStoredValue(this.state.storage, 'service', service);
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
  // Controller edits are allowed to change the service-item list as well as
  // slide text/settings.  Keep the server-side service as the source of truth
  // for media/theme/site settings, but accept additions/deletions/re-ordering
  // from the controller instead of silently ignoring them.
  const service = structuredClone(previous);
  const incomingItems = Array.isArray(incoming.items) ? structuredClone(incoming.items) : structuredClone(previous.items || []);
  service.items = incomingItems;
  service.maxFontSize = Math.max(40, Math.min(140, Number(incoming.maxFontSize) || Number(previous.maxFontSize) || 90));

  // Preserve server-owned uploaded media URLs where the controller has only
  // changed the surrounding item data.
  const previousByTitle = new Map((previous.items || []).map(item => [String(item?.title || ''), item]));
  for (const item of service.items) {
    const old = previousByTitle.get(String(item?.title || ''));
    if (!old) continue;
    for (let i = 0; i < Math.min(item.slides?.length || 0, old.slides?.length || 0); i++) {
      const src = item.slides[i], dst = old.slides[i];
      if (dst?.media?.src && src?.media && !src.media.src) src.media.src = dst.media.src;
      if (dst?.media?.openlpPath && src?.media && !src.media.openlpPath) src.media.openlpPath = dst.media.openlpPath;
    }
  }

  service.current = structuredClone(incoming.current || previous.current || {});
  service.current.item = Math.max(0, Math.min(Number(service.current.item) || 0, Math.max(0, service.items.length - 1)));
  const currentItem = service.items[service.current.item];
  service.current.slide = currentItem?.slides?.length ? Math.max(0, Math.min(Number(service.current.slide) || 0, currentItem.slides.length - 1)) : 0;
  service.current.itemId = String(service.current.itemId || currentItem?.id || '');
  service.current.presentationId = String(service.current.presentationId || crypto.randomUUID());

  service.sequence = Math.max(Number(previous.sequence) || 0, Number(incoming.sequence) || 0) + 1;
  service.current.startedAt = Number(incoming.current?.startedAt) > 0 ? Number(incoming.current.startedAt) : Date.now();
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
  if (Array.isArray(service.items)) { for (const item of service.items) { if (!item.id) item.id = crypto.randomUUID(); } }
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

function parseRangeHeader(value) {
  const m = /^bytes=(\d+)-(\d*)$/i.exec(String(value||'').trim());
  if (!m) return null;
  const offset = Number(m[1]);
  if (!Number.isFinite(offset) || offset < 0) return null;
  const end = m[2] === '' ? undefined : Number(m[2]);
  if (end !== undefined && (!Number.isFinite(end) || end < offset)) return null;
  return end === undefined ? { offset } : { offset, length: end - offset + 1 };
}

function jsonError(message, status=400) { return Response.json({ error: message }, { status }); }

function approvedMicrosoftEmail(request, env) {
  const email = String(request.headers.get('Cf-Access-Authenticated-User-Email') || '').trim().toLowerCase();
  const domain = String(env.LIVE_SCREEN_MICROSOFT_DOMAIN || '').trim().toLowerCase().replace(/^@/, '');
  if (!email || !domain) return '';
  const at = email.lastIndexOf('@');
  return at > 0 && email.slice(at + 1) === domain ? email : '';
}

async function api(request, env, url) {
  if (url.pathname === '/api/health') return Response.json({ ok: true, time: Date.now() });

  if (url.pathname === '/api/auth' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const supplied = String(body.pin || '');
    const operatorPin = String(env.LIVE_SCREEN_OPERATOR_PIN || '');
    if (!operatorPin) return jsonError('Controller PIN is not configured', 503);
    if (supplied !== operatorPin) return jsonError('Invalid PIN', 401);
    const token = await issueSessionToken('operator', env);
    return Response.json({ ok: true, role: 'operator', token });
  }

  if (url.pathname === '/api/media/multipart') {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    if ((await verifySessionToken(token, env)) !== 'admin') return jsonError('Administrator PIN required', 403);
    const action=String(url.searchParams.get('action')||'');
    const rawKey=String(url.searchParams.get('key')||'');
    const safe=rawKey.replace(/[^a-zA-Z0-9_./-]/g,'_');
    if(!safe)return jsonError('Media key required',400);
    try{
      if(action==='create' && request.method==='POST'){
        const type=String(url.searchParams.get('type')||'application/octet-stream').toLowerCase();
        if(!type.startsWith('video/')&&!type.startsWith('image/'))return jsonError('Only image and video uploads are allowed.',415);
        if(type==='image/svg+xml')return jsonError('SVG uploads are not supported.',415);
        const upload=await env.MEDIA.createMultipartUpload(safe,{httpMetadata:{contentType:type}});
        return Response.json({ok:true,key:safe,uploadId:upload.uploadId});
      }
      if(action==='part' && request.method==='PUT'){
        const uploadId=String(url.searchParams.get('uploadId')||'');const partNumber=Number(url.searchParams.get('partNumber')||0);
        if(!uploadId||!Number.isInteger(partNumber)||partNumber<1)return jsonError('uploadId and partNumber are required',400);
        if(!request.body)return jsonError('Upload part body is required',400);
        const upload=env.MEDIA.resumeMultipartUpload(safe,uploadId);
        const part=await upload.uploadPart(partNumber,request.body);
        return Response.json({ok:true,partNumber:part.partNumber,etag:part.etag});
      }
      if(action==='complete' && request.method==='POST'){
        const uploadId=String(url.searchParams.get('uploadId')||'');if(!uploadId)return jsonError('uploadId is required',400);
        const body=await request.json().catch(()=>null);if(!Array.isArray(body?.parts)||!body.parts.length)return jsonError('Uploaded parts are required',400);
        const upload=env.MEDIA.resumeMultipartUpload(safe,uploadId);
        const object=await upload.complete(body.parts.map(p=>({partNumber:Number(p.partNumber),etag:String(p.etag)})));
        return Response.json({ok:true,key:safe,url:`/api/media/${safe.split('/').map(encodeURIComponent).join('/')}`,etag:object.httpEtag});
      }
      if(action==='abort' && request.method==='DELETE'){
        const uploadId=String(url.searchParams.get('uploadId')||'');if(!uploadId)return jsonError('uploadId is required',400);
        await env.MEDIA.resumeMultipartUpload(safe,uploadId).abort();
        return new Response(null,{status:204});
      }
      return jsonError('Unsupported multipart media action',405);
    }catch(err){
      console.error('Multipart media error',err);
      return jsonError(err?.message||'Multipart media operation failed',400);
    }
  }

  if (url.pathname.startsWith('/api/media/') && request.method === 'GET') {
    const key = decodeURIComponent(url.pathname.slice('/api/media/'.length));
    const range = request.headers.get('Range');
    const obj = await env.MEDIA.get(key, range ? { range: parseRangeHeader(range) || undefined } : undefined);
    if (!obj) return new Response('Not found', { status: 404 });
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('Accept-Ranges', 'bytes');
    if (range && obj.range) {
      headers.set('Content-Range', `bytes ${obj.range.offset}-${obj.range.offset + obj.range.length - 1}/${obj.size}`);
      headers.set('Content-Length', String(obj.range.length));
      return new Response(obj.body, { status: 206, headers });
    }
    if (obj.size != null) headers.set('Content-Length', String(obj.size));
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
    return Response.json({ ok: true, key: safe, url: `/api/media/${safe.split('/').map(encodeURIComponent).join('/')}` });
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
    if (!['GET','DELETE'].includes(request.method)) return new Response('Method not allowed',{status:405});
    const token=request.headers.get('X-Live-Screen-Auth')||'';
    if((await verifySessionToken(token,env)) !== 'admin') return jsonError('Administrator access required',403);
    const id=env.LIVE_ROOMS.idFromName('live'); const stub=env.LIVE_ROOMS.get(id); const sub=new URL(request.url);
    sub.pathname=url.pathname==='/api/history'?'/history':'/history/'+url.pathname.slice('/api/history/'.length);
    return stub.fetch(new Request(sub,{method:request.method,headers:{'X-Live-Screen-Auth':token}}));
  }

  if (url.pathname === '/api/theme' && ['PUT', 'DELETE'].includes(request.method)) {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    const rawBody = await request.text();
    let body = null;
    try { body = JSON.parse(rawBody); } catch {}
    if (!body || typeof body !== 'object') return jsonError('Invalid theme request body', 400);
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url);
    sub.pathname = '/theme';
    return stub.fetch(new Request(sub, {
      method: request.method,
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

  if (url.pathname === '/api/live-selection' && request.method === 'PUT') {
    const token = request.headers.get('X-Live-Screen-Auth') || '';
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url); sub.pathname = '/selection';
    return stub.fetch(new Request(sub, { method: 'PUT', headers: { 'content-type': 'application/json', 'X-Live-Screen-Auth': token }, body: await request.text() }));
  }

  // /api/service is the canonical service-state endpoint. Keep /api/live-state
  // as a backwards-compatible GET alias because older cached clients may still
  // request it during refreshes and when opening video slides. Both routes read
  // the same authoritative Durable Object state; the alias is deliberately GET-only.
  if (url.pathname === '/api/live-state' && request.method === 'GET') {
    const id = env.LIVE_ROOMS.idFromName('live');
    const stub = env.LIVE_ROOMS.get(id);
    const sub = new URL(request.url);
    sub.pathname = '/state';
    return stub.fetch(new Request(sub, request));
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
    if (url.pathname === '/control/admin' && request.method === 'POST') {
      const email = approvedMicrosoftEmail(request, env);
      if (!email) return jsonError('Microsoft account is not authorised for Live Screen', 403);
      const token = await issueSessionToken('admin', env);
      return Response.json({ ok: true, role: 'admin', email, token });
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
    if (url.pathname === '/' || url.pathname.endsWith('.html') || /\/(?:src\/)?(?:app|service-import)\.js$/.test(url.pathname)) {
      headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
      headers.set('Pragma', 'no-cache');
      headers.set('Expires', '0');
    }
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet, noimageindex');
    return new Response(assetResponse.body, { status: assetResponse.status, statusText: assetResponse.statusText, headers });
  }
};
