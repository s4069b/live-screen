import { unzipSync, strFromU8, zipSync, strToU8 } from 'fflate';
import './styles.css';

const DEMO_THEME = {
  id:'default', name:'Default', background:'#111111', backgroundImage:'', backgroundImageKey:'', textColor:'#ffffff',
  fontFamily:'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  fontSize:56, fontWeight:500, lineHeight:1.22, textAlign:'center', verticalAlign:'center',
  padding:7, overlay:0
};
const DEMO_SITE = {
  mode:'simple', name:'Live Screen', liveName:'Live Screen', logo:'', logoKey:'', favicon:'', faviconKey:'', background:'#f6f6f2', backgroundImage:'', backgroundImageKey:'',
  textColor:'#222222', linkColor:'#222222', cardBackground:'#ffffff', fontFamily:'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  links:[{id:'live',title:'Live Screen',url:'/live',description:'Watch the live presentation',image:''}]
};
const DEMO = {
  id:'live', title:'Christmas Carols 2026', sequence:0, theme:structuredClone(DEMO_THEME), themes:[structuredClone(DEMO_THEME)],
  current:{item:0,slide:0,blank:false,startedAt:Date.now()}, blankMode:'black', blankText:'', blankImage:'', blankImageKey:'',
  ccliLicense:'',
  themeAssignments:{text:'default',bible:'default'},
  siteThemes:[{id:'default-site',name:'Default Landing Page',site:structuredClone(DEMO_SITE)}],
  siteThemeId:'default-site',
  items:[
    {title:'Welcome',type:'text',slides:[{text:'Welcome to Christmas Carols'}]},
    {title:"Once in Royal David's City",type:'text',slides:[{text:'Once in royal David’s city\nStood a lowly cattle shed.'},{text:'Where a mother laid her baby\nIn a manger for His bed.'}]},
    {title:'Bible Reading',type:'bible',slides:[{text:'5 Therefore, since we have been justified through faith, we have peace with God through our Lord Jesus Christ,'},{text:'2 through whom we have gained access by faith into this grace in which we now stand.'}]},
    {title:'Christmas Video',type:'video',slides:[],media:{src:'',duration:180,name:'Christmas video'}},
    {title:'Hark! The Herald Angels Sing',type:'text',slides:[{text:'Hark! the herald angels sing,\nGlory to the newborn King!'}]},
    {title:'Joy to the World',type:'text',slides:[{text:'Joy to the world! the Lord is come;\nLet earth receive her King.'}]}
  ]
};

const role=location.pathname.replace(/\/$/,'').endsWith('/control')?'control':'viewer';
let service=null,ws=null,connected=false,reconnectTimer=null,activePanel='service',importing=false,autoTimer=null,viewerAutoTimer=null,keepAwake=false,wakeLock=null;
let auth=sessionStorage.getItem('live-screen-auth')||'', authRole=sessionStorage.getItem('live-screen-auth-role')||'', lastServerSequence=-1, themeEditing=null;
let openSlidesOnMultiSelect=true, importStatus='', importStatusKind='', themeSaveState='SAVED', siteSaveState='SAVED';

