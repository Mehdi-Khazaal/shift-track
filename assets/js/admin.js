// ══════════════════════════════
//  CONFIG
// ══════════════════════════════
// Served from localhost during development (e.g. Live Server on :5500), where
// the API runs locally on :3000. Any other host is production.
const API = ['localhost','127.0.0.1','[::1]'].includes(location.hostname)
  ? 'http://localhost:3000'
  : 'https://shift-track.duckdns.org';
let PP_ANCHOR = '2026-03-22'; // overwritten after login from /api/settings
const OT_THRESH = 40;

// Escape user/DB-supplied strings before inserting into innerHTML.
// Employee-submitted text (e.g. leave-request notes) renders in this admin
// panel, so unescaped input would be stored XSS running with admin privileges.
function escapeHtml(s){
  return String(s==null?'':s).replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}

// ══════════════════════════════
//  AUTH
// ══════════════════════════════
function getToken(){ return localStorage.getItem('st_admin_token'); }
function getUser(){ try{ return JSON.parse(localStorage.getItem('st_admin_user')||'null'); }catch(e){ return null; } }
function setAuth(t,u){ localStorage.setItem('st_admin_token',t); localStorage.setItem('st_admin_user',JSON.stringify(u)); }
function clearAuth(){ localStorage.removeItem('st_admin_token'); localStorage.removeItem('st_admin_user'); }

async function apiFetch(path,opts={}){
  const token=getToken();
  const res=await fetch(API+path,{
    ...opts,
    headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(opts.headers||{})},
    body:opts.body?JSON.stringify(opts.body):undefined
  });
  const data=await res.json();
  if(res.status===401||res.status===403){ doLogout(); return null; }
  return data;
}

async function doLogin(e){
  // The login is a real <form>, so guard against native submit/navigation.
  if(e && typeof e.preventDefault==='function') e.preventDefault();
  const email=document.getElementById('l-email').value.trim();
  const pass=document.getElementById('l-pass').value;
  const errEl=document.getElementById('login-err');
  const btn=document.getElementById('l-btn');
  if(!email||!pass){ errEl.textContent='Enter email and password'; errEl.style.display='block'; return; }
  btn.textContent='Signing in…'; btn.disabled=true; errEl.style.display='none';
  try{
    const data=await apiFetch('/api/auth/login',{method:'POST',body:{email,password:pass}});
    if(!data?.ok){ errEl.textContent=data?.error||'Invalid credentials'; errEl.style.display='block'; btn.textContent='Sign in as Admin'; btn.disabled=false; return; }
    if(data.user.role!=='admin'){ errEl.textContent='This account does not have admin access.'; errEl.style.display='block'; btn.textContent='Sign in as Admin'; btn.disabled=false; return; }
    setAuth(data.token,data.user);
    await saveCredential(email,pass);
    enterApp(data.user);
  }catch(e){
    errEl.textContent='Could not connect. Try again.'; errEl.style.display='block'; btn.textContent='Sign in as Admin'; btn.disabled=false;
  }
}

// Ask the browser / OS password manager to save the admin login (see index.js).
async function saveCredential(email,password){
  try{
    if('PasswordCredential' in window && navigator.credentials?.store){
      const cred=new window.PasswordCredential({ id:email, password, name:email });
      await navigator.credentials.store(cred);
    }
  }catch(_){ /* unsupported or user declined — non-fatal */ }
}

function doLogout(){
  clearAuth();
  document.getElementById('app').classList.remove('visible');
  document.getElementById('login-screen').classList.remove('hidden');
  document.getElementById('l-btn').textContent='Sign in as Admin';
  document.getElementById('l-btn').disabled=false;
}

function enterApp(user){
  document.getElementById('login-screen').classList.add('hidden');
  document.getElementById('app').classList.add('visible');
  document.getElementById('top-user').textContent=user.email;
  loadAll();
}

// Boot
(function(){
  const t=getToken(),u=getUser();
  if(t&&u&&u.role==='admin') enterApp(u);
})();

// ══════════════════════════════
//  TABS
// ══════════════════════════════
const TAB_TITLES = {
  command:'Command center', actions:'Needs you', now:'Live', staffing:'Coverage', openshifts:'Open shifts',
  swaps:'Swaps', users:'People', leave:'Leave', overview:'Payroll', locations:'Houses & regions',
};
// Tabs that keep themselves up to date (redrawn every minute, data every 5).
const LIVE_TABS = new Set(['command','actions','now']);
const isActive = name => !!document.getElementById('panel-'+name)?.classList.contains('active');

// `el` is ignored; old callers still pass the tab they clicked.
function switchTab(name, el){
  if(name === 'notify'){
    switchTab('overview');
    const card=document.getElementById('overview-notify-card');
    if(card){ card.open=true; card.scrollIntoView({ behavior:'smooth', block:'start' }); }
    return;
  }
  const panel=document.getElementById('panel-'+name);
  if(!panel) return;
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('active'));
  panel.classList.add('active');
  // The sidebar and the phone bottom bar both light up. A tab that only lives
  // in the phone's "More" sheet lights up More.
  document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active', b.dataset.tab===name));
  if(!document.querySelector(`.wr-bottom [data-tab="${name}"]`)) document.querySelector('.wr-tab-more')?.classList.add('active');
  closeMoreMenu(); closeNewMenu();
  const title=document.getElementById('wr-title');
  if(title) title.textContent=TAB_TITLES[name]||'';
  window.scrollTo(0,0);
  if(LIVE_TABS.has(name)){ renderLive(); startNowTimers(); } else stopNowTimers();
  if(name==='staffing')    renderStaffing();
  if(name==='openshifts')  { populateOsForm(); loadOpenShifts(); }
  if(name==='swaps')       loadAdminSwaps();
  if(name==='leave')       loadLeavePanel();
}

// ══════════════════════════════
//  DATA
// ══════════════════════════════
let allUsers=[], allShifts={}, allSchedules={}, allLocs=[], allRegions=[], allSuppressed={}, allCallOffs={}, openShiftsPendingCount=0;

async function loadAll(){
  showToast('Loading data…');
  try{
    // These six are independent, so they go out together rather than as three
    // parallel requests followed by three sequential round trips.
    const [usersRes,locsRes,regsRes,settingsRes,suppRes,leaveRes]=await Promise.all([
      apiFetch('/api/admin/users'),
      apiFetch('/api/locations'),
      apiFetch('/api/regions'),
      apiFetch('/api/settings'),
      apiFetch('/api/admin/suppressed-dates'),
      apiFetch('/api/leave/admin/requests?status=approved')
    ]);
    if(usersRes?.ok) allUsers=usersRes.users;
    if(locsRes?.ok)  allLocs=locsRes.locations;
    if(regsRes?.ok)  allRegions=regsRes.regions;

    // Keep admin's pay-period anchor in sync with their personal settings
    if(settingsRes?.ok && settingsRes.settings?.pp_anchor)
      PP_ANCHOR = settingsRes.settings.pp_anchor.slice(0,10);

    setSuppressed(suppRes);
    setCallOffs(leaveRes);

    // Everyone's shifts and schedules in one request (it used to be two per
    // employee), alongside open shifts, pending leave and swaps.
    await Promise.all([loadAllShiftsAndSchedules(), loadCommandExtras()]);

    renderOverview();
    renderUsers();
    renderLocs();
    renderManageUsers();
    nowLastData=Date.now();
    renderNow();
    renderCommand();
    if([...LIVE_TABS].some(isActive)) startNowTimers();
    showToast('Ready ✓');
    loadTravelStatus();
  }catch(e){
    showToast('Failed to load data',true);
  }
  renderStaffing();
  toggleBcFilter(); // populate filter dropdown with fresh loc data
  initOverviewNotifyCard();
  adminInitRipples();
  refreshLeavePendingBadge();
}

// Open shifts, leave waiting for a decision, and swaps: what the Command
// center's action queue needs beyond the schedule. Keeps the old copy of any
// answer that fails. True when all three came back.
let allOpenShifts=[], cmdPendingLeave=[], cmdSwaps=[];
async function loadCommandExtras(){
  const [osRes, plRes, swRes] = await Promise.all([
    apiFetch('/api/open-shifts/admin').catch(()=>null),
    apiFetch('/api/leave/admin/requests?status=pending').catch(()=>null),
    apiFetch('/api/admin/swaps').catch(()=>null),
  ]);
  if(osRes?.ok){ allOpenShifts=osRes.shifts; openShiftsPendingCount=osRes.shifts.filter(s=>s.status==='open').length; }
  if(plRes?.ok) cmdPendingLeave=plRes.requests;
  if(swRes?.ok) cmdSwaps=swRes.swaps;
  return !!(osRes?.ok && plRes?.ok && swRes?.ok);
}

// Fills allShifts / allSchedules for every user from GET
// /api/admin/shifts-and-schedules. If that answer is missing (the web app can
// update a few minutes before the server does), falls back to the old way:
// two requests per employee.
async function loadAllShiftsAndSchedules(){
  let bulk=null;
  try{ bulk=await apiFetch('/api/admin/shifts-and-schedules'); }catch(e){ bulk=null; }
  if(bulk?.ok && bulk.shifts && bulk.schedules){
    allShifts={}; allSchedules={};
    for(const u of allUsers){
      allShifts[u.id]    = (bulk.shifts[u.id]||[]).map(normalizeShift);
      allSchedules[u.id] = (bulk.schedules[u.id]||[]).map(normalizeBase);
    }
    return;
  }
  await Promise.all(allUsers.map(async u=>{
    const [sr,scr]=await Promise.all([
      apiFetch(`/api/admin/users/${u.id}/shifts`),
      apiFetch(`/api/admin/users/${u.id}/schedule`)
    ]);
    if(sr?.ok)  allShifts[u.id]   = sr.shifts.map(normalizeShift);
    if(scr?.ok) allSchedules[u.id]= scr.schedule.map(normalizeBase);
  }));
}

// ══════════════════════════════
//  NOW: who is on shift right now, as a list and a map
//  (rules in assets/js/now-view.js). Re-drawn every minute while the tab is
//  open; the shifts, cancelled dates and leave are re-fetched every 5 minutes.
// ══════════════════════════════
let nowView='list', nowSearch='', nowTick=null, nowLastData=0;
// One of these per house map (Live tab, Command center).
const nowMapState = { el:'now-map', panel:'panel-now',     map:null, markers:{}, fitted:false };
const cmdMapState = { el:'cmd-map', panel:'panel-command', map:null, markers:{}, fitted:false };

function nowModel(){
  return NowView.build({
    now:new Date(), users:allUsers, locations:allLocs,
    shiftsByUser:allShifts, basesByUser:allSchedules,
    suppressedByUser:allSuppressed, leaveByUser:allCallOffs, payWeekOf,
  });
}

// "15:00" -> "3:00 PM"
function nowTime12(t){
  const [h,m]=t.split(':').map(Number);
  return `${h%12||12}:${String(m).padStart(2,'0')} ${h<12?'AM':'PM'}`;
}
// An absolute minute as "3:00 PM", "tomorrow 10:00 AM" or "Mon 10:00 AM".
function nowWhen(abs, nowAbs){
  const c=NowView.clockOf(abs, nowAbs);
  const t=nowTime12(c.time);
  if(c.dayOffset===0) return t;
  if(c.dayOffset===1) return `tomorrow ${t}`;
  if(c.dayOffset===-1) return `yesterday ${t}`;
  const d=new Date(); d.setDate(d.getDate()+c.dayOffset);
  return `${d.toLocaleDateString('en-US',{weekday:'short'})} ${t}`;
}
const nowName = u => escapeHtml(u.name || (u.email||'').split('@')[0]);
const nowPos  = u => u.position ? `<span class="badge ${POSITIONS.includes(u.position)?u.position.toLowerCase():'pos'}">${escapeHtml(u.position)}</span>` : '';

function nowHouseHTML(h, nowAbs){
  const loc=h.location;
  const people=h.onNow.map(p=>`<div class="now-person">
      <span class="now-pname">${nowName(p.user)}</span>${nowPos(p.user)}
      <span class="now-until">until ${nowWhen(p.endAbs, nowAbs)}</span>
    </div>`).join('');
  const soon=h.soon.length
    ? `<div class="now-soon">Next: ${h.soon.map(p=>`${nowName(p.user)} at ${nowWhen(p.startAbs, nowAbs)}`).join(' · ')}</div>`
    : '';
  const state = h.status==='on' ? `${h.onNow.length} on` : h.status==='empty' ? 'Empty' : '';
  // Status classes are prefixed "is-": the admin page already has a global
  // .empty style (for "nothing here" messages) that would otherwise apply.
  return `<div class="now-house is-${h.status}" onclick="focusNowHouse('${loc.id}')">
    <div class="now-house-hd">
      <i class="now-dot is-${h.status}"></i>
      <span class="now-house-name">${escapeHtml(loc.name)}</span>
      ${state?`<span class="now-state is-${h.status}">${state}</span>`:''}
    </div>
    ${people || (h.status==='empty' ? '<div class="now-nobody">Nobody on shift right now</div>' : '')}
    ${soon}
  </div>`;
}