function esc(s=''){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function currentItem(){return service?.items?.[service.current?.item];}
function currentSlide(){return currentItem()?.slides?.[service.current?.slide];}
function slideCount(it){return it?.slides?.length||((it)?1:0);}
function typeName(x){return x?.type==='video'?'Video':x?.type==='image'?'Image':x?.type==='bible'?'Bible':'Slides';}
function currentLabel(){const it=currentItem();if(!it)return'No service';return `${service.current.item+1}. ${it.title}${it.slides?.length?` · ${service.current.slide+1}/${slideCount(it)}`:''}`;}
function ensureService(){if(!service)service=structuredClone(DEMO); service.ccliLicense ??= ''; service.maxFontSize = Math.max(40, Math.min(140, Number(service.maxFontSize) || 90)); service.themes ||= [structuredClone(service.theme||DEMO_THEME)]; service.theme ||= service.themes[0]; const activeTheme=service.themes.find(x=>x.id===service.theme.id); if(activeTheme) service.theme=activeTheme; else {service.themes.unshift(service.theme); service.theme=service.themes[0];} service.themeAssignments ||= {text:service.theme?.id||service.themes[0]?.id,bible:service.theme?.id||service.themes[0]?.id}; service.themeAssignments.text ||= service.theme?.id||service.themes[0]?.id; service.themeAssignments.bible ||= service.theme?.id||service.themes[0]?.id; service.blankMode ||= 'black'; service.blankTextModes ||= {black:false,theme:true,image:false}; service.site ||= structuredClone(DEMO_SITE); service.site.links ||= structuredClone(DEMO_SITE.links); if(!service.siteThemes){const themeSite=structuredClone(service.site);delete themeSite.logo;delete themeSite.logoKey;delete themeSite.favicon;delete themeSite.faviconKey;service.siteThemes=[{id:'default-site',name:'Default Landing Page',site:themeSite}];} service.siteThemeId ||= service.siteThemes[0]?.id;}
function saveLocal(){try{localStorage.setItem('live-screen-service',JSON.stringify(service));}catch{}}
function loadLocal(){try{return JSON.parse(localStorage.getItem('live-screen-service'));}catch{return null;}}
function theme(){ensureService();const it=currentItem();const wanted=it?.type==='bible'?service.themeAssignments?.bible:it?.type==='text'?service.themeAssignments?.text:service.theme?.id;return service.themes.find(x=>x.id===wanted)||service.theme||service.themes[0]||DEMO_THEME;}
function mediaKeyFromUrl(value=''){
  const s=String(value||'');
  const marker='/api/media/';
  const i=s.indexOf(marker);
  if(i<0)return '';
  try{return decodeURIComponent(s.slice(i+marker.length));}catch{return s.slice(i+marker.length);}
}
function mediaUrl(key='',fallback=''){
  const k=String(key||'');
  if(!k)return String(fallback||'');
  return '/api/media/'+k.split('/').map(encodeURIComponent).join('/');
}
function safeHref(value=''){
  const url=String(value||'').trim();
  if(!url)return '#';
  if(url.startsWith('/')||url.startsWith('#'))return url;
  try{const parsed=new URL(url,location.origin);if(['http:','https:','mailto:'].includes(parsed.protocol))return url;}catch{}
  return '#';
}
function mediaSrc(url='',key=''){
  const direct=String(url||'');
  return direct || mediaUrl(key,'');
}
function normaliseMediaKeys(){
  ensureService();
  for(const t of service.themes||[]){if(!t.backgroundImageKey&&t.backgroundImage)t.backgroundImageKey=mediaKeyFromUrl(t.backgroundImage);}
  if(!service.blankImageKey&&service.blankImage)service.blankImageKey=mediaKeyFromUrl(service.blankImage);
  if(service.site){
    if(!service.site.logoKey&&service.site.logo)service.site.logoKey=mediaKeyFromUrl(service.site.logo);
    if(!service.site.faviconKey&&service.site.favicon)service.site.faviconKey=mediaKeyFromUrl(service.site.favicon);
    if(!service.site.backgroundImageKey&&service.site.backgroundImage)service.site.backgroundImageKey=mediaKeyFromUrl(service.site.backgroundImage);
    for(const l of service.site.links||[]){if(!l.imageKey&&l.image)l.imageKey=mediaKeyFromUrl(l.image);}
  }
}
function cssTheme(t=theme()){
  return `--ls-bg:${esc(t.background||'#111')};--ls-fg:${esc(t.textColor||'#fff')};--ls-font:${esc(t.fontFamily||DEMO_THEME.fontFamily)};--ls-size:${Number(t.fontSize)||56}px;--ls-weight:${Number(t.fontWeight)||500};--ls-leading:${Number(t.lineHeight)||1.22};--ls-pad:${Number(t.padding)||7}%;--ls-overlay:${Math.max(0,Math.min(1,Number(t.overlay)||0))};--ls-align:${esc(t.textAlign||'center')};--ls-valign:${esc(t.verticalAlign||'center')};`;
}
function setState(item,slide=0,{blank=service?.current?.blank??false}={}){ensureService();const i=Math.max(0,Math.min(Number(item)||0,service.items.length-1));const it=service.items[i];service.current={item:i,slide:0,blank,startedAt:Date.now()};if(it&&it.slides?.length)service.current.slide=Math.max(0,Math.min(Number(slide)||0,Math.max(0,it.slides.length-1)));service.sequence=(Number(service.sequence)||0)+1;saveLocal();render();broadcast();}
function next(){const it=currentItem();if(!it)return;if(it.slides?.length&&service.current.slide<it.slides.length-1)return setState(service.current.item,service.current.slide+1);if(service.current.item<service.items.length-1)return setState(service.current.item+1,0);}
function prev(){if(currentItem()?.slides?.length&&service.current.slide>0)return setState(service.current.item,service.current.slide-1);if(service.current.item>0){const i=service.current.item-1,it=service.items[i];return setState(i,it.slides?.length?Math.max(0,it.slides.length-1):0);}}
function setBlank(value){ensureService();service.current.blank=value;service.current.startedAt=Date.now();service.sequence=(Number(service.sequence)||0)+1;saveLocal();render();broadcast();}
function broadcast(){if(role==='control'&&ws?.readyState===WebSocket.OPEN&&auth){lastServerSequence=Number(service?.sequence)||0;ws.send(JSON.stringify({type:'state',service}));}}

function songDetails(it){
  if(it?.songDetails&&typeof it.songDetails==='object')return it.songDetails;
  const entry=it?.openlpEntry||{};
  const h=entry?.header||entry?.serviceitem?.header||{};
  const data=dataArray(entry?.data??entry?.serviceitem?.data??h?.data);
  const firstValue=(...values)=>values.find(v=>v!=null&&v!=='')??'';
  const rawAuthors=firstValue(h.authors,h.author,h.written_by,data.find(d=>d?.authors!=null)?.authors,data.find(d=>d?.author!=null)?.author);
  const authors=Array.isArray(rawAuthors)?rawAuthors.join(', '):typeof rawAuthors==='object'&&rawAuthors?Object.values(rawAuthors).join(', '):String(rawAuthors||'');
  const copyright=String(firstValue(h.copyright,h.copyright_info,h.copyrightInfo,data.find(d=>d?.copyright!=null)?.copyright)||'');
  const ccliNumber=String(firstValue(h.ccli_number,h.ccliNumber,h.ccli,data.find(d=>d?.ccli_number!=null)?.ccli_number,data.find(d=>d?.ccliNumber!=null)?.ccliNumber)||'');
  const title=String(firstValue(h.title,h.name,h.display_title,it?.title)||'');
  return {title,authors,copyright,ccliNumber};
}
function songFooterMarkup(it){
  if(it?.type!=='text')return '';
  const d=songDetails(it),parts=[];
  if(d.title)parts.push(d.title);
  if(d.authors)parts.push(d.authors);
  if(d.copyright)parts.push(`© ${d.copyright}`);
  if(d.ccliNumber)parts.push(`CCLI ${d.ccliNumber}`);
  if(service?.ccliLicense)parts.push(`CCLI Licence ${service.ccliLicense}`);
  return parts.length?`<div class="song-footer">${parts.map(esc).join(' · ')}</div>`:'';
}
function bibleDetails(it){
  if(it?.bibleDetails&&typeof it.bibleDetails==='object')return it.bibleDetails;
  const entry=it?.openlpEntry||{};
  const h=entry?.header||entry?.serviceitem?.header||{};
  const data=dataArray(entry?.data??entry?.serviceitem?.data??h?.data);
  const firstValue=(...values)=>values.find(v=>v!=null&&v!=='')??'';
  const passage=String(firstValue(
    h.reference,h.passage,h.passage_reference,h.passageReference,h.bible_reference,h.bibleReference,h.search,
    data.find(d=>d?.reference!=null)?.reference,
    data.find(d=>d?.passage!=null)?.passage,
    data.find(d=>d?.bible_reference!=null)?.bible_reference,
    data.find(d=>d?.bibleReference!=null)?.bibleReference,
    h.title,it?.title
  )||'');
  const version=String(firstValue(
    h.version,h.bible_version,h.bibleVersion,h.translation,h.bible_translation,h.bibleTranslation,
    data.find(d=>d?.version!=null)?.version,
    data.find(d=>d?.bible_version!=null)?.bible_version,
    data.find(d=>d?.bibleVersion!=null)?.bibleVersion,
    data.find(d=>d?.translation!=null)?.translation
  )||'');
  return {passage,version};
}
function bibleFooterMarkup(it){
  if(it?.type!=='bible')return '';
  const d=bibleDetails(it),parts=[];
  if(d.passage)parts.push(d.passage);
  if(d.version)parts.push(d.version);
  return parts.length?`<div class="song-footer">${parts.map(esc).join(' · ')}</div>`:'';
}
function audienceMarkup(showSongFooter=true){
  const it=currentItem(),sl=currentSlide(),t=theme();
  if(!it)return '<div class="empty">No service loaded</div>';
  if(service.current.blank)return blankMarkup();
  if(it.type==='video'){return sl?.media?.src?`<video class="media-video" data-video-start="${Number(service.current.startedAt)||Date.now()}" src="${esc(sl.media.src)}" autoplay muted playsinline preload="auto" controlslist="nodownload noplaybackrate" disablepictureinpicture></video>`:'<div class="media-placeholder"><span>VIDEO</span><small>Video unavailable · audio is always muted</small></div>';}
  if(it.type==='image'){return sl?.media?.src?`<img class="media-image" src="${esc(sl.media.src)}" alt="${esc(sl.media.name||'')}" />`:'<div class="media-placeholder"><span>IMAGE</span><small>Image unavailable</small></div>';}
  const footer=showSongFooter?(it.type==='bible'?bibleFooterMarkup(it):songFooterMarkup(it)):'';
  const bg=mediaSrc(t.backgroundImage,t.backgroundImageKey); return `<div class="slide-frame" style="${cssTheme(t)}"><div class="theme-bg" style="background-image:${bg?`url('${esc(bg)}')`:'none'}"></div><div class="theme-overlay"></div><div class="slide-text">${formatText(sl?.text||'')}</div>${footer}</div>`;
}
function blankMessageMarkup(mode){
  const modes=service.blankTextModes||{black:false,theme:true,image:false};
  if(!service.blankText||!modes[mode])return '';
  const cap=Math.max(40,Math.min(140,Number(service.maxFontSize)||90));
  return `<div class="blank-message" style="--blank-font-cap:${cap}px">${formatText(service.blankText)}</div>`;
}
function blankMarkup(){
  if(service.blankMode==='theme'){const t=theme(),bg=String(t.backgroundImage||mediaUrl(t.backgroundImageKey,''));return `<div class="slide-frame blank-theme" style="${cssTheme(t)}"><div class="theme-bg" style="background-image:${bg?`url('${esc(bg)}')`:'none'}"></div><div class="theme-overlay"></div>${blankMessageMarkup('theme')}</div>`;}
  if(service.blankMode==='image'&&mediaSrc(service.blankImage,service.blankImageKey))return `<div class="blank-image" style="background-image:url('${esc(mediaSrc(service.blankImage,service.blankImageKey))}')">${blankMessageMarkup('image')}</div>`;
  return `<div class="blank-screen">${blankMessageMarkup('black')}</div>`;
}
function formatText(s){return esc(s).replace(/\n/g,'<br>');}
function previewMarkup(){
  const old=service.current.blank; if(old)service.current.blank=false; const html=audienceMarkup(false); if(old)service.current.blank=true; return html;
}
function siteCss(){const x=service.site||DEMO_SITE;return `--site-bg:${esc(x.background||DEMO_SITE.background)};--site-fg:${esc(x.textColor||DEMO_SITE.textColor)};--site-link:${esc(x.linkColor||DEMO_SITE.linkColor)};--site-card:${esc(x.cardBackground||DEMO_SITE.cardBackground)};--site-font:${esc(x.fontFamily||DEMO_SITE.fontFamily)};--site-bg-image:${x.backgroundImage?'url(\"'+esc(x.backgroundImage)+'\")':'none'};`;}
function viewerLanding(){const x=service.site||DEMO_SITE;const bg=mediaSrc(x.backgroundImage,x.backgroundImageKey);return `<main class="site-landing" style="${siteCss()}">${bg?`<img class="site-background-image" src="${esc(bg)}" alt="" aria-hidden="true">`:''}<div class="site-landing-overlay"></div><div class="site-landing-inner">${mediaSrc(x.logo,x.logoKey)?`<img class="site-logo" src="${esc(mediaSrc(x.logo,x.logoKey))}" alt="">`:''}<h1>${esc(x.name||'Live Screen')}</h1><div class="site-links">${(x.links||[]).map(l=>`<a class="site-link-card" href="${esc(safeHref(l.url||'#'))}">${mediaSrc(l.image,l.imageKey)?`<img src="${esc(mediaSrc(l.image,l.imageKey))}" alt="">`:''}<span><b>${esc(l.title||'Link')}</b>${l.description?`<small>${esc(l.description)}</small>`:''}</span></a>`).join('')}</div></div></main>`;}
function viewerLive(){const it=currentItem();const x=service.site||DEMO_SITE;const burger=x.mode==='linktree'?`<a class="site-burger" href="/" aria-label="Return to home" title="Return to home"><span class="site-burger-icon">☰</span><span class="site-burger-label">HOME</span></a>`:'';return `<main class="viewer ${x.mode==='linktree'?'has-site-home':''}" style="${siteCss()}"><div class="viewer-content">${audienceMarkup()}</div><div class="viewer-bar">${burger}<span>${esc(x.liveName||x.name||service?.title||'')}</span><span class="live-dot">${connected?'LIVE':'RECONNECTING'}</span></div></main>`;}
function viewerView(){ensureService();return (service.site?.mode==='linktree'&&location.pathname!=='/live')?viewerLanding():viewerLive();}
function lockedControlView(){return `<main class="locked-control"><section class="lock-screen"><div class="lock-card"><div class="eyebrow">LIVE SCREEN</div><h1>Controller locked</h1><p>Use the <b>Operator PIN</b> to run slides and make song edits, or the <b>Administrator PIN</b> to change settings and themes.</p><button id="unlock" class="button primary">UNLOCK CONTROLLER</button></div></section></main>`;}
function controlView(){if(!auth)return lockedControlView();ensureService();return `<main class="control ${service.current.blank?' audience-blanked':''}">
<header class="control-header"><div class="header-top"><div><div class="eyebrow">LIVE SCREEN</div><h1>${esc(service.title)}</h1><div class="connection"><i class="dot ${connected?'on':''}"></i>${connected?'Connected':'Connecting…'} ${authRole==='admin'?'· Administrator unlocked':authRole==='operator'?'· Operator unlocked':''}</div>${authRole==='operator'?'<button id="admin-unlock" class="button secondary admin-unlock">ENTER ADMIN PIN</button>':''}</div>
<div class="header-actions">${authRole==='admin'?`<div class="import-wrap"><label class="button secondary import"><input id="file" type="file" accept=".osz,.oszl,.zip,.lss,application/zip,application/json,application/octet-stream" />${importing?'IMPORTING…':'IMPORT SERVICE'}</label>${importStatus?`<div class="import-status ${esc(importStatusKind)}">${esc(importStatus)}</div>`:''}</div><div class="export-menu"><button id="export-openlp" class="button secondary">EXPORT OPENLP</button></div>`:''}<button id="settings" class="icon-button" title="${authRole==='admin'?'Controller settings':'Enter Administrator PIN'}">⚙</button></div></div>
<div class="live-header">${service.current.blank?'<div class="blank-banner"><strong>AUDIENCE SCREEN IS BLANKED</strong><span>You can continue checking and preparing slides. Press SHOW when ready.</span></div>':''}<div class="preview"><div class="preview-label">OPERATOR PREVIEW ${service.current.blank?'<b>· AUDIENCE BLANKED</b>':''}</div><div class="preview-screen">${previewMarkup()}</div></div><div class="transport"><button id="prev" class="transport-btn">‹<span>PREVIOUS</span></button><button id="next" class="transport-btn primary">›<span>NEXT</span></button></div><div class="state-line"><strong>${esc(currentLabel())}</strong><span>${service.current?.blank?'AUDIENCE BLANKED':'SHOWING'}</span></div><nav class="controller-nav"><button class="tab ${activePanel==='service'?'active':''}" data-tab="service">SERVICE</button><button class="tab ${activePanel==='slides'?'active':''}" data-tab="slides">SLIDES</button>${authRole==='admin'?`<button class="tab ${activePanel==='theme'?'active':''}" data-tab="theme">THEME</button>`:''}</nav></div></header>
<section id="panel">${activePanel==='slides'?slidesPanel():activePanel==='theme'?themePanel():servicePanel()}</section>${controllerSettings()}
<footer class="control-footer"><button id="blank" class="button blank-button ${service.current?.blank?'active':''}">BLANK</button><button id="show" class="button show-button ${!service.current?.blank?'active':''}">SHOW</button></footer>
</main>`;}
function servicePanel(){return `<div class="service-list">${(service.items||[]).map((x,i)=>`<button class="service-item ${i===service.current.item?'current':''}" data-item="${i}"><span class="item-number">${i+1}</span><span class="item-main"><b>${esc(x.title)}</b><small>${esc(typeName(x))}${x.slides?.length?` · ${x.slides.length} ${x.type==='image'?'images':'slides'}`:''}</small></span><span class="chevron">›</span></button>`).join('')}</div>`;}
function controllerSettings(){if(!['admin','operator'].includes(authRole)) return ''; return `<div class="settings-backdrop hidden" id="settings-backdrop"><section class="settings-card"><div class="eyebrow">CONTROLLER SETTINGS</div><h2>Controller behaviour</h2><div class="runtime-display-setting"><div><b>Maximum slide font size</b><small>Run-time setting for the current service. Text will still shrink to fit when necessary, but short songs and Bible verses will never grow beyond this size.</small></div><label><output id="max-font-size-out">${Number(service.maxFontSize)||90}px</output><input id="max-font-size" type="range" min="40" max="140" step="1" value="${Number(service.maxFontSize)||90}"></label></div><label class="setting-check"><input id="open-slides-setting" type="checkbox" ${openSlidesOnMultiSelect?'checked':''}> <span><b>Open Slides view for multi-slide items</b><small>When you select a service component containing more than one slide, automatically switch from SERVICE view to SLIDES view.</small></span></label>
${authRole==='admin'?`<div class="service-history"><div class="section-heading"><div><b>RECENT SERVICES</b><small>The last three different services run by Live Screen are retained. Older services are automatically removed.</small></div></div><div id="service-history-list"><small>Loading recent services…</small></div><div class="media-cleanup"><div><b>MEDIA STORAGE</b><small>Remove uploaded images that are no longer used by the current service or its retained recent-service history.</small></div><button id="clean-unused-media" class="button secondary">CLEAN UNUSED MEDIA</button></div></div><div class="site-settings"><div class="eyebrow">LIVE SCREEN WEBSITE</div><h2>Congregation-facing site</h2><p class="section-note">These settings change the <b>Live Screen</b> and optional landing page only. They do not change the controller.</p>
<label>Site mode<select id="site-mode"><option value="simple" ${service.site?.mode!=='linktree'?'selected':''}>Simple Live Screen</option><option value="linktree" ${service.site?.mode==='linktree'?'selected':''}>Landing page + Live Screen</option></select></label>
<div id="linktree-settings" class="linktree-settings ${service.site?.mode==='linktree'?'':'hidden'}"><div class="site-mode-note"><b>LANDING PAGE + LIVE SCREEN SETTINGS</b><small>These options are used only when <b>Landing page + Live Screen</b> is selected.</small></div><div class="landing-theme-manager"><div class="landing-theme-heading"><b>LANDING PAGE DESIGN</b><small>Choose a saved design to load into the editor. Saving website settings is separate from saving a design.</small></div><div class="landing-theme-select-row"><select id="site-theme-select" aria-label="Saved landing-page design">${(service.siteThemes||[]).map(x=>`<option value="${esc(x.id)}" ${x.id===service.siteThemeId?'selected':''}>${esc(x.name||'Landing page')}</option>`).join('')}</select><button id="load-site-theme" class="button secondary">LOAD</button><button id="save-site-theme" class="button secondary">SAVE AS NEW</button></div><div class="landing-theme-actions"><button id="rename-site-theme" class="button secondary">RENAME</button><button id="delete-site-theme" class="button secondary" ${(service.siteThemes||[]).length<2?'disabled':''}>DELETE</button></div></div><div class="site-save-row landing-save-row"><button id="save-site" class="button primary">SAVE WEBSITE SETTINGS</button><span id="site-save-status" class="save-status ${siteSaveState==='SAVED'?'saved':'dirty'}">${siteSaveState}</span></div>
<div class="site-grid"><label>Landing page name<input id="site-name" value="${esc(service.site?.name||'Live Screen')}"></label><label>Live screen name<input id="site-live-name" value="${esc(service.site?.liveName||service.site?.name||'Live Screen')}"></label><label>Font<select id="site-font"><option value="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif">System</option><option value="Georgia, serif">Georgia</option><option value="Arial, sans-serif">Arial</option><option value="Helvetica, sans-serif">Helvetica</option></select></label><label>Text colour<div class="site-color-control"><input id="site-text-color" type="color" value="${esc(service.site?.textColor||'#222222')}"><input id="site-text-color-value" class="site-hex" type="text" value="${esc(service.site?.textColor||'#222222')}" aria-label="Text colour HEX"></div></label><label>Link colour<div class="site-color-control"><input id="site-link-color" type="color" value="${esc(service.site?.linkColor||'#222222')}"><input id="site-link-color-value" class="site-hex" type="text" value="${esc(service.site?.linkColor||'#222222')}" aria-label="Link colour HEX"></div></label><label>Card colour<div class="site-color-control"><input id="site-card-color" type="color" value="${esc(service.site?.cardBackground||'#ffffff')}"><input id="site-card-color-value" class="site-hex" type="text" value="${esc(service.site?.cardBackground||'#ffffff')}" aria-label="Card colour HEX"></div></label><label>Background colour<div class="site-color-control"><input id="site-bg-color" type="color" value="${esc(service.site?.background||'#f6f6f2')}"><input id="site-bg-color-value" class="site-hex" type="text" value="${esc(service.site?.background||'#f6f6f2')}" aria-label="Background colour HEX"></div></label></div>
<div class="site-upload-grid"><label>Landing page background image<input id="site-bg-image" type="file" accept="image/*">${service.site?.backgroundImage?`<small class="saved-media">Saved: ${esc(basename(service.site.backgroundImage))}</small><button id="remove-site-bg-image" type="button" class="button secondary media-remove">REMOVE BACKGROUND IMAGE</button>`:`<small class="saved-media">Not set</small>`}</label></div>
<div class="site-links-editor"><div class="section-heading"><div><b>LANDING PAGE LINKS</b><small>Add, edit or remove the cards visitors see on the landing page.</small></div><button id="add-site-link" class="button secondary">ADD LINK</button></div>${(service.site?.links||[]).map((l,i)=>`<div class="site-link-edit" data-link-index="${i}"><input class="site-link-title" value="${esc(l.title||'')}" placeholder="Link title"><input class="site-link-url" value="${esc(l.url||'')}" placeholder="/live or https://…"><input class="site-link-description" value="${esc(l.description||'')}" placeholder="Description (optional)"><label class="mini-upload">Image<input class="site-link-image" type="file" accept="image/*"></label><button class="remove-site-link" data-remove-link="${i}">REMOVE</button></div>`).join('')}</div>
<div class="site-preview-wrap"><div class="section-heading"><div><b>LANDING PAGE PREVIEW</b><small>Live preview — this reflects your changes, including unsaved changes.</small></div><span class="preview-live-badge">LIVE PREVIEW</span></div><div id="site-preview" class="site-preview"></div></div></div><div class="ccli-settings"><h3>CHURCH IDENTITY</h3><p class="section-note">These are site-wide identity settings. They are not part of a landing-page theme and are only changed when you manually replace them.</p><div class="site-upload-grid identity-upload-grid"><label>Church logo<input id="site-logo" type="file" accept="image/*">${service.site?.logo?`<small class="saved-media">Saved: ${esc(basename(service.site.logo))}</small>`:`<small class="saved-media">Not set</small>`}</label><label>Favicon<input id="site-favicon" type="file" accept="image/*">${service.site?.favicon?`<small class="saved-media">Saved: ${esc(basename(service.site.favicon))}</small>`:`<small class="saved-media">Not set</small>`}</label></div><div class="ccli-block"><h3>CCLI</h3><p class="section-note">Your church's CCLI licence number. This is displayed with song information on the Live Screen. It is separate from an individual song's CCLI number.</p><label>Church CCLI licence number<input id="ccli-license" value="${esc(service.ccliLicense||'')}" placeholder="Your church CCLI licence number" inputmode="numeric"></label><div class="ccli-save-row"><button id="save-ccli" class="button secondary">SAVE CCLI NUMBER</button><span id="ccli-save-status" class="save-status saved">SAVED</span></div></div></div></div>`:''}<div class="settings-actions"><button id="close-settings" class="button secondary">DONE</button><button id="lock-controller" class="button secondary">LOCK CONTROLLER</button></div></section></div>`;}
function songVerseBlocks(it){
  if(!it?.slides?.length)return[];
  if(Array.isArray(it.verseBlocks)&&it.verseBlocks.length)return it.verseBlocks;
  const blocks=[];let current=null;
  for(const slide of it.slides){const tag=String(slide.verseTag||slide.verse||'').trim()||'SLIDE';if(!current||current.tag!==tag){current={id:crypto.randomUUID(),tag,slides:[]};blocks.push(current);}const cloned=structuredClone(slide);cloned.sourceBlockId=current.id;current.slides.push(cloned);}
  return blocks;
}
function verseOrderEditor(it){
  const blocks=songVerseBlocks(it); if(!blocks.length||blocks.every(b=>b.tag==='SLIDE'))return'';
  it.verseBlocks=blocks;
  const order=(Array.isArray(it.verseOrder)&&it.verseOrder.length?it.verseOrder:blocks.map(b=>b.tag)).join(' ');
  const available=[...new Set(blocks.map(b=>b.tag))];
  return `<div class="verse-order-editor"><div class="section-heading"><div><b>SONG VERSE ORDER</b><small>Enter the order in the same way as OpenLP. Use the section codes shown below. You can repeat a verse or chorus, or leave one out.</small></div><button id="save-verse-order" class="button primary">SAVE VERSE ORDER</button></div><label class="verse-order-field"><span>Verse order</span><input id="verse-order-input" type="text" value="${esc(order)}" autocomplete="off" spellcheck="false"><small>Available sections: ${available.map(esc).join(' · ')}</small></label><div class="verse-order-help"><b>Example:</b> <code>V1 C1 V2 C1 V3 C1</code> — C1 will be presented three times.</div><div class="verse-order-status" id="verse-order-status">Current order: ${esc(order)}</div></div>`;
}
function lyricsEditor(it){if(it?.type!=='text'||!it?.slides?.length)return'';const s=it.slides[service.current.slide]||{text:''};return `<div class="lyrics-editor"><div class="section-heading"><div><b>EDIT LYRICS</b><small>Edit the text of the selected slide. Changes are saved into this service and will be included when you export it.</small></div><button id="save-lyrics" class="button primary">SAVE LYRICS</button></div><label class="lyrics-field"><span>Selected slide ${service.current.slide+1}</span><textarea id="lyrics-input" rows="7" spellcheck="true">${esc(s.text||'')}</textarea></label><div class="lyrics-status">Editing this slide does not require re-importing the OpenLP service.</div></div>`;}
function slidesPanel(){const it=currentItem();if(!it)return'<div class="empty-panel">No current item.</div>';if(!it.slides?.length)return `<div class="empty-panel">${esc(typeName(it))} has no selectable slides.</div>`;const isImage=it.type==='image';const isBible=it.type==='bible';const lyrics=lyricsEditor(it);const orderEditor=!isImage&&!isBible?verseOrderEditor(it):'';return `<div class="panel-heading"><div><b>${esc(it.title)}</b><small>${isImage?'Image sequence':isBible?'Bible passage · divided by word count':'Slides'}</small></div>${isBible?`<div class="bible-split-controls"><label>Words per slide <input id="bible-words" type="number" min="10" max="200" value="${Number(it.wordsPerSlide)||45}"></label><button id="resplit-bible" class="button secondary">APPLY</button></div>`:''}</div>${isImage?`<div class="autoplay-box"><label><input id="image-autoplay" type="checkbox" ${it.autoPlay?'checked':''}> AUTO-PLAY</label><label>Seconds per image <input id="image-interval" type="number" min="1" max="3600" value="${Number(it.interval)||7}"></label><label><input id="image-loop" type="checkbox" ${it.loop?'checked':''}> LOOP</label></div>`:''}<div class="slide-grid">${it.slides.map((s,i)=>`<button data-slide="${i}" class="slide-thumb ${i===service.current.slide?'current':''}"><span class="thumb-number">${i+1}</span>${isImage&&s.media?.src?`<img class="thumb-image" src="${esc(s.media.src)}" alt="">`:''}<span>${isImage?esc(s.media?.name||`Image ${i+1}`):formatText(s.text||'')}</span></button>`).join('')}</div>${lyrics}${orderEditor}`;}
function themeEditingTarget(){ensureService();const id=themeEditing?.id||service.theme?.id||service.themes[0]?.id;return {id};}
function editingTheme(){const {id}=themeEditingTarget();return service.themes.find(x=>x.id===id)||service.theme||service.themes[0]||DEMO_THEME;}
function themePanel(){const {id}=themeEditingTarget();const t=editingTheme();return `<div class="theme-panel">
<div class="theme-context"><div class="eyebrow">THEME EDITOR</div><h2>LIVE SCREEN THEME</h2></div>
<div class="theme-row"><label>Saved slide theme<select id="theme-select">${service.themes.map(x=>`<option value="${esc(x.id)}" ${x.id===t.id?'selected':''}>${esc(x.name)}</option>`).join('')}</select></label><button id="load-theme" class="button secondary">LOAD THEME</button><button id="new-theme" class="button secondary">NEW THEME</button><button id="rename-theme" class="button secondary">RENAME</button><button id="delete-theme" class="button secondary" ${service.themes.length<2?'disabled':''}>DELETE</button></div>
<div class="theme-save-row"><button id="save-theme" class="button primary">SAVE THEME</button><span id="theme-save-status" class="save-status ${themeSaveState==='SAVED'?'saved':''}">${esc(themeSaveState==='DIRTY'?'UNSAVED CHANGES':themeSaveState)}</span></div><div class="theme-targets"><span class="theme-target-label">USE THIS THEME FOR:</span><button data-apply-theme="text" class="button secondary">SONGS</button><button data-apply-theme="bible" class="button secondary">BIBLE READINGS</button><button data-apply-theme="all" class="button secondary">ALL SLIDES</button></div><div class="theme-assignment-note">${(()=>{const uses=[];if(service.themeAssignments?.text===t.id)uses.push('Songs');if(service.themeAssignments?.bible===t.id)uses.push('Bible readings');if(service.theme?.id===t.id)uses.push('Other slides / general');return uses.length?`Currently used for: <b>${esc(uses.join(' · '))}</b>`:'This theme is saved but is not currently assigned. Click Songs, Bible Readings or All Slides to use it.';})()}</div>
<div class="theme-grid"><label>Theme name<input id="th-name" value="${esc(t.name)}"></label><label>Font<select id="th-font">${['system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif','Arial, sans-serif','Georgia, serif','Verdana, sans-serif','Trebuchet MS, sans-serif'].map(f=>`<option value="${esc(f)}" ${t.fontFamily===f?'selected':''}>${esc(f.split(',')[0].replaceAll('"',''))}</option>`).join('')}</select></label>
<label>Text colour<div class="theme-color-control"><input id="th-color" type="color" value="${esc(t.textColor||'#ffffff')}"><input id="th-color-value" class="theme-hex" type="text" value="${esc(t.textColor||'#ffffff')}" aria-label="Text colour HEX"></div></label><label>Background colour<div class="theme-color-control"><input id="th-bg" type="color" value="${esc(t.background||'#111111')}"><input id="th-bg-value" class="theme-hex" type="text" value="${esc(t.background||'#111111')}" aria-label="Background colour HEX"></div></label>
<label>Font size <output id="th-size-out">${Number(t.fontSize)||56}px</output><input id="th-size" type="range" min="28" max="140" step="1" value="${Number(t.fontSize)||56}"></label>
<label>Font weight <output id="th-weight-out">${Number(t.fontWeight)||500}</output><input id="th-weight" type="range" min="300" max="800" step="100" value="${Number(t.fontWeight)||500}"></label>
<label>Line spacing <output id="th-leading-out">${Number(t.lineHeight)||1.22}</output><input id="th-leading" type="range" min="0.9" max="1.8" step="0.05" value="${Number(t.lineHeight)||1.22}"></label>
<label>Padding <output id="th-pad-out">${Number(t.padding)||7}%</output><input id="th-pad" type="range" min="2" max="18" step="1" value="${Number(t.padding)||7}"></label>
<label>Horizontal alignment<select id="th-align">${['left','center','right'].map(x=>`<option ${t.textAlign===x?'selected':''}>${x}</option>`).join('')}</select></label><label>Vertical alignment<select id="th-valign">${['top','center','bottom'].map(x=>`<option ${t.verticalAlign===x?'selected':''}>${x}</option>`).join('')}</select></label>
<label class="wide">Background image<input id="th-image" type="file" accept="image/*">${t.backgroundImage?`<small class="saved-media">Saved image: ${esc(basename(t.backgroundImage))}</small><button id="remove-th-image" type="button" class="button secondary media-remove">REMOVE BACKGROUND IMAGE</button>`:`<small class="saved-media">No background image saved</small>`}</label>
</div>
<div class="blank-settings"><h3>Blank screen</h3><p class="section-note">Choose what the audience sees when BLANK is pressed.</p><div class="blank-options"><label><input type="radio" name="blank-mode" value="black" ${service.blankMode==='black'?'checked':''}> Black screen</label><label><input type="radio" name="blank-mode" value="theme" ${service.blankMode==='theme'?'checked':''}> Current theme background</label><label><input type="radio" name="blank-mode" value="image" ${service.blankMode==='image'?'checked':''}> Custom background image</label></div><label>Blank screen text<textarea id="blank-text" rows=2 placeholder="Optional message">${esc(service.blankText||'')}</textarea></label><div class="blank-text-toggles"><label><input id="blank-text-black" type="checkbox" ${(service.blankTextModes?.black)?'checked':''}> Show text on black screen</label><label><input id="blank-text-theme" type="checkbox" ${(service.blankTextModes?.theme!==false)?'checked':''}> Show text on themed screen</label><label><input id="blank-text-image" type="checkbox" ${(service.blankTextModes?.image)?'checked':''}> Show text over background image</label></div><label>Blank background image<input id="blank-image" type="file" accept="image/*">${service.blankImage?`<small class="saved-media">Saved image: ${esc(basename(service.blankImage))}</small><button id="remove-blank-image" type="button" class="button secondary media-remove">REMOVE BACKGROUND IMAGE</button>`:`<small class="saved-media">No blank image saved</small>`}</label></div>

</div>`;}
function syncVideo(){const v=document.querySelector('.media-video');if(!v)return;v.muted=true;v.defaultMuted=true;v.volume=0;const started=Number(v.dataset.videoStart||0);const sync=()=>{if(started){const target=Math.max(0,(Date.now()-started)/1000);try{if(Math.abs((v.currentTime||0)-target)>0.75)v.currentTime=target;}catch{}}v.muted=true;v.volume=0;v.play().catch(()=>{});};if(v.readyState>=1)sync();else v.addEventListener('loadedmetadata',sync,{once:true});v.addEventListener('play',()=>{v.muted=true;v.volume=0;},{once:false});}
function fitText(){document.querySelectorAll('.slide-text').forEach(el=>{const themeMax=parseFloat(getComputedStyle(el).getPropertyValue('--ls-size'))||56;const serviceMax=Math.max(40,Math.min(140,Number(service?.maxFontSize)||90));const max=Math.min(themeMax,serviceMax);const min=Math.max(12,Math.min(22,max*0.3));let lo=min,hi=max,best=min;el.style.fontSize=`${max}px`;for(let i=0;i<14;i++){const mid=(lo+hi)/2;el.style.fontSize=`${mid}px`;if(el.scrollHeight<=el.clientHeight+1&&el.scrollWidth<=el.clientWidth+1){best=mid;lo=mid;}else hi=mid;}el.style.fontSize=`${best}px`;});}
function imageIntervalSeconds(it){return Math.max(1,Math.min(3600,Number(it?.interval)||7));}
function refreshControlAutoPreview(){
  if(role!=='control')return;
  const host=document.querySelector('.preview-screen');
  if(host)host.innerHTML=previewMarkup();
  const label=document.querySelector('.state-line strong');
  if(label)label.textContent=currentLabel();
  const state=document.querySelector('.state-line span');
  if(state)state.textContent=service.current?.blank?'AUDIENCE BLANKED':'SHOWING';
  requestAnimationFrame(()=>{syncVideo();fitText();});
}
function advanceAutoImage(){
  const it=currentItem();
  if(role!=='control'||!it||it.type!=='image'||!it.autoPlay||service.current.blank||!it.slides?.length)return;
  if(document.visibilityState!=='visible'||(typeof document.hasFocus==='function'&&!document.hasFocus()))return;
  const elapsed=(Date.now()-Number(service.current.startedAt||Date.now()))/1000;
  const interval=imageIntervalSeconds(it);
  if(elapsed<interval)return;
  if(service.current.slide<it.slides.length-1)service.current.slide+=1;
  else if(it.loop)service.current.slide=0;
  else {clearInterval(autoTimer);return;}
  service.current.startedAt=Date.now();
  service.sequence=(Number(service.sequence)||0)+1;
  saveLocal();
  broadcast();
  refreshControlAutoPreview();
}
function syncAutoPlay(){clearInterval(autoTimer);autoTimer=null;if(role==='control'&&service){autoTimer=setInterval(advanceAutoImage,250);}}
function syncViewerAutoPlay(){clearInterval(viewerAutoTimer);viewerAutoTimer=null;if(role!=='viewer'||!service)return;viewerAutoTimer=setInterval(()=>{const it=currentItem();if(!it||it.type!=='image'||!it.autoPlay||service.current.blank||!it.slides?.length)return;const elapsed=(Date.now()-Number(service.current.startedAt||Date.now()))/1000;if(elapsed<imageIntervalSeconds(it))return;const target=Math.floor(elapsed/imageIntervalSeconds(it));let slide=target;if(slide>=it.slides.length){if(it.loop)slide=target%it.slides.length;else{clearInterval(viewerAutoTimer);return;}}if(slide!==service.current.slide){service.current.slide=slide;render();}},250);}
async function setWakeLock(value, {silent=false}={}){
  keepAwake=Boolean(value);
  if(!keepAwake){try{await wakeLock?.release();}catch{}wakeLock=null;return;}
  if(!('wakeLock' in navigator)){
    keepAwake=false;
    if(!silent)alert('Keeping the screen awake is not supported by this browser.');
    return;
  }
  try{
    if(wakeLock)try{await wakeLock.release();}catch{}
    wakeLock=await navigator.wakeLock.request('screen');
    wakeLock.addEventListener?.('release',()=>{wakeLock=null;});
  }catch{
    keepAwake=false;
    if(!silent)alert('The browser did not allow the screen to be kept awake.');
  }
}
async function restoreWakeLock(){if(keepAwake)await setWakeLock(true,{silent:true});}
function loadControllerSettings(){try{const v=localStorage.getItem('live-screen-open-slides-on-multi');openSlidesOnMultiSelect=v===null?true:v!=='0';}catch{openSlidesOnMultiSelect=true;}}
function wireRuntimeSettings(){
  const input=document.querySelector('#max-font-size');
  const out=document.querySelector('#max-font-size-out');
  if(!input)return;
  input.addEventListener('input',()=>{
    const value=Math.max(40,Math.min(140,Number(input.value)||90));
    service.maxFontSize=value;
    if(out)out.textContent=`${value}px`;
    saveLocal();
    service.sequence=(Number(service.sequence)||0)+1;
    broadcast();
    if(role==='control')refreshControlAutoPreview();
  });
}
function showControllerSettings(){if(!auth||!['admin','operator'].includes(authRole))return;const el=document.querySelector('#settings-backdrop');if(!el)return;el.classList.remove('hidden');const close=()=>document.querySelector('#settings-backdrop')?.classList.add('hidden');document.querySelector('#close-settings')?.addEventListener('click',close,{once:true});document.querySelector('#settings-backdrop')?.addEventListener('click',e=>{if(e.target.id==='settings-backdrop')close();},{once:true});document.querySelector('#open-slides-setting')?.addEventListener('change',e=>{openSlidesOnMultiSelect=e.target.checked;try{localStorage.setItem('live-screen-open-slides-on-multi',openSlidesOnMultiSelect?'1':'0');}catch{}},{once:false});document.querySelector('#lock-controller')?.addEventListener('click',()=>{close();lockController();},{once:true});document.querySelector('#clean-unused-media')?.addEventListener('click',cleanUnusedMedia,{once:true});loadServiceHistory();}
function lockController(){sessionStorage.removeItem('live-screen-auth');sessionStorage.removeItem('live-screen-auth-role');auth='';authRole='';connect(true);render();}
async function unlockAdmin(){const ok=await authenticatePin('Enter the Administrator PIN:');if(ok&&authRole==='admin'){activePanel='service';render();}}
function wire(){document.querySelector('#unlock')?.addEventListener('click',showSettings);syncVideo();document.querySelector('#next')?.addEventListener('click',next);document.querySelector('#prev')?.addEventListener('click',prev);document.querySelector('#blank')?.addEventListener('click',()=>setBlank(true));document.querySelector('#show')?.addEventListener('click',()=>setBlank(false));document.querySelector('#settings')?.addEventListener('click',()=>{showControllerSettings();});document.querySelector('#admin-unlock')?.addEventListener('click',unlockAdmin);document.querySelector('#export-openlp')?.addEventListener('click',exportOpenLP);document.querySelectorAll('[data-item]').forEach(b=>b.addEventListener('click',()=>{const i=+b.dataset.item;if(openSlidesOnMultiSelect&&(service.items[i]?.slides?.length||0)>1)activePanel='slides';setState(i,0);}));document.querySelectorAll('[data-slide]').forEach(b=>b.addEventListener('click',()=>setState(service.current.item,+b.dataset.slide)));
  const rebuildVerseOrder=()=>{const it=currentItem();if(!it?.verseBlocks)return;const input=document.querySelector('#verse-order-input');const raw=String(input?.value||'').trim();const tokens=raw.split(/\s+/).filter(Boolean);const available=new Map(it.verseBlocks.map(b=>[b.tag,b]));if(!tokens.length){alert('Enter at least one verse or chorus code.');return;}const unknown=tokens.filter(tag=>!available.has(tag));if(unknown.length){alert(`These verse-order codes were not found in this song: ${[...new Set(unknown)].join(', ')}`);return;}const ordered=tokens.map(tag=>structuredClone(available.get(tag)));it.verseBlocks=ordered;it.slides=ordered.flatMap(b=>b.slides.map(x=>structuredClone(x)));it.verseOrder=tokens;updateOpenLPFromItem(it);service.current.slide=Math.min(service.current.slide,Math.max(0,it.slides.length-1));saveLocal();service.sequence=(Number(service.sequence)||0)+1;broadcast();render();};
  document.querySelector('#save-lyrics')?.addEventListener('click',()=>{const it=currentItem();if(!it?.slides?.length)return;const i=service.current.slide;const value=String(document.querySelector('#lyrics-input')?.value||'');const slide=it.slides[i];if(slide){slide.text=value;}if(slide?.sourceBlockId){for(const s of it.slides){if(s.sourceBlockId===slide.sourceBlockId)s.text=value;}}updateOpenLPFromItem(it);saveLocal();service.sequence=(Number(service.sequence)||0)+1;broadcast();render();});document.querySelector('#save-verse-order')?.addEventListener('click',rebuildVerseOrder);
  document.querySelectorAll('[data-tab]').forEach(b=>b.addEventListener('click',()=>{document.querySelector('#settings-backdrop')?.classList.add('hidden');activePanel=b.dataset.tab;render();}));document.querySelector('#file')?.addEventListener('change',async e=>{const f=e.target.files[0];if(f)await importOpenLP(f);});document.querySelector('#resplit-bible')?.addEventListener('click',()=>{const it=currentItem();if(it?.type==='bible'){const n=Math.max(10,Math.min(200,Number(document.querySelector('#bible-words')?.value)||45));it.wordsPerSlide=n;it.slides=splitBibleText(it.sourceText||it.slides.map(x=>x.text).join('\n'),n);service.sequence++;saveLocal();render();broadcast();}});document.querySelector('#image-autoplay')?.addEventListener('change',e=>{const it=currentItem();if(it?.type==='image'){it.autoPlay=e.target.checked;saveLocal();render();broadcast();}});document.querySelector('#image-interval')?.addEventListener('change',e=>{const it=currentItem();if(it?.type==='image'){it.interval=Math.max(1,Math.min(3600,Number(e.target.value)||7));saveLocal();render();broadcast();}});document.querySelector('#image-loop')?.addEventListener('change',e=>{const it=currentItem();if(it?.type==='image'){it.loop=e.target.checked;saveLocal();render();broadcast();}});if(authRole==='admin')wireTheme();if(authRole==='admin')wireSiteSettings();wireRuntimeSettings();syncAutoPlay();syncViewerAutoPlay();requestAnimationFrame(fitText);}
function renderSitePreview(){
  const host=document.querySelector('#site-preview');
  if(!host)return;
  const x=service.site||DEMO_SITE;
  const bg=mediaSrc(x.backgroundImage,x.backgroundImageKey);
  host.innerHTML=`<div class="site-preview-device"><div class="site-preview-page site-landing" style="${siteCss()}">${bg?`<img class="site-background-image" src="${esc(bg)}" alt="" aria-hidden="true">`:''}<div class="site-landing-overlay"></div><div class="site-landing-inner">${mediaSrc(x.logo,x.logoKey)?`<img class="site-logo" src="${esc(mediaSrc(x.logo,x.logoKey))}" alt="">`:''}<h1>${esc(x.name||'Live Screen')}</h1><div class="site-links">${(x.links||[]).map(l=>`<div class="site-link-card"><span class="site-preview-thumb">${mediaSrc(l.image,l.imageKey)?`<img src="${esc(mediaSrc(l.image,l.imageKey))}" alt="">`:''}</span><span><b>${esc(l.title||'Link')}</b>${l.description?`<small>${esc(l.description)}</small>`:''}</span></div>`).join('')}</div></div></div></div>`;
}

function wireSiteSettings(){
  let site=service.site||structuredClone(DEMO_SITE); service.site=site;
  let clearSiteBackgroundImage=false;
  const dirty=()=>{siteSaveState='UNSAVED CHANGES';const el=document.querySelector('#site-save-status');if(el){el.textContent=siteSaveState;el.className='save-status dirty';}renderSitePreview();};
  const bind=(id,key)=>document.querySelector(id)?.addEventListener('input',e=>{site[key]=e.target.value;dirty();});
  bind('#site-name','name');bind('#site-live-name','liveName');bind('#site-text-color','textColor');bind('#site-link-color','linkColor');bind('#site-card-color','cardBackground');bind('#site-bg-color','background');bind('#site-font','fontFamily');
  ['site-text-color','site-link-color','site-card-color','site-bg-color'].forEach(id=>{
    const input=document.querySelector('#'+id),hex=document.querySelector('#'+id+'-value');
    const validHex=v=>/^#[0-9a-fA-F]{6}$/.test(v);
    input?.addEventListener('input',()=>{if(hex)hex.value=input.value.toUpperCase();});
    hex?.addEventListener('input',e=>{
      let v=e.target.value.trim().toUpperCase();
      if(v && v[0]!=='#')v='#'+v;
      if(validHex(v)){input.value=v.toLowerCase();const key={
        'site-text-color':'textColor','site-link-color':'linkColor','site-card-color':'cardBackground','site-bg-color':'background'
      }[id];site[key]=v;dirty();}
    });
    hex?.addEventListener('blur',()=>{if(!validHex(hex.value.trim()))hex.value=input?.value.toUpperCase()||'';else hex.value=hex.value.trim().toUpperCase();});
    if(hex&&input)hex.value=input.value.toUpperCase();
  });
  renderSitePreview();
  document.querySelector('#site-mode')?.addEventListener('change',e=>{site.mode=e.target.value;dirty();renderSitePreview();const advanced=document.querySelector('#linktree-settings');if(advanced)advanced.classList.toggle('hidden',site.mode!=='linktree');});
  document.querySelectorAll('.site-link-edit').forEach(row=>{const i=+row.dataset.linkIndex;['title','url','description'].forEach(k=>row.querySelector(`.site-link-${k}`)?.addEventListener('input',e=>{site.links[i][k]=e.target.value;dirty();}));row.querySelector('.site-link-image')?.addEventListener('change',async e=>{const f=e.target.files[0];if(!f)return;const serviceId=service?.id;const linkId=site.links[i]?.id;try{const key=`site-links/${crypto.randomUUID()}-${basename(f.name)}`; const url=await uploadMedia(key,f);if(service?.id!==serviceId)return;const target=(service.site?.links||[]).find(l=>l.id===linkId);if(!target)throw new Error('The selected landing-page link is no longer available.');target.image=String(url);target.imageKey=key;site=service.site;dirty();}catch(err){alert(err.message);}});});
  document.querySelectorAll('[data-remove-link]').forEach(b=>b.addEventListener('click',()=>{site.links.splice(+b.dataset.removeLink,1);dirty();render();requestAnimationFrame(()=>showControllerSettings());}));
  document.querySelector('#add-site-link')?.addEventListener('click',()=>{site.links.push({id:crypto.randomUUID(),title:'New link',url:'/live',description:'',image:''});dirty();render();requestAnimationFrame(()=>showControllerSettings());});
  const upload=(id,field,prefix)=>document.querySelector(id)?.addEventListener('change',async e=>{
    const f=e.target.files[0]; if(!f)return;
    // Mark the settings as dirty before the asynchronous upload starts.
    // A WebSocket state update can arrive while the file is being uploaded;
    // dirty state tells connect() not to rebuild the control screen and close
    // the settings dialog underneath the file picker.
    siteSaveState='UNSAVED CHANGES';
    const status=document.querySelector('#site-save-status');
    if(status){status.textContent=siteSaveState;status.className='save-status dirty';}
    const serviceId=service?.id;
    try{
      const mediaKey=`${prefix}/${crypto.randomUUID()}-${basename(f.name)}`; const url=await uploadMedia(mediaKey,f);
      // Re-acquire the live service object after the async upload. A websocket
      // update can replace `service` while the upload is in flight.
      if(service?.id!==serviceId)return;
      service.site ||= structuredClone(DEMO_SITE);
      service.site[field]=String(url);
      service.site[field+'Key']=mediaKey;
      site=service.site;
      if(field==='backgroundImage') clearSiteBackgroundImage=false;
      renderSitePreview();
    }catch(err){alert(err.message);}
  });
  upload('#site-logo','logo','site');upload('#site-favicon','favicon','site');upload('#site-bg-image','backgroundImage','site');
  document.querySelector('#remove-site-bg-image')?.addEventListener('click',()=>{
    if(!site.backgroundImage)return;
    if(!confirm('Remove the landing-page background image?'))return;
    site.backgroundImage=''; site.backgroundImageKey=''; clearSiteBackgroundImage=true; dirty();
  });
  document.querySelector('#load-site-theme')?.addEventListener('click',()=>{
    const id=document.querySelector('#site-theme-select')?.value;
    const saved=(service.siteThemes||[]).find(x=>x.id===id);
    if(!saved?.site)return;
    const identity={logo:service.site?.logo||'',logoKey:service.site?.logoKey||'',favicon:service.site?.favicon||'',faviconKey:service.site?.faviconKey||''};
    site=structuredClone(saved.site);
    site.logo=identity.logo; site.logoKey=identity.logoKey; site.favicon=identity.favicon; site.faviconKey=identity.faviconKey;
    service.site=structuredClone(site);
    service.siteThemeId=id;
    clearSiteBackgroundImage=!site.backgroundImage;
    siteSaveState='UNSAVED CHANGES';
    saveLocal();
    render();
    requestAnimationFrame(()=>showControllerSettings());
  });
  document.querySelector('#rename-site-theme')?.addEventListener('click',async()=>{
    const id=document.querySelector('#site-theme-select')?.value;
    const saved=(service.siteThemes||[]).find(x=>x.id===id);
    if(!saved)return;
    const raw=prompt('Rename landing-page theme:',saved.name||'Landing page theme');
    if(raw===null)return;
    const name=String(raw).trim();
    if(!name)return alert('Theme name cannot be blank.');
    saved.name=name;
    service.siteThemeId=id;
    const published=await saveSiteSettings();
    if(!published)return;
    siteSaveState='SAVED';
    render();
    requestAnimationFrame(()=>showControllerSettings());
  });
  document.querySelector('#delete-site-theme')?.addEventListener('click',async()=>{
    const themes=service.siteThemes||[];
    if(themes.length<2)return;
    const id=document.querySelector('#site-theme-select')?.value;
    const saved=themes.find(x=>x.id===id);
    if(!saved)return;
    if(!confirm(`Delete the landing-page theme “${saved.name||'Landing page theme'}”?\n\nThis does not delete any media that may still be used elsewhere.`))return;
    const remaining=themes.filter(x=>x.id!==id);
    service.siteThemes=remaining;
    if(service.siteThemeId===id)service.siteThemeId=remaining[0]?.id||'';
    saveLocal();
    const published=await saveSiteSettings();
    if(!published)return;
    siteSaveState='SAVED';
    render();
    requestAnimationFrame(()=>showControllerSettings());
  });
  document.querySelector('#save-site-theme')?.addEventListener('click',async()=>{
    const name=prompt('Name this landing-page theme:',`Landing page ${new Date().toLocaleDateString()}`);
    if(name===null)return;
    const id=crypto.randomUUID();
    service.siteThemes ||= [];
    const themeSite=structuredClone(site);
    delete themeSite.logo; delete themeSite.logoKey; delete themeSite.favicon; delete themeSite.faviconKey;
    service.siteThemes.push({id,name:String(name).trim()||'Landing page theme',site:themeSite});
    service.siteThemeId=id;
    service.site=structuredClone(site);
    saveLocal();
    const published=await saveSiteSettings({clearBackgroundImage:clearSiteBackgroundImage});
    if(!published)return;
    siteSaveState='SAVED';
    clearSiteBackgroundImage=false;
    render();
    requestAnimationFrame(()=>showControllerSettings());
  });
  document.querySelector('#save-site')?.addEventListener('click',async()=>{
    service.site=structuredClone(site);
    service.site.links ||= [];
    service.site.logo ||= ''; service.site.logoKey ||= ''; service.site.favicon ||= ''; service.site.faviconKey ||= ''; service.site.backgroundImage ||= ''; service.site.backgroundImageKey ||= '';
    service.siteThemes ||= [{id:'default-site',name:'Default Landing Page',site:structuredClone(service.site)}];
    service.siteThemeId ||= service.siteThemes[0]?.id || '';
    saveLocal();
    const published=await saveSiteSettings({clearBackgroundImage:clearSiteBackgroundImage});
    if(!published)return;
    siteSaveState='SAVED'; clearSiteBackgroundImage=false; applyFavicon(); render();
  });
}
function applyFavicon(){const href=mediaSrc(service?.site?.favicon,service?.site?.faviconKey);if(!href)return;let link=document.querySelector('link[rel="icon"]');if(!link){link=document.createElement('link');link.rel='icon';document.head.appendChild(link);}link.href=href;}
function wireTheme(){
  const refreshPreview=()=>{const t=theme(),bg=mediaSrc(t.backgroundImage,t.backgroundImageKey);document.querySelectorAll('.preview-screen .slide-frame').forEach(el=>{el.setAttribute('style',cssTheme(t));const b=el.querySelector('.theme-bg');if(b)b.style.backgroundImage=bg?`url('${bg}')`:'none';});document.querySelectorAll('.preview-screen .blank-message').forEach(el=>{el.setAttribute('style',`--ls-size:${Number(theme().fontSize)||72}px;--ls-weight:${Number(theme().fontWeight)||500};--ls-leading:${Number(theme().lineHeight)||1.22};--ls-pad:${Number(theme().padding)||7}%;--ls-align:${esc(theme().textAlign||'center')};--ls-valign:${esc(theme().verticalAlign||'center')};color:${esc(theme().textColor||'#fff')};font-family:${esc(theme().fontFamily||DEMO_THEME.fontFamily)};`);});};
  const markThemeDirty=()=>{themeSaveState='UNSAVED CHANGES';const el=document.querySelector('#theme-save-status');if(el){el.textContent=themeSaveState;el.className='save-status dirty';}};
  document.querySelector('#load-theme')?.addEventListener('click',()=>{const id=document.querySelector('#theme-select')?.value;if(!id)return;themeEditing={id};themeSaveState='SAVED';render();});document.querySelectorAll('[data-apply-theme]').forEach(b=>b.addEventListener('click',async()=>{const id=editingTheme()?.id;if(!id)return;service.themeAssignments ||= {text:service.theme?.id||id,bible:service.theme?.id||id};if(b.dataset.applyTheme==='text'||b.dataset.applyTheme==='all')service.themeAssignments.text=id;if(b.dataset.applyTheme==='bible'||b.dataset.applyTheme==='all')service.themeAssignments.bible=id;if(b.dataset.applyTheme==='all'){const active=service.themes.find(x=>x.id===id);if(active)service.theme=active;}service.sequence=(Number(service.sequence)||0)+1;saveLocal();broadcast();themeSaveState='SAVED';render();}));
  document.querySelector('#new-theme')?.addEventListener('click',()=>{const raw=prompt('Name this theme:','New Theme');if(raw===null)return;const name=String(raw).trim()||'New Theme';const n={...structuredClone(DEMO_THEME),id:crypto.randomUUID(),name};service.themes.push(n);themeEditing={id:n.id};themeSaveState='UNSAVED CHANGES';render();requestAnimationFrame(()=>{const input=document.querySelector('#th-name');input?.focus();input?.select();});});
  document.querySelector('#rename-theme')?.addEventListener('click',async()=>{
    const edited=editingTheme();
    if(!edited)return;
    const raw=prompt('Rename theme:',edited.name||'Theme');
    if(raw===null)return;
    const name=String(raw).trim();
    if(!name)return alert('Theme name cannot be blank.');
    edited.name=name;
    markThemeDirty();
    const ok=await saveThemeSettings();
    if(!ok)return;
    themeSaveState='SAVED';
    render();
  });
  document.querySelector('#delete-theme')?.addEventListener('click',async()=>{
    if(service.themes.length<2)return;
    const id=editingTheme().id;
    const doomed=editingTheme();
    if(!confirm(`Delete the theme “${doomed.name||'Theme'}”?\n\nIf it is assigned to Songs or Bible Readings, that assignment will move to another remaining theme.`))return;
    const r=await fetch('/api/theme',{method:'DELETE',headers:{'content-type':'application/json','X-Live-Screen-Auth':auth},body:JSON.stringify({serviceId:service.id,themeId:id})});
    if(!r.ok){const msg=await r.text();alert('Could not delete theme: '+msg);return;}
    const data=await r.json().catch(()=>null);
    if(!data?.service){alert('Theme deletion returned no service.');return;}
    service=structuredClone(data.service);ensureService();
    themeEditing={id:service.theme?.id||service.themes[0]?.id};
    themeSaveState='SAVED';saveLocal();lastServerSequence=Number(service.sequence)||lastServerSequence;render();
  });
  document.querySelector('#save-theme')?.addEventListener('click',async()=>{
    const edited=structuredClone(editingTheme());
    const clearBackgroundImage=!!edited._clearBackgroundImage;
    delete edited._clearBackgroundImage;
    const idx=service.themes.findIndex(x=>x.id===edited.id);
    if(idx<0)return;
    // Save ONLY the theme. Do not send the entire service through the generic
    // service-save path: theme editing must not replace/normalise unrelated
    // service state or risk resolving the active theme from another copy.
    const r=await fetch('/api/theme',{method:'PUT',headers:{'content-type':'application/json','X-Live-Screen-Auth':auth},body:JSON.stringify({serviceId:service.id,theme:edited,clearBackgroundImage})});
    if(!r.ok){const msg=await r.text();alert('Could not save theme: '+msg);return;}
    const data=await r.json().catch(()=>null);
    if(!data?.service) { alert('Theme was not saved: the server returned no service.'); return; }
    service=structuredClone(data.service);
    ensureService();
    themeEditing={id:edited.id};
    themeSaveState='SAVED';
    saveLocal();
    render();
  });
  const bind=(id,key,out,parse=v=>v)=>document.querySelector(id)?.addEventListener('input',e=>{editingTheme()[key]=parse(e.target.value);if(out){const o=document.querySelector(out);if(o)o.textContent=e.target.value+(key==='fontSize'?'px':key==='padding'?'%':'');}markThemeDirty();refreshPreview();});
  bind('#th-name','name');
  ['th-color','th-bg'].forEach(id=>{
    const input=document.querySelector('#'+id),hex=document.querySelector('#'+id+'-value');
    const key=id==='th-color'?'textColor':'background';
    const validHex=v=>/^#[0-9a-fA-F]{6}$/.test(v);
    input?.addEventListener('input',()=>{if(hex)hex.value=input.value.toUpperCase();editingTheme()[key]=input.value;markThemeDirty();refreshPreview();});
    hex?.addEventListener('input',e=>{
      let v=e.target.value.trim().toUpperCase();
      if(v && v[0]!=='#')v='#'+v;
      if(validHex(v)){input.value=v.toLowerCase();editingTheme()[key]=v;markThemeDirty();refreshPreview();}
    });
    hex?.addEventListener('blur',()=>{if(!validHex(hex.value.trim()))hex.value=input?.value.toUpperCase()||'';else hex.value=hex.value.trim().toUpperCase();});
    if(hex&&input)hex.value=input.value.toUpperCase();
  });
  bind('#th-size','fontSize','#th-size-out',Number);bind('#th-weight','fontWeight','#th-weight-out',Number);bind('#th-leading','lineHeight','#th-leading-out',Number);bind('#th-pad','padding','#th-pad-out',Number);
  document.querySelector('#th-align')?.addEventListener('change',e=>{editingTheme().textAlign=e.target.value;markThemeDirty();refreshPreview();});document.querySelector('#th-valign')?.addEventListener('change',e=>{editingTheme().verticalAlign=e.target.value;markThemeDirty();refreshPreview();});document.querySelector('#th-font')?.addEventListener('change',e=>{editingTheme().fontFamily=e.target.value;markThemeDirty();refreshPreview();});
  document.querySelector('#th-image')?.addEventListener('change',async e=>{
    const f=e.target.files[0]; if(!f)return;
    const serviceId=service?.id;
    const themeId=editingTheme()?.id;
    try{
      const key=`themes/${crypto.randomUUID()}-${basename(f.name)}`; const url=await uploadMedia(key,f);
      if(service?.id!==serviceId)return;
      const target=service.themes.find(x=>x.id===themeId);
      if(!target)throw new Error('The selected theme is no longer available.');
      target.backgroundImage=String(url); target.backgroundImageKey=key; delete target._clearBackgroundImage;
      saveLocal(); markThemeDirty(); refreshPreview();
    }catch(err){alert(err.message);}
  });
  document.querySelector('#remove-th-image')?.addEventListener('click',()=>{
    const target=editingTheme();
    if(!target?.backgroundImage)return;
    if(!confirm('Remove this theme background image?'))return;
    target.backgroundImage=''; target.backgroundImageKey=''; target._clearBackgroundImage=true;
    if(service.theme?.id===target.id)service.theme=target;
    saveLocal(); markThemeDirty(); refreshPreview();
  });
  document.querySelectorAll('input[name="blank-mode"]').forEach(r=>r.addEventListener('change',e=>{service.blankMode=e.target.value;saveLocal();service.sequence=(Number(service.sequence)||0)+1;broadcast();render();}));
  document.querySelector('#blank-text')?.addEventListener('input',e=>{service.blankText=e.target.value;saveLocal();broadcast();});
  ['black','theme','image'].forEach(mode=>document.querySelector(`#blank-text-${mode}`)?.addEventListener('change',e=>{service.blankTextModes ||= {black:false,theme:true,image:false};service.blankTextModes[mode]=e.target.checked;saveLocal();service.sequence=(Number(service.sequence)||0)+1;broadcast();render();}));
  document.querySelector('#save-ccli')?.addEventListener('click',()=>{service.ccliLicense=String(document.querySelector('#ccli-license')?.value||'').trim();saveLocal();service.sequence=(Number(service.sequence)||0)+1;broadcast();const el=document.querySelector('#ccli-save-status');if(el){el.textContent='SAVED';el.className='save-status saved';}});
  document.querySelector('#ccli-license')?.addEventListener('input',()=>{const el=document.querySelector('#ccli-save-status');if(el){el.textContent='UNSAVED CHANGES';el.className='save-status dirty';}});
  document.querySelector('#blank-image')?.addEventListener('change',async e=>{
    const f=e.target.files[0]; if(!f)return;
    const serviceId=service?.id;
    try{
      const key=`blank/${crypto.randomUUID()}-${basename(f.name)}`; const url=await uploadMedia(key,f);
      if(service?.id!==serviceId)return;
      service.blankImage=String(url); service.blankImageKey=key; delete service._clearBlankImage;
      service.blankMode='image';
      saveLocal();
      const published=await saveBlankSettings();
      if(!published)return;
      render();
    }catch(err){alert(err.message);}
  });
  document.querySelector('#remove-blank-image')?.addEventListener('click',async()=>{
    if(!service.blankImage)return;
    if(!confirm('Remove the blank-screen background image?'))return;
    service.blankImage=''; service.blankImageKey=''; service._clearBlankImage=true;
    service.blankMode='black'; saveLocal();
    const published=await saveBlankSettings();
    if(published)render();
  });
}
function settingsOpen(){return !!document.querySelector('#settings-backdrop:not(.hidden)');}
function render(){ensureService();normaliseMediaKeys();if(authRole!=='admin'&&activePanel==='theme')activePanel='service';applyFavicon();document.querySelector('#app').innerHTML=role==='control'?controlView():viewerView();wire();}

async function authenticatePin(promptText='Enter the Live Screen PIN:'){const pin=prompt(promptText);if(pin===null)return false;const r=await fetch('/api/auth',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({pin})});if(!r.ok){alert('Incorrect PIN.');return false;}const data=await r.json();if(!data?.token||!data?.role){alert('Authentication failed: the server did not return a session token.');return false;}auth=String(data.token);authRole=String(data.role);sessionStorage.setItem('live-screen-auth',auth);sessionStorage.setItem('live-screen-auth-role',authRole);connect(true);render();return true;}
async function showSettings(){if(auth){if(authRole==='admin'){if(confirm('Administrator access is unlocked on this device. Lock the controller?')){sessionStorage.removeItem('live-screen-auth');sessionStorage.removeItem('live-screen-auth-role');auth='';authRole='';connect(true);render();}return;}const ok=await authenticatePin('Enter the Administrator PIN to edit settings and themes:');if(ok)showControllerSettings();return;}await authenticatePin('Enter the Operator PIN, or Administrator PIN for full access:');}
function normalizePath(s=''){return String(s).replaceAll('\\','/').replace(/^\.?\//,'').replace(/^.*[/:](?:servicemanager|servicefile)\//i,'');}
function basename(s=''){return String(s).split(/[\\/]/).pop();}
function zipEntries(zip){return Object.keys(zip).filter(k=>!k.endsWith('/'));}
function pathCandidates(value){const out=[];if(typeof value==='string')out.push(value);else if(value&&typeof value==='object'){if(Array.isArray(value.parts))out.push(value.parts.join('/'),value.parts[value.parts.length-1]);for(const k of ['path','file_path','filename','name','title','stored_filename'])if(typeof value[k]==='string')out.push(value[k]);}return out.filter(Boolean);}
function findZipMediaKey(zip,path='',hash=''){const keys=zipEntries(zip);const h=String(hash||'').toLowerCase().replace(/[^a-f0-9]/g,'');if(h){const exactRoot=keys.find(k=>!k.includes('/')&&basename(k).toLowerCase().startsWith(h+'.'));if(exactRoot)return exactRoot;const any=keys.find(k=>basename(k).toLowerCase().startsWith(h+'.')&&!k.toLowerCase().startsWith('thumbnails/'));if(any)return any;}const p=normalizePath(path).toLowerCase();if(p){const exact=keys.find(k=>normalizePath(k).toLowerCase()===p);if(exact)return exact;const suffix=keys.find(k=>normalizePath(k).toLowerCase().endsWith('/'+p));if(suffix)return suffix;const base=basename(p);const byBase=keys.find(k=>basename(k).toLowerCase()===base&&!k.toLowerCase().startsWith('thumbnails/'));if(byBase)return byBase;}return ''; }
function mimeFor(name=''){const ext=basename(name).split('.').pop().toLowerCase();return {mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',m4v:'video/mp4',ogv:'video/ogg',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml'}[ext]||'application/octet-stream';}
function textFrom(value){if(value==null)return'';if(typeof value==='string')return value.replace(/<br\s*\/?>(?=.)/gi,'\n').replace(/<[^>]+>/g,'').trim();if(Array.isArray(value))return value.map(textFrom).filter(Boolean).join('\n');if(typeof value==='object')return textFrom(value.text??value.title??value.raw_slide??value.html??value.lines??'');return String(value);}
function cleanOpenLPText(value){let s=textFrom(value);s=s.replace(/\{(?:st|su)\}\s*(\d{1,3})\s*\{\/(?:st|su)\}/gi,'$1');s=s.replace(/\{\/?(?:st|su)\}/gi,'');s=s.replace(/\s*\[(?:--+)\]\s*/g,'\n');s=s.replace(/(^|\n)\s*\n(?:\s*\n)+/g,'$1\n');return s.replace(/\r\n/g,'\n').replace(/\r/g,'\n').trim();}
function splitBibleText(text, wordsPerSlide=45){
  // Split by a configurable number of WORDS, not by verse. Verse numbers are
  // retained wherever a new verse begins on a slide. Verse numbers themselves
  // do not count toward the word limit.
  const target=Math.max(10,Math.min(200,Number(wordsPerSlide)||45));
  let s=textFrom(text).replace(/\n+Read full chapter.*$/i,'').trim();
  if(!s)return[];
  const markerRe=/\{(?:st|su)\}\s*(\d{1,3})\s*\{\/(?:st|su)\}/gi;
  const markers=[...s.matchAll(markerRe)];
  const parts=[];
  if(markers.length){
    for(let i=0;i<markers.length;i++){
      const n=markers[i][1];
      const start=markers[i].index+markers[i][0].length;
      const end=i+1<markers.length?markers[i+1].index:s.length;
      const body=cleanOpenLPText(s.slice(start,end)).replace(/^\s*Read full chapter.*$/i,'').trim();
      if(body)parts.push({verse:n,text:body});
    }
  } else {
    s=cleanOpenLPText(s);
    const matches=[...s.matchAll(/(?:^|\n)\s*(\d{1,3})\s+/g)];
    if(matches.length>=2){
      for(let i=0;i<matches.length;i++){
        const start=matches[i].index+(matches[i][0].length-(matches[i][0].match(/^\s*/)?.[0].length||0));
        const end=i+1<matches.length?matches[i+1].index:s.length;
        const part=s.slice(start,end).trim();
        if(part)parts.push({verse:matches[i][1],text:part.replace(/^\d{1,3}\s+/,'')});
      }
    }
    if(!parts.length)parts.push({verse:'',text:s});
  }
  const out=[];
  let lines=[], count=0;
  const pushSlide=()=>{if(lines.length){out.push({text:lines.map(x=>x.verse?`${x.verse} ${x.body}`:x.body).join(' '),verse:lines.map(x=>x.verse).filter(Boolean).join(',')});lines=[];count=0;}};
  for(const part of parts){
    const tokens=part.text.split(/\s+/).filter(Boolean);
    if(!tokens.length)continue;
    let pos=0;
    while(pos<tokens.length){
      // If a verse starts and the current slide already has substantial text,
      // prefer starting the new verse on the next slide rather than losing its number.
      if(part.verse && pos===0 && count>0 && count>=Math.max(1,target-8)) pushSlide();
      const remaining=target-count;
      const take=Math.min(remaining,tokens.length-pos);
      if(part.verse && pos===0)lines.push({verse:part.verse,body:tokens.slice(pos,pos+take).join(' ')});
      else lines.push({verse:'',body:tokens.slice(pos,pos+take).join(' ')});
      count+=take; pos+=take;
      if(count>=target)pushSlide();
    }
  }
  if(lines.length)pushSlide();
  return out.length?out.map(slide=>({text:slide.text,verse:slide.verse})):[{text:s}];
}
function dataArray(value){if(Array.isArray(value))return value;if(value&&typeof value==='object')return Object.values(value);if(typeof value==='string'){try{const p=JSON.parse(value);return Array.isArray(p)?p:(p&&typeof p==='object'?Object.values(p):[p]);}catch{return value.trim()?[value]:[];}}return[];}
function headerValue(h,...names){for(const n of names)if(h?.[n]!=null&&h[n]!=='')return h[n];return'';}
function extractMediaPath(h,data){const candidates=[...pathCandidates(headerValue(h,'media_file','media','file_path','path','filename','stored_filename','title')),...data.flatMap(d=>pathCandidates(d?.image??d?.path??d?.file_path??d?.filename??d?.file??d?.name??d?.title))];return candidates.find(x=>/\.(mp4|m4v|mov|webm|ogv|png|jpe?g|gif|webp|svg)$/i.test(x))||candidates.find(x=>x==='.'||x.includes('.'))||'';}
function itemKind(h,data){const name=String(headerValue(h,'name','plugin','type_name')).toLowerCase(),t=Number(h.type),path=extractMediaPath(h,data);if(name.includes('media')||name.includes('video')||t===3||/\.(mp4|m4v|mov|webm|ogv)$/i.test(path))return'video';if(name.includes('image')||t===2||/\.(png|jpe?g|gif|webp|svg)$/i.test(path))return'image';if(name.includes('bible'))return'bible';return'text';}
function extractSlides(data,h){const out=[];data.forEach((d,index)=>{const raw=d?.raw_slide??d?.text??d?.html??d?.lines;const text=cleanOpenLPText(raw??(typeof d==='string'?d:''));if(text)out.push({text,verseTag:d?.verseTag||d?.verse_tag||d?.tag||'',sourceDataIndex:index});});if(!out.length){for(const c of [h?.xml,h?.content,h?.slides,h?.data]){for(const d of dataArray(c)){const text=cleanOpenLPText(d);if(text)out.push({text});}if(out.length)break;}}return out;}
async function uploadMedia(key,file){if(!auth||authRole!=='admin')throw new Error('Administrator access is required to upload images.');const form=new FormData();form.append('key',key);form.append('file',file,file.name);const r=await fetch('/api/media',{method:'POST',headers:{'X-Live-Screen-Auth':auth},body:form});if(!r.ok)throw new Error('Media upload failed: '+await r.text());const data=await r.json();if(!data?.url)throw new Error('Media upload did not return an image URL.');return String(data.url);}
function preserveImportedSettings(previous, incoming){
  if(!previous||!incoming)return incoming;
  incoming.ccliLicense=String(previous.ccliLicense||'');
  incoming.themes=structuredClone(previous.themes||[previous.theme||DEMO_THEME]);
  incoming.theme=structuredClone(previous.theme||incoming.themes[0]||DEMO_THEME);
  incoming.themeAssignments=structuredClone(previous.themeAssignments||{text:incoming.theme.id,bible:incoming.theme.id});
  incoming.blankMode=previous.blankMode||'black';
  incoming.blankText=String(previous.blankText||'');
  incoming.blankTextModes=structuredClone(previous.blankTextModes||{black:false,theme:true,image:false});
  incoming.blankImage=String(previous.blankImage||'');
  incoming.blankImageKey=String(previous.blankImageKey||'');
  incoming.site=structuredClone(previous.site||DEMO_SITE);
  incoming.siteThemes=structuredClone(previous.siteThemes||[{id:'default-site',name:'Default Landing Page',site:structuredClone(previous.site||DEMO_SITE)}]);
  incoming.siteThemeId=String(previous.siteThemeId||incoming.siteThemes[0]?.id||'');
  return incoming;
}
async function importOpenLP(file){importing=true;importStatus='Starting import…';importStatusKind='working';render();try{const name=String(file?.name||'');if(!/\.(osz|oszl|zip|lss)$/i.test(name))throw new Error('Please choose an OpenLP service (.osz/.oszl) or Live Screen service (.lss) file.');if(role!=='control')throw new Error('Open the /control page to import a service.');if(authRole!=='admin')throw new Error('Administrator access is required to import a service.');if(/\.lss$/i.test(name)){importStatus='Reading Live Screen service…';render();const imported=JSON.parse(await file.text());if(imported?.format!=='live-screen-service'||(!imported.service&&!imported.liveScreen))throw new Error('This is not a valid Live Screen service export.');service=preserveImportedSettings(service,structuredClone(imported.liveScreen||imported.service));if(imported.openlpService)service.openlpMeta=structuredClone(imported.openlpService);if(service.openlpMeta?.entries){for(const item of service.items||[]){item.openlpEntry=structuredClone((service.openlpMeta.entries||[]).find((w,idx)=>w?.serviceitem?.header?.title===item.title && (item.openlpEntryIndex==null || item.openlpEntryIndex===idx))?.serviceitem||null);}}ensureService();saveLocal();importStatus='Publishing service…';importStatusKind='working';render();const published=await publish();if(!published)throw new Error('The service was imported locally but could not be published.');importStatus='IMPORT COMPLETE';importStatusKind='complete';importing=false;render();setTimeout(()=>{if(importStatus==='IMPORT COMPLETE'){importStatus='';importStatusKind='';render();}},3500);return;}importStatus='Reading OpenLP service…';render();const bytes=new Uint8Array(await file.arrayBuffer()),zip=unzipSync(bytes),osjName=zipEntries(zip).find(k=>k.toLowerCase().endsWith('.osj'));if(!osjName)throw new Error('No .osj service description found in this OpenLP service file.');const raw=JSON.parse(strFromU8(zip[osjName])),entries=Array.isArray(raw)?raw:(raw?.service_items||raw?.items||raw?.serviceitem?[raw]:Object.values(raw||{}));const items=[],mediaFiles=[];importStatus=`Reading ${entries.length} service components…`;render();for(const entry of entries){const si=entry?.serviceitem||entry;if(!si||typeof si!=='object'||!si.header)continue;const h=si.header||{},data=dataArray(si.data??entry.data??h.data),title=String(headerValue(h,'title','name','display_title')||'Untitled'),kind=itemKind(h,data);if(kind==='image'){const item={title,type:'image',themeId:null,autoPlay:Boolean(h.auto_play_slides_once||h.auto_play_slides_loop),loop:Boolean(h.auto_play_slides_loop),interval:Math.max(1,Number(h.timed_slide_interval)||7),slides:[]};for(const d of data){const imageObj=d?.image;const path=pathCandidates(imageObj)[0]||'';const hash=String(d?.file_hash||'');const key=findZipMediaKey(zip,path,hash);const originalKey=key||findZipMediaKey(zip,'',hash);const name=String(d?.title||basename(originalKey)||basename(path)||`Image ${item.slides.length+1}`);const slide={text:'',media:{name,src:'',openlpPath:originalKey,exportName:name}};item.slides.push(slide);if(originalKey)mediaFiles.push({key:originalKey,name:basename(originalKey),target:slide});}item.openlpEntry=structuredClone(si);item.openlpEntryIndex=entries.indexOf(entry);items.push(item);}else if(kind==='video'){const stored=String(headerValue(h,'stored_filename')||'');const hash=String(headerValue(h,'sha256_file_hash','file_hash')||data.find(d=>d?.file_hash)?.file_hash||'');const path=stored||extractMediaPath(h,data);const key=findZipMediaKey(zip,path,hash);const slide={text:'',media:{name:stored||path||key||title,src:'',duration:Number(h.media_length)||0,openlpPath:key||path,exportName:basename(key||stored||path||title)}};const item={title,type:'video',slides:[slide],themeId:null};if(key)mediaFiles.push({key,name:basename(key),target:slide});item.openlpEntry=structuredClone(si);item.openlpEntryIndex=entries.indexOf(entry);items.push(item);}else{const slides=extractSlides(data,h),sourceText=kind==='bible'?data.map(x=>x?.raw_slide??x?.text??'').filter(Boolean).join('\n'):'';const finalSlides=kind==='bible'?splitBibleText(sourceText,45):slides;const item={title,type:kind,themeId:null,slides:finalSlides.length?finalSlides:[{text:''}],sourceText:kind==='bible'?sourceText:undefined,wordsPerSlide:kind==='bible'?45:undefined}; if(kind==='bible'){ const firstValue=(...values)=>values.find(v=>v!=null&&v!=='')??''; const rawPassage=firstValue(h.reference,h.passage,h.passage_reference,h.passageReference,h.bible_reference,h.bibleReference,h.search,data.find(d=>d?.reference!=null)?.reference,data.find(d=>d?.passage!=null)?.passage,data.find(d=>d?.bible_reference!=null)?.bible_reference,data.find(d=>d?.bibleReference!=null)?.bibleReference,title); const rawVersion=firstValue(h.version,h.bible_version,h.bibleVersion,h.translation,h.bible_translation,h.bibleTranslation,data.find(d=>d?.version!=null)?.version,data.find(d=>d?.bible_version!=null)?.bible_version,data.find(d=>d?.bibleVersion!=null)?.bibleVersion,data.find(d=>d?.translation!=null)?.translation); item.bibleDetails={passage:String(rawPassage||''),version:String(rawVersion||'')}; } if(kind==='text'){ const rawAuthors=headerValue(h,'authors','author','written_by') || data.find(d=>d?.authors||d?.author)?.authors || data.find(d=>d?.author)?.author || ''; const copyright=headerValue(h,'copyright','copyright_info','copyrightInfo') || data.find(d=>d?.copyright)?.copyright || ''; const ccliNumber=headerValue(h,'ccli_number','ccliNumber','ccli') || data.find(d=>d?.ccli_number||d?.ccliNumber)?.ccli_number || data.find(d=>d?.ccliNumber)?.ccliNumber || ''; item.songDetails={title,authors:Array.isArray(rawAuthors)?rawAuthors.join(', '):String(rawAuthors||''),copyright:String(copyright||''),ccliNumber:String(ccliNumber||'')}; }if(kind==='text'&&slides.some(x=>x.verseTag)){item.verseBlocks=[];let block=null;for(const sl of slides){const tag=String(sl.verseTag||'').trim()||'SLIDE';if(!block||block.tag!==tag){block={id:crypto.randomUUID(),tag,slides:[]};item.verseBlocks.push(block);}const cloned=structuredClone(sl);cloned.sourceBlockId=block.id;block.slides.push(cloned);}const rawOrderValue=headerValue(h,'live_screen_verse_order','verseOrder','verse_order','verseorder','verse_order_list','verseOrderList');const rawOrder=Array.isArray(rawOrderValue)?rawOrderValue.join(' '):String(rawOrderValue||'').trim();if(rawOrder){const tokens=rawOrder.split(/\s+/).filter(Boolean);const byTag=new Map(item.verseBlocks.map(b=>[b.tag,b]));const ordered=tokens.filter(tag=>byTag.has(tag)).map(tag=>structuredClone(byTag.get(tag)));const used=new Set(tokens);const remaining=item.verseBlocks.filter(b=>!used.has(b.tag));item.verseBlocks=[...ordered,...remaining];item.slides=item.verseBlocks.flatMap(b=>b.slides.map(x=>structuredClone(x)));item.verseOrder=tokens;}else{item.verseOrder=item.verseBlocks.map(b=>b.tag);}}item.openlpEntry=structuredClone(si);item.openlpEntryIndex=entries.indexOf(entry);items.push(item);}}if(!items.length)throw new Error('The service contained no service items.');const id=crypto.randomUUID();const previousService=service?structuredClone(service):null;const importedService={id,title:file.name.replace(/\.(osz|oszl|zip)$/i,''),sequence:0,current:{item:0,slide:0,blank:false,startedAt:Date.now()},theme:structuredClone(DEMO_THEME),themes:[structuredClone(DEMO_THEME)],blankMode:'black',blankText:'',blankTextModes:{black:false,theme:true,image:false},blankImage:'',items,openlpMeta:{entries:structuredClone(raw),title:file.name.replace(/\.(osz|oszl|zip)$/i,'')},openlpSource:true};service=preserveImportedSettings(previousService,importedService);service.blankTextModes=service.blankTextModes||{black:false,theme:true,image:false};const uploaded=new Map();let mediaDone=0;importStatus=mediaFiles.length?`Uploading media 0 of ${mediaFiles.length}…`:'No media to upload';render();for(const m of mediaFiles){if(!m.key)continue;let url=uploaded.get(m.key);if(!url){const ext=basename(m.name).split('.').pop().toLowerCase(),key=`${id}/${crypto.randomUUID()}.${ext}`,blob=new File([zip[m.key]],m.name,{type:mimeFor(m.name)});url=await uploadMedia(key,blob);uploaded.set(m.key,url);}m.target.media.src=url;mediaDone++;importStatus=`Uploading media ${mediaDone} of ${mediaFiles.length}…`;render();}saveLocal();importStatus='Publishing service…';importStatusKind='working';render();const published=await publish();if(!published)throw new Error('The service was imported locally but could not be published.');importStatus='IMPORT COMPLETE';importStatusKind='complete';render();setTimeout(()=>{if(importStatus==='IMPORT COMPLETE'){importStatus='';importStatusKind='';render();}},3500);}catch(err){importStatus='IMPORT FAILED';importStatusKind='error';render();alert('Could not import this OpenLP service: '+err.message);}importing=false;render();}
function updateOpenLPFromItem(it){
  const entry=it?.openlpEntry;if(!entry)return;
  const h=entry.header||{};const data=Array.isArray(entry.data)?entry.data:[];
  if(it.type==='text'&&it.verseBlocks){
    const blocks=new Map(it.verseBlocks.map(b=>[b.id,b]));
    for(const sl of it.slides||[]){
      if(Number.isInteger(sl.sourceDataIndex)&&data[sl.sourceDataIndex]) data[sl.sourceDataIndex].raw_slide=sl.text||'';
    }
    const order=(it.verseOrder||it.verseBlocks.map(b=>b.tag)).join(' ');
    h.verseOrder=order;h.verse_order=order;h.live_screen_verse_order=order;
    entry.header=h;entry.data=data;
  }
}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function safeBase(){return String(service?.title||'live-screen-service').replace(/[^a-z0-9-_]+/gi,'-').replace(/^-+|-+$/g,'')||'live-screen-service';}
function buildOpenLPEntries(){ensureService();if(!service.openlpMeta?.entries&&!service.items.some(i=>i.openlpEntry))throw new Error('This service does not contain the original OpenLP service structure. Re-import the OpenLP service before exporting it.');const entries=structuredClone(service.openlpMeta?.entries||[]);const byTitle=new Map(service.items.map(i=>[String(i.title),i]));for(const wrapper of entries){const si=wrapper?.serviceitem;if(!si?.header)continue;const item=service.items.find(x=>x.openlpEntryIndex===entries.indexOf(wrapper))||service.items.find(x=>x.openlpEntry?.header?.title===si.header.title)||byTitle.get(String(si.header.title));if(!item)continue;const clone=item.openlpEntry?structuredClone(item.openlpEntry):si;if(item.openlpEntry?.data)clone.data=structuredClone(item.openlpEntry.data);updateOpenLPFromItem(item);const targetData=clone.data||[];const srcData=item.openlpEntry?.data||[];for(let i=0;i<targetData.length;i++)if(srcData[i]?.raw_slide!==undefined)targetData[i].raw_slide=srcData[i].raw_slide;const order=Array.isArray(item.verseOrder)&&item.verseOrder.length?item.verseOrder.join(' '):String(clone.header.live_screen_verse_order||clone.header.verseOrder||clone.header.verse_order||'');clone.header.verseOrder=order;clone.header.verse_order=order;clone.header.live_screen_verse_order=order;wrapper.serviceitem=clone;}return entries;}
async function exportOpenLP(){if(authRole!=='admin'){alert('Administrator PIN required to export an OpenLP service.');return;}try{const entries=buildOpenLPEntries();const files={'service_data.osj':strToU8(JSON.stringify(entries))};for(const item of service.items||[]){for(const sl of item.slides||[]){if(!sl.media?.src)continue;const name=sl.media.exportName||sl.media.name||'media';const key=sl.media.openlpPath||basename(name);try{const r=await fetch(sl.media.src);if(r.ok)files[key]=new Uint8Array(await r.arrayBuffer());}catch{}}}const blob=new Blob([zipSync(files,{level:6})],{type:'application/zip'});downloadBlob(blob,`${safeBase()}.osz`);}catch(err){alert('Could not export OpenLP service: '+err.message);}}
function closeSettingsForHistory(){document.querySelector('#settings-backdrop')?.classList.add('hidden');}
async function cleanUnusedMedia(){
  const button=document.querySelector('#clean-unused-media');
  if(!button||!auth||authRole!=='admin')return;
  if(!confirm('Delete all uploaded media that is not used by the current service or its retained recent-service history?\n\nThis cannot be undone.'))return;
  button.disabled=true;
  const original=button.textContent;
  button.textContent='CLEANING…';
  try{
    const r=await fetch('/api/media/cleanup',{method:'POST',headers:{'X-Live-Screen-Auth':auth}});
    const data=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(data.error||'Media cleanup failed.');
    alert(`Media cleanup complete.\n\nDeleted: ${Number(data.deleted)||0}\nRetained: ${Number(data.retained)||0}\nProtected as recent: ${Number(data.protectedRecent)||0}`);
  }catch(err){
    alert(err.message||'Media cleanup failed.');
  }finally{
    button.disabled=false;
    button.textContent=original;
  }
}

async function loadServiceHistory(){const box=document.querySelector('#service-history-list');if(!box||!auth||authRole!=='admin')return;try{const r=await fetch('/api/history',{headers:{'X-Live-Screen-Auth':auth}});if(!r.ok)throw new Error();const d=await r.json();if(!d.history?.length){box.innerHTML='<small>No previous services stored.</small>';return;}box.innerHTML=d.history.map((h,i)=>`<div class="history-row"><span><b>${esc(h.title||'Untitled service')}</b><small>${esc(h.savedAt?new Date(h.savedAt).toLocaleString(): 'Previous service')}</small></span><span class="history-actions"><button class="button secondary history-load" data-history-id="${esc(h.id)}">LOAD</button></span></div>`).join('');box.querySelectorAll('.history-load').forEach(b=>b.addEventListener('click',async()=>{const id=b.dataset.historyId;const r=await fetch('/api/history/'+encodeURIComponent(id),{headers:{'X-Live-Screen-Auth':auth}});if(!r.ok)return alert('Could not retrieve that service.');const d=await r.json();if(!confirm(`Load ${d.service.title||'this service'} as the current service?`))return;service=structuredClone(d.service);ensureService();saveLocal();await publish();activePanel='service';closeSettingsForHistory();render();}))}catch{box.innerHTML='<small>Recent services could not be loaded.</small>';}}
async function saveThemeSettings(){
  if(role!=='control'||!auth||!service)return false;
  const t=editingTheme();
  const r=await fetch('/api/theme',{method:'PUT',headers:{'content-type':'application/json','X-Live-Screen-Auth':auth},body:JSON.stringify({serviceId:service.id,theme:structuredClone(t)})});
  if(!r.ok){const msg=await r.text();alert('Could not save theme: '+msg);return false;}
  const data=await r.json().catch(()=>null); if(data?.service){service=structuredClone(data.service);ensureService();lastServerSequence=Number(service.sequence)||lastServerSequence;saveLocal();}
  return true;
}
async function saveSiteSettings(options={}){
  if(role!=='control'||!auth||!service)return false;
  const r=await fetch('/api/site',{method:'PUT',headers:{'content-type':'application/json','X-Live-Screen-Auth':auth},body:JSON.stringify({serviceId:service.id,site:structuredClone(service.site),siteThemes:structuredClone(service.siteThemes||[]),siteThemeId:service.siteThemeId||'',clearBackgroundImage:!!options.clearBackgroundImage})});
  if(!r.ok){const msg=await r.text();alert('Could not save website settings: '+msg);return false;}
  const data=await r.json().catch(()=>null); if(data?.service){service=structuredClone(data.service);ensureService();lastServerSequence=Number(service.sequence)||lastServerSequence;saveLocal();}
  return true;
}
async function saveBlankSettings(){
  if(role!=='control'||!auth||!service)return false;
  const clearBlankImage=!!service._clearBlankImage; delete service._clearBlankImage;
  const r=await fetch('/api/blank',{method:'PUT',headers:{'content-type':'application/json','X-Live-Screen-Auth':auth},body:JSON.stringify({serviceId:service.id,blankMode:service.blankMode,blankText:service.blankText,blankTextModes:structuredClone(service.blankTextModes||{}),blankImage:service.blankImage,blankImageKey:service.blankImageKey,clearBlankImage})});
  if(!r.ok){const msg=await r.text();alert('Could not save blank screen settings: '+msg);return false;}
  const data=await r.json().catch(()=>null); if(data?.service){service=structuredClone(data.service);ensureService();lastServerSequence=Number(service.sequence)||lastServerSequence;saveLocal();}
  return true;
}
async function publish(){if(role!=='control'||!auth||!service)return false;const outgoing=structuredClone(service);const r=await fetch('/api/service',{method:'PUT',headers:{'content-type':'application/json','X-Live-Screen-Auth':auth},body:JSON.stringify({service:outgoing})});if(!r.ok){const msg=await r.text();console.warn('Publish failed',msg);alert('Could not publish to Live Screen: '+msg);return false;}const data=await r.json().catch(()=>null);if(data?.service){service=structuredClone(data.service);ensureService();lastServerSequence=Number(service.sequence)||lastServerSequence;saveLocal();}return true;}
function connect(force=false){if(ws&&!force&&(ws.readyState===WebSocket.OPEN||ws.readyState===WebSocket.CONNECTING))return;if(force&&ws){try{ws.close();}catch{}}clearTimeout(reconnectTimer);const proto=location.protocol==='https:'?'wss':'ws',authQuery=role==='control'&&auth?`&auth=${encodeURIComponent(auth)}`:'';try{ws=new WebSocket(`${proto}://${location.host}/ws?service=live${authQuery}`);ws.onopen=()=>{connected=true;if(!settingsOpen())render();};ws.onmessage=e=>{try{const m=JSON.parse(e.data);if((m.type==='hello'||m.type==='state')&&m.service){const seq=Number(m.service.sequence)||0;const hasUnsavedAdminChanges=role==='control'&&authRole==='admin'&&(themeSaveState==='UNSAVED CHANGES'||siteSaveState==='UNSAVED CHANGES');if(role==='control'&&hasUnsavedAdminChanges)return;if(role==='viewer'||seq>lastServerSequence){service=structuredClone(m.service);lastServerSequence=seq;saveLocal();if(!settingsOpen())render();}}}catch(err){console.warn('Live Screen message error',err);}};ws.onclose=()=>{connected=false;if(!settingsOpen())render();reconnectTimer=setTimeout(()=>connect(),1500);};ws.onerror=()=>{connected=false;};}catch{connected=false;reconnectTimer=setTimeout(()=>connect(),2000);}}
loadControllerSettings();
if(auth && (!authRole || /^\d{3,}$/.test(auth))){auth='';authRole='';sessionStorage.removeItem('live-screen-auth');sessionStorage.removeItem('live-screen-auth-role');}
keepAwake=true;
service=loadLocal()||structuredClone(DEMO);
ensureService();applyFavicon();
render();
connect();
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')restoreWakeLock();});
window.addEventListener('pageshow',restoreWakeLock);
window.addEventListener('focus',()=>{if(role==='control'||role==='viewer')restoreWakeLock();});
if(role==='viewer')restoreWakeLock();