function renderNow(){
  const panel=document.getElementById('panel-now');
  if(!panel || typeof NowView==='undefined') return;
  const m=nowModel();
  const c=m.counts;
  document.getElementById('now-sub').textContent=
    `${new Date().toLocaleDateString('en-US',{weekday:'long',month:'short',day:'numeric'})} · updated ${new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})}`;
  document.getElementById('now-stats').innerHTML=`
    <div class="now-stat is-on"><b>${c.people}</b><span>on shift</span></div>
    <div class="now-stat"><b>${c.housesOn}</b><span>houses staffed</span></div>
    <div class="now-stat ${c.empty?'is-empty':''}"><b>${c.empty}</b><span>empty</span></div>
    <div class="now-stat"><b>${c.soon}</b><span>starting soon</span></div>`;

  // Regions in name order, "No region" last. Inside each, empty houses first
  // so gaps can't be missed, then staffed ones by name.
  const shown=m.houses.filter(h=>NowView.matches(h, nowSearch));
  const searching=!!nowSearch.trim();
  const regionName=id=>allRegions.find(r=>r.id===id)?.name;
  const groups=new Map();
  for(const h of shown){
    if(h.status==='other' && !searching) continue;
    const key=regionName(h.location.region_id) ? h.location.region_id : '';
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  const order=[...groups.keys()].sort((a,b)=>(a===''?1:0)-(b===''?1:0) || String(regionName(a)).localeCompare(String(regionName(b))));
  const rank={empty:0,on:1,other:2};
  let html=order.map(key=>{
    const hs=groups.get(key).sort((a,b)=>rank[a.status]-rank[b.status] || a.location.name.localeCompare(b.location.name));
    const on=hs.filter(h=>h.status==='on').length, empty=hs.filter(h=>h.status==='empty').length;
    return `<section class="now-region">
      <div class="now-region-hd"><span>${escapeHtml(regionName(key)||'No region')}</span>
        <span class="now-region-count">${on} staffed${empty?` · <b class="red">${empty} empty</b>`:''}</span></div>
      <div class="now-houses">${hs.map(h=>nowHouseHTML(h, m.nowAbs)).join('')}</div>
    </section>`;
  }).join('');
  const others=m.houses.filter(h=>h.status==='other');
  if(!searching && others.length){
    html+=`<details class="now-others"><summary>Other houses (${others.length}) · no app staff scheduled</summary>
      <div class="now-others-list">${others.sort((a,b)=>a.location.name.localeCompare(b.location.name))
        .map(h=>`<span onclick="focusNowHouse('${h.location.id}')">${escapeHtml(h.location.name)}</span>`).join('')}</div></details>`;
  }
  if(!html) html=`<div class="empty" style="padding:32px">${searching?'No house or person matches that search.':'Nobody is scheduled right now.'}</div>`;
  // Every empty house at the very top, whatever region it is in, so a gap is
  // the first thing on the page.
  const emptyNow=m.houses.filter(h=>h.status==='empty').sort((a,b)=>a.location.name.localeCompare(b.location.name));
  if(!searching && emptyNow.length){
    html=`<div class="now-alert"><b>${emptyNow.length} empty right now:</b> ${emptyNow
      .map(h=>`<span onclick="focusNowHouse('${h.location.id}')">${escapeHtml(h.location.name)}</span>`).join('')}</div>`+html;
  }
  document.getElementById('now-list').innerHTML=html;
  updateHouseMap(nowMapState, m);
}

// The Live tab's search box and the top bar's FIND box share one search.
function onNowSearch(v){
  nowSearch=v;
  const top=document.getElementById('wr-find');
  if(top && top.value!==v) top.value=v;
  renderLive();
}
function onFind(v){
  const box=document.getElementById('now-search');
  if(box && box.value!==v) box.value=v;
  if(![...LIVE_TABS].some(isActive)) switchTab('now');
  onNowSearch(v);
}

async function setNowView(v){
  nowView=v;
  document.getElementById('now-layout').dataset.view=v;
  document.querySelectorAll('.now-vbtn').forEach(b=>b.classList.toggle('active', b.dataset.v===v));
  if(v==='map') await updateHouseMap(nowMapState, nowModel());
}

async function refreshNow(btn){
  if(btn){ btn.disabled=true; }
  try{ await refreshNowData(); } finally { if(btn) btn.disabled=false; }
}

// Re-fetch what the live tabs depend on: the schedule, cancelled dates and
// approved leave; on the Command center also open shifts, pending leave and
// swaps.
async function refreshNowData(){
  const onCommand = isActive('command') || isActive('actions');
  const [suppRes, leaveRes, , extrasOk] = await Promise.all([
    apiFetch('/api/admin/suppressed-dates').catch(()=>null),
    apiFetch('/api/leave/admin/requests?status=approved').catch(()=>null),
    loadAllShiftsAndSchedules(),
    onCommand ? loadCommandExtras().catch(()=>false) : true,
  ]);
  // Keep what we had if an answer failed: wiping the cancelled dates or the
  // leave would show people on leave as on shift until the next refresh.
  if(suppRes?.ok) setSuppressed(suppRes);
  if(leaveRes?.ok) setCallOffs(leaveRes);
  if(suppRes?.ok && leaveRes?.ok && extrasOk) nowLastData=Date.now();
  renderLive();
}

// Redraw whichever live tab is showing (the Command center also refreshes the
// counts in the menu, so it is drawn even when hidden).
function renderLive(){
  if(isActive('now')) renderNow();
  renderCommand();
}

function startNowTimers(){
  stopNowTimers();
  nowLastData=nowLastData||Date.now();
  nowTick=setInterval(()=>{
    if(document.hidden) return;
    if(Date.now()-nowLastData > 5*60*1000) refreshNowData().catch(()=>renderLive());
    else renderLive();
  }, 60*1000);
}
function stopNowTimers(){ if(nowTick){ clearInterval(nowTick); nowTick=null; } }
document.addEventListener('visibilitychange',()=>{
  // Coming back to a tab left open for a while: bring it up to date at once.
  if(!document.hidden && nowTick && Date.now()-nowLastData > 60*1000) refreshNowData().catch(()=>renderLive());
});

// ── House maps: a pin per house with a map point, coloured by who's on now ──
const houseMapVisible = st => {
  const el=document.getElementById(st.el);
  return !!el && el.offsetParent!==null && !!document.getElementById(st.panel)?.classList.contains('active');
};

function nowPinIcon(h){
  const n=h.onNow.length;
  return L.divIcon({ className:'now-pin', iconSize:[28,28], iconAnchor:[14,14],
    html:`<span class="now-pin-dot is-${h.status}">${h.status==='on'?n:h.status==='empty'?'!':''}</span>` });
}

function nowPopupHTML(h, nowAbs){
  const loc=h.location;
  const region=allRegions.find(r=>r.id===loc.region_id)?.name;
  const people=h.onNow.length
    ? h.onNow.map(p=>`<div class="now-pop-person"><b>${nowName(p.user)}</b> ${nowPos(p.user)}<span>until ${nowWhen(p.endAbs, nowAbs)}</span></div>`).join('')
    : `<div class="now-pop-none">${h.status==='empty'?'Nobody on shift right now':'No app staff scheduled'}</div>`;
  const soon=h.soon.length ? `<div class="now-pop-soon">Next: ${h.soon.map(p=>`${nowName(p.user)} at ${nowWhen(p.startAbs, nowAbs)}`).join(' · ')}</div>` : '';
  const addr=loc.address ? `<button class="now-pop-link" data-addr="${escapeHtml(loc.address)}" onclick="openMapAddress(this.dataset.addr)">📍 ${escapeHtml(loc.address)}</button>` : '';
  const phone=loc.phone ? `<a class="now-pop-link" href="tel:${escapeHtml(loc.phone)}">📞 ${escapeHtml(loc.phone)}</a>` : '';
  return `<div class="now-pop"><div class="now-pop-title">${escapeHtml(loc.name)}</div>
    ${region?`<div class="now-pop-region">${escapeHtml(region)}</div>`:''}${people}${soon}${addr}${phone}</div>`;
}

async function updateHouseMap(st, m){
  if(!houseMapVisible(st)) return;
  try{ await loadLeaflet(); }catch(e){ document.getElementById(st.el).innerHTML='<div class="empty" style="padding:32px">The map could not load.</div>'; return; }
  if(!st.map){
    st.map=L.map(st.el,{ zoomControl:true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{ maxZoom:19, attribution:'© OpenStreetMap contributors' }).addTo(st.map);
  }
  st.map.invalidateSize();
  const seen=new Set();
  const pts=[];
  for(const h of m.houses){
    const loc=h.location;
    if(loc.lat==null || loc.lng==null) continue;
    const ll=[Number(loc.lat), Number(loc.lng)];
    pts.push(ll); seen.add(loc.id);
    let mk=st.markers[loc.id];
    if(!mk){
      mk=st.markers[loc.id]=L.marker(ll,{ icon:nowPinIcon(h), riseOnHover:true }).addTo(st.map);
      mk.bindTooltip(escapeHtml(loc.name),{ direction:'top', offset:[0,-12] });
      mk.bindPopup('',{ maxWidth:260 });
    } else {
      mk.setLatLng(ll);
      mk.setIcon(nowPinIcon(h));
    }
    mk.setZIndexOffset(h.status==='empty'?1000:h.status==='on'?500:0);
    mk.setPopupContent(nowPopupHTML(h, m.nowAbs));
  }
  for(const id of Object.keys(st.markers)){
    if(!seen.has(id)){ st.markers[id].remove(); delete st.markers[id]; }
  }
  if(!st.fitted && pts.length){
    st.map.fitBounds(pts,{ padding:[30,30], maxZoom:13 });
    st.fitted=true;
  }
}

// Centre a map on one house and open its card.
function focusHouseOn(st, id){
  const mk=st.markers[id];
  if(!mk || !st.map){ showToast('That house has no map pin yet'); return; }
  st.map.setView(mk.getLatLng(), Math.max(st.map.getZoom(), 14));
  mk.openPopup();
}

// Tapping a house in the list shows it on the map (switching to the map on phones).
// Waits for the map and its pins (the map library loads on first use).
async function focusNowHouse(id){
  if(document.getElementById('now-layout').dataset.view!=='map' && window.matchMedia('(max-width:980px)').matches) await setNowView('map');
  else await updateHouseMap(nowMapState, nowModel());
  focusHouseOn(nowMapState, id);
}

// ── Phone "More" sheet and the "+ New" menu ──
function toggleMoreMenu(e){
  if(e) e.stopPropagation();
  const m=document.getElementById('more-menu');
  m.hidden=!m.hidden;
  document.querySelector('.wr-tab-more')?.setAttribute('aria-expanded', String(!m.hidden));
}
function closeMoreMenu(){
  const m=document.getElementById('more-menu'); if(m) m.hidden=true;
  document.querySelector('.wr-tab-more')?.setAttribute('aria-expanded','false');
}
function moreGo(name){ closeMoreMenu(); switchTab(name); }

function toggleNewMenu(e){
  if(e) e.stopPropagation();
  const m=document.getElementById('wr-new-menu');
  m.hidden=!m.hidden;
  document.getElementById('wr-new-btn')?.setAttribute('aria-expanded', String(!m.hidden));
}
function closeNewMenu(){
  const m=document.getElementById('wr-new-menu'); if(m) m.hidden=true;
  document.getElementById('wr-new-btn')?.setAttribute('aria-expanded','false');
}
// "+ New": open the form that makes it.
function newGo(kind){
  closeNewMenu();
  const focus=(id)=>setTimeout(()=>{ const el=document.getElementById(id); if(el){ el.scrollIntoView({behavior:'smooth',block:'center'}); el.focus({preventScroll:true}); } },60);
  if(kind==='openshift'){ switchTab('openshifts'); focus('os-location'); }
  else if(kind==='calloff'){ switchTab('leave'); focus('co-user'); }
  else if(kind==='announcement') switchTab('notify');
  else if(kind==='house'){ switchTab('locations'); openLocModal(); }
  else if(kind==='account'){ switchTab('users'); focus('new-name'); }
}

document.addEventListener('click',e=>{
  if(!e.target.closest('#more-menu') && !e.target.closest('.wr-tab-more')) closeMoreMenu();
  if(!e.target.closest('.wr-new')) closeNewMenu();
});
document.addEventListener('keydown',e=>{ if(e.key==='Escape'){ closeMoreMenu(); closeNewMenu(); } });

// ══════════════════════════════
//  COMMAND CENTER: the first screen. Six big numbers, the empty-houses bar,
//  the live board and map, 7-day coverage, the action queue and data health.
//  The numbers come from now-view.js and command-view.js; this part only
//  draws them. Every name from the database goes through escapeHtml.
// ══════════════════════════════

// Minutes after midnight (any absolute minute works) -> "2 PM", "10:30 PM".
function cmdHM(min){
  const m=((min%1440)+1440)%1440, h=Math.floor(m/60), mm=m%60;
  return `${h%12||12}${mm?':'+String(mm).padStart(2,'0'):''} ${h<12?'AM':'PM'}`;
}
// An absolute minute as "11 PM", "8 AM tmrw" or "Mon 8 AM".
function cmdWhen(abs, nowAbs){
  const c=NowView.clockOf(abs, nowAbs);
  const [h,m]=c.time.split(':').map(Number);
  const t=cmdHM(h*60+m);
  if(c.dayOffset===0) return t;
  if(c.dayOffset===1) return `${t} tmrw`;
  if(c.dayOffset===-1) return `${t} yest.`;
  const d=new Date(); d.setDate(d.getDate()+c.dayOffset);
  return `${d.toLocaleDateString('en-US',{weekday:'short'})} ${t}`;
}
// A length of time in minutes -> "39m", "2h 10m", "3d".
function cmdDur(min){
  min=Math.max(0, Math.round(min));
  if(min<60) return `${min}m`;
  if(min<48*60){ const h=Math.floor(min/60), m=min%60; return m?`${h}h ${m}m`:`${h}h`; }
  return `${Math.round(min/1440)}d`;
}
const cmdT2M = t => { const [h,m]=String(t||'0:0').split(':').map(Number); return h*60+(m||0); };
const cmdDateLabel = d => new Date(String(d).slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
const cmdDayShort = d => new Date(String(d).slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',day:'numeric'}).toUpperCase();
const cmdDateOfAbs = abs => new Date(Math.floor(abs/1440)*86400000).toISOString().slice(0,10);
const cmdLocName = id => allLocs.find(l=>l.id===id)?.name || 'House';
const cmdListShort = (names, n) => names.slice(0,n).join(' · ')+(names.length>n?` +${names.length-n}`:'');
const cmdByName = (a,b) => String(a.location.name).localeCompare(String(b.location.name));

// People scheduled past the overtime line this pay week (Sunday to Saturday):
// hours already worked plus hours still scheduled, after call-offs.
function overtimeRisk(){
  const sun=PayEngine.weekSundayOf(PayEngine.ymd(new Date()));
  const ymds=Array.from({length:7},(_,i)=>PayEngine.addDays(sun,i));
  const out=[];
  for(const u of allUsers){
    if(u.is_active===false || u.role==='admin') continue;
    const prepared=preparedSegmentsForUser(allShifts[u.id]||[], allSchedules[u.id]||[], ymds, u.id);
    const r=PayEngine.computePay(prepared.filter(s=>s.payWeek===sun), payOptionsFor(u.id));
    if(r.totalOt>0) out.push({ user:u, hours:r.totalHrs, ot:r.totalOt });
  }
  return out.sort((a,b)=>b.hours-a.hours);
}

// A fault in the Command center must never stop the rest of the admin from
// loading or refreshing, so it is drawn inside a try.
function renderCommand(){
  try{ drawCommand(); }
  catch(e){ console.error('Command center:', e); }
}
function drawCommand(){
  if(typeof CommandView==='undefined' || typeof NowView==='undefined') return;
  const opts={ now:new Date(), users:allUsers, locations:allLocs, regions:allRegions,
    shiftsByUser:allShifts, basesByUser:allSchedules, suppressedByUser:allSuppressed,
    leaveByUser:allCallOffs, payWeekOf, openShifts:allOpenShifts };
  const m=NowView.build(opts);
  const cov=CommandView.coverage(opts);
  const ot=overtimeRisk();
  const queue=CommandView.queue({ ...opts, coverage:cov, pendingLeave:cmdPendingLeave, swaps:cmdSwaps, otRisk:ot });
  const health=CommandView.health(opts);
  const needs=queue.filter(i=>i.kind!=='swap');   // swaps are for information only
  updateTopBar();
  updateNavCounts(m, cov, needs, health);
  if(isActive('command')){
    renderCmdKpis(m, ot, needs);
    renderCmdAlert(m);
    renderCmdBoard(m);
    renderCmdCoverage(cov);
    document.getElementById('cmd-queue').innerHTML=cmdQueueHTML(queue, 7, m.nowAbs);
    document.getElementById('cmd-q-sum').textContent=needs.length?`${needs.length} waiting · most urgent first`:'nothing waiting';
    renderCmdHealth(health);
    updateHouseMap(cmdMapState, m);
  }
  if(isActive('actions')){
    document.getElementById('act-queue').innerHTML=cmdQueueHTML(queue, 0, m.nowAbs);
    document.getElementById('act-sub').textContent=needs.length?`${needs.length} waiting · most urgent first`:'Nothing needs you right now';
  }
}

function renderCmdKpis(m, ot, needs){
  const c=m.counts, tracked=m.houses.filter(h=>h.status!=='other').length;
  const empties=m.houses.filter(h=>h.status==='empty').sort(cmdByName).map(h=>h.location.name);
  const soonStarts=m.houses.flatMap(h=>h.soon.map(p=>p.startAbs));
  const kinds={cover:'to cover',open:'open shift',leave:'leave',ot:'overtime'};
  const byKind={}; for(const i of needs) byKind[i.kind]=(byKind[i.kind]||0)+1;
  const k=(cls,label,val,sub,go)=>`<button class="wr-kpi ${cls}" onclick="${go}">
      <span class="k-label">${label}</span><span class="k-val">${val}</span><span class="k-sub">${escapeHtml(sub)}</span></button>`;
  document.getElementById('cmd-kpis').innerHTML=
      k('', 'On shift', c.people, c.people===1?'person scheduled right now':'people scheduled right now', "switchTab('now')")
    + k('is-accent', 'Houses covered', `${c.housesOn}<small>/${tracked}</small>`, 'of the houses app staff work', "switchTab('now')")
    + k(c.empty?'is-red':'', 'Empty now', c.empty, empties.length?cmdListShort(empties,3):'every tracked house has someone', "switchTab('now')")
    + k('is-blue', 'Starting ≤ 2 h', c.soon, soonStarts.length?`first at ${cmdWhen(Math.min(...soonStarts), m.nowAbs)}`:'nobody in the next 2 hours', "switchTab('now')")
    + k(ot.length?'is-amber':'', 'Overtime risk', ot.length, ot.length?`${cmdListShort(ot.map(x=>x.user.name||'?'),2)} this week`:`nobody over ${OT_THRESH} h this week`, "switchTab('actions')")
    + k(needs.length?'':'is-accent', 'Needs you', needs.length,
        needs.length?Object.entries(byKind).map(([kk,n])=>`${n} ${kinds[kk]}`).join(' · '):'all clear', "switchTab('actions')");
}

function renderCmdAlert(m){
  const el=document.getElementById('cmd-alert');
  const empties=m.houses.filter(h=>h.status==='empty').sort(cmdByName);
  if(!empties.length){ el.hidden=true; el.innerHTML=''; return; }
  const shown=empties.slice(0,6).map(h=>{
    const next=h.soon[0];
    return `<button onclick="cmdFocusHouse('${h.location.id}')">${escapeHtml(h.location.name)}</button>`
      +(next?` until ${cmdWhen(next.startAbs, m.nowAbs)} (${nowName(next.user)})`:'');
  }).join(' · ');
  const more=empties.length>6?` · <button onclick="switchTab('now')">+${empties.length-6} more</button>`:'';
  el.innerHTML=`<i aria-hidden="true"></i><b>${empties.length} ${empties.length===1?'house':'houses'} empty now</b>
    <span class="a-list">${shown}${more}</span>
    <button class="wr-btn" onclick="newGo('openshift')">Post open shift</button>`;
  el.hidden=false;
}

function renderCmdBoard(m){
  const searching=!!nowSearch.trim();
  const shown=m.houses.filter(h=>(searching || h.status!=='other') && NowView.matches(h, nowSearch));
  const regionName=id=>allRegions.find(r=>r.id===id)?.name;
  const groups=new Map();
  for(const h of shown){
    const key=regionName(h.location.region_id)?h.location.region_id:'';
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  const order=[...groups.keys()].sort((a,b)=>(a===''?1:0)-(b===''?1:0) || String(regionName(a)).localeCompare(String(regionName(b))));
  const rank={empty:0,on:1,other:2};
  const row=h=>{
    const next=h.soon[0];
    const people=h.onNow.map(p=>`<span>${nowName(p.user)} <em>→ ${cmdWhen(p.endAbs, m.nowAbs)}</em></span>`).join('')
      || (h.status==='empty'?'<span class="wr-b-flag">EMPTY</span>':'<span class="wr-b-flag" style="color:var(--wr-muted)">NO APP STAFF</span>');
    return `<button class="wr-b-row is-${h.status}" onclick="cmdFocusHouse('${h.location.id}')">
      <span class="wr-b-house"><i class="wr-dot is-${h.status}"></i><span>${escapeHtml(h.location.name)}</span></span>
      <span class="wr-b-people">${people}</span>
      <span class="wr-b-next${next?'':' is-none'}">${next?`${nowName(next.user)} ${cmdWhen(next.startAbs, m.nowAbs)} · ${cmdDur(next.startAbs-m.nowAbs)}`:'—'}</span>
    </button>`;
  };
  let html=order.map(key=>{
    const hs=groups.get(key).sort((a,b)=>rank[a.status]-rank[b.status] || cmdByName(a,b));
    const on=hs.filter(h=>h.status==='on').length, staffed=hs.filter(h=>h.status!=='other').length;
    return `<div class="wr-b-region"><span>${escapeHtml(regionName(key)||'No region')}</span>
      <span class="${on<staffed?'is-red':''}">${on}/${staffed} covered</span></div>${hs.map(row).join('')}`;
  }).join('');
  if(html) html='<div class="wr-b-cols"><span>HOUSE</span><span>ON SHIFT → UNTIL</span><span>NEXT IN 2 H</span></div>'+html;
  else html=`<div class="wr-empty">${searching?'No house or person matches that search.':'No houses with app staff yet.'}</div>`;
  const others=m.houses.filter(h=>h.status==='other').length;
  if(!searching && others) html+=`<div class="wr-b-others">${others} other ${others===1?'house has':'houses have'} no app staff scheduled · <button class="wr-link" onclick="switchTab('now')">see them on Live</button></div>`;
  document.getElementById('cmd-board').innerHTML=html;
  const tracked=m.houses.filter(h=>h.status!=='other').length;
  document.getElementById('cmd-live-sum').textContent=`${m.counts.people} ${m.counts.people===1?'person':'people'} · ${m.counts.housesOn} of ${tracked} houses`;
}

function cmdCellTip(name, d){
  const label={ on:'App staff', lost:'Lost to leave or call-off', open:'Open shift, not filled', gap:'Nobody' };
  const lines=d.segs.map(s=>`${label[s.kind]}: ${cmdHM(s.from)} – ${cmdHM(s.to)}`);
  return `${name} · ${cmdDateLabel(d.date)}\n${lines.join('\n')||'No app staff scheduled'}`;
}

function renderCmdCoverage(cov){
  const el=document.getElementById('cmd-cov');
  const q=nowSearch.trim().toLowerCase();
  const houses=cov.houses.filter(h=>!q || q.split(/\s+/).every(w=>String(h.location.name).toLowerCase().includes(w)));
  const sum=document.getElementById('cmd-cov-sum');
  sum.textContent=cov.problems?`${cov.problems} ${cov.problems===1?'gap':'gaps'} · next 7 days`:'no gaps · next 7 days';
  sum.className=cov.problems?'is-red':'';
  if(!houses.length){ el.innerHTML=`<div class="wr-empty">${q?'No house matches that search.':'No houses with app staff yet.'}</div>`; return; }
  const pct=v=>(v/14.4).toFixed(3)+'%';
  const head=`<span></span>${cov.dates.map((d,i)=>`<span class="wr-cov-day${i?'':' is-today'}">${i?cmdDayShort(d):'TODAY'}</span>`).join('')}<span class="wr-cov-hn">GAPS</span>`;
  const rows=houses.map(h=>{
    const name=escapeHtml(h.location.name);
    return `<button class="wr-cov-name" onclick="switchTab('staffing')" title="${name}">${name}</button>`
      + h.days.map((d,i)=>`<div class="wr-cov-cell${i?'':' is-today'}" title="${escapeHtml(cmdCellTip(h.location.name, d))}">${
          d.segs.map(s=>`<i class="${s.kind}" style="left:${pct(s.from)};width:${pct(s.to-s.from)}"></i>`).join('')}</div>`).join('')
      + `<span class="wr-cov-n${h.problems?'':' is-zero'}">${h.problems||'·'}</span>`;
  }).join('');
  el.innerHTML=`<div class="wr-cov-grid">${head}${rows}</div>
    <div class="wr-cov-foot">
      <span><i class="on"></i>App staff scheduled</span><span><i class="lost"></i>Lost to leave or call-off</span>
      <span><i class="open"></i>Open shift not filled</span><span><i class="none"></i>No app staff</span>
      <span class="wr-cov-note">Each day runs midnight to midnight, with a tick every 6 hours. Hours with no app staff don't count as gaps yet: not everyone at the houses uses the app.</span>
    </div>`;
}

function cmdQ(type, tone, title, detail, due, dueTone, btns){
  return `<div class="wr-q"><span class="wr-q-type t-${tone}">${type}</span>
    <div class="wr-q-main"><span class="wr-q-title">${title}</span><span class="wr-q-detail">${detail}</span></div>
    <div class="wr-q-side"><span class="wr-q-due due-${dueTone}">${due}</span><div class="wr-q-btns">${btns}</div></div></div>`;
}
function cmdQueueItemHTML(it, nowAbs){
  const esc=escapeHtml;
  if(it.kind==='cover'){
    return cmdQ('Cover', 'red',
      `${esc(it.location.name)} · ${nowName(it.user)} off ${cmdWhen(it.startAbs, nowAbs)} – ${cmdHM(it.endAbs)}`,
      it.isNow?'Nobody from the app is there now':'Nobody from the app covers it',
      it.isNow?'NOW':`in ${cmdDur(it.startAbs-nowAbs)}`, it.isNow?'red':'amber',
      `<button class="wr-btn wr-go" onclick="cmdPostOpenShift('${it.location.id}',${it.startAbs},${it.endAbs})">Post open shift</button>`);
  }
  if(it.kind==='open'){
    const s=it.shift;
    const target={ everyone:'everyone', house:'house staff', specific:'chosen staff' }[s.target_type] || s.target_type || 'staff';
    const closing=it.minsLeft!=null && it.minsLeft<=120;
    const due=it.minsLeft==null?'':it.minsLeft>0?`closes in ${cmdDur(it.minsLeft)}`:'deadline passed';
    return cmdQ('Open shift', it.urgent?'red':'amber',
      `${esc(cmdLocName(s.location_id))} · ${esc(cmdDateLabel(s.date))} · ${cmdHM(cmdT2M(s.start_time))} – ${cmdHM(cmdT2M(s.end_time))}`,
      `${it.claimed?`${it.claimed} claimed`:'No claims yet'} · offered to ${esc(target)}`,
      due, it.urgent||closing?'red':'amber',
      `<button class="wr-btn" onclick="switchTab('openshifts')">Open</button>`);
  }
  if(it.kind==='leave'){
    const r=it.request, hrs=parseFloat(r.hours_requested);
    const timed=r.start_time&&r.end_time?` · ${cmdHM(cmdT2M(r.start_time))} – ${cmdHM(cmdT2M(r.end_time))}`:'';
    const sched=it.affects.length
      ?'Scheduled '+it.affects.map(p=>`${esc(cmdLocName(p.locationId))} ${cmdHM(p.startAbs)} – ${cmdHM(p.endAbs)}`).join(', ')
      :'Not scheduled that day';
    const due=it.daysAway<0?'date passed':it.daysAway===0?'today':it.daysAway===1?'tomorrow':`in ${it.daysAway} days`;
    return cmdQ(esc(String(r.type_name||'leave').replace(/_/g,'-')), 'blue',
      `${esc(r.employee_name||'Employee')} · ${esc(cmdDateLabel(r.date))}${timed} · ${Number.isFinite(hrs)?+hrs.toFixed(2):'?'} h`,
      sched+(r.notes?` · “${esc(r.notes)}”`:''),
      due, it.daysAway<=3?'amber':'muted',
      `<button class="wr-btn wr-go" onclick="cmdApproveLeave('${r.id}',this)">Approve</button><button class="wr-btn" onclick="openDenyLeave('${r.id}')">Deny</button>`);
  }
  if(it.kind==='ot'){
    return cmdQ('Overtime', 'amber',
      `${nowName(it.user)} · ${it.hours.toFixed(1)} h this week`,
      `${it.ot.toFixed(1)} h over ${OT_THRESH} · worked plus still scheduled`,
      'this week', 'muted',
      `<button class="wr-btn" onclick="openUserDashboard('${it.user.id}')">Schedule</button>`);
  }
  if(it.kind==='swap'){
    const s=it.swap;
    return cmdQ('Swap', 'grey',
      `${esc(s.initiator_name)} ↔ ${esc(s.target_name)}`,
      `${esc(s.initiator_location_name)} ${esc(cmdDateLabel(s.initiator_date))} for ${esc(s.target_location_name)} ${esc(cmdDateLabel(s.target_date))} · waiting on ${esc(s.target_name)}`,
      'FYI', 'muted',
      `<button class="wr-btn" onclick="switchTab('swaps')">Review</button>`);
  }
  return '';
}
function cmdQueueHTML(items, limit, nowAbs){
  if(!items.length) return '<div class="wr-empty">Nothing needs you right now.</div>';
  const shown=limit?items.slice(0,limit):items;
  return shown.map(it=>cmdQueueItemHTML(it, nowAbs)).join('')
    +(limit && items.length>limit?`<button class="wr-btn wr-sm wr-q-all" onclick="switchTab('actions')">Show all ${items.length}</button>`:'');
}

function renderCmdHealth(health){
  const parts=health.map(x=>{
    const n=x.names.length, list=escapeHtml(cmdListShort(x.names,3));
    if(x.key==='pins')   return `<span><i class="${x.tone==='warn'?'':'is-info'}"></i><button onclick="switchTab('locations')">${n} ${n===1?'house has':'houses have'} no map pin</button>: ${list}</span>`;
    if(x.key==='home')   return `<span><i></i><button onclick="switchTab('users')">${n} active ${n===1?'employee has':'employees have'} no home house</button>: ${list}</span>`;
    if(x.key==='region') return `<span><i class="is-info"></i><button onclick="switchTab('locations')">${n} ${n===1?'house has':'houses have'} no region</button>: ${list}</span>`;
    return '';
  }).join('');
  document.getElementById('cmd-health').innerHTML=`<b>DATA HEALTH</b>${parts||'<span><i class="is-ok"></i>Every house has a map pin and a region, and everyone has a home house</span>'}`;
}

// The counts beside each menu item and on the phone's Actions tab.
function updateNavCounts(m, cov, needs, health){
  const set=(id, text, tone)=>{
    const el=document.getElementById(id); if(!el) return;
    el.textContent=text||''; el.className='wr-count'+(tone&&text?' is-'+tone:'');
  };
  set('nav-command', needs.length?String(needs.length):'', 'amber');
  set('nav-now', m.counts.people?`${m.counts.people} on`:'');
  set('nav-staffing', cov.problems?String(cov.problems):'', 'red');
  set('nav-openshifts', openShiftsPendingCount?String(openShiftsPendingCount):'', 'amber');
  const swapsWaiting=cmdSwaps.filter(s=>s.status==='pending').length;
  set('nav-swaps', swapsWaiting?String(swapsWaiting):'');
  const active=allUsers.filter(u=>u.is_active!==false && u.role!=='admin').length;
  set('nav-users', active?String(active):'');
  const pins=health.find(x=>x.key==='pins');
  set('nav-locations', pins?`${pins.names.length} no pin`:'', pins?.tone==='warn'?'amber':'');
  const badge=document.getElementById('nav-actions-badge');
  if(badge){ badge.textContent=String(needs.length); badge.hidden=!needs.length; }
}

// Top bar: live clock, how old the data is, today and the pay period.
function updateTopBar(){
  const clock=document.getElementById('wr-clock');
  if(!clock) return;
  const now=new Date();
  clock.textContent='LIVE '+now.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'});
  const age=nowLastData?Math.floor((Date.now()-nowLastData)/60000):null;
  document.getElementById('wr-age').textContent=age==null?'':age<1?'updated just now':`updated ${age} min ago`;
  document.querySelector('.wr-live')?.classList.toggle('is-stale', age!=null && age>=10);
  const pp=getPayPeriods()[0];
  const today=new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day=pp?Math.round((today-pp.start)/86400000)+1:0;
  document.getElementById('wr-sub').textContent=now.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})
    +(pp&&day>=1&&day<=14?` · Pay period ${fmtShort(pp.start)} – ${fmtShort(pp.end)} · day ${day} of 14`:'');
  const ov=document.getElementById('nav-overview');
  if(ov) ov.textContent=pp&&day>=1&&day<=14?`day ${day}/14`:'';
}
setInterval(()=>{ if(!document.hidden) updateTopBar(); }, 30*1000);

// A house on the Command center map; on a phone (no map there) on the Live tab.
async function cmdFocusHouse(id){
  if(!houseMapVisible(cmdMapState)){ switchTab('now'); return focusNowHouse(id); }
  await updateHouseMap(cmdMapState, nowModel());
  focusHouseOn(cmdMapState, id);
}
function cmdMapShowAll(){
  const st=cmdMapState;
  const pts=Object.values(st.markers).map(mk=>mk.getLatLng());
  if(st.map && pts.length) st.map.fitBounds(pts,{ padding:[30,30], maxZoom:13 });
}

async function cmdApproveLeave(id, btn){
  btn.disabled=true;
  const res=await apiFetch(`/api/leave/requests/${id}/approve`,{ method:'PATCH' });
  if(!res?.ok){ showToast(res?.error||'Failed to approve', true); btn.disabled=false; return; }
  showToast('Request approved ✓');
  await Promise.all([refreshCallOffs(), loadCommandExtras()]);
  refreshLeavePendingBadge();
  renderLive();
}

// "Post open shift" from the queue: the open-shift form, filled in with the
// house and hours that need covering. Nothing is posted until the admin
// presses Post.
function cmdPostOpenShift(locId, startAbs, endAbs){
  switchTab('openshifts');
  // Time already gone can't be covered: for a gap happening now, start at
  // the next half hour.
  const nowAbs=NowView.absOf(new Date());
  if(startAbs<nowAbs) startAbs=Math.min(Math.ceil(nowAbs/30)*30, endAbs-30);
  const hm=abs=>{ const m=((abs%1440)+1440)%1440; return `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`; };
  const set=(id,v)=>{ const el=document.getElementById(id); if(el) el.value=v; };
  set('os-location', locId);
  set('os-date', cmdDateOfAbs(startAbs));
  set('os-start', hm(startAbs));
  set('os-end', hm(endAbs));
  const el=document.getElementById('os-location');
  if(el){ el.scrollIntoView({behavior:'smooth',block:'center'}); el.focus({preventScroll:true}); }
  showToast('Filled in from the queue. Check it, then post.');
}

// ── Avatar helper (used in render functions) ──
function makeAvatar(name) {
  const initials = (name || '?').split(' ').slice(0, 2).map(n => n[0]).join('').toUpperCase();
  const colors = ['#5b8fff','#2ecc8a','#f5a623','#ff5f6d','#c77dff','#38bdf8','#fb923c','#f472b6'];
  const color = colors[(name || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % colors.length];
  return `<div class="u-avatar" style="background:${color}">${escapeHtml(initials)}</div>`;
}

// ── Normalize ──
function normalizeShift(s){
  return { id:s.id, locationId:s.location_id, date:s.date.slice(0,10),
    start:s.start_time.slice(0,5), end:s.end_time.slice(0,5), notes:s.notes||'',
    adminNotes:s.admin_notes||'', openShiftId:s.open_shift_id||null, awardedBy:s.awarded_by_name||'',
    location_name:s.location_name, rate:parseFloat(s.rate),
    isPulled:!!s.is_pulled, pulledFromLocationId:s.pulled_from_location_id||null,
    pulledFromLocationName:s.from_location_name||null, pullBonus:parseFloat(s.pull_bonus)||0,
    payRateOverride:s.pay_rate_override==null?null:parseFloat(s.pay_rate_override) };
}
function normalizeBase(b){
  return { id:b.id, locationId:b.location_id, week:b.week, day:b.day_of_week,
    start:b.start_time.slice(0,5), end:b.end_time.slice(0,5),
    location_name:b.location_name, rate:parseFloat(b.rate) };
}

// ── Helpers ──
function shiftHours(start,end){
  const [sh,sm]=start.split(':').map(Number);
  const [eh,em]=end.split(':').map(Number);
  let mins=(eh*60+em)-(sh*60+sm);
  if(mins<=0) mins+=1440;
  return Math.round(mins/6)/10;
}
function formatPay(n){ return '$'+n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g,','); }
function toYMD(d){ if(!d||typeof d.toISOString!=='function') return null; return d.toISOString().slice(0,10); }
// normalizeCalcShift now lives in assets/js/pay-engine.js, applied by
// PayEngine.prepare() alongside chain tagging. This copy is gone so the two
// cannot drift.
function fmt(d){ return d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}); }
function fmtShort(d){ return d.toLocaleDateString('en-US',{month:'short',day:'numeric'}); }

function getPayPeriods(){
  // Returns array of {start,end,w1ymds,w2ymds} from anchor to today + 1 period
  const anchor=new Date(PP_ANCHOR+'T00:00:00');
  const today=new Date(); today.setHours(0,0,0,0);
  const diffDays=Math.round((today-anchor)/86400000);
  const currentN=diffDays<0?Math.ceil(diffDays/14):Math.floor(diffDays/14);
  const periods=[];
  for(let n=0;n<=currentN;n++){
    const start=new Date(anchor); start.setDate(anchor.getDate()+n*14);
    const end=new Date(start); end.setDate(start.getDate()+13);
    const ymds=[];
    for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)) ymds.push(toYMD(new Date(d)));
    periods.push({start,end,ymds,w1:ymds.slice(0,7),w2:ymds.slice(7,14)});
  }
  return periods.reverse(); // newest first
}

function payWeekOf(dateStr){
  const anchor=new Date(PP_ANCHOR+'T00:00:00');
  const d=new Date(dateStr+'T00:00:00');
  const diff=Math.round((d-anchor)/86400000);
  const inPeriod=((diff%14)+14)%14;
  return inPeriod<7?1:2;
}

function baseToDate(base,weekDates){
  if(!weekDates||!weekDates[0]) return null;
  const sundayStr=toYMD(weekDates[0]); if(!sundayStr) return null;
  if(payWeekOf(sundayStr)!==base.week) return null;
  const dd=weekDates[base.day]; if(!dd) return null;
  return toYMD(dd);
}

// Pay options for one employee, matching what the employee's own app uses.
//
// Caveat on the threshold: the employee app reads their own
// user_settings.ot_threshold, but there is no admin endpoint exposing another
// user's settings, so this still assumes the company default. The two agree for
// everyone on the default; anyone moved off it will read differently here until
// that endpoint exists.
function payOptionsFor(userId){
  const user = allUsers.find(u=>u.id===userId);
  return {
    otThreshold: OT_THRESH,
    isBlock:     user?.work_type === 'block',
    rateOf:      s => s.rate || 0,          // admin rows carry the rate denormalised
    callOffHoursByDate: PayEngine.callOffMap(allCallOffs[userId] || []),
  };
}

// Every segment that could affect `ymds`, padded a day either side so a chain
// starting the evening before is visible, then prepared by the shared engine.
function preparedSegmentsForUser(shifts,schedules,ymds,userId){
  if(!ymds.length) return [];
  const suppressed = allSuppressed[userId] || new Set();
  const window=new Set(ymds);
  window.add(PayEngine.addDays(ymds[0],-1));
  window.add(PayEngine.addDays(ymds[ymds.length-1],1));

  const logged=shifts.filter(s=>window.has(s.date)).map(s=>({...s,isBase:false}));

  const base=[];
  const seenWeeks=new Set();
  for(const d of window){
    const wkD=weekDatesForDateStr(d);
    const key=toYMD(wkD[0]);
    if(seenWeeks.has(key)) continue;
    seenWeeks.add(key);
    schedules.forEach(b=>{
      const bd=baseToDate(b,wkD);
      if(bd&&window.has(bd)&&!suppressed.has(bd)) base.push({...b,date:bd,isBase:true});
    });
  }
  return PayEngine.prepare([...logged,...base]);
}

function computePayForShifts(shifts,schedules,ymds,userId){
  const prepared=preparedSegmentsForUser(shifts,schedules,ymds,userId);
  const opts=payOptionsFor(userId);
  const w1=ymds.slice(0,7), w2=ymds.slice(7,14);

  const week=startYMD=>{
    const key=PayEngine.weekSundayOf(startYMD);
    return PayEngine.computePay(prepared.filter(s=>s.payWeek===key),opts);
  };
  const r1=week(w1[0]), r2=week(w2[0]);
  return {
    pay:   r1.totalPay+r2.totalPay,
    hrs:   r1.totalHrs+r2.totalHrs,
    ot:    r1.totalOt +r2.totalOt,
    count: r1.rows.length+r2.rows.length,
  };
}

// ══════════════════════════════
//  OVERVIEW
// ══════════════════════════════
let overviewPPOffset=0;

function changeOverviewPP(dir){
  overviewPPOffset+=dir;
  renderOverview();
}

function renderOverview(){
  const periods=getPayPeriods();
  // Build the period for this offset dynamically (not limited to loaded periods array)
  const anchor=new Date(PP_ANCHOR+'T00:00:00');
  const today=new Date(); today.setHours(0,0,0,0);
  const diffDays=Math.round((today-anchor)/86400000);
  const currentN=diffDays<0?Math.ceil(diffDays/14):Math.floor(diffDays/14);
  const n=currentN+overviewPPOffset;
  const start=new Date(anchor); start.setDate(anchor.getDate()+n*14);
  const end=new Date(start); end.setDate(start.getDate()+13);
  const ymds=[];
  for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)) ymds.push(toYMD(new Date(d)));

  document.getElementById('pp-label').textContent=`${fmtShort(start)} – ${fmtShort(end)}`;
  const today2=new Date(); today2.setHours(0,0,0,0);
  const isCurr=overviewPPOffset===0, isFut=start>today2;
  document.getElementById('ov-period-desc').textContent=isCurr
    ?'Current pay period — all employees'
    :isFut?`${overviewPPOffset} period${overviewPPOffset>1?'s':''} ahead — all employees`
    :`${Math.abs(overviewPPOffset)} period${Math.abs(overviewPPOffset)>1?'s':''} ago — all employees`;

  const rows=allUsers.map(u=>{
    const shifts=allShifts[u.id]||[];
    const sched=allSchedules[u.id]||[];
    const {pay,hrs,ot,count}=computePayForShifts(shifts,sched,ymds,u.id);
    return `<tr>
      <td class="stack-full"><div style="display:flex;align-items:center;gap:10px">${makeAvatar(u.name||u.email.split('@')[0])}<div><div style="font-weight:600">${escapeHtml(u.name||u.email.split('@')[0])}</div></div></div></td>
      <td class="mono" data-label="Hours">${hrs.toFixed(1)} hrs</td>
      <td class="mono" data-label="Overtime" style="color:${ot>0?'var(--orange)':'var(--muted)'}">${ot.toFixed(1)} hrs</td>
      <td class="mono" data-label="Est. pay" style="color:var(--green);font-weight:700">${formatPay(pay)}</td>
      <td class="mono" data-label="Shifts">${count}</td>
    </tr>`;
  });

  adminCountUp(document.getElementById('ov-users'), allUsers.length, 400, 'int');
  adminCountUp(document.getElementById('ov-open-shifts'), openShiftsPendingCount, 400, 'int');
  document.getElementById('overview-tbody').innerHTML=rows.join('')||'<tr><td colspan="5" class="empty">No employees yet</td></tr>';
}

// ══════════════════════════════
//  USERS — grouped by house
// ══════════════════════════════
const POSITIONS = ['SRC','DSP','PRN'];

function renderUsers(){
  const byLoc={}, unassigned=[];
  for(const u of allUsers){
    if(u.location_id){ (byLoc[u.location_id]||(byLoc[u.location_id]=[])).push(u); }
    else unassigned.push(u);
  }
  const activeCount = allUsers.filter(u => u.is_active !== false).length;

  let html='';
  for(const loc of allLocs){
    const users=byLoc[loc.id];
    if(!users||!users.length) continue;
    html+=`<div style="display:flex;align-items:center;gap:8px;padding:14px 0 8px">
      <div style="width:12px;height:12px;border-radius:3px;background:${loc.color};flex-shrink:0"></div>
      <span style="font-weight:700;font-size:15px">${escapeHtml(loc.name)}</span>
      <span style="font-size:11px;font-family:var(--mono);color:var(--muted)">${users.length} employee${users.length>1?'s':''}</span>
    </div>
    <div class="card" style="padding:0;margin-bottom:20px">${users.map(userRowHTML).join('')}</div>`;
  }
  if(unassigned.length){
    html+=`<div style="display:flex;align-items:center;gap:8px;padding:14px 0 8px">
      <div style="width:12px;height:12px;border-radius:3px;background:var(--border2);flex-shrink:0"></div>
      <span style="font-weight:700;font-size:15px;color:var(--muted)">Unassigned</span>
      <span style="font-size:11px;font-family:var(--mono);color:var(--dim)">${unassigned.length} employee${unassigned.length>1?'s':''}</span>
    </div>
    <div class="card" style="padding:0;margin-bottom:20px">${unassigned.map(userRowHTML).join('')}</div>`;
  }
  if(!allUsers.length) html='<div class="empty">No users yet</div>';

  document.getElementById('users-grouped-content').innerHTML=`
    <div class="sec-hd">
      <div><h2>Users</h2><p>${activeCount} active employees · create, edit, schedule, and review from one page</p></div>
    </div>
    <div class="admin-users-layout">
      <section class="users-main">
        <div class="section-label">Employees by house</div>
        ${html}
      </section>
      <aside class="users-side">
        <div class="section-label">Create Account</div>
        <div class="card account-card">
          <div class="form-group"><label>Full name</label><input type="text" id="new-name" placeholder="John Smith"/></div>
          <div class="form-group"><label>Email</label><input type="email" id="new-email" placeholder="john@email.com"/></div>
          <div class="form-group"><label>Password</label><input type="password" id="new-pass" placeholder="Temporary password"/></div>
          <div class="form-grid-compact">
            <div class="form-group">
              <label>Position</label>
              <select id="new-position"><option value="">None</option><option value="SRC">SRC</option><option value="DSP">DSP</option><option value="PRN">PRN</option></select>
            </div>
            <div class="form-group">
              <label>Work type</label>
              <select id="new-work-type"><option value="regular">Regular</option><option value="block">Block (+$0.50/hr base)</option></select>
            </div>
            <div class="form-group">
              <label>Gender</label>
              <select id="new-gender"><option value="">— Not set —</option><option value="male">Male</option><option value="female">Female</option></select>
            </div>
            <div class="form-group">
              <label>Main Location</label>
              <select id="new-location"><option value="">None</option></select>
            </div>
            <div class="form-group">
              <label>Hire Date <span style="color:var(--red);font-size:10px">*required</span></label>
              <input type="date" id="new-hire-date"/>
            </div>
            <div class="form-group">
              <label>Role</label>
              <select id="new-role"><option value="user">Employee</option><option value="specialist">Specialist</option><option value="admin">Admin</option></select>
            </div>
          </div>
          <div class="account-actions">
            <button class="btn btn-primary" onclick="createAccount()">Create Account</button>
            <button class="btn btn-ghost" onclick="clearCreateForm()">Clear</button>
          </div>
          <div id="create-result" class="inline-result"></div>
        </div>

      </aside>
    </div>`;
  populateNewLocationSelect();
}

function userRowHTML(u){
  const safeName=(u.name||u.email.split('@')[0]).replace(/'/g,"\\'");
  const inactive = u.is_active === false;
  return `<div class="user-row${inactive?' is-inactive':''}">
    <div class="user-row-main">
      ${makeAvatar(u.name||u.email.split('@')[0])}
      <div class="user-row-id">
        <div class="user-row-name">
          ${escapeHtml(u.name||'—')}
          ${u.position?`<span class="badge ${POSITIONS.includes(u.position)?u.position.toLowerCase():'pos'}">${escapeHtml(u.position)}</span>`:''}
          ${u.work_type==='block'?'<span class="badge" style="background:rgba(255,140,0,.15);color:#ff8c00;border:1px solid rgba(255,140,0,.3)">block</span>':''}
          ${u.gender==='male'?'<span class="badge" style="background:rgba(56,189,248,.12);color:#38bdf8;border:1px solid rgba(56,189,248,.3)">♂ M</span>':u.gender==='female'?'<span class="badge" style="background:rgba(244,114,182,.12);color:#f472b6;border:1px solid rgba(244,114,182,.3)">♀ F</span>':''}
          ${u.role==='admin'?'<span class="badge admin">admin</span>':u.role==='specialist'?'<span class="badge" style="background:rgba(197,119,255,.15);color:#c77dff;border:1px solid rgba(197,119,255,.3)">specialist</span>':''}
          ${inactive?'<span class="badge" style="background:rgba(255,95,109,.15);color:var(--red);border:1px solid rgba(255,95,109,.3)">inactive</span>':''}
        </div>
        <div class="user-row-email">${escapeHtml(u.email)}</div>
      </div>
    </div>
    <div class="user-row-actions">
      ${!inactive?`<button class="btn btn-ghost btn-sm" onclick="openUserDashboard('${u.id}')">View</button>`:''}
      <button class="btn btn-ghost btn-sm" onclick="openEditUserModal('${u.id}')">Edit</button>
      ${!inactive?`<button class="btn btn-ghost btn-sm" onclick="openScheduleModal('${u.id}','${safeName}')">Schedule</button>`:''}
      ${inactive
        ?`<button class="btn btn-ghost btn-sm" onclick="reactivateUser('${u.id}','${safeName}')">Reactivate</button>
           <button class="btn btn-danger btn-sm" onclick="permanentDeleteUser('${u.id}','${safeName}')">Delete</button>`
        :`<button class="btn btn-danger btn-sm" onclick="deactivateUser('${u.id}','${safeName}')">Deactivate</button>`
      }
    </div>
  </div>`;
}

// ══════════════════════════════
//  USER DASHBOARD MODAL
// ══════════════════════════════
let viewUserId='', viewUserPPOffset=0;
let _udashRows=[], _udashTotHrs=0, _udashTotPay=0, _udashPPLabel='';
let _udashPulls=[], _udashPullBonus=0, _udashPeriodPulls=[], _pullShiftList=[];
let editPullId='', toLoc='', hasBonus=false, payRateMode='destination';

function openUserDashboard(userId){
  viewUserId=userId; viewUserPPOffset=0;
  _udashPulls=[]; _udashPullBonus=0; _udashPeriodPulls=[];
  const u=allUsers.find(u=>u.id===userId);
  if(!u) return;
  document.getElementById('udash-name').textContent=u.name||u.email.split('@')[0];
  const meta=[u.email, u.position, u.location_name].filter(Boolean).join(' · ');
  document.getElementById('udash-meta').textContent=meta;
  renderUserDashboard();
  renderUserProfileGrid();
  loadUserProfileExtras(userId);
  loadUserPulls(userId);
  document.getElementById('user-dash-modal').classList.add('open');
}

async function loadUserPulls(userId){
  const res=await apiFetch(`/api/pulls/admin?user_id=${userId}`);
  if(viewUserId!==userId) return;
  _udashPulls=res?.pulls||[];
  renderUserDashboard();
  renderPullsList();
}
function closeUserDash(){ document.getElementById('user-dash-modal').classList.remove('open'); }
function changeUDashPP(dir){ viewUserPPOffset+=dir; renderUserDashboard(); renderPullsList(); }

function renderUserDashboard(){
  const anchor=new Date(PP_ANCHOR+'T00:00:00');
  const today=new Date(); today.setHours(0,0,0,0);
  const diffDays=Math.round((today-anchor)/86400000);
  const currentN=diffDays<0?Math.ceil(diffDays/14):Math.floor(diffDays/14);
  const n=currentN+viewUserPPOffset;
  const start=new Date(anchor); start.setDate(anchor.getDate()+n*14);
  const end=new Date(start); end.setDate(start.getDate()+13);
  const ymds=[];
  for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)) ymds.push(toYMD(new Date(d)));

  document.getElementById('udash-pp-label').textContent=`${fmtShort(start)} – ${fmtShort(end)}`;
  const isFuture=start>today;
  document.getElementById('udash-period-desc').textContent=viewUserPPOffset===0?'Current pay period'
    :isFuture?`${viewUserPPOffset} period${viewUserPPOffset>1?'s':''} ahead`
    :`${Math.abs(viewUserPPOffset)} period${Math.abs(viewUserPPOffset)>1?'s':''} ago`;

  const shifts=allShifts[viewUserId]||[];
  const sched=allSchedules[viewUserId]||[];

  // Shares the engine with the overview table and the employee's own app, so
  // this detail view can no longer disagree with either.
  const udashPrepared=preparedSegmentsForUser(shifts,sched,ymds,viewUserId);
  const udashOpts=payOptionsFor(viewUserId);
  function weekRows(wkYMDs){
    const key=PayEngine.weekSundayOf(wkYMDs[0]);
    const r=PayEngine.computePay(udashPrepared.filter(s=>s.payWeek===key),udashOpts);
    return {
      rows: r.rows.map(s=>({...s,h:s.hrs,otH:s.otHrs,p:s.pay})),
      totPay: r.totalPay, totHrs: r.totalHrs, totOt: r.totalOt,
    };
  }

  const w1=weekRows(ymds.slice(0,7)), w2=weekRows(ymds.slice(7,14));
  const allRows=[...w1.rows,...w2.rows];
  const totPay=w1.totPay+w2.totPay, totHrs=w1.totHrs+w2.totHrs, totOt=w1.totOt+w2.totOt;

  // Pull bonuses active in this pay period, kept for the itemised breakdown.
  // They are NOT added to totPay: the engine already includes each shift's
  // pull_bonus in its row pay, so adding them again here would pay every pull
  // twice. The rows and the total now come from the same place.
  const periodPulls=(_udashPulls||[]).filter(p=>!p.undone_at&&ymds.includes(String(p.pull_date).slice(0,10)));
  const pullBonusTotal=periodPulls.reduce((sum,p)=>sum+parseFloat(p.bonus_amount||0),0);
  _udashPullBonus=pullBonusTotal;
  _udashPeriodPulls=periodPulls;

  document.getElementById('udash-hrs').textContent=totHrs.toFixed(1);
  document.getElementById('udash-ot').textContent=totOt.toFixed(1);
  document.getElementById('udash-pay').textContent=formatPay(totPay);
  document.getElementById('udash-count').textContent=allRows.length;

  // Store for PDF export
  _udashRows=allRows; _udashTotHrs=totHrs; _udashTotPay=totPay;
  _udashPPLabel=document.getElementById('udash-pp-label').textContent;

  const tbody=document.getElementById('udash-tbody');
  if(!allRows.length){ tbody.innerHTML='<tr><td colspan="7" class="empty">No shifts this period</td></tr>'; return; }

  tbody.innerHTML=allRows.map(s=>{
    const loc=allLocs.find(l=>l.id===s.locationId);
    const d=new Date(s.date+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
    const noteBtn=s.isBase?'':`<button title="${s.adminNotes?s.adminNotes.slice(0,40):'Add admin note'}" onclick="editShiftNote('${s.id}',event)" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px;color:${s.adminNotes?'var(--accent)':'var(--dim)'}">${s.adminNotes?'📝':'＋'}</button>`;
    // Pulled shifts are refused by the API (undo the pull instead), so no button.
    const delBtn=s.isPulled?'':`<button title="Remove this shift" onclick="removeShiftFromDash('${s.id}','${s.date}',${!!s.isBase},event)" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px;color:var(--dim)">✕</button>`;
    const pullBadge=s.isPulled?`<span style="background:rgba(255,140,0,.15);color:#ff8c00;border:1px solid rgba(255,140,0,.3);border-radius:3px;font-size:9px;font-family:var(--mono);padding:1px 5px;margin-left:4px">PULL</span>`:'';
    const locCell=s.isPulled&&s.pulledFromLocationName
      ?`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><div style="width:8px;height:8px;border-radius:2px;background:${loc?.color||'#888'};flex-shrink:0"></div><span style="text-decoration:line-through;opacity:.45;font-size:11px">${escapeHtml(s.pulledFromLocationName)}</span><span style="font-size:11px;color:var(--muted)">→</span>${loc?.name||'—'}</div>`
      :`<div style="display:flex;align-items:center;gap:6px"><div style="width:8px;height:8px;border-radius:2px;background:${loc?.color||'#888'};flex-shrink:0"></div>${loc?.name||'—'}</div>`;
    const payCell=s.isPulled&&s.pullBonus>0
      ?`${formatPay(s.p)} <span style="color:#ff8c00;font-size:10px">+$${s.pullBonus.toFixed(0)}</span>`
      :formatPay(s.p);
    return `<tr>
      <td class="mono" data-label="Date" style="white-space:nowrap">${d}${s.isBase?` <span style="font-size:9px;color:var(--dim);font-family:var(--mono);margin-left:4px">base</span>`:''}${pullBadge}</td>
      <td data-label="Location">${locCell}</td>
      <td class="mono" data-label="Start">${s.start}</td>
      <td class="mono" data-label="End">${s.end}</td>
      <td class="mono" data-label="Hours">${s.h.toFixed(1)}h${s.otH>0?` <span style="color:var(--orange);font-size:11px">(${s.otH.toFixed(1)}h OT)</span>`:''}${s.holidayHrs>0?` <span style="color:#f472b6;font-size:11px" title="${(s.holidayNames||[]).join(', ')} · 1.5×">(${s.holidayHrs.toFixed(1)}h holiday)</span>`:''}</td>
      <td class="mono" data-label="Est. Pay" style="color:var(--green)">${payCell}</td>
      <td data-label="" style="text-align:center;white-space:nowrap">${noteBtn}${delBtn}</td>
    </tr>`;
  }).join('');
}

// ══════════════════════════════
//  ADMIN SHIFT ASSIGN / REMOVE
// ══════════════════════════════
// loadAll() refetches shifts + schedule for EVERY user, so these paths patch the
// local caches (or refetch one user) rather than triggering a full reload.

async function refreshUserShifts(userId){
  const sr = await apiFetch(`/api/admin/users/${userId}/shifts`);
  if(sr?.ok) allShifts[userId] = sr.shifts.map(normalizeShift);
}

// Base-schedule occurrences are cancelled for that one date only — the recurring
// pattern is left intact. Concrete shifts are deleted outright. Both notify the
// employee (handled server-side).
async function removeShiftFromDash(id, date, isBase, event){
  if(event) event.stopPropagation();
  const label = new Date(date+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const msg = isBase
    ? `Cancel the scheduled shift on ${label}?\n\nOnly this date is removed — their recurring schedule stays as it is.`
    : `Delete the shift on ${label}?\n\nThe employee will be notified.`;
  if(!confirm(msg)) return;

  if(isBase){
    const res = await apiFetch('/api/admin/suppress-date',{method:'POST',body:{user_id:viewUserId, date}});
    if(!res?.ok){ showToast(res?.error||'Could not cancel that shift',true); return; }
    if(!allSuppressed[viewUserId]) allSuppressed[viewUserId] = new Set();
    allSuppressed[viewUserId].add(date);
    showToast('Shift cancelled for that date');
  } else {
    const res = await apiFetch(`/api/admin/shifts/${id}`,{method:'DELETE'});
    if(!res?.ok){ showToast(res?.error||'Could not delete that shift',true); return; }
    allShifts[viewUserId] = (allShifts[viewUserId]||[]).filter(s=>s.id!==id);
    showToast('Shift deleted');
  }
  renderUserDashboard();
  loadUserProfileExtras(viewUserId);
}

function openAssignShiftModal(){
  if(!viewUserId){ showToast('Open an employee first',true); return; }
  const user = allUsers.find(u=>u.id===viewUserId);
  const name = user ? (user.name||user.email.split('@')[0]) : 'employee';
  document.getElementById('assign-shift-title').textContent = `Assign shift — ${name}`;
  const sel = document.getElementById('assign-loc');
  sel.innerHTML = allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  if(user?.location_id) sel.value = user.location_id;
  // Local date, not toYMD() — that is UTC-based and would roll to tomorrow
  // during evening hours in US timezones.
  const now = new Date();
  document.getElementById('assign-date').value =
    `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  document.getElementById('assign-start').value = '07:00';
  document.getElementById('assign-end').value   = '15:00';
  document.getElementById('assign-notes').value = '';
  document.getElementById('assign-shift-modal').classList.add('open');
}

function closeAssignShiftModal(){
  document.getElementById('assign-shift-modal').classList.remove('open');
}

async function saveAssignedShift(){
  const btn = document.getElementById('assign-save-btn');
  const locationId = document.getElementById('assign-loc').value;
  const date       = document.getElementById('assign-date').value;
  const start      = document.getElementById('assign-start').value;
  const end        = document.getElementById('assign-end').value;
  const notes      = document.getElementById('assign-notes').value.trim();
  if(!locationId||!date||!start||!end){ showToast('Fill in all fields',true); return; }

  btn.disabled = true; btn.style.opacity = '.6';
  try{
    const res = await apiFetch('/api/admin/shifts',{
      method:'POST',
      body:{ user_id:viewUserId, location_id:locationId, date, start_time:start, end_time:end, notes }
    });
    if(!res?.ok){ showToast(res?.error||'Could not assign that shift',true); return; }
    // The POST returns the bare row (no location join), so refetch this one user.
    await refreshUserShifts(viewUserId);
    closeAssignShiftModal();
    renderUserDashboard();
    loadUserProfileExtras(viewUserId);
    showToast('Shift assigned — employee notified');
  } finally {
    btn.disabled = false; btn.style.opacity = '1';
  }
}

async function loadUserProfileExtras(userId){
  const grid=document.getElementById('udash-profile-grid');
  if(!grid) return;
  const [balRes, reqRes]=await Promise.all([
    apiFetch(`/api/leave/admin/balances/${userId}`),
    apiFetch(`/api/leave/admin/requests?user_id=${userId}`)
  ]);
  if(viewUserId!==userId) return;
  renderUserProfileGrid(balRes?.balances||[], reqRes?.requests||[]);
}

function renderUserProfileGrid(leaveBalances=[], leaveRequests=[]){
  const grid=document.getElementById('udash-profile-grid');
  if(!grid) return;
  const u=allUsers.find(x=>x.id===viewUserId);
  if(!u) return;
  const fmtDate=s=>new Date(s+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const today=new Date(); today.setHours(0,0,0,0);
  const todayY=toYMD(today);
  const shifts=(allShifts[viewUserId]||[]).filter(s=>s.date>=todayY).sort((a,b)=>a.date.localeCompare(b.date)||a.start.localeCompare(b.start));
  const sched=(allSchedules[viewUserId]||[]).sort((a,b)=>a.week-b.week||a.day-b.day||a.start.localeCompare(b.start));
  const notes=(allShifts[viewUserId]||[]).filter(s=>s.adminNotes).sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3);

  const upcoming=shifts.slice(0,5).map(s=>`<div class="profile-line">
    <span>${fmtDate(s.date)}</span><b>${escapeHtml(s.location_name||'Location')} · ${s.start}-${s.end}</b>
  </div>`).join('') || '<div class="profile-empty">No upcoming logged shifts</div>';

  const schedule=sched.slice(0,8).map(s=>`<div class="profile-line">
    <span>W${s.week} · ${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][s.day]}</span><b>${escapeHtml(s.location_name||'Location')} · ${s.start}-${s.end}</b>
  </div>`).join('') || '<div class="profile-empty">No base schedule</div>';

  const balances=leaveBalances.length
    ? leaveBalances.map(b=>`<div class="profile-balance">
        <span style="background:${b.type_color||'#888'}"></span>
        <div><b>${b.type_label||b.type_name}</b><em>${parseFloat(b.available_hours||0).toFixed(1)}h available</em></div>
      </div>`).join('')
    : '<div class="profile-empty">Loading leave balances...</div>';

  const requests=leaveRequests.slice(0,4).map(r=>`<div class="profile-line">
    <span>${String(r.date).slice(0,10)}</span><b>${escapeHtml(r.type_label||r.type_name)} · ${r.status}</b>
  </div>`).join('') || '<div class="profile-empty">No leave requests</div>';

  const adminNotes=notes.map(s=>`<div class="profile-note">
    <span>${fmtDate(s.date)} · ${escapeHtml(s.location_name||'Location')}</span>
    <p>${s.adminNotes}</p>
  </div>`).join('') || '<div class="profile-empty">No admin notes</div>';

  const hire=u.hire_date ? new Date(u.hire_date).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}) : 'Not set';
  grid.innerHTML=`
    <div class="profile-card"><h4>Employee</h4>
      <div class="profile-line"><span>Position</span><b>${escapeHtml(u.position||'None')}</b></div>
      <div class="profile-line"><span>Main house</span><b>${escapeHtml(u.location_name||'None')}</b></div>
      <div class="profile-line"><span>Hire date</span><b>${hire}</b></div>
      <div class="profile-line"><span>Status</span><b>${u.is_active===false?'Inactive':'Active'}</b></div>
    </div>
    <div class="profile-card"><h4>Upcoming</h4>${upcoming}</div>
    <div class="profile-card"><h4>Base Schedule</h4>${schedule}</div>
    <div class="profile-card"><h4>Leave Balances</h4>${balances}</div>
    <div class="profile-card"><h4>Recent Leave</h4>${requests}</div>
    <div class="profile-card"><h4>Admin Notes</h4>${adminNotes}</div>`;
}

document.getElementById('user-dash-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('user-dash-modal')) closeUserDash(); });
document.getElementById('pull-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('pull-modal')) closePullModal(); });

// ══════════════════════════════
//  PULL BONUS
// ══════════════════════════════
async function openPullModalLegacy(){
  if(!viewUserId) return;
  document.getElementById('edit-pull-id').value='';
  document.getElementById('pull-modal-title').textContent='Create Pull';
  document.getElementById('pull-modal-desc').textContent='Pull this employee to a different location for one shift';
  const anchor=new Date(PP_ANCHOR+'T00:00:00');
  const today=new Date(); today.setHours(0,0,0,0);
  const diffDays=Math.round((today-anchor)/86400000);
  const currentN=diffDays<0?Math.ceil(diffDays/14):Math.floor(diffDays/14);
  const n=currentN+viewUserPPOffset;
  const start=new Date(anchor); start.setDate(anchor.getDate()+n*14);
  const end=new Date(start); end.setDate(start.getDate()+13);
  const ymds=[];
  for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)) ymds.push(toYMD(new Date(d)));
  const w1D=ymds.slice(0,7).map(y=>new Date(y+'T12:00:00'));
  const w2D=ymds.slice(7,14).map(y=>new Date(y+'T12:00:00'));

  const suppressed=allSuppressed[viewUserId]||new Set();
  const shifts=allShifts[viewUserId]||[];
  const sched=allSchedules[viewUserId]||[];

  _pullShiftList=[];
  shifts.filter(s=>ymds.includes(s.date)&&!s.isPulled).forEach(s=>{
    const date=new Date(s.date+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
    _pullShiftList.push({...s,isBase:false,label:`${date} · ${s.location_name} · ${s.start}–${s.end}`});
  });
  sched.forEach(b=>{
    [[w1D],[w2D]].forEach(([wkD])=>{
      const d=baseToDate(b,wkD);
      if(d&&ymds.includes(d)&&!suppressed.has(d)&&!_pullShiftList.find(x=>x.isBase&&x.date===d&&x.start===b.start)){
        const date=new Date(d+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
        _pullShiftList.push({id:null,locationId:b.locationId,location_name:b.location_name,date:d,start:b.start,end:b.end,isBase:true,label:`${date} · ${b.location_name} · ${b.start}–${b.end} (base)`});
      }
    });
  });
  _pullShiftList.sort((a,b2)=>a.date.localeCompare(b2.date)||a.start.localeCompare(b2.start));

  const shiftSel=document.getElementById('pull-shift-sel');
  shiftSel.disabled=false;
  shiftSel.innerHTML='<option value="">Select a shift…</option>'+
    _pullShiftList.map((s,i)=>`<option value="${i}">${escapeHtml(s.label)}</option>`).join('');
  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select destination location…</option>'+
    allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  document.getElementById('pull-has-bonus').checked=true;
  document.getElementById('pull-pay-rate-mode').value='destination';
  document.getElementById('pull-undo-btn').style.display='none';
  document.getElementById('pull-result').style.display='none';
  const btn=document.getElementById('pull-submit-btn');
  if(editPullId){
    btn.disabled=true; btn.textContent='Saving...';
    const res=await apiFetch(`/api/pulls/admin/${editPullId}`,{method:'PUT',body:{to_location_id:toLoc,has_bonus:hasBonus,pay_rate_mode:payRateMode}});
    if(res?.ok){
      showToast('Pull updated ✓');
      closePullModal();
      const sr=await apiFetch(`/api/admin/users/${viewUserId}/shifts`);
      if(sr?.ok) allShifts[viewUserId]=sr.shifts.map(normalizeShift);
      await loadUserPulls(viewUserId);
    } else {
      const el=document.getElementById('pull-result');
      el.textContent=res?.error||'Failed to update pull';
      el.style.display='block';
      btn.disabled=false; btn.textContent='Save Pull';
    }
    return;
  }
  if(editPullId){
    btn.disabled=true; btn.textContent='Saving...';
    const res=await apiFetch(`/api/pulls/admin/${editPullId}`,{method:'PUT',body:{to_location_id:toLoc,has_bonus:hasBonus,pay_rate_mode:payRateMode}});
    if(res?.ok){
      showToast('Pull updated ✓');
      closePullModal();
      const sr=await apiFetch(`/api/admin/users/${viewUserId}/shifts`);
      if(sr?.ok) allShifts[viewUserId]=sr.shifts.map(normalizeShift);
      await loadUserPulls(viewUserId);
    } else {
      const el=document.getElementById('pull-result');
      el.textContent=res?.error||'Failed to update pull';
      el.style.display='block';
      btn.disabled=false; btn.textContent='Save Pull';
    }
    return;
  }
  btn.disabled=false; btn.textContent='Create Pull';
  document.getElementById('pull-modal').classList.add('open');
}

function openPullModal(){
  if(!viewUserId) return;
  document.getElementById('edit-pull-id').value='';
  document.getElementById('pull-modal-title').textContent='Create Pull';
  document.getElementById('pull-modal-desc').textContent='Pull this employee to a different location for one shift';

  const anchor=new Date(PP_ANCHOR+'T00:00:00');
  const today=new Date(); today.setHours(0,0,0,0);
  const diffDays=Math.round((today-anchor)/86400000);
  const currentN=diffDays<0?Math.ceil(diffDays/14):Math.floor(diffDays/14);
  const n=currentN+viewUserPPOffset;
  const start=new Date(anchor); start.setDate(anchor.getDate()+n*14);
  const end=new Date(start); end.setDate(start.getDate()+13);
  const ymds=[];
  for(let d=new Date(start);d<=end;d.setDate(d.getDate()+1)) ymds.push(toYMD(new Date(d)));
  const w1D=ymds.slice(0,7).map(y=>new Date(y+'T12:00:00'));
  const w2D=ymds.slice(7,14).map(y=>new Date(y+'T12:00:00'));

  const suppressed=allSuppressed[viewUserId]||new Set();
  const shifts=allShifts[viewUserId]||[];
  const sched=allSchedules[viewUserId]||[];
  _pullShiftList=[];
  shifts.filter(s=>ymds.includes(s.date)&&!s.isPulled).forEach(s=>{
    const date=new Date(s.date+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
    _pullShiftList.push({...s,isBase:false,label:`${date} - ${s.location_name} - ${s.start}-${s.end}`});
  });
  sched.forEach(b=>{
    [[w1D],[w2D]].forEach(([wkD])=>{
      const d=baseToDate(b,wkD);
      if(d&&ymds.includes(d)&&!suppressed.has(d)&&!_pullShiftList.find(x=>x.isBase&&x.date===d&&x.start===b.start)){
        const date=new Date(d+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
        _pullShiftList.push({id:null,locationId:b.locationId,location_name:b.location_name,date:d,start:b.start,end:b.end,isBase:true,label:`${date} - ${b.location_name} - ${b.start}-${b.end} (base)`});
      }
    });
  });
  _pullShiftList.sort((a,b2)=>a.date.localeCompare(b2.date)||a.start.localeCompare(b2.start));

  const shiftSel=document.getElementById('pull-shift-sel');
  shiftSel.disabled=false;
  shiftSel.innerHTML='<option value="">Select a shift...</option>'+
    _pullShiftList.map((s,i)=>`<option value="${i}">${escapeHtml(s.label)}</option>`).join('');
  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select destination location...</option>'+
    allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  document.getElementById('pull-has-bonus').checked=true;
  document.getElementById('pull-pay-rate-mode').value='destination';
  document.getElementById('pull-undo-btn').style.display='none';
  document.getElementById('pull-result').style.display='none';
  const btn=document.getElementById('pull-submit-btn');
  btn.disabled=false; btn.textContent='Create Pull';
  document.getElementById('pull-modal').classList.add('open');
}

function closePullModal(){ document.getElementById('pull-modal').classList.remove('open'); }

function editPull(pullId){
  const p=(_udashPulls||[]).find(x=>x.id===pullId);
  if(!p||p.undone_at) return;
  document.getElementById('edit-pull-id').value=p.id;
  document.getElementById('pull-modal-title').textContent='Edit Pull';
  document.getElementById('pull-modal-desc').textContent='Update the destination, bonus, or pay rate for this pull';

  const date=new Date(String(p.pull_date).slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const shiftSel=document.getElementById('pull-shift-sel');
  shiftSel.innerHTML=`<option value="edit">${date} · ${p.from_location_name||'Original'} · ${String(p.shift_start||'').slice(0,5)}–${String(p.shift_end||'').slice(0,5)}</option>`;
  shiftSel.value='edit';
  shiftSel.disabled=true;

  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select destination location…</option>'+
    allLocs.filter(l=>l.id!==p.from_location_id).map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  locSel.value=p.to_location_id||'';

  document.getElementById('pull-has-bonus').checked=!!p.has_bonus;
  document.getElementById('pull-pay-rate-mode').value=p.pay_rate_mode||'destination';
  document.getElementById('pull-undo-btn').style.display='';
  document.getElementById('pull-result').style.display='none';
  const btn=document.getElementById('pull-submit-btn');
  btn.disabled=false; btn.textContent='Save Pull';
  document.getElementById('pull-modal').classList.add('open');
}

function onPullShiftChange(){
  const idx=document.getElementById('pull-shift-sel').value;
  if(idx==='') return;
  const shift=_pullShiftList[parseInt(idx)];
  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select destination location…</option>'+
    allLocs.filter(l=>l.id!==shift.locationId).map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
}

async function submitPull(){
  const editPullId=document.getElementById('edit-pull-id').value;
  const idx=document.getElementById('pull-shift-sel').value;
  const toLoc=document.getElementById('pull-to-loc-sel').value;
  if(!editPullId&&idx===''){ showToast('Select a shift',true); return; }
  if(!toLoc){ showToast('Select a destination location',true); return; }
  const shift=editPullId?null:_pullShiftList[parseInt(idx)];
  const hasBonus=document.getElementById('pull-has-bonus').checked;
  const payRateMode=document.getElementById('pull-pay-rate-mode').value;
  const btn=document.getElementById('pull-submit-btn');
  if(editPullId){
    btn.disabled=true; btn.textContent='Saving...';
    const res=await apiFetch(`/api/pulls/admin/${editPullId}`,{method:'PUT',body:{to_location_id:toLoc,has_bonus:hasBonus,pay_rate_mode:payRateMode}});
    if(res?.ok){
      showToast('Pull updated ✓');
      closePullModal();
      const sr=await apiFetch(`/api/admin/users/${viewUserId}/shifts`);
      if(sr?.ok) allShifts[viewUserId]=sr.shifts.map(normalizeShift);
      await loadUserPulls(viewUserId);
    } else {
      const el=document.getElementById('pull-result');
      el.textContent=res?.error||'Failed to update pull';
      el.style.display='block';
      btn.disabled=false; btn.textContent='Save Pull';
    }
    return;
  }
  btn.disabled=true; btn.textContent='Creating…';
  const body={user_id:viewUserId,shift_id:shift.isBase?null:shift.id,from_location_id:shift.locationId,
    to_location_id:toLoc,pull_date:shift.date,shift_start:shift.start,shift_end:shift.end,has_bonus:hasBonus,pay_rate_mode:payRateMode};
  const res=await apiFetch('/api/pulls/admin',{method:'POST',body});
  if(res?.ok){
    showToast('Pull created ✓');
    closePullModal();
    const sr=await apiFetch(`/api/admin/users/${viewUserId}/shifts`);
    if(sr?.ok) allShifts[viewUserId]=sr.shifts.map(normalizeShift);
    if(shift.isBase){
      const suppRes=await apiFetch('/api/admin/suppressed-dates');
      if(suppRes?.ok){
        allSuppressed={};
        for(const row of suppRes.suppressed){
          if(!allSuppressed[row.user_id]) allSuppressed[row.user_id]=new Set();
          allSuppressed[row.user_id].add(row.date);
        }
      }
    }
    await loadUserPulls(viewUserId);
  } else {
    const el=document.getElementById('pull-result');
    el.textContent=res?.error||'Failed to create pull';
    el.style.display='block';
    btn.disabled=false; btn.textContent='Create Pull';
  }
}

async function undoPull(pullId){
  if(!confirm('Undo this pull? The shift will be reverted to its original location.')) return;
  showToast('Undoing pull…');
  const res=await apiFetch(`/api/pulls/admin/${pullId}`,{method:'DELETE'});
  if(res?.ok){
    const sr=await apiFetch(`/api/admin/users/${viewUserId}/shifts`);
    if(sr?.ok) allShifts[viewUserId]=sr.shifts.map(normalizeShift);
    const suppRes=await apiFetch('/api/admin/suppressed-dates');
    if(suppRes?.ok){
      allSuppressed={};
      for(const row of suppRes.suppressed){
        if(!allSuppressed[row.user_id]) allSuppressed[row.user_id]=new Set();
        allSuppressed[row.user_id].add(row.date);
      }
    }
    await loadUserPulls(viewUserId);
    showToast('Pull undone ✓');
  } else {
    showToast(res?.error||'Failed to undo pull',true);
  }
}

async function undoPullFromModal(){
  const pullId=document.getElementById('edit-pull-id').value;
  if(!pullId) return;
  await undoPull(pullId);
  closePullModal();
}

function renderPullsList(){
  const section=document.getElementById('udash-pulls-section');
  if(!section) return;
  if(!_udashPulls.length){
    section.innerHTML='<div class="section-label" style="margin-top:20px;margin-bottom:8px">Pull History</div><div style="font-size:12px;color:var(--muted);font-family:var(--mono)">No pulls recorded for this employee.</div>';
    return;
  }
  const periodPulls=_udashPeriodPulls||[];
  const allPulls=_udashPulls;

  const renderRow=(p,canEdit)=>{
    const date=new Date(String(p.pull_date).slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
    const bonusBadge=p.has_bonus
      ?`<span style="color:var(--green);font-family:var(--mono);font-size:11px">+$${parseFloat(p.bonus_amount||0).toFixed(0)}</span>`
      :`<span style="color:var(--muted);font-size:11px">no bonus</span>`;
    const undoneBadge=p.undone_at?`<span style="font-size:10px;color:var(--dim);font-family:var(--mono);background:var(--bg3);border-radius:3px;padding:1px 5px">undone</span>`:'';
    const rateBadge=p.pay_rate_mode==='original'
      ?`<span style="font-size:10px;color:var(--accent);font-family:var(--mono);background:rgba(91,143,255,.1);border-radius:3px;padding:1px 5px">original rate</span>`
      :`<span style="font-size:10px;color:var(--muted);font-family:var(--mono);background:var(--bg3);border-radius:3px;padding:1px 5px">destination rate</span>`;
    const editBtn=canEdit?`<button class="btn btn-ghost btn-sm" onclick="editPull('${p.id}')">Edit</button>`:'';
    return `<div style="display:flex;align-items:center;gap:12px;padding:10px 14px;border-bottom:1px solid var(--border);${p.undone_at?'opacity:.5':''}">
      <div style="flex:1;min-width:0">
        <div style="font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          ${date} · <span>${p.from_location_name||'Base'}</span><span style="color:var(--muted)">→</span><span>${p.to_location_name||'—'}</span>
          ${bonusBadge}${rateBadge}${undoneBadge}
        </div>
        <div style="font-size:11px;font-family:var(--mono);color:var(--muted)">${String(p.shift_start||'').slice(0,5)}–${String(p.shift_end||'').slice(0,5)}</div>
      </div>
      ${editBtn}
    </div>`;
  };

  let html=`<div class="section-label" style="margin-top:20px;margin-bottom:8px">Current Pay Period Pulls</div>`;
  if(!periodPulls.length){
    html+='<div style="font-size:12px;color:var(--muted);font-family:var(--mono);margin-bottom:16px">No pulls in this pay period.</div>';
  } else {
    html+=`<div class="card" style="padding:0;margin-bottom:16px">${periodPulls.map(p=>renderRow(p,true)).join('')}</div>`;
  }
  if(allPulls.length>periodPulls.length){
    html+=`<div class="section-label" style="margin-bottom:8px">All Pulls</div>
      <div class="card" style="padding:0">${allPulls.map(p=>renderRow(p,!p.undone_at)).join('')}</div>`;
  }
  section.innerHTML=html;
}

function exportPayrollPDF(){
  const u=allUsers.find(u=>u.id===viewUserId);
  const name=u?(u.name||u.email):'Employee';
  const rows=_udashRows, totHrs=_udashTotHrs, label=_udashPPLabel;
  const pullBonus=_udashPullBonus||0;
  const shiftOnlyPay=_udashTotPay-pullBonus;
  const periodPulls=_udashPeriodPulls||[];
  if(!rows.length&&!periodPulls.length){ showToast('No shifts to export for this period',true); return; }

  const pullSection=periodPulls.length?`
    <div style="margin-top:24px">
      <h3 style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#555;margin-bottom:8px">Pull Bonuses</h3>
      <table>
        <thead><tr><th>Date</th><th>From</th><th>To</th><th>Shift</th><th colspan="2">Bonus</th></tr></thead>
        <tbody>
          ${periodPulls.map(p=>`<tr>
            <td class="mono">${new Date(String(p.pull_date).slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})}</td>
            <td>${p.from_location_name||'—'}</td>
            <td>${p.to_location_name||'—'}</td>
            <td class="mono">${String(p.shift_start||'').slice(0,5)}–${String(p.shift_end||'').slice(0,5)}</td>
            <td colspan="2" class="mono green">+${formatPay(parseFloat(p.bonus_amount||0))}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`:'';

  const tfootHTML=pullBonus>0?`<tfoot>
    <tr class="foot"><td colspan="4">Shift Subtotal</td><td class="mono">${totHrs.toFixed(2)}h</td><td class="mono green">${formatPay(shiftOnlyPay)}</td></tr>
    <tr style="background:#f9f9f9"><td colspan="5" style="font-weight:600">Pull Bonus</td><td class="mono green">+${formatPay(pullBonus)}</td></tr>
    <tr class="foot"><td colspan="4"><strong>Total</strong></td><td class="mono"><strong>${totHrs.toFixed(2)}h</strong></td><td class="mono green"><strong>${formatPay(_udashTotPay)}</strong></td></tr>
  </tfoot>`:`<tfoot><tr class="foot"><td colspan="4">Total</td><td class="mono">${totHrs.toFixed(2)}h</td><td class="mono green">${formatPay(_udashTotPay)}</td></tr></tfoot>`;

  const win=window.open('','_blank');
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payroll — ${name}</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:32px;color:#111;font-size:13px}
    .header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px}
    h2{font-size:22px;font-weight:700;margin-bottom:4px}
    .sub{color:#666;font-size:12px}
    .print-btn{padding:8px 18px;background:#111;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px}
    table{width:100%;border-collapse:collapse;margin-top:4px}
    th{text-align:left;padding:9px 12px;background:#f4f4f4;border-bottom:2px solid #ddd;font-weight:600;font-size:12px;text-transform:uppercase;letter-spacing:.04em}
    td{padding:8px 12px;border-bottom:1px solid #eee;font-variant-numeric:tabular-nums}
    .mono{font-family:'SF Mono',Menlo,monospace;font-size:12px}
    .green{color:#1a7f4b;font-weight:600}
    .foot td{font-weight:700;background:#f9f9f9;border-top:2px solid #ccc;border-bottom:none}
    .caption{margin-top:20px;font-size:11px;color:#aaa}
    @media print{.print-btn{display:none}body{padding:16px}}
  </style></head><body>
  <div class="header">
    <div>
      <h2>${name}</h2>
      <div class="sub">Pay Period: ${label}</div>
      <div class="sub" style="margin-top:2px">Generated ${new Date().toLocaleDateString('en-US',{month:'long',day:'numeric',year:'numeric'})}</div>
    </div>
    <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
  </div>
  <table>
    <thead><tr><th>Date</th><th>Location</th><th>Start</th><th>End</th><th>Hours</th><th>Earnings</th></tr></thead>
    <tbody>
      ${rows.map(s=>`<tr>
        <td class="mono">${new Date(s.date+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})}${s.isPulled?` <span style="background:#fff3e0;color:#c07000;border-radius:3px;font-size:9px;padding:1px 4px;font-weight:700">PULL</span>`:''}</td>
        <td>${s.isPulled&&s.pulledFromLocationName?`<span style="text-decoration:line-through;opacity:.5">${escapeHtml(s.pulledFromLocationName)}</span> → `:''}${escapeHtml(s.location_name||'—')}</td>
        <td class="mono">${s.start}</td>
        <td class="mono">${s.end}</td>
        <td class="mono">${s.h.toFixed(2)}h${s.otH>0?` <span style="color:#c07000">(${s.otH.toFixed(2)}h OT)</span>`:''}${s.holidayHrs>0?` <span style="color:#be185d">(${s.holidayHrs.toFixed(2)}h holiday)</span>`:''}</td>
        <td class="mono green">${formatPay(s.p)}</td>
      </tr>`).join('')}
    </tbody>
    ${tfootHTML}
  </table>
  ${pullSection}
  <div class="caption">ShiftTrack Payroll Export · Estimated earnings only</div>
  </body></html>`);
  win.document.close();
}

async function editShiftNote(shiftId, e){
  e.stopPropagation();
  const shift=Object.values(allShifts).flat().find(s=>s.id===shiftId);
  const current=shift?.adminNotes||'';
  const note=window.prompt('Admin note for this shift (visible to employee, not editable by them):', current);
  if(note===null) return;
  const data=await apiFetch(`/api/admin/shifts/${shiftId}/notes`,{method:'PATCH',body:{admin_notes:note.trim()}});
  if(data?.ok){
    if(shift) shift.adminNotes=note.trim();
    renderUserDashboard();
    showToast('Note saved');
  } else showToast(data?.error||'Failed to save note',true);
}

// ══════════════════════════════
//  MANAGE USERS (Accounts panel)
// ══════════════════════════════
function populateNewLocationSelect(){
  const sel=document.getElementById('new-location');
  if(!sel) return;
  const cur=sel.value;
  sel.innerHTML='<option value="">— None —</option>'+allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  if(cur) sel.value=cur;
}

function renderManageUsers(){
  populateNewLocationSelect();
  const el=document.getElementById('manage-users-list');
  if(!el) return;
  if(!allUsers.length){ el.innerHTML='<div class="empty">No users yet</div>'; return; }
  el.innerHTML=allUsers.map((u,i)=>`
    <div style="display:flex;align-items:center;gap:12px;padding:12px 16px;${i<allUsers.length-1?'border-bottom:1px solid var(--border)':''}">
      <div style="flex:1;min-width:0">
        <div style="font-weight:600;font-size:13px;display:flex;align-items:center;gap:6px">
          ${escapeHtml(u.name||'—')}
          ${u.position?`<span class="badge ${POSITIONS.includes(u.position)?u.position.toLowerCase():'pos'}">${escapeHtml(u.position)}</span>`:''}
          ${u.work_type==='block'?'<span class="badge" style="background:rgba(255,140,0,.15);color:#ff8c00;border:1px solid rgba(255,140,0,.3)">block</span>':''}
        </div>
        <div style="font-size:11px;font-family:var(--mono);color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(u.email)}</div>
      </div>
      <button class="btn btn-ghost btn-sm" onclick="openEditUserModal('${u.id}')">Edit</button>
    </div>`).join('');
}

function openEditUserModal(id){
  const u=allUsers.find(u=>u.id===id);
  if(!u) return;
  document.getElementById('edit-user-id').value=id;
  document.getElementById('edit-user-title').textContent=`Edit — ${u.name||u.email}`;
  document.getElementById('edit-name').value=u.name||'';
  document.getElementById('edit-email').value=u.email;
  document.getElementById('edit-position').value=u.position||'';
  document.getElementById('edit-role').value=u.role;
  document.getElementById('edit-work-type').value=u.work_type||'regular';
  document.getElementById('edit-gender').value=u.gender||'';
  document.getElementById('edit-password').value='';
  document.getElementById('edit-hire-date').value=u.hire_date?u.hire_date.slice(0,10):'';
  // Populate + set location
  const locSel=document.getElementById('edit-location');
  locSel.innerHTML='<option value="">— None —</option>'+allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  locSel.value=u.location_id||'';
  document.getElementById('edit-user-modal').classList.add('open');
  setTimeout(()=>document.getElementById('edit-name').focus(),100);
}

function closeEditUserModal(){ document.getElementById('edit-user-modal').classList.remove('open'); }

async function saveEditUser(){
  const id=document.getElementById('edit-user-id').value;
  const name=document.getElementById('edit-name').value.trim();
  const email=document.getElementById('edit-email').value.trim();
  const position=document.getElementById('edit-position').value;
  const location_id=document.getElementById('edit-location').value||null;
  const role=document.getElementById('edit-role').value;
  const work_type=document.getElementById('edit-work-type').value||'regular';
  const gender=document.getElementById('edit-gender').value||'';
  const password=document.getElementById('edit-password').value.trim();
  const hire_date=document.getElementById('edit-hire-date').value;
  if(!name){ showToast('Enter a name',true); return; }
  if(!email){ showToast('Enter an email',true); return; }
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ showToast('Enter a valid email address',true); return; }
  if(!hire_date){ showToast('Hire date is required',true); return; }
  if(password&&password.length<8){ showToast('Password must be at least 8 characters',true); return; }
  const body={name,email,position,location_id,role,hire_date,work_type,gender};
  if(password) body.password=password;
  const res=await apiFetch(`/api/admin/users/${id}`,{method:'PATCH',body});
  if(!res?.ok){ showToast(res?.error||'Failed to save',true); return; }
  closeEditUserModal(); await loadAll(); showToast('User updated ✓');
}

document.getElementById('edit-user-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('edit-user-modal')) closeEditUserModal(); });

function toggleUserDetail(id){
  const el=document.getElementById('detail-'+id);
  if(el) el.classList.toggle('open');
}

async function deactivateUser(id,name){
  if(!confirm(`Deactivate ${name}?\n\nThey will no longer be able to log in, but all their shift history will be preserved.`)) return;
  const res=await apiFetch(`/api/admin/users/${id}/deactivate`,{method:'PATCH'});
  if(res?.ok){ await loadAll(); showToast('User deactivated'); }
  else showToast(res?.error||'Failed to deactivate',true);
}

async function reactivateUser(id,name){
  if(!confirm(`Reactivate ${name}? They will be able to log in again.`)) return;
  const res=await apiFetch(`/api/admin/users/${id}/reactivate`,{method:'PATCH'});
  if(res?.ok){ await loadAll(); showToast('User reactivated'); }
  else showToast(res?.error||'Failed to reactivate',true);
}

async function permanentDeleteUser(id,name){
  if(!confirm(`Permanently delete ${name}?\n\nThis will remove their account and ALL shift history. This cannot be undone.`)) return;
  if(!confirm(`Are you sure? This is irreversible.\n\nType OK to confirm deletion of ${name}.`)) return;
  const res=await apiFetch(`/api/admin/users/${id}`,{method:'DELETE'});
  if(res?.ok){ await loadAll(); showToast(`${name} permanently deleted`); }
  else showToast(res?.error||'Failed to delete',true);
}

// ══════════════════════════════
//  LOCATIONS
// ══════════════════════════════
// ── Drive times between houses (routes/travel.js) ──
// Optional: while travelStatus is null or disabled, the Locations panel looks
// exactly as it did before.
let travelStatus=null;
async function loadTravelStatus(){
  try{
    const r=await apiFetch('/api/travel/status');
    travelStatus=r?.ok?r:null;
  }catch(e){ travelStatus=null; }
  renderTravelBar();
  renderLocs();
}

function renderTravelBar(){
  const el=document.getElementById('travel-bar');
  if(!el) return;
  if(!travelStatus?.enabled){ el.style.display='none'; el.innerHTML=''; return; }
  const usable=allLocs.filter(travelReady).length;
  const missing=allLocs.filter(l=>l.address&&(!travelReady(l)||l.geo_source==='auto_zip')).length;
  const who={nobody:'shown to nobody yet (testing)',some:'shown to a few people (testing)',everyone:'shown to everyone'}[travelStatus.showing]||'';
  el.style.display='flex';
  el.innerHTML=`<div class="travel-bar-txt">🚗 <b>Drive times</b> · ${usable} houses ready${missing?` · <span class="warn">${missing} need checking</span>`:''} · ${who}</div>
    <button class="btn btn-ghost btn-xs" onclick="refreshTravel(this)">Refresh</button>`;
}

async function refreshTravel(btn){
  btn.disabled=true; btn.textContent='Working…';
  try{
    const r=await apiFetch('/api/travel/refresh',{method:'POST',body:{force:true}});
    if(!r?.ok) showToast(r?.error||'Drive times could not be refreshed',true);
    else if(r.running) showToast('Still working — check back in a minute');
    else showToast(`Drive times: ${r.places} houses${r.notFound?`, ${r.notFound} addresses not found`:''}`);
  }catch(e){ showToast('Drive times could not be refreshed',true); }
  const lr=await apiFetch('/api/locations').catch(()=>null);
  if(lr?.ok) allLocs=lr.locations;
  await loadTravelStatus();
}

// A house's map point counts only if it was found for its CURRENT address.
function travelReady(l){
  return l.geo_status==='ok' && l.lat!=null && l.lng!=null && l.geo_address===l.address;
}

// Opens the house's map point, so the admin can check the pin is on the house.
function openMapPin(lat,lng){
  const ll=`${lat},${lng}`;
  const ua=navigator.userAgent;
  const url=/iPad|iPhone|iPod/.test(ua)?`maps://?q=${ll}&ll=${ll}`
    :/Android/.test(ua)?`geo:${ll}?q=${ll}`
    :`https://www.google.com/maps/search/?api=1&query=${ll}`;
  const a=document.createElement('a');
  a.href=url; a.target='_blank'; a.rel='noopener';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

function travelChipHTML(l){
  if(!travelStatus?.enabled || !l.address) return '';
  const pinBtn=`<button onclick="openMapPin(${Number(l.lat)},${Number(l.lng)})">check pin</button>`;
  if(travelReady(l) && l.geo_source==='auto_zip') return `<div class="loc-travel warn">⚠ Found only without the ZIP code on file. Please ${pinBtn} and the ZIP.</div>`;
  if(travelReady(l)) return `<div class="loc-travel ok">🚗 Drive times on · ${pinBtn}</div>`;
  if(l.geo_status==='not_found' && l.geo_address===l.address) return `<div class="loc-travel warn">⚠ Address not found. Edit the house: tap Find, or tap the house on the map.</div>`;
  return `<div class="loc-travel">🚗 Drive times pending</div>`;
}

function renderLocs(){
  const container=document.getElementById('locs-container');
  if(!container) return;

  if(!allLocs.length && !allRegions.length){
    container.innerHTML=`<div class="loc-root-empty">
      <div class="loc-root-empty-icon">🏠</div>
      <div class="loc-root-empty-title">No locations yet</div>
      <div class="loc-root-empty-sub">Start by creating a region, then add locations to it</div>
      <button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="openRegionModal()">＋ Create first region</button>
    </div>`;
    return;
  }

  const byRegion={};
  const unassigned=[];
  for(const loc of allLocs){
    if(loc.region_id){ (byRegion[loc.region_id]=byRegion[loc.region_id]||[]).push(loc); }
    else { unassigned.push(loc); }
  }

  let html='';
  for(const region of allRegions){
    const locs=byRegion[region.id]||[];
    const addrHtml=region.office_address
      ?`<div class="region-haddr"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:11px;height:11px;flex-shrink:0"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>${region.office_address}</div>`
      :'';
    const cardsHtml=locs.length
      ?locs.map(l=>renderLocCard(l)).join('')
      :`<div class="loc-empty-region">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="width:32px;height:32px"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
          <div style="font-size:12px">No locations in this region yet</div>
          <button class="btn btn-ghost btn-xs" onclick="openLocModal(null,'${region.id}')">＋ Add Location</button>
        </div>`;
    html+=`<div class="region-group">
      <div class="region-header">
        <div class="region-header-left">
          <div class="region-title">Region</div>
          <div class="region-hname">${region.name}</div>
          ${addrHtml}
        </div>
        <div class="region-header-right">
          <span class="region-count">${locs.length} location${locs.length===1?'':'s'}</span>
          <button class="btn btn-ghost btn-xs" onclick="openRegionModal('${region.id}')">Edit</button>
          <button class="btn btn-ghost btn-xs" onclick="openLocModal(null,'${region.id}')">＋ Add</button>
        </div>
      </div>
      <div class="loc-grid">${cardsHtml}</div>
    </div>`;
  }

  if(unassigned.length){
    html+=`<div class="region-group unassigned-group">
      <div class="region-header">
        <div class="region-header-left">
          <div class="region-title">Unassigned</div>
          <div class="region-hname" style="color:var(--muted)">No Region</div>
        </div>
        <span class="region-count">${unassigned.length}</span>
      </div>
      <div class="loc-grid">${unassigned.map(l=>renderLocCard(l)).join('')}</div>
    </div>`;
  }

  if(!allRegions.length && !unassigned.length){
    html=`<div class="loc-root-empty">
      <div class="loc-root-empty-icon">🏠</div>
      <div class="loc-root-empty-title">No locations yet</div>
      <div class="loc-root-empty-sub">Add your first location to get started</div>
    </div>`;
  }

  container.innerHTML=html;
}

function renderLocCard(l){
  const rate=parseFloat(l.rate).toFixed(2);
  const specialist=l.specialist_name||null;
  const consumers=l.consumer_count||0;
  const addrBtn=l.address
    ?`<div class="loc-addr-row"><button data-addr="${escapeHtml(l.address.replace(/"/g,'&quot;'))}" onclick="openMapAddress(this.dataset.addr)" style="display:inline-flex;align-items:center;gap:5px;color:var(--accent);background:none;border:none;cursor:pointer;font-size:11px;font-family:var(--mono);padding:0;max-width:100%;"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:12px;height:12px;flex-shrink:0"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(l.address)}</span></button></div>`
    :'';
  const posType=l.position_type||'none';
  const posLabel={'tc':'TC','src':'SRC','dsp':'DSP'}[posType]||null;
  const posBadge=posLabel?`<span style="background:rgba(255,255,255,.12);color:#fff;border-radius:3px;font-size:9px;font-family:var(--mono);padding:1px 5px;margin-left:4px">${posLabel}</span>`:'';
  const gtype=l.gender_type||'mixed';
  const gBadge=gtype==='male'?`<span style="background:rgba(56,189,248,.15);color:#38bdf8;border-radius:3px;font-size:9px;font-family:var(--mono);padding:1px 5px;margin-left:4px">♂ Male</span>`:gtype==='female'?`<span style="background:rgba(244,114,182,.15);color:#f472b6;border-radius:3px;font-size:9px;font-family:var(--mono);padding:1px 5px;margin-left:4px">♀ Female</span>`:'';
  return `<div class="loc-card">
    <div class="loc-card-accent" style="background:${l.color}"></div>
    <div class="loc-card-content">
      <div class="loc-card-top">
        <div class="loc-card-name">${escapeHtml(l.name)}${posBadge}${gBadge}</div>
        <button class="btn btn-ghost btn-xs" onclick="openLocModal('${l.id}')">Edit</button>
      </div>
      <div class="loc-stats">
        <div class="loc-stat"><span>Pay rate</span><b class="green">$${rate}/hr</b></div>
        <div class="loc-stat"><span>Consumers</span><b>${consumers}</b></div>
        <div class="loc-stat"><span>Specialist</span><b>${specialist||'<span style="color:var(--muted)">—</span>'}</b></div>
      </div>
      ${addrBtn}
      ${travelChipHTML(l)}
    </div>
  </div>`;
}

function _populateLocModalDropdowns(presetRegionId=null){
  const regSel=document.getElementById('loc-region');
  regSel.innerHTML='<option value="">— None —</option>'+allRegions.map(r=>`<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('');
  if(presetRegionId) regSel.value=presetRegionId;

  const specSel=document.getElementById('loc-specialist');
  const specialists=allUsers.filter(u=>u.role==='specialist');
  specSel.innerHTML='<option value="">— None —</option>'+specialists.map(u=>`<option value="${u.id}">${escapeHtml(u.name)}</option>`).join('');
  if(!specialists.length){
    specSel.innerHTML='<option value="" disabled>No specialists — create a user with Specialist role</option>';
  }
}

function onLocPosTypeChange(){
  const pt=document.getElementById('loc-position-type').value;
  const rateRow=document.getElementById('loc-rate-row');
  if(rateRow) rateRow.style.display=(pt==='none')?'':'none';
  const rateEl=document.getElementById('loc-rate');
  if(pt==='tc'||pt==='src'){ if(rateEl) rateEl.value='22.25'; }
  else if(pt==='dsp'){        if(rateEl) rateEl.value='19.25'; }
}
function openLocModal(id=null, presetRegionId=null){
  document.getElementById('loc-edit-id').value=id||'';
  document.getElementById('loc-modal-title').textContent=id?'Edit Location':'Add Location';
  document.getElementById('loc-delete-btn').style.display=id?'block':'none';
  document.querySelectorAll('.csw').forEach(s=>s.classList.remove('selected'));
  document.querySelector('.csw').classList.add('selected');
  document.getElementById('loc-name').value='';
  document.getElementById('loc-rate').value='';
  document.getElementById('loc-address').value='';
  _locPin=null; _addrSeq++; hideAddrSuggestions();
  document.getElementById('loc-phone').value='';
  document.getElementById('loc-consumers').value='0';
  document.getElementById('loc-position-type').value='none';
  document.getElementById('loc-gender-type').value='mixed';
  _populateLocModalDropdowns(presetRegionId);
  if(id){
    const loc=allLocs.find(l=>l.id===id);
    if(loc){
      document.getElementById('loc-name').value=loc.name;
      document.getElementById('loc-rate').value=parseFloat(loc.rate).toFixed(2);
      document.getElementById('loc-address').value=loc.address||'';
      document.getElementById('loc-phone').value=loc.phone||'';
      document.getElementById('loc-consumers').value=loc.consumer_count||0;
      document.querySelectorAll('.csw').forEach(s=>s.classList.toggle('selected',s.dataset.c===loc.color));
      document.getElementById('loc-region').value=loc.region_id||'';
      document.getElementById('loc-specialist').value=loc.specialist_id||'';
      document.getElementById('loc-position-type').value=loc.position_type||'none';
      document.getElementById('loc-gender-type').value=loc.gender_type||'mixed';
    }
  }
  onLocPosTypeChange();
  document.getElementById('loc-modal').classList.add('open');
  // The house's saved pin, only if it belongs to the address now on file.
  const saved=id?allLocs.find(l=>l.id===id):null;
  const pin=saved&&saved.lat!=null&&saved.lng!=null&&saved.geo_address===saved.address
    ?{lat:Number(saved.lat),lng:Number(saved.lng)}:null;
  _locPin=pin?{...pin,touched:false,forText:saved.address||''}:null;
  initLocMap();
}
function closeLocModal(){ document.getElementById('loc-modal').classList.remove('open'); _addrSeq++; hideAddrSuggestions(); }
function pickColor(el){ document.querySelectorAll('.csw').forEach(s=>s.classList.remove('selected')); el.classList.add('selected'); }

// ── Address lookup: type the address, then Find (or Enter) ──────────────────
// This used to call the public OpenStreetMap Nominatim server on every
// keystroke, which its usage policy forbids, and which knows few house numbers
// in our area. Find now asks our API, which looks the address up in the U.S.
// Census geocoder (found all 40 real houses; see utils/geocodeCensus.js) and
// answers with the official address, ZIP included. Picking a result drops the
// map pin there; the pin is what gets saved. Typing by hand still works.
let _addrSeq=0;

// Every keystroke (and opening or closing the form) bumps _addrSeq at once,
// so an answer to an older lookup can never reopen out-of-date results.
function onLocAddressInput(){
  const val=document.getElementById('loc-address').value.trim();
  // A pin that came from a result belongs to that result's address; once the
  // address is changed it no longer counts (the server looks the new address
  // up). A pin placed by hand stays, with a warning to check it.
  if(_locPin && _locPin.touched && !_locPin.manual && val!==_locPin.forText) _locPin.touched=false;
  ++_addrSeq;
  hideAddrSuggestions();
  updateLocMapHint();
}

function findAddressNow(){
  const val=document.getElementById('loc-address').value.trim();
  const seq=++_addrSeq;
  if(val.length<4){ _showAddrNote('Type the full address first: number, street, town.'); return; }
  _showAddrNote('Looking it up…');
  _fetchAddrSuggestions(val,seq);
}

async function _fetchAddrSuggestions(q,seq){
  try{
    const r=await apiFetch('/api/travel/address-search',{method:'POST',body:{q}});
    if(seq!==_addrSeq) return; // the address changed since this lookup went out
    if(!r?.ok){ _showAddrNote(r?.error||'Address lookup is unavailable right now. Tap the house on the map below.'); return; }
    _renderAddrSuggestions(r.results);
  }catch(e){
    if(seq===_addrSeq) _showAddrNote('Address lookup is unavailable right now. Tap the house on the map below.');
  }
}

function _renderAddrSuggestions(results){
  const el=document.getElementById('loc-address-suggestions');
  if(!el) return;
  if(!results||!results.length){
    _showAddrNote('No match found. Check the number and street, or tap the house on the map below.');
    return;
  }
  el.innerHTML=results.map(r=>{
    const cut=r.label.indexOf(',');
    const main=cut>0?r.label.slice(0,cut):r.label;
    const sub=cut>0?r.label.slice(cut+1).trim():'';
    return `<div class="addr-sugg-item" data-label="${escapeHtml(r.label)}" data-lat="${Number(r.lat)}" data-lng="${Number(r.lng)}" onclick="pickAddrSuggestion(this)">
      <div class="addr-sugg-main">${escapeHtml(main)}</div>
      ${sub?`<div class="addr-sugg-sub">${escapeHtml(sub)}</div>`:''}
    </div>`;
  }).join('')+`<div class="addr-sugg-credit">Address lookup: U.S. Census Bureau</div>`;
  el.classList.add('open');
}

function _showAddrNote(text){
  const el=document.getElementById('loc-address-suggestions');
  if(!el) return;
  el.innerHTML=`<div class="addr-sugg-empty">${escapeHtml(text)}</div>`;
  el.classList.add('open');
}

function pickAddrSuggestion(item){
  const label=item.dataset.label;
  document.getElementById('loc-address').value=label;
  hideAddrSuggestions();
  setLocPin(Number(item.dataset.lat),Number(item.dataset.lng),{zoom:true,fromSuggestion:true});
}

// ── House map pin (Leaflet + OpenStreetMap tiles, admin panel only) ─────────
// The pin is the house's map point for drive times. It is only SENT on save
// when it was placed or moved in this form (_locPin.touched); otherwise the
// server keeps the saved point, or looks the address up again if it changed.
const LEAFLET_FILES={ js:'assets/js/vendor/leaflet-1.9.4.js', css:'assets/js/vendor/leaflet-1.9.4.css' };
let _leafletPromise=null, _locMap=null, _locMarker=null;
let _locPin=null; // { lat, lng, touched, manual, forText }

function loadLeaflet(){
  if(window.L&&window.L.map) return Promise.resolve();
  if(_leafletPromise) return _leafletPromise;
  _leafletPromise=new Promise((resolve,reject)=>{
    const css=document.createElement('link');
    css.rel='stylesheet'; css.href=LEAFLET_FILES.css;
    document.head.appendChild(css);
    const s=document.createElement('script');
    s.src=LEAFLET_FILES.js; s.onload=resolve; s.onerror=()=>reject(new Error('map library did not load'));
    document.head.appendChild(s);
  }).catch(e=>{ _leafletPromise=null; throw e; });
  return _leafletPromise;
}

// Where to look when there is no pin yet: the middle of the known houses.
function housesCentre(){
  const pts=allLocs.filter(l=>l.lat!=null&&l.lng!=null&&l.geo_status==='ok');
  if(!pts.length) return null;
  return [pts.reduce((a,l)=>a+Number(l.lat),0)/pts.length, pts.reduce((a,l)=>a+Number(l.lng),0)/pts.length];
}

async function initLocMap(){
  const group=document.getElementById('loc-map-group');
  try{ await loadLeaflet(); }
  catch(e){ group.style.display='none'; return; } // no map: the form works as before
  group.style.display='';
  if(!_locMap){
    _locMap=L.map('loc-map',{ zoomControl:true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      maxZoom:19, attribution:'© OpenStreetMap contributors',
    }).addTo(_locMap);
    _locMap.on('click',e=>setLocPin(e.latlng.lat,e.latlng.lng));
  }
  // Leaflet measured the box while the form was hidden; measure again.
  setTimeout(()=>{
    _locMap.invalidateSize();
    if(_locPin){ showLocMarker(); _locMap.setView([_locPin.lat,_locPin.lng],17); }
    else{
      if(_locMarker){ _locMarker.remove(); _locMarker=null; }
      const c=housesCentre();
      _locMap.setView(c||[39.8,-98.6], c?11:4);
    }
    updateLocMapHint();
  },60);
}

function showLocMarker(){
  if(!_locMap||!_locPin) return;
  if(!_locMarker){
    _locMarker=L.marker([_locPin.lat,_locPin.lng],{
      draggable:true, autoPan:true,
      icon:L.divIcon({ className:'loc-pin', html:'<span></span>', iconSize:[26,26], iconAnchor:[13,26] }),
    }).addTo(_locMap);
    _locMarker.on('dragend',()=>{ const p=_locMarker.getLatLng(); setLocPin(p.lat,p.lng); });
  } else {
    _locMarker.setLatLng([_locPin.lat,_locPin.lng]);
  }
}

function setLocPin(lat,lng,opts={}){
  if(!Number.isFinite(lat)||!Number.isFinite(lng)) return;
  _locPin={ lat, lng, touched:true, manual:!opts.fromSuggestion, forText:document.getElementById('loc-address').value.trim() };
  showLocMarker();
  if(_locMap&&opts.zoom) _locMap.setView([lat,lng],18);
  updateLocMapHint();
}

function updateLocMapHint(){
  const el=document.getElementById('loc-map-hint');
  if(!el) return;
  const text=document.getElementById('loc-address').value.trim();
  let msg, warn=false;
  if(!_locPin) msg='Type the address and tap Find, or tap the house on the map.';
  else if(!_locPin.touched && text!==_locPin.forText){
    msg='Address changed: the pin will be looked up again when you save. Or move it yourself.'; warn=true;
  }
  else if(_locPin.touched && text!==_locPin.forText){
    msg='You changed the address after placing the pin. Check the pin is still on the house.'; warn=true;
  }
  else msg='Pin set. Drag it if it isn\'t exactly on the house.';
  el.textContent=msg;
  el.classList.toggle('warn',warn);
}

function locMapUseMyLocation(btn){
  if(!navigator.geolocation){ showToast('Location is not available on this device',true); return; }
  const label=btn.textContent;
  btn.disabled=true; btn.textContent='Finding you…';
  navigator.geolocation.getCurrentPosition(
    pos=>{ btn.disabled=false; btn.textContent=label; setLocPin(pos.coords.latitude,pos.coords.longitude,{zoom:true}); },
    ()=>{ btn.disabled=false; btn.textContent=label; showToast('Could not get your location',true); },
    { enableHighAccuracy:true, timeout:15000, maximumAge:0 }
  );
}

function hideAddrSuggestions(){
  const el=document.getElementById('loc-address-suggestions');
  if(el) el.classList.remove('open');
}

document.addEventListener('click',e=>{
  if(!e.target.closest('#loc-address-suggestions')&&e.target.id!=='loc-address') hideAddrSuggestions();
});

async function saveLoc(){
  const name=document.getElementById('loc-name').value.trim();
  const position_type=document.getElementById('loc-position-type').value||'none';
  const gender_type=document.getElementById('loc-gender-type').value||'mixed';
  const rate=parseFloat(document.getElementById('loc-rate').value);
  const color=document.querySelector('.csw.selected')?.dataset.c||'#5b8fff';
  const address=document.getElementById('loc-address').value.trim();
  const phone=document.getElementById('loc-phone').value.trim();
  const region_id=document.getElementById('loc-region').value||null;
  const specialist_id=document.getElementById('loc-specialist').value||null;
  const consumer_count=parseInt(document.getElementById('loc-consumers').value)||0;
  if(!name){ showToast('Enter a name',true); return; }
  if(position_type==='none'&&(isNaN(rate)||rate<0)){ showToast('Enter a valid rate',true); return; }
  const editId=document.getElementById('loc-edit-id').value;
  // The map pin, only when it was placed or moved in this form (see _locPin).
  const geo=_locPin&&_locPin.touched&&address?{lat:_locPin.lat,lng:_locPin.lng,label:address}:undefined;
  const res=await apiFetch(editId?`/api/locations/${editId}`:'/api/locations',
    {method:editId?'PUT':'POST',body:{name,rate:isNaN(rate)?0:rate,color,address,phone,region_id,specialist_id,consumer_count,position_type,gender_type,geo}});
  if(!res?.ok){ showToast(res?.error||'Failed to save',true); return; }
  closeLocModal(); await loadAll(); showToast('Location saved');
}

// The server refuses to delete a house that still has shifts, regular
// schedules, open shifts, swaps or pulls (deleting would erase them), and
// says what is left; that message is shown in full here.
async function deleteLoc(){
  const id=document.getElementById('loc-edit-id').value;
  const name=document.getElementById('loc-name').value.trim()||'this location';
  if(!confirm(`Delete ${name} permanently?\n\nThis can't be undone. A house that still has shifts or schedules won't be deleted, so nothing is erased by accident.`)) return;
  const res=await apiFetch(`/api/locations/${id}`,{method:'DELETE'});
  if(res?.ok){ closeLocModal(); await loadAll(); showToast('Location deleted'); }
  else if(res?.in_use) alert(res.error);
  else showToast(res?.error||'Failed to delete',true);
}

// ── REGION MODAL ──────────────────────────────────────────────
function openRegionModal(id=null){
  document.getElementById('region-edit-id').value=id||'';
  document.getElementById('region-modal-title').textContent=id?'Edit Region':'Add Region';
  document.getElementById('region-name').value='';
  document.getElementById('region-office-address').value='';
  if(id){
    const r=allRegions.find(r=>r.id===id);
    if(r){
      document.getElementById('region-name').value=r.name;
      document.getElementById('region-office-address').value=r.office_address||'';
    }
  }
  document.getElementById('region-modal').classList.add('open');
}

function openRegionModalInline(){
  closeLocModal();
  openRegionModal();
}

function closeRegionModal(){ document.getElementById('region-modal').classList.remove('open'); }

async function saveRegion(){
  const name=document.getElementById('region-name').value.trim();
  const office_address=document.getElementById('region-office-address').value.trim();
  if(!name){ showToast('Enter a region name',true); return; }
  const editId=document.getElementById('region-edit-id').value;
  const res=await apiFetch(editId?`/api/regions/${editId}`:'/api/regions',
    {method:editId?'PUT':'POST',body:{name,office_address}});
  if(!res?.ok){ showToast(res?.error||'Failed to save region',true); return; }
  closeRegionModal(); await loadAll(); showToast('Region saved');
}

// Close modals on backdrop click
document.getElementById('loc-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('loc-modal')) closeLocModal(); });
document.getElementById('region-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('region-modal')) closeRegionModal(); });

// ══════════════════════════════
//  CREATE ACCOUNT
// ══════════════════════════════
async function createAccount(){
  const name=document.getElementById('new-name').value.trim();
  const email=document.getElementById('new-email').value.trim();
  const password=document.getElementById('new-pass').value;
  const role=document.getElementById('new-role').value;
  const position=document.getElementById('new-position').value;
  const work_type=document.getElementById('new-work-type').value||'regular';
  const gender=document.getElementById('new-gender').value||'';
  const location_id=document.getElementById('new-location').value||null;
  const res=document.getElementById('create-result');

  const hire_date=document.getElementById('new-hire-date').value;
  if(!email||!password){ showToast('Email and password required',true); return; }
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){ showToast('Enter a valid email address',true); return; }
  if(password.length<8){ showToast('Password must be at least 8 characters',true); return; }
  if(!hire_date){ showToast('Hire date is required',true); return; }

  const data=await apiFetch('/api/admin/users',{method:'POST',body:{name,email,password,position,location_id,hire_date,role,work_type,gender}});
  res.style.display='block';
  if(data?.ok){
    res.style.color='var(--green)';
    res.textContent=`✓ Account created for ${email}`;
    adminFireConfetti();
    clearCreateForm();
    await loadAll();
    showToast('Account created ✓');
  } else {
    res.style.color='var(--red)';
    res.textContent='✗ '+(data?.error||'Failed to create account');
  }
}

function clearCreateForm(){
  ['new-name','new-email','new-pass','new-hire-date'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('new-role').value='user';
  document.getElementById('new-position').value='';
  document.getElementById('new-work-type').value='regular';
  document.getElementById('new-gender').value='';
  document.getElementById('new-location').value='';
  const r=document.getElementById('create-result');
  r.style.display='none'; r.textContent='';
}

const DAYS_FULL=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

// ══════════════════════════════
//  BASE SCHEDULE MANAGEMENT (ADMIN)
// ══════════════════════════════
let schedUserId = '';

async function openScheduleModal(userId, userName){
  schedUserId = userId;
  document.getElementById('sched-modal-title').textContent = `Schedule — ${userName}`;
  document.getElementById('sched-user-id').value = userId;
  const sel = document.getElementById('sched-loc');
  sel.innerHTML = allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  // Pre-select user's main location
  const user = allUsers.find(u=>u.id===userId);
  if(user?.location_id) sel.value = user.location_id;
  await renderSchedList();
  document.getElementById('sched-modal').classList.add('open');
}

async function renderSchedList(){
  const res = await apiFetch(`/api/admin/users/${schedUserId}/schedule`);
  const sched = res?.ok ? res.schedule : [];
  const el = document.getElementById('sched-list');
  document.getElementById('sched-clear-btn').style.display = sched.length ? '' : 'none';
  if(!sched.length){ el.innerHTML='<div class="empty" style="padding:14px">No base shifts yet</div>'; return; }
  el.innerHTML = sched.map(b=>`
    <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--border)">
      <div style="width:10px;height:10px;border-radius:2px;background:${b.color};flex-shrink:0"></div>
      <div style="flex:1;font-size:13px">
        <span style="font-weight:600">Week ${b.week} · ${DAYS_FULL[b.day_of_week]}</span>
        <span style="color:var(--muted);font-family:var(--mono);font-size:11px;margin-left:8px">${b.location_name} · ${b.start_time?.slice(0,5)}–${b.end_time?.slice(0,5)}</span>
      </div>
      <button class="btn btn-danger btn-sm" onclick="deleteSchedEntry('${b.id}')">✕</button>
    </div>`).join('');
}

async function addSchedEntry(){
  const week       = parseInt(document.getElementById('sched-week').value);
  const day        = parseInt(document.getElementById('sched-day').value);
  const locationId = document.getElementById('sched-loc').value;
  const start      = document.getElementById('sched-start').value;
  const end        = document.getElementById('sched-end').value;
  if(!locationId||!start||!end){ showToast('Fill in all fields',true); return; }

  // Use the schedule route but impersonate — we need to post on behalf of user
  // We'll use a direct admin endpoint
  const res = await apiFetch('/api/admin/schedule', {
    method:'POST',
    body:{ user_id:schedUserId, week, day_of_week:day, location_id:locationId, start_time:start, end_time:end }
  });
  if(!res?.ok){ showToast(res?.error||'Failed to add',true); return; }
  await renderSchedList();
  showToast('Shift added');
}

async function deleteSchedEntry(id){
  const res = await apiFetch(`/api/admin/schedule/${id}`,{method:'DELETE'});
  if(!res?.ok){ showToast('Failed to delete',true); return; }
  await renderSchedList();
  showToast('Shift removed');
}

async function clearSchedEntries(){
  if(!confirm('Clear all base shifts for this employee?')) return;
  const res = await apiFetch(`/api/admin/users/${schedUserId}/schedule`,{method:'DELETE'});
  if(!res?.ok){ showToast('Failed to clear schedule',true); return; }
  await renderSchedList();
  showToast('Schedule cleared');
}

function closeSchedModal(){ document.getElementById('sched-modal').classList.remove('open'); }
document.getElementById('sched-modal').addEventListener('click',e=>{ if(e.target===document.getElementById('sched-modal')) closeSchedModal(); });

// ══════════════════════════════
//  MAP HELPER — lets the OS pick the app
// ══════════════════════════════
function openMapAddress(address){
  const q = encodeURIComponent(address);
  const ua = navigator.userAgent;
  const url = /iPad|iPhone|iPod/.test(ua)
    ? `maps://?q=${q}`
    : /Android/.test(ua)
    ? `geo:0,0?q=${q}`
    : `https://www.google.com/maps/search/?api=1&query=${q}`;
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

// ══════════════════════════════
//  TOAST
// ══════════════════════════════
function showToast(msg,isErr=false){
  const t=document.getElementById('toast');
  t.textContent=msg; t.className=isErr?'err':'';
  t.classList.add('show');
  clearTimeout(t._t);
  t._t=setTimeout(()=>t.classList.remove('show','err'),2500);
}

// ══════════════════════════════
//  STAFFING VIEW
// ══════════════════════════════
let staffingView = 'month';
let staffingAnchor = new Date();
let staffingGapsOpen = false;

function staffingGoToday(){ staffingAnchor = new Date(); renderStaffing(); }

function toggleStfCard(hd){
  hd.classList.toggle('open');
  const card = hd.closest('.stf-house-card');
  if(card) card.classList.toggle('open-card', hd.classList.contains('open'));
  const body = hd.nextElementSibling;
  if(body) body.classList.toggle('open');
  const chevron = hd.querySelector('.stf-chevron');
  if(chevron) chevron.style.transform = hd.classList.contains('open') ? 'rotate(0deg)' : 'rotate(-90deg)';
}

function setStfView(v){
  staffingView = v;
  document.querySelectorAll('.stf-vtog').forEach(el => el.classList.remove('active'));
  document.getElementById('stf-v-' + v).classList.add('active');
  renderStaffing();
}

function staffingNav(dir){
  if(staffingView === 'month'){
    staffingAnchor = new Date(staffingAnchor.getFullYear(), staffingAnchor.getMonth() + dir, 1);
  } else if(staffingView === 'week'){
    const a = new Date(staffingAnchor); a.setDate(a.getDate() + dir * 7); staffingAnchor = a;
  } else {
    const a = new Date(staffingAnchor); a.setDate(a.getDate() + dir); staffingAnchor = a;
  }
  renderStaffing();
}

function toggleStaffingGaps(){
  staffingGapsOpen = !staffingGapsOpen;
  renderStaffing();
}

// Returns array of 7 Date objects for the week containing dateStr (Sun–Sat)
function weekDatesForDateStr(dateStr){
  const d = new Date(dateStr + 'T12:00:00');
  const sun = new Date(d); sun.setDate(d.getDate() - d.getDay());
  const dates = [];
  for(let i = 0; i < 7; i++){
    const dd = new Date(sun); dd.setDate(sun.getDate() + i); dates.push(dd);
  }
  return dates;
}

// Returns { locationId: [{ user, start, end, isBase }, ...] } for a date string
// One entry per person per house per day, so headcounts, coverage gaps and
// peak-staff figures count PEOPLE. Each entry carries every shift that person
// works at that house that day in `spans`, and the views list each one.
// It used to keep only the first shift per house: a second shift there the
// same day, or a base shift next to a logged one, silently disappeared.
function getDetailedStaffingForDate(dateStr){
  const byLoc = {};
  const wkDates = weekDatesForDateStr(dateStr);
  for(const u of allUsers){
    const shifts = allShifts[u.id] || [];
    const sched  = allSchedules[u.id] || [];
    const mine = {};   // locationId -> this person's entry there today
    const add = (locationId, start, end, isBase) => {
      let e = mine[locationId];
      if(!e){
        e = mine[locationId] = { user:u, start, end, isBase, spans:[] };
        (byLoc[locationId] = byLoc[locationId] || []).push(e);
      }
      // The same hours entered twice (e.g. a base shift also logged) show once.
      if(e.spans.some(sp => sp.start === start && sp.end === end)) return;
      e.spans.push({ start, end, isBase });
    };
    for(const s of shifts) if(s.date === dateStr) add(s.locationId, s.start, s.end, false);
    if(!allSuppressed[u.id]?.has(dateStr)){
      for(const b of sched) if(baseToDate(b, wkDates) === dateStr) add(b.locationId, b.start, b.end, true);
    }
  }
  for(const list of Object.values(byLoc)){
    for(const e of list){
      e.spans.sort((a,b) => a.start.localeCompare(b.start));
      // Earliest shift, kept for sorting and anything still reading these.
      e.start = e.spans[0].start; e.end = e.spans[0].end; e.isBase = e.spans[0].isBase;
    }
  }
  return byLoc;
}

// One row per shift (a person working two shifts at a house gets two rows),
// in time order. Headcounts still come from the entries themselves.
function staffingRows(entries){
  return entries
    .flatMap(e => e.spans.map(sp => ({ user:e.user, start:sp.start, end:sp.end, isBase:sp.isBase })))
    .sort((a,b) => a.start.localeCompare(b.start));
}

function renderStaffing(){
  const today = new Date(); today.setHours(0,0,0,0);
  const label = document.getElementById('staffing-label');
  document.getElementById('stf-gaps-btn')?.classList.toggle('active', staffingGapsOpen);
  if(staffingView === 'month'){
    const ref = new Date(staffingAnchor.getFullYear(), staffingAnchor.getMonth(), 1);
    label.textContent = ref.toLocaleDateString('en-US', { month:'long', year:'numeric' });
    renderStaffingMonth(ref, today);
  } else if(staffingView === 'week'){
    const wkDates = weekDatesForDateStr(toYMD(staffingAnchor));
    label.textContent = `${fmtShort(wkDates[0])} – ${fmtShort(wkDates[6])}`;
    renderStaffingWeek(wkDates, today);
  } else {
    const d = new Date(staffingAnchor); d.setHours(0,0,0,0);
    label.textContent = d.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric', year:'numeric' });
    renderStaffingDay(toYMD(d), today);
  }
  renderStaffingGaps();
}

function getStaffingRangeDates(){
  if(staffingView === 'month'){
    const ref = new Date(staffingAnchor.getFullYear(), staffingAnchor.getMonth(), 1);
    const days = new Date(ref.getFullYear(), ref.getMonth()+1, 0).getDate();
    return Array.from({length:days},(_,i)=>toYMD(new Date(ref.getFullYear(), ref.getMonth(), i+1)));
  }
  if(staffingView === 'week') return weekDatesForDateStr(toYMD(staffingAnchor)).map(toYMD);
  return [toYMD(staffingAnchor)];
}

function renderStaffingGaps(){
  const panel=document.getElementById('staffing-gaps-panel');
  if(!panel) return;
  if(!staffingGapsOpen){ panel.style.display='none'; panel.innerHTML=''; return; }
  const dates=getStaffingRangeDates();
  const gaps=[];
  const thin=[];
  for(const dateStr of dates){
    const staffing=getDetailedStaffingForDate(dateStr);
    for(const loc of allLocs){
      const entries=staffing[loc.id]||[];
      const row={ dateStr, loc, entries };
      if(entries.length===0) gaps.push(row);
      else if(entries.length===1) thin.push(row);
    }
  }
  const fmtDate=s=>new Date(s+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const card=(r,kind)=>`<button class="stf-gap-item ${kind}" onclick="stfMonthDayClick('${r.dateStr}','${r.loc.id}')">
    <span class="stf-gap-dot" style="background:${r.loc.color||'#888'}"></span>
    <span><b>${r.loc.name}</b><em>${fmtDate(r.dateStr)}</em></span>
    <strong>${kind==='empty'?'No staff':'1 staff'}</strong>
  </button>`;
  panel.style.display='';
  panel.innerHTML=`<div class="stf-gap-panel">
    <div class="stf-gap-summary">
      <div><strong>${gaps.length}</strong><span>uncovered</span></div>
      <div><strong>${thin.length}</strong><span>single-staffed</span></div>
      <div><strong>${dates.length}</strong><span>days scanned</span></div>
    </div>
    <div class="stf-gap-list">
      ${gaps.slice(0,12).map(r=>card(r,'empty')).join('')}
      ${thin.slice(0,8).map(r=>card(r,'thin')).join('')}
      ${!gaps.length&&!thin.length?'<div class="empty" style="padding:16px">No coverage gaps in this view</div>':''}
    </div>
  </div>`;
}

function stfGroupedLocs(){
  const byRegion = {};
  const unassigned = [];
  for(const loc of allLocs){
    if(loc.region_id){ (byRegion[loc.region_id] = byRegion[loc.region_id] || []).push(loc); }
    else { unassigned.push(loc); }
  }
  const groups = allRegions
    .filter(r => byRegion[r.id])
    .map(r => ({ region: r, locs: byRegion[r.id] }));
  return { groups, unassigned };
}

function stfRenderLocCards(cardFn){
  const { groups, unassigned } = stfGroupedLocs();
  if(!groups.length){
    return allLocs.map(cardFn).join('') || '<div class="empty">No locations configured</div>';
  }
  let html = groups.map(({region, locs}) =>
    `<div class="stf-region-hd"><span>${region.name}</span><span class="stf-region-count">${locs.length}</span></div>` +
    locs.map(cardFn).join('')
  ).join('');
  if(unassigned.length){
    html += `<div class="stf-region-hd stf-region-hd-unassigned"><span>Unassigned</span><span class="stf-region-count">${unassigned.length}</span></div>` +
      unassigned.map(cardFn).join('');
  }
  return html || '<div class="empty">No locations configured</div>';
}

function renderStaffingMonth(ref, today){
  const todayYMD = toYMD(today);
  const firstDay = ref.getDay();
  const daysInMonth = new Date(ref.getFullYear(), ref.getMonth()+1, 0).getDate();
  const cells = [];
  for(let i=0;i<firstDay;i++){
    const d=new Date(ref.getFullYear(),ref.getMonth(),-firstDay+i+1); cells.push({date:d,other:true});
  }
  for(let i=1;i<=daysInMonth;i++) cells.push({date:new Date(ref.getFullYear(),ref.getMonth(),i),other:false});
  while(cells.length%7!==0){
    const last=cells[cells.length-1].date; const d=new Date(last); d.setDate(d.getDate()+1); cells.push({date:d,other:true});
  }
  const staffingByDate = {};
  cells.filter(c=>!c.other).forEach(c=>{ staffingByDate[toYMD(c.date)]=getDetailedStaffingForDate(toYMD(c.date)); });

  const chevronSvg = `<svg class="stf-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(-90deg)"><polyline points="6 9 12 15 18 9"/></svg>`;
  document.getElementById('staffing-body').innerHTML = `<div class="stf-location-grid">${stfRenderLocCards(loc => {
    const c = loc.color || '#888';
    let coveredDays = 0;
    let peakStaff = 0;
    cells.filter(cell => !cell.other).forEach(({date}) => {
      const staff = staffingByDate[toYMD(date)]?.[loc.id] || [];
      if(staff.length) coveredDays++;
      if(staff.length > peakStaff) peakStaff = staff.length;
    });
    const cellsHtml = cells.map(({date,other})=>{
      const ymd = toYMD(date);
      const staff = other ? [] : (staffingByDate[ymd]?.[loc.id] || []);
      const isToday = ymd === todayYMD;
      const cls = 'stf-mcell' + (other?' stf-mcell-other':'') + (isToday?' stf-mcell-today':'');
      const clickAttr = other ? '' : `onclick="stfMonthDayClick('${ymd}','${loc.id}')"`;
      return `<div class="${cls}" ${clickAttr}>
        <div class="stf-mcell-dn">${date.getDate()}</div>
        ${!other && staff.length ? `<div class="stf-mcell-count" style="color:${c}">${staff.length}</div>` : ''}
      </div>`;
    }).join('');
    return `<div class="stf-house-card stf-location-card">
      <div class="stf-house-hd" onclick="toggleStfCard(this)">
        <div style="width:12px;height:12px;border-radius:3px;background:${c};flex-shrink:0"></div>
        <div class="stf-house-title">
          <div class="stf-house-name">${escapeHtml(loc.name)}</div>
          <div class="stf-house-meta">${coveredDays}/${daysInMonth} days covered · peak ${peakStaff}</div>
        </div>
        <div class="stf-house-count" style="color:${c};background:${c}18">${coveredDays} days</div>
        ${chevronSvg}
      </div>
      <div class="stf-card-body">
        <div class="stf-card-inner">
          <div class="stf-month-dow"><span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span></div>
          <div class="stf-month-grid">${cellsHtml}</div>
        </div>
      </div>
    </div>`;
  })}</div>`;
}

function renderStaffingWeek(wkDates, today){
  const todayYMD = toYMD(today);
  const ymds = wkDates.map(toYMD);
  const staffingByDay = {};
  ymds.forEach(ymd => { staffingByDay[ymd] = getDetailedStaffingForDate(ymd); });
  const DAY_ABBR = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const chevronSvg = `<svg class="stf-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(-90deg)"><polyline points="6 9 12 15 18 9"/></svg>`;

  document.getElementById('staffing-body').innerHTML = `<div class="stf-location-grid stf-week-grid">${stfRenderLocCards(loc => {
    const c = loc.color || '#888';
    const userMap = new Map();
    let staffedDays = 0;
    ymds.forEach(ymd => {
      const entries = staffingByDay[ymd]?.[loc.id] || [];
      if(entries.length) staffedDays++;
      entries.forEach(e => userMap.set(e.user.id, e.user));
    });
    const countBadge = userMap.size
      ? `<div class="stf-house-count" style="color:${c};background:${c}20">${userMap.size} staff</div>`
      : `<div class="stf-house-count" style="color:var(--muted);background:var(--bg3);border:1px dashed var(--border2)">No staff</div>`;
    const dayHeaders = wkDates.map((d,i)=>{
      const isToday = ymds[i] === todayYMD;
      return `<th style="${isToday?'color:var(--accent)':''}">${DAY_ABBR[i]}<br><span style="font-size:9px;opacity:.7">${d.getDate()}</span></th>`;
    }).join('');
    const bodyContent = userMap.size
      ? `<div style="overflow-x:auto"><table class="stf-week-table">
          <thead><tr><th>Staff</th>${dayHeaders}</tr></thead>
          <tbody>${[...userMap.values()].map(u => {
            const cells = ymds.map(ymd => {
              const entry = (staffingByDay[ymd]?.[loc.id]||[]).find(e=>e.user.id===u.id);
              if(!entry) return '<td>—</td>';
              // Every shift this person works here that day, one pill each.
              return `<td>${entry.spans.map(sp=>`<span class="stf-shift-pill${sp.isBase?' base':''}">${sp.start}–${sp.end}</span>`).join('<br>')}</td>`;
            }).join('');
            const name = u.name || u.email.split('@')[0];
            return `<tr><td>${name}${u.position?` <span style="font-size:9px;color:var(--dim)">${escapeHtml(u.position)}</span>`:''}</td>${cells}</tr>`;
          }).join('')}</tbody>
        </table></div>`
      : '<div style="padding:14px 16px;font-size:12px;color:var(--dim);font-family:var(--mono)">No staff scheduled this week</div>';
    return `<div class="stf-house-card stf-location-card">
      <div class="stf-house-hd" onclick="toggleStfCard(this)">
        <div style="width:12px;height:12px;border-radius:3px;background:${c};flex-shrink:0"></div>
        <div class="stf-house-title">
          <div class="stf-house-name">${escapeHtml(loc.name)}</div>
          <div class="stf-house-meta">${staffedDays}/7 days covered · ${userMap.size || 0} unique staff</div>
        </div>
        ${countBadge}
        ${chevronSvg}
      </div>
      <div class="stf-card-body"><div class="stf-card-inner">${bodyContent}</div></div>
    </div>`;
  })}</div>`;
}

function renderStaffingDay(dateStr, today){
  const staffing = getDetailedStaffingForDate(dateStr);
  const d = new Date(dateStr + 'T12:00:00');
  const dayLabel = d.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' });
  const chevronSvg = `<svg class="stf-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="transform:rotate(-90deg)"><polyline points="6 9 12 15 18 9"/></svg>`;
  document.getElementById('staffing-body').innerHTML = `<div class="stf-location-grid stf-day-grid">${stfRenderLocCards(loc => {
    const c = loc.color || '#888';
    const entries = staffing[loc.id] || [];   // one per person: the headcount
    const countBadge = entries.length
      ? `<div class="stf-house-count" style="color:${c};background:${c}20">${entries.length} staff</div>`
      : `<div class="stf-house-count" style="color:var(--muted);background:var(--bg3);border:1px dashed var(--border2)">No staff</div>`;
    const listHtml = entries.length
      ? staffingRows(entries).map(e => {
          const name = e.user.name || e.user.email.split('@')[0];
          return `<div class="stf-day-row">
            <div class="stf-day-name">${name}</div>
            <div class="stf-day-time">${e.start} – ${e.end}</div>
            ${e.user.position?`<span class="badge ${POSITIONS.includes(e.user.position)?e.user.position.toLowerCase():'pos'}">${e.user.position}</span>`:''}
            ${e.isBase?`<span style="font-size:9px;color:var(--dim);font-family:var(--mono);margin-left:4px">base</span>`:''}
          </div>`;
        }).join('')
      : '<div style="padding:14px 16px;font-size:12px;color:var(--dim);font-family:var(--mono)">No staff scheduled</div>';
    return `<div class="stf-house-card stf-location-card">
      <div class="stf-house-hd" onclick="toggleStfCard(this)">
        <div style="width:12px;height:12px;border-radius:3px;background:${c};flex-shrink:0"></div>
        <div class="stf-house-title">
          <div class="stf-house-name">${escapeHtml(loc.name)}</div>
          <div class="stf-house-meta">${dayLabel} · ${entries.length ? `${entries.length} scheduled` : 'no coverage'}</div>
        </div>
        ${countBadge}
        ${chevronSvg}
      </div>
      <div class="stf-card-body"><div class="stf-card-inner">${listHtml}</div></div>
    </div>`;
  })}</div>`;
}

function stfMonthDayClick(dateStr, locId){
  const staffing = getDetailedStaffingForDate(dateStr);
  const entries  = staffing[locId] || [];
  const loc      = allLocs.find(l => l.id === locId);
  const d        = new Date(dateStr + 'T12:00:00');
  document.getElementById('staffing-day-title').textContent =
    `${loc?.name} · ${d.toLocaleDateString('en-US', {weekday:'long', month:'long', day:'numeric'})}`;
  const content = document.getElementById('staffing-day-content');
  if(!entries.length){
    content.innerHTML = '<div class="empty" style="padding:20px 0">No staff scheduled</div>';
  } else {
    content.innerHTML = staffingRows(entries)
      .map(e => {
        const name = e.user.name || e.user.email.split('@')[0];
        return `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--border)">
          <div style="font-size:13px;font-weight:500;flex:1">${name}</div>
          <div style="font-size:11px;font-family:var(--mono);color:var(--muted)">${e.start} – ${e.end}</div>
          ${e.user.position?`<span class="badge ${POSITIONS.includes(e.user.position)?e.user.position.toLowerCase():'pos'}">${e.user.position}</span>`:''}
          ${e.isBase?`<span style="font-size:9px;color:var(--dim);font-family:var(--mono)">base</span>`:''}
        </div>`;
      }).join('');
  }
  document.getElementById('staffing-day-modal').classList.add('open');
}

document.getElementById('staffing-day-modal').addEventListener('click', e => {
  if(e.target === document.getElementById('staffing-day-modal'))
    document.getElementById('staffing-day-modal').classList.remove('open');
});

// ══════════════════════════════
//  BROADCAST NOTIFICATIONS
// ══════════════════════════════
// Character counter for message textarea
document.getElementById('bc-body').addEventListener('input', function(){
  document.getElementById('bc-char-count').textContent = `${this.value.length} / 200`;
});

function initOverviewNotifyCard(){
  document.getElementById('panel-notify-legacy')?.remove();
  const card = document.getElementById('overview-notify-card');
  if(!card || card._wired) return;
  const mq = window.matchMedia('(max-width: 980px)');
  const apply = () => {
    if(mq.matches){
      if(!card.dataset.userToggled) card.open = false;
    } else {
      card.open = true;
      delete card.dataset.userToggled;
    }
  };
  card.addEventListener('toggle', () => {
    if(mq.matches) card.dataset.userToggled = '1';
  });
  mq.addEventListener?.('change', apply);
  card._wired = true;
  apply();
}

function toggleBcFilter(){
  const val    = document.getElementById('bc-filter').value;
  const row    = document.getElementById('bc-filter-val-row');
  const label  = document.getElementById('bc-filter-val-label');
  const select = document.getElementById('bc-filter-val');

  if(val === 'all'){
    row.style.display = 'none';
    return;
  }
  row.style.display = 'block';

  if(val === 'location'){
    label.textContent = 'Location';
    select.innerHTML  = allLocs.map(l => `<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  } else {
    label.textContent = 'Position';
    select.innerHTML  = ['SRC','DSP','PRN'].map(p => `<option value="${p}">${p}</option>`).join('');
  }
}

async function sendBroadcast(){
  const title       = document.getElementById('bc-title').value.trim();
  const body        = document.getElementById('bc-body').value.trim();
  const filterType  = document.getElementById('bc-filter').value;
  const filterValue = document.getElementById('bc-filter-val').value;
  const btn         = document.getElementById('bc-send-btn');
  const result      = document.getElementById('bc-result');

  if(!body){ showToast('Enter a message',true); return; }

  btn.textContent = 'Sending…'; btn.disabled = true;
  result.style.display = 'none';

  const payload = { title, body };
  if(filterType !== 'all'){ payload.filter_type = filterType; payload.filter_value = filterValue; }

  const data = await apiFetch('/api/notifications/broadcast', { method:'POST', body: payload });
  btn.textContent = 'Send Notification'; btn.disabled = false;

  if(data?.ok){
    result.style.display   = 'block';
    result.style.background = 'var(--green-bg)';
    result.style.color      = 'var(--green)';
    result.textContent      = `✓ Sent to ${data.sent} subscriber${data.sent!==1?'s':''} (${data.total} employee${data.total!==1?'s':''} matched)`;
    document.getElementById('bc-body').value = '';
    document.getElementById('bc-char-count').textContent = '0 / 200';
  } else {
    result.style.display   = 'block';
    result.style.background = 'var(--red-bg)';
    result.style.color      = 'var(--red)';
    result.textContent      = '✗ ' + (data?.error || 'Failed to send');
  }
}

// ══════════════════════════════
//  OPEN SHIFTS
// ══════════════════════════════
function populateOsForm(){
  const locSel = document.getElementById('os-location');
  if(!locSel) return;
  locSel.innerHTML = allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  // Default date to tomorrow
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate()+1);
  const dateEl = document.getElementById('os-date');
  if(!dateEl.value) dateEl.value = tomorrow.toISOString().slice(0,10);
  // Employee picker — reset selection and populate list
  empPickerSelected.clear();
  updateEmpPicker();
}

function toggleOsTarget(){
  const v = document.getElementById('os-target').value;
  document.getElementById('os-specific-row').style.display = v==='specific' ? '' : 'none';
}

async function postOpenShift(){
  const location_id   = document.getElementById('os-location').value;
  const date          = document.getElementById('os-date').value;
  const start_time    = document.getElementById('os-start').value;
  const end_time      = document.getElementById('os-end').value;
  const deadline_hours= document.getElementById('os-deadline').value;
  const target_type   = document.getElementById('os-target').value;
  const notes         = document.getElementById('os-notes').value.trim();
  const result        = document.getElementById('os-result');

  if(!location_id||!date||!start_time||!end_time){
    showToast('Fill in all required fields',true); return;
  }

  let target_user_ids = [];
  if(target_type === 'specific'){
    target_user_ids = Array.from(empPickerSelected);
    if(!target_user_ids.length){ showToast('Select at least one employee',true); return; }
  }

  const btn = event.target; btn.disabled=true; btn.textContent='Posting…';
  const data = await apiFetch('/api/open-shifts/admin',{method:'POST',body:{
    location_id,date,start_time,end_time,notes,target_type,target_user_ids,deadline_hours:Number(deadline_hours)
  }});
  btn.disabled=false; btn.textContent='Post Open Shift';

  result.style.display='block';
  if(data?.ok){
    result.style.color='var(--green)';
    result.textContent='✓ Open shift posted and notifications sent';
    document.getElementById('os-notes').value='';
    empPickerSelected.clear(); updateEmpPicker();
    loadOpenShifts();
  } else {
    result.style.color='var(--red)';
    result.textContent='✗ '+(data?.error||'Failed to post');
  }
}

// ── Employee Picker ─────────────────────────────────────────────
const empPickerSelected = new Set();

function updateEmpPicker(){
  renderEmpList();
  renderEmpChips();
  // Update trigger label
  const label = document.getElementById('emp-trigger-label');
  if(!label) return;
  const n = empPickerSelected.size;
  if(n === 0){ label.textContent='Choose employees…'; label.className='emp-trigger-label'; }
  else { label.textContent=`${n} employee${n>1?'s':''} selected`; label.className='emp-trigger-label has-sel'; }
}

function renderEmpList(){
  const el = document.getElementById('emp-list');
  if(!el) return;
  const q = (document.getElementById('emp-search')?.value||'').toLowerCase();
  const users = allUsers.filter(u=>u.role==='user'&&(u.name||u.email).toLowerCase().includes(q));
  if(!users.length){ el.innerHTML=`<div class="emp-empty">No employees found</div>`; return; }

  // Group by region
  const groups = {};
  for(const u of users){
    const loc = allLocs.find(l=>l.id===u.location_id);
    const reg = loc ? (allRegions.find(r=>r.id===loc.region_id)?.name||loc.name||'Unassigned') : 'Unassigned';
    if(!groups[reg]) groups[reg]=[];
    groups[reg].push(u);
  }

  const empHTML = u => {
    const name = u.name||u.email.split('@')[0];
    const initials = name.split(' ').map(p=>p[0]).join('').slice(0,2).toUpperCase();
    const hire = u.hire_date ? 'Hired '+u.hire_date.slice(0,10) : '';
    const sel = empPickerSelected.has(u.id);
    return `<div class="emp-item${sel?' selected':''}" onclick="toggleEmpItem('${u.id}')">
      <div class="emp-avatar">${initials}</div>
      <div class="emp-item-info">
        <div class="emp-item-name">${name}</div>
        ${hire?`<div class="emp-item-hire">${hire}</div>`:''}
      </div>
      <div class="emp-item-check">✓</div>
    </div>`;
  };

  const sortedGroups = Object.keys(groups).sort((a,b)=>a==='Unassigned'?1:b==='Unassigned'?-1:a.localeCompare(b));
  el.innerHTML = sortedGroups.map(reg=>`
    <div class="emp-group-label">${reg}</div>
    ${groups[reg].map(empHTML).join('')}
  `).join('');
}

function renderEmpChips(){
  const el = document.getElementById('emp-chips');
  if(!el) return;
  el.innerHTML = [...empPickerSelected].map(id=>{
    const u = allUsers.find(x=>x.id===id);
    if(!u) return '';
    const name = u.name||u.email.split('@')[0];
    return `<div class="emp-chip"><span>${name}</span><span class="emp-chip-x" onclick="removeEmpItem('${id}')">×</span></div>`;
  }).join('');
}

function toggleEmpItem(id){
  empPickerSelected.has(id)?empPickerSelected.delete(id):empPickerSelected.add(id);
  updateEmpPicker();
}

function removeEmpItem(id){
  empPickerSelected.delete(id);
  updateEmpPicker();
}

function toggleEmpPicker(e){
  e.stopPropagation();
  const dd = document.getElementById('emp-dropdown');
  const trigger = document.getElementById('emp-trigger');
  const isOpen = dd.classList.contains('open');
  if(isOpen){ dd.classList.remove('open'); trigger.classList.remove('open'); }
  else {
    dd.classList.add('open'); trigger.classList.add('open');
    document.getElementById('emp-search').value='';
    renderEmpList();
    setTimeout(()=>document.getElementById('emp-search').focus(),50);
  }
}

function filterEmpPicker(){ renderEmpList(); }

document.addEventListener('click', e=>{
  const picker = document.getElementById('emp-picker');
  if(picker && !picker.contains(e.target)){
    document.getElementById('emp-dropdown')?.classList.remove('open');
    document.getElementById('emp-trigger')?.classList.remove('open');
  }
});
// ────────────────────────────────────────────────────────────────

async function loadOpenShifts(){
  const data = await apiFetch('/api/open-shifts/admin');
  if(!data?.ok) return;
  allOpenShifts = data.shifts;
  openShiftsPendingCount = data.shifts.filter(s=>s.status==='open').length;
  renderOpenShiftsList(data.shifts);
  renderCommand();   // the counts beside the menu items
}

function renderOpenShiftsList(shifts){
  _osLast = shifts;
  const el = document.getElementById('os-list');
  if(!shifts.length){ el.innerHTML='<div class="empty">No open shifts yet</div>'; return; }

  const targetLabel = { everyone:'Everyone', house:'House', specific:'Specific' };

  function shiftCard(s){
    const dl=new Date(s.deadline);
    const dlStr=dl.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
    const isPast=dl<new Date();
    const claimsHtml=s.claims.length
      ?s.claims.map((c,i)=>`<div style="font-size:11px;font-family:var(--mono);padding:2px 0;color:${c.response==='claimed'?'var(--green)':'var(--dim)'}">
          ${i===0&&s.target_type==='house'?'★ ':''}${escapeHtml(c.name||c.email)} · ${c.response} · hired ${c.hire_date?c.hire_date.slice(0,10):'?'}
        </div>`).join('')
      :'<div style="font-size:11px;font-family:var(--mono);color:var(--dim)">No responses yet</div>';
    return `<div class="card" style="margin-bottom:10px;padding:12px 14px">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">
        <div>
          <div style="font-family:var(--mono);font-size:13px;font-weight:600">${(s.date||'').slice(0,10)} &nbsp;${s.start_time.slice(0,5)}–${s.end_time.slice(0,5)}</div>
          <div style="font-size:11px;font-family:var(--mono);color:${isPast?'var(--dim)':'var(--muted)'};margin-top:3px">
            Deadline: ${dlStr}${isPast?' (passed)':''}
            ${s.claimed_by_name?` · <strong>${escapeHtml(s.claimed_by_name)}</strong>`:''}</div>
          <div style="display:flex;gap:6px;margin-top:5px;flex-wrap:wrap">
            <span style="font-size:10px;padding:2px 7px;border-radius:99px;font-family:var(--mono);background:var(--bg3);color:var(--muted)">${targetLabel[s.target_type]||s.target_type}</span>
          </div>
          ${s.notes?`<div style="font-size:11px;color:var(--muted);margin-top:4px">${escapeHtml(s.notes)}</div>`:''}
        </div>
        ${s.status==='open'?`<button class="btn btn-danger btn-sm" onclick="cancelOpenShift('${s.id}','open')">Cancel</button>`:''}
        ${s.status==='claimed'?`<button class="btn btn-danger btn-sm" onclick="cancelOpenShift('${s.id}','claimed')">Undo</button>`:''}
      </div>
      <div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border)">${claimsHtml}</div>
    </div>`;
  }

  function groupByLocation(list){
    const order=allLocs.map(l=>l.id);
    const groups={};
    for(const s of list){
      const key=s.location_name||'Unassigned';
      if(!groups[key]) groups[key]={color:s.location_color||'#888',locId:s.location_id,shifts:[]};
      groups[key].shifts.push(s);
    }
    // Sort by allLocs order
    return Object.entries(groups).sort(([,a],[,b])=>order.indexOf(a.locId)-order.indexOf(b.locId));
  }

  function renderGroups(list){
    return groupByLocation(list).map(([locName,g])=>`
      <div style="margin-bottom:16px">
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px">
          <div style="width:9px;height:9px;border-radius:2px;background:${g.color}"></div>
          <span style="font-weight:700;font-size:13px">${locName}</span>
          <span style="font-size:11px;font-family:var(--mono);color:var(--muted)">${g.shifts.length} shift${g.shifts.length>1?'s':''}</span>
        </div>
        ${g.shifts.map(shiftCard).join('')}
      </div>`).join('');
  }

  // Claimed and expired ones from the last 60 days unless asked for more, so
  // the list stays short as history builds up. Open ones always show.
  const cutoffDay = toYMD(new Date(Date.now() - 60*86400000));
  const isRecent = s => String(s.date||'').slice(0,10) >= cutoffDay;
  const open=shifts.filter(s=>s.status==='open');
  const claimedAll=shifts.filter(s=>s.status==='claimed');
  const expiredAll=shifts.filter(s=>s.status==='expired');
  const claimed=osShowOlder?claimedAll:claimedAll.filter(isRecent);
  const expired=osShowOlder?expiredAll:expiredAll.filter(isRecent);
  const olderOs=(claimedAll.length-claimed.length)+(expiredAll.length-expired.length);

  let html='';

  // Open
  html+=open.length?renderGroups(open):'<div class="empty" style="margin-bottom:20px">No open shifts pending</div>';

  // Claimed (collapsible, open by default)
  if(claimed.length) html+=`
    <div style="margin-top:20px">
      <div onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none';this.querySelector('.os-chev').style.transform=this.nextElementSibling.style.display==='none'?'rotate(-90deg)':''"
        style="cursor:pointer;display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--bg3);border-radius:var(--radius-sm);margin-bottom:8px;user-select:none">
        <span class="os-chev" style="font-size:10px;transition:transform .2s">▼</span>
        <span style="font-weight:700;font-size:13px;color:var(--green)">Claimed</span>
        <span style="font-size:11px;font-family:var(--mono);color:var(--muted)">${claimed.length} shift${claimed.length>1?'s':''}</span>
      </div>
      <div>${renderGroups(claimed)}</div>
    </div>`;

  // Expired (collapsible, collapsed by default)
  if(expired.length) html+=`
    <div style="margin-top:16px">
      <div onclick="this.nextElementSibling.style.display=this.nextElementSibling.style.display==='none'?'block':'none';this.querySelector('.os-chev').style.transform=this.nextElementSibling.style.display==='none'?'rotate(-90deg)':''"
        style="cursor:pointer;display:flex;align-items:center;gap:8px;padding:8px 12px;background:var(--bg3);border-radius:var(--radius-sm);margin-bottom:8px;user-select:none">
        <span class="os-chev" style="font-size:10px;transition:transform .2s;transform:rotate(-90deg)">▼</span>
        <span style="font-weight:700;font-size:13px;color:var(--dim)">Expired</span>
        <span style="font-size:11px;font-family:var(--mono);color:var(--muted)">${expired.length} shift${expired.length>1?'s':''}</span>
      </div>
      <div style="display:none">${renderGroups(expired)}</div>
    </div>`;

  if(!osShowOlder && olderOs) html+=`<button class="btn btn-ghost btn-sm show-older" onclick="osShowOlder=true;renderOpenShiftsList(_osLast)">Show ${olderOs} older</button>`;
  el.innerHTML=html;
}
let osShowOlder=false, _osLast=[];

async function cancelOpenShift(id, status='open'){
  const msg = status==='claimed'
    ? 'Undo this claimed shift? This will remove it from the employee\'s schedule.'
    : 'Cancel this open shift?';
  if(!confirm(msg)) return;
  const data = await apiFetch(`/api/open-shifts/admin/${id}`,{method:'DELETE'});
  if(data?.ok){
    showToast(status==='claimed' ? 'Claimed shift undone' : 'Open shift cancelled');
    loadOpenShifts();
  } else showToast(data?.error||'Failed',true);
}

// ══════════════════════════════
//  ADMIN SWAPS
// ══════════════════════════════
async function loadAdminSwaps(){
  const el = document.getElementById('admin-swaps-list');
  el.innerHTML = '<div class="empty">Loading…</div>';
  const res = await apiFetch('/api/admin/swaps');
  if(!res?.ok){ el.innerHTML='<div class="empty">Failed to load swaps</div>'; return; }
  const swaps = res.swaps;
  cmdSwaps = swaps;
  renderCommand();   // the counts beside the menu items
  if(!swaps.length){ el.innerHTML='<div class="empty">No swap requests yet</div>'; return; }
  // Pending ones always, the rest from the last 60 days unless asked for more,
  // so the list stays short as history builds up.
  const cutoff = Date.now() - 60*86400000;
  const recent = swaps.filter(s => s.status==='pending' || new Date(s.created_at).getTime() >= cutoff);
  const olderCount = swaps.length - recent.length;
  const list = swapsShowOlder ? swaps : recent;

  const STATUS_BADGE = {
    pending:   `<span class="badge" style="background:rgba(245,166,35,.12);color:var(--orange);border:1px solid rgba(245,166,35,.3)">Pending</span>`,
    accepted:  `<span class="badge" style="background:rgba(46,204,138,.12);color:var(--green);border:1px solid rgba(46,204,138,.3)">Accepted</span>`,
    rejected:  `<span class="badge" style="background:rgba(255,95,109,.12);color:var(--red);border:1px solid rgba(255,95,109,.3)">Rejected</span>`,
    cancelled: `<span class="badge" style="background:var(--bg4);color:var(--muted);border:1px solid var(--border)">Cancelled</span>`,
  };

  el.innerHTML = list.map(s => {
    const iDate = s.initiator_date;
    const tDate = s.target_date;
    const canReject = s.status === 'pending' || s.status === 'accepted';
    const created = new Date(s.created_at).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
    return `<div class="card" style="margin-bottom:10px;padding:16px 20px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <div>
          <span style="font-weight:600">${escapeHtml(s.initiator_name)}</span>
          <span style="color:var(--muted);font-size:12px;font-family:var(--mono);margin:0 6px">↔</span>
          <span style="font-weight:600">${escapeHtml(s.target_name)}</span>
          <span style="font-size:10px;font-family:var(--mono);color:var(--muted);margin-left:10px">${created}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          ${STATUS_BADGE[s.status] || STATUS_BADGE.cancelled}
          ${canReject ? `<button class="btn btn-danger btn-sm" onclick="rejectAdminSwap('${s.id}',this)">Reject${s.status==='accepted'?' & Undo':''}</button>` : ''}
        </div>
      </div>
      <div style="margin-top:10px;display:flex;gap:16px;flex-wrap:wrap;font-size:12px;font-family:var(--mono);color:var(--muted)">
        <span>${escapeHtml(s.initiator_name)}: <strong style="color:var(--text)">${escapeHtml(s.initiator_location_name)}</strong> on ${iDate}</span>
        <span>→ works</span>
        <span>${escapeHtml(s.target_name)}: <strong style="color:var(--text)">${escapeHtml(s.target_location_name)}</strong> on ${tDate}</span>
      </div>
    </div>`;
  }).join('') + (!swapsShowOlder && olderCount
    ? `<button class="btn btn-ghost btn-sm show-older" onclick="swapsShowOlder=true;loadAdminSwaps()">Show ${olderCount} older</button>`
    : '');
}
let swapsShowOlder=false;

async function rejectAdminSwap(id, btn){
  const label = btn.textContent;
  if(!confirm(`${label} this swap? This cannot be undone.`)) return;
  btn.disabled = true;
  const res = await apiFetch(`/api/admin/swaps/${id}/reject`, { method:'PATCH' });
  if(res?.ok){
    showToast('Swap rejected');
    await loadAll();   // refresh shifts/suppressed so staffing view updates
    loadAdminSwaps();
  } else {
    showToast(res?.error || 'Failed to reject', true);
    btn.disabled = false;
  }
}

// ══════════════════════════════
//  LEAVE MANAGEMENT
// ══════════════════════════════

async function refreshLeavePendingBadge() {
  const res = await apiFetch('/api/leave/admin/pending-count');
  const badge = document.getElementById('leave-pending-badge');
  if (!badge) return;
  const count = res?.count || 0;
  if (count > 0) {
    badge.textContent = count;
    badge.style.display = 'inline';
  } else {
    badge.style.display = 'none';
  }
}

// Approved call-offs are unpaid hours. The admin pay columns ignored them
// entirely, so they read higher than the employee's own dashboard.
// KNOWN LIMIT: /api/leave/admin/requests returns at most the 200 newest
// requests of any type, so very old call-offs drop out once that many exist.
// Cancelled base-schedule dates, per user: { userId: Set('YYYY-MM-DD') }.
function setSuppressed(suppRes){
  allSuppressed = {};
  if(suppRes?.ok) {
    for(const row of suppRes.suppressed){
      if(!allSuppressed[row.user_id]) allSuppressed[row.user_id] = new Set();
      allSuppressed[row.user_id].add(row.date);
    }
  }
}

function setCallOffs(leaveRes){
  allCallOffs = {};
  if(leaveRes?.ok) {
    for(const r of leaveRes.requests){
      (allCallOffs[r.user_id] ||= []).push(r);
    }
  }
}
async function refreshCallOffs(){
  setCallOffs(await apiFetch('/api/leave/admin/requests?status=approved'));
}

async function loadLeavePanel() {
  // Every leave action (approve, reverse, record call-off, convert to sick)
  // ends here, so refresh the call-offs that payroll deducts at the same time.
  // They were loaded once at startup and went stale until a full reload.
  refreshCallOffs();

  // Populate user filter + call-off employee picker
  const userSel = document.getElementById('leave-filter-user');
  const coUser  = document.getElementById('co-user');
  const active  = allUsers.filter(u => u.is_active !== false);
  const opts    = active.map(u => `<option value="${u.id}">${escapeHtml(u.name)}</option>`).join('');
  if (userSel) userSel.innerHTML = '<option value="">All employees</option>' + opts;
  if (coUser)  coUser.innerHTML  = opts;
  if (!document.getElementById('co-date').value)
    document.getElementById('co-date').value = new Date().toISOString().slice(0,10);

  await Promise.all([loadLeavePending(), loadLeaveAll()]);
  refreshLeavePendingBadge();
  // A decision here (approve, deny, call-off) changes the Command center too.
  if(await loadCommandExtras().catch(()=>false)) renderLive();
}

async function loadLeavePending() {
  const el = document.getElementById('leave-pending-list');
  el.innerHTML = '<div class="empty">Loading…</div>';
  const res = await apiFetch('/api/leave/admin/requests?status=pending');
  if (!res?.ok) { el.innerHTML = '<div class="empty">Failed to load</div>'; return; }
  const reqs = res.requests;
  if (!reqs.length) { el.innerHTML = '<div class="empty">No pending requests 🎉</div>'; return; }

  el.innerHTML = reqs.map(r => {
    const dateStr = String(r.date).slice(0,10);
    const d = new Date(dateStr + 'T12:00:00');
    const fmtDate = d.toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric'});
    const color = r.type_color || '#888';
    return `<div class="card" style="margin-bottom:10px;padding:14px 18px">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
        <div style="display:flex;align-items:center;gap:10px">
          ${makeAvatar(r.employee_name)}
          <div>
            <div style="font-weight:700;font-size:14px">${escapeHtml(r.employee_name)}</div>
            <div style="font-size:11px;font-family:var(--mono);color:var(--muted);margin-top:1px">${escapeHtml(r.employee_position||'—')}</div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span style="font-size:11px;font-family:var(--mono);padding:2px 8px;border-radius:99px;background:rgba(${hexToRgb(color)}, .12);color:${color};border:1px solid rgba(${hexToRgb(color)},.3)">${escapeHtml(r.type_label)}</span>
          <span style="font-size:12px;font-family:var(--mono);color:var(--text)">${fmtDate}</span>
          <span style="font-size:13px;font-weight:700;font-family:var(--mono)">${parseFloat(r.hours_requested).toFixed(1)} hrs</span>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-primary btn-sm" onclick="approveLeave('${r.id}',this)">Approve</button>
          <button class="btn btn-danger btn-sm" onclick="openDenyLeave('${r.id}')">Deny</button>
        </div>
      </div>
      ${r.notes ? `<div style="margin-top:10px;font-size:12px;font-family:var(--mono);color:var(--muted);padding:8px 10px;background:var(--bg3);border-radius:6px">${escapeHtml(r.notes)}</div>` : ''}
    </div>`;
  }).join('');
}

async function loadLeaveAll() {
  const tbody = document.getElementById('leave-all-tbody');
  tbody.innerHTML = '<tr><td colspan="7" class="empty">Loading…</td></tr>';
  const status  = document.getElementById('leave-filter-status')?.value || '';
  const userId  = document.getElementById('leave-filter-user')?.value || '';
  let url = '/api/leave/admin/requests';
  const params = [];
  if (status)  params.push('status=' + status);
  if (userId)  params.push('user_id=' + userId);
  if (params.length) url += '?' + params.join('&');

  const res = await apiFetch(url);
  if (!res?.ok) { tbody.innerHTML = '<tr><td colspan="7" class="empty">Failed to load</td></tr>'; return; }
  const reqs = res.requests;
  if (!reqs.length) { tbody.innerHTML = '<tr><td colspan="7" class="empty">No requests found</td></tr>'; return; }

  const STATUS_COLORS = {
    pending:   'var(--orange)',
    approved:  'var(--green)',
    denied:    'var(--red)',
    cancelled: 'var(--dim)',
  };

  tbody.innerHTML = reqs.map(r => {
    const dateStr = String(r.date).slice(0,10);
    const d = new Date(dateStr + 'T12:00:00');
    const fmtDate = d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
    const color = r.type_color || '#888';
    const noteOrReason = r.status === 'denied' && r.denial_reason
      ? `<span style="color:var(--red)">Denied: ${escapeHtml(r.denial_reason)}</span>`
      : (r.notes ? escapeHtml(r.notes) : '—');

    let actions = '';
    if (r.status === 'approved') {
      actions = `<button class="btn btn-ghost btn-sm" onclick="reverseLeave('${r.id}',this)" style="font-size:11px;color:var(--muted)">Reverse</button>`;
      if (r.type_name === 'call_off') {
        const applied = parseFloat(r.sick_hours_applied) || 0;
        const hrs = parseFloat(r.hours_requested);
        if (applied < hrs)
          actions += ` <button class="btn btn-ghost btn-sm" onclick="convertToSick('${r.id}',this)" style="font-size:11px;color:var(--green)">Apply Sick</button>`;
      }
    }
    if (r.status === 'pending') {
      actions = `<button class="btn btn-primary btn-sm" onclick="approveLeave('${r.id}',this)">✓</button>
                 <button class="btn btn-danger btn-sm" onclick="openDenyLeave('${r.id}')">✗</button>`;
    }

    const sickNote = r.type_name === 'call_off' && parseFloat(r.sick_hours_applied) > 0
      ? `<br><span style="font-size:10px;color:var(--green)">${parseFloat(r.sick_hours_applied).toFixed(2)} sick hrs applied</span>` : '';

    return `<tr>
      <td class="stack-full">${makeAvatar(r.employee_name)} <span style="margin-left:6px;font-weight:600">${escapeHtml(r.employee_name)}</span></td>
      <td data-label="Type"><span style="font-size:11px;font-family:var(--mono);padding:2px 8px;border-radius:99px;background:rgba(${hexToRgb(color)},.12);color:${color}">${escapeHtml(r.type_label)}</span></td>
      <td class="mono" data-label="Date">${fmtDate}</td>
      <td class="mono" data-label="Hours">${parseFloat(r.hours_requested).toFixed(1)}</td>
      <td data-label="Status"><span style="font-size:11px;font-family:var(--mono);color:${STATUS_COLORS[r.status]||'var(--muted)'}">${r.status}</span>${sickNote}</td>
      <td class="muted stack-full stack-note" data-label="Note" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${noteOrReason}</td>
      <td class="stack-full">${actions}</td>
    </tr>`;
  }).join('');
}

// Helper: hex color → "r,g,b" string for rgba()
function hexToRgb(hex) {
  hex = hex.replace('#','');
  if (hex.length === 3) hex = hex.split('').map(c=>c+c).join('');
  const n = parseInt(hex, 16);
  return `${(n>>16)&255},${(n>>8)&255},${n&255}`;
}

async function approveLeave(id, btn) {
  btn.disabled = true;
  const res = await apiFetch(`/api/leave/requests/${id}/approve`, { method:'PATCH' });
  if (!res?.ok) { showToast(res?.error || 'Failed to approve', true); btn.disabled=false; return; }
  showToast('Request approved ✓');
  await loadLeavePanel();
}

function openDenyLeave(id) {
  document.getElementById('deny-leave-id').value = id;
  document.getElementById('deny-leave-reason').value = '';
  document.getElementById('deny-leave-modal').classList.add('open');
}

async function confirmDenyLeave() {
  const id = document.getElementById('deny-leave-id').value;
  const reason = document.getElementById('deny-leave-reason').value.trim();
  if (!reason) { showToast('Please enter a denial reason', true); return; }
  const res = await apiFetch(`/api/leave/requests/${id}/deny`, { method:'PATCH', body:{ denial_reason: reason } });
  if (!res?.ok) { showToast(res?.error || 'Failed to deny', true); return; }
  document.getElementById('deny-leave-modal').classList.remove('open');
  showToast('Request denied');
  await loadLeavePanel();
}

async function reverseLeave(id, btn) {
  if (!confirm('Reverse this approval? The hours will be restored to the employee.')) return;
  btn.disabled = true;
  const res = await apiFetch(`/api/leave/requests/${id}/reverse`, { method:'PATCH' });
  if (!res?.ok) { showToast(res?.error || 'Failed to reverse', true); btn.disabled=false; return; }
  showToast('Request reversed — hours restored');
  await loadLeavePanel();
}

async function convertToSick(id, btn) {
  if (!confirm('Apply available sick time to this call-off?')) return;
  btn.disabled = true;
  const res = await apiFetch(`/api/leave/calloff/${id}/convert-sick`, { method:'PATCH' });
  if (!res?.ok) { showToast(res?.error || 'Failed to convert', true); btn.disabled=false; return; }
  showToast(`${res.sick_hours_added.toFixed(2)} sick hrs applied ✓`);
  await loadLeavePanel();
}

async function submitCallOff() {
  const userId = document.getElementById('co-user').value;
  const date   = document.getElementById('co-date').value;
  const hours  = parseFloat(document.getElementById('co-hours').value);
  const sick   = document.getElementById('co-sick').checked;
  const notes  = document.getElementById('co-notes').value.trim();
  const result = document.getElementById('co-result');

  if (!userId || !date || !hours || hours <= 0) {
    showToast('Please fill in all required fields', true); return;
  }

  result.style.display = 'none';
  const res = await apiFetch('/api/leave/calloff', {
    method: 'POST',
    body: { user_id: userId, date, hours_requested: hours, notes, apply_sick_time: sick }
  });

  if (!res?.ok) {
    result.style.cssText = 'display:block;color:var(--red);margin-top:10px;font-size:12px;font-family:var(--mono)';
    result.textContent = res?.error || 'Failed to record call-off';
    return;
  }

  let msg = `Call-off recorded.`;
  if (res.sick_hours_applied > 0) msg += ` ${res.sick_hours_applied.toFixed(2)} sick hrs applied.`;
  result.style.cssText = 'display:block;color:var(--green);margin-top:10px;font-size:12px;font-family:var(--mono)';
  result.textContent = msg;

  // Reset form
  document.getElementById('co-hours').value = '8';
  document.getElementById('co-sick').checked = false;
  document.getElementById('co-notes').value  = '';

  showToast('Call-off recorded ✓');
  await loadLeaveAll();
  refreshLeavePendingBadge();
}

// ══════════════════════════════
//  UI UPGRADES
// ══════════════════════════════

// ─── Count-up ───
function adminCountUp(el, target, dur=600, fmt='int') {
  if (!el) return;
  const startT = performance.now();
  el.classList.remove('val-pop');
  void el.offsetWidth;
  el.classList.add('val-pop');
  el.addEventListener('animationend', () => el.classList.remove('val-pop'), { once: true });
  function tick(now) {
    const t = Math.min((now - startT) / dur, 1);
    const ease = 1 - Math.pow(1 - t, 3);
    const val = target * ease;
    if (fmt === 'currency') el.textContent = '$' + val.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    else if (fmt === 'float1') el.textContent = val.toFixed(1);
    else el.textContent = Math.round(val);
    if (t < 1) requestAnimationFrame(tick);
    else {
      if (fmt === 'currency') el.textContent = '$' + target.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
      else if (fmt === 'float1') el.textContent = target.toFixed(1);
      else el.textContent = Math.round(target);
    }
  }
  requestAnimationFrame(tick);
}

// ─── Confetti ───
function adminFireConfetti() {
  const canvas = document.getElementById('confetti-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth; canvas.height = window.innerHeight;
  canvas.style.display = 'block';
  const cols = ['#5b8fff','#a78bfa','#2ecc8a','#f5a623','#f472b6','#38bdf8','#ff5f6d'];
  const ps = Array.from({ length: 90 }, () => ({
    x: Math.random() * canvas.width, y: -20 - Math.random() * 60,
    vx: (Math.random() - .5) * 5, vy: Math.random() * 3 + 1.5,
    color: cols[Math.floor(Math.random() * cols.length)],
    w: Math.random() * 9 + 4, h: Math.random() * 5 + 3,
    rot: Math.random() * Math.PI * 2, vrot: (Math.random() - .5) * .18, life: 1,
  }));
  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let alive = false;
    for (const p of ps) {
      p.x += p.vx; p.y += p.vy; p.vy += .07; p.rot += p.vrot; p.life -= .007;
      if (p.y < canvas.height && p.life > 0) {
        alive = true;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, Math.min(1, p.life * 2));
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
    }
    if (alive) requestAnimationFrame(draw);
    else { ctx.clearRect(0, 0, canvas.width, canvas.height); canvas.style.display = 'none'; }
  }
  requestAnimationFrame(draw);
}

// ─── Ripple ───
function adminAddRipple(e) {
  const el = e.currentTarget;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 2.5;
  const r = document.createElement('span');
  r.className = 'ripple-ring';
  r.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - rect.left - size / 2}px;top:${e.clientY - rect.top - size / 2}px`;
  el.appendChild(r);
  r.addEventListener('animationend', () => r.remove(), { once: true });
}
function adminInitRipples() {
  document.querySelectorAll('.btn').forEach(el => {
    el.classList.add('ripple-host');
    el.addEventListener('click', adminAddRipple);
  });
}

// ─── Sliding tab indicator ───
function updateTabIndicator() {
  const active = document.querySelector('.tabs .tab.active');
  const ind = document.getElementById('tab-indicator');
  const tabs = document.querySelector('.tabs');
  if (!active || !ind || !tabs) return;
  const tabsRect = tabs.getBoundingClientRect();
  const rect = active.getBoundingClientRect();
  ind.style.left = (rect.left - tabsRect.left + tabs.scrollLeft) + 'px';
  ind.style.width = rect.width + 'px';
}

window.addEventListener('resize', updateTabIndicator);
