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
  if(name==='overview')    renderOverview();
  stopClockTick();
  if(CLOCK_TABS[name]){ CLOCK_TABS[name](); clockTick=setInterval(()=>{ if(!document.hidden && isActive(name)) CLOCK_TABS[name](); }, 60*1000); }
}
const CLOCK_TABS={ users:()=>renderPeopleRoster(), locations:()=>renderLocs() };
let clockTick=null;
function stopClockTick(){ if(clockTick){ clearInterval(clockTick); clockTick=null; } }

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

// A house's empty hours count as gaps only when the admin has said it is
// staffed 24/7 AND that everyone who works there uses the app.
const houseNeeds247 = l => l.needs_247 !== false && l.all_staff_on_app === true;

function nowModel(){
  return NowView.build({
    now:new Date(), users:allUsers, locations:allLocs, needs247:houseNeeds247,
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

// The live board, on the Command center and the Live tab: houses by region
// ("No region" last), empty houses first, each with who is on until when and
// who comes next. o: { search, filter: 'all'|'empty'|'on'|'soon'|'other',
// others: 'summary' (one line for houses with no app staff) | 'rows',
// click: the function a row calls with the house id }.
function boardHTML(m, o){
  const search=o.search||'', searching=!!search.trim();
  const filter=o.filter||'all';
  const pass={
    all:  h=>o.others==='rows' || searching || h.status!=='other',
    empty:h=>h.status==='empty', on:h=>h.status==='on',
    soon: h=>h.soon.length>0,    other:h=>h.status==='other',
  }[filter] || (()=>true);
  const shown=m.houses.filter(h=>pass(h) && NowView.matches(h, search));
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
      || (h.status==='empty'?'<span class="wr-b-flag">EMPTY</span>':'<span class="wr-b-flag is-muted">NO APP STAFF</span>');
    return `<button class="wr-b-row is-${h.status}" onclick="${o.click}('${h.location.id}')">
      <span class="wr-b-house"><i class="wr-dot is-${h.status}"></i><span>${escapeHtml(h.location.name)}</span></span>
      <span class="wr-b-people">${people}</span>
      <span class="wr-b-next${next?'':' is-none'}">${next?`${nowName(next.user)} ${cmdWhen(next.startAbs, m.nowAbs)} · ${cmdDur(next.startAbs-m.nowAbs)}`:'—'}</span>
    </button>`;
  };
  let html=order.map(key=>{
    const hs=groups.get(key).sort((a,b)=>rank[a.status]-rank[b.status] || cmdByName(a,b));
    const on=hs.filter(h=>h.status==='on').length, staffed=hs.filter(h=>h.status!=='other').length;
    return `<div class="wr-b-region"><span>${escapeHtml(regionName(key)||'No region')}</span>
      <span class="${on<staffed?'is-red':''}">${staffed?`${on}/${staffed} covered`:'no app staff'}</span></div>${hs.map(row).join('')}`;
  }).join('');
  if(html) html='<div class="wr-b-cols"><span>HOUSE</span><span>ON SHIFT → UNTIL</span><span>NEXT IN 2 H</span></div>'+html;
  else html=`<div class="wr-empty">${searching?'No house or person matches that search.':
    {empty:'No house is empty right now.', on:'Nobody is on shift right now.', soon:'Nobody starts in the next 2 hours.', other:'Every house has app staff.'}[filter]||'No houses with app staff yet.'}</div>`;
  const others=m.houses.filter(h=>h.status==='other').length;
  if(o.others==='summary' && !searching && others)
    html+=`<div class="wr-b-others">${others} other ${others===1?'house has':'houses have'} no app staff scheduled · <button class="wr-link" onclick="switchTab('now')">see them on Live</button></div>`;
  return html;
}

let nowFilter='all';
function setNowFilter(f){ nowFilter=f; renderNow(); }

function renderNow(){
  const panel=document.getElementById('panel-now');
  if(!panel || typeof NowView==='undefined') return;
  const m=nowModel(), c=m.counts;
  const tracked=m.houses.filter(h=>h.status!=='other').length;
  const others=m.houses.length-tracked;
  const soonN=m.houses.filter(h=>h.soon.length).length;
  const chip=(f,label,n,tone)=>`<button class="wr-chip${nowFilter===f?' active':''}${tone&&n?' is-'+tone:''}" role="tab" aria-selected="${nowFilter===f}" onclick="setNowFilter('${f}')">${label}<b>${n}</b></button>`;
  document.getElementById('now-chips').innerHTML=
      chip('all','All houses',m.houses.length)
    + chip('empty','Empty',c.empty,'red')
    + chip('on','On shift',c.housesOn,'accent')
    + chip('soon','Starting ≤ 2 h',soonN,'blue')
    + chip('other','No app staff',others);
  document.getElementById('now-list').innerHTML=boardHTML(m,{ search:nowSearch, filter:nowFilter, others:'rows', click:'focusNowHouse' });
  document.getElementById('now-board-sum').textContent=`${c.people} ${c.people===1?'person':'people'} on · ${c.housesOn} of ${tracked} houses`;
  renderNowChanges(m);
  updateHouseMap(nowMapState, m);
}

// Who arrives and who leaves in the next 12 hours, flagging a departure
// that leaves a house with nobody from the app.
function renderNowChanges(m){
  const ev=CommandView.changes({ now:new Date(), users:allUsers, locations:allLocs,
    shiftsByUser:allShifts, basesByUser:allSchedules, suppressedByUser:allSuppressed,
    leaveByUser:allCallOffs, payWeekOf, hours:12 });
  const q=nowSearch.trim().toLowerCase();
  const shown=q?ev.filter(e=>q.split(/\s+/).every(w=>[e.location.name,...e.ins.map(u=>u.name),...e.outs.map(u=>u.name)].join(' ').toLowerCase().includes(w))):ev;
  const empties=ev.filter(e=>e.leavesEmpty).length;
  const sum=document.getElementById('now-chg-sum');
  sum.textContent=ev.length?`${ev.length} ${ev.length===1?'change':'changes'}${empties?` · ${empties} leave a house empty`:''}`:'none';
  sum.className=empties?'is-red':'';
  document.getElementById('now-changes').innerHTML=shown.length?shown.map(e=>`<div class="wr-chg-row${e.leavesEmpty?' is-empty':''}">
      <span class="wr-chg-time"><b>${cmdWhen(e.at, m.nowAbs)}</b><em>in ${cmdDur(e.at-m.nowAbs)}</em></span>
      <button class="wr-chg-house" onclick="focusNowHouse('${e.location.id}')">${escapeHtml(e.location.name)}</button>
      <span class="wr-chg-what">${e.ins.map(u=>`<span class="in">${nowName(u)} in</span>`).join('')}${e.outs.map(u=>`<span class="out">${nowName(u)} out</span>`).join('')}${
        e.leavesEmpty?`<span class="wr-b-flag">EMPTY${e.nextAt?` until ${cmdWhen(e.nextAt, m.nowAbs)}`:''}</span>`:''}</span>
    </div>`).join(''):`<div class="wr-empty">${q?'No shift change matches that search.':'No shift changes in the next 12 hours.'}</div>`;
}

function mapShowAll(st){
  const pts=Object.values(st.markers).map(mk=>mk.getLatLng());
  if(st.map && pts.length) st.map.fitBounds(pts,{ padding:[30,30], maxZoom:13 });
}
function nowMapShowAll(){ mapShowAll(nowMapState); }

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
  if(!isActive('now')) switchTab('now');
  if(document.getElementById('now-layout').dataset.view!=='map' && window.matchMedia('(max-width:980px)').matches) await setNowView('map');
  else await updateHouseMap(nowMapState, nowModel());
  focusHouseOn(nowMapState, id);
}

// ══════════════════════════════
//  POP-UPS
// ══════════════════════════════
// Every pop-up is a .modal-overlay, opened by adding "open". The one opened
// last sits on top (Assign shift over a person's dashboard, a new region
// over the house form), Escape closes it with its own close button, and
// the page behind does not scroll. Pop-ups marked data-backdrop-close (views,
// not forms) also close on a click outside them.
let _wrModalZ = 300;
const _wrModalObserver = new MutationObserver(list => {
  for (const m of list) {
    const el = m.target;
    if (el.classList.contains('open') && !el.dataset.wrOpen) { el.dataset.wrOpen = '1'; el.style.zIndex = String(++_wrModalZ); }
    else if (!el.classList.contains('open') && el.dataset.wrOpen) { delete el.dataset.wrOpen; el.style.zIndex = ''; }
  }
  const anyOpen = !!document.querySelector('.modal-overlay.open');
  if (!anyOpen) _wrModalZ = 300;
  document.body.classList.toggle('wr-modal-open', anyOpen);
});
function wrWatchModals(){
  document.querySelectorAll('.modal-overlay').forEach(el => _wrModalObserver.observe(el, { attributes: true, attributeFilter: ['class'] }));
}
wrWatchModals();
const wrTopModal = () => [...document.querySelectorAll('.modal-overlay.open')]
  .sort((a, b) => (+b.style.zIndex || 0) - (+a.style.zIndex || 0))[0];
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const top = wrTopModal();
  if (top) { e.preventDefault(); top.querySelector('.wr-mclose')?.click(); }
});
document.addEventListener('mousedown', e => {
  const ov = e.target.classList?.contains('modal-overlay') ? e.target : null;
  if (ov && ov.hasAttribute('data-backdrop-close') && ov === wrTopModal()) ov.querySelector('.wr-mclose')?.click();
});

// In-app dialogs, in place of the browser's confirm / prompt / alert.
//   wrConfirm({ title, body, ok, danger, typeToConfirm }) -> Promise<boolean>
//   wrPrompt({ title, body, label, value, ok, maxLength })  -> Promise<string|null>
//   wrAlert({ title, body })                                -> Promise<void>
// body is plain text (line breaks kept). typeToConfirm: the OK button stays
// off until that word is typed, for things that can't be undone.
let _wrDialogDone = null;
function wrDialog(o){
  const $ = id => document.getElementById(id);
  if (_wrDialogDone) _wrDialogDone(null);
  const mode = o.mode, typed = o.typeToConfirm || '';
  const field = $('wr-dialog-field'), input = $('wr-dialog-input');
  const ok = $('wr-dialog-ok'), cancel = $('wr-dialog-cancel');
  $('wr-dialog-title').textContent = o.title || '';
  $('wr-dialog-body').textContent = o.body || '';
  $('wr-dialog-body').hidden = !o.body;
  field.hidden = !(mode === 'prompt' || typed);
  $('wr-dialog-label').textContent = typed ? `Type ${typed} to confirm` : (o.label || '');
  input.value = mode === 'prompt' ? (o.value || '') : '';
  input.maxLength = o.maxLength || 500;
  input.rows = mode === 'prompt' ? 3 : 1;
  input.placeholder = typed || '';
  ok.textContent = o.ok || 'OK';
  ok.className = 'wr-btn ' + (o.danger ? 'wr-danger-solid' : 'wr-primary');
  cancel.hidden = mode === 'alert';
  const sync = () => { ok.disabled = !!typed && input.value.trim() !== typed; };
  sync();
  document.getElementById('wr-dialog').classList.add('open');
  setTimeout(() => (field.hidden ? ok : input).focus(), 40);
  return new Promise(resolve => {
    const no = mode === 'prompt' ? null : false;
    _wrDialogDone = v => { _wrDialogDone = null; document.getElementById('wr-dialog').classList.remove('open'); resolve(v); };
    ok.onclick = () => { if (!ok.disabled) _wrDialogDone(mode === 'prompt' ? input.value : true); };
    cancel.onclick = () => _wrDialogDone(no);
    $('wr-dialog-x').onclick = () => _wrDialogDone(no);
    input.oninput = sync;
    input.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ok.click(); } };
  });
}
const wrConfirm = o => wrDialog({ ...o, mode: 'confirm' }).then(v => v === true);
const wrPrompt  = o => wrDialog({ ...o, mode: 'prompt' }).then(v => typeof v === 'string' ? v : null);
const wrAlert   = o => wrDialog({ ...o, mode: 'alert' }).then(() => {});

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
  else if(kind==='account'){ switchTab('users'); openAcctModal(); }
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
  const opts={ now:new Date(), users:allUsers, locations:allLocs, regions:allRegions, needs247:houseNeeds247,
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
  const kinds={cover:'to cover',gap:'gap',open:'open shift',leave:'leave',ot:'overtime'};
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
  document.getElementById("cmd-board").innerHTML=boardHTML(m,{ search:nowSearch, others:"summary", click:"cmdFocusHouse" });
  const tracked=m.houses.filter(h=>h.status!=="other").length;
  document.getElementById("cmd-live-sum").textContent=`${m.counts.people} ${m.counts.people===1?"person":"people"} · ${m.counts.housesOn} of ${tracked} houses`;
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
      <span><i class="open"></i>Open shift not filled</span><span><i class="gap"></i>Gap (24/7 house, all staff on the app)</span><span><i class="none"></i>No app staff</span>
      <span class="wr-cov-note">Each day runs midnight to midnight, with a tick every 6 hours. Empty hours only count as gaps at houses set to "Staffed 24/7" and "All staff use the app".</span>
    </div>`;
}

function cmdQ(type, tone, title, detail, due, dueTone, btns){
  return `<div class="wr-q"><span class="wr-q-type t-${tone}">${type}</span>
    <div class="wr-q-main"><span class="wr-q-title">${title}</span><span class="wr-q-detail">${detail}</span></div>
    <div class="wr-q-side"><span class="wr-q-due due-${dueTone}">${due}</span><div class="wr-q-btns">${btns}</div></div></div>`;
}
function cmdQueueItemHTML(it, nowAbs){
  const esc=escapeHtml;
  if(it.kind==='gap'){
    return cmdQ('Gap', 'red',
      `${esc(it.location.name)} · ${cmdWhen(it.startAbs, nowAbs)} – ${cmdWhen(it.endAbs, nowAbs)}`,
      it.isNow?'Nobody is scheduled there now (24/7 house)':'Nobody is scheduled (24/7 house)',
      it.isNow?'NOW':`in ${cmdDur(it.startAbs-nowAbs)}`, it.isNow?'red':'amber',
      `<button class="wr-btn wr-go" onclick="cmdPostOpenShift('${it.location.id}',${it.startAbs},${cmdGapEnd(it.startAbs,it.endAbs,nowAbs)})">Post open shift</button>`);
  }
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
function cmdMapShowAll(){ mapShowAll(cmdMapState); }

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
// An open shift offered for a gap: at most 16 hours, from the next half hour
// (or the gap's start, if later), so it starts and ends on a clean time.
const cmdGapEnd = (s, e, nowAbs) => Math.min(e, Math.ceil(Math.max(s, nowAbs)/30)*30 + 16*60);

function cmdPostOpenShift(locId, startAbs, endAbs){
  switchTab('openshifts');
  // Time already gone can't be covered: for a gap happening now, start at
  // the next half hour.
  const nowAbs=NowView.absOf(new Date());
  if(startAbs<=nowAbs) startAbs=Math.min(Math.ceil(nowAbs/30)*30, endAbs-30);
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
    w1Hrs: r1.totalHrs, w2Hrs: r2.totalHrs, w1Ot: r1.totalOt, w2Ot: r2.totalOt,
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
  // The pay period at this offset from today (not limited to loaded periods).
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
  const isCurr=overviewPPOffset===0, isFut=start>today;
  const day=Math.round((today-start)/86400000)+1;
  document.getElementById('ov-period-desc').textContent=isCurr
    ?`This pay period · day ${day} of 14 · worked so far plus what is still scheduled`
    :isFut?`${overviewPPOffset} period${overviewPPOffset>1?'s':''} ahead · from the schedule`
    :`${Math.abs(overviewPPOffset)} period${Math.abs(overviewPPOffset)>1?'s':''} ago`;

  const locName=id=>allLocs.find(l=>l.id===id)?.name;
  const rows=allUsers.map(u=>({ u, ...computePayForShifts(allShifts[u.id]||[], allSchedules[u.id]||[], ymds, u.id) }))
    .filter(r=>r.u.is_active!==false || r.hrs>0)
    .sort((a,b)=>b.hrs-a.hrs || String(a.u.name).localeCompare(String(b.u.name)));
  const tot=rows.reduce((t,r)=>({ hrs:t.hrs+r.hrs, ot:t.ot+r.ot, pay:t.pay+r.pay, count:t.count+r.count }), { hrs:0, ot:0, pay:0, count:0 });
  const withOt=rows.filter(r=>r.ot>0);
  const kpi=(cls,label,val,sub)=>`<div class="wr-kpi ${cls}"><span class="k-label">${label}</span><span class="k-val">${val}</span><span class="k-sub">${escapeHtml(sub)}</span></div>`;
  document.getElementById('overview-stats').innerHTML=
      kpi('','Hours',tot.hrs.toFixed(1),`${rows.filter(r=>r.hrs>0).length} people with hours`)
    + kpi(tot.ot?'is-amber':'','Overtime hours',tot.ot.toFixed(1),withOt.length?cmdListShort(withOt.map(r=>r.u.name||'?'),2):`nobody over ${OT_THRESH} h a week`)
    + kpi('is-accent','Estimated pay',formatPay(tot.pay),'before taxes and deductions')
    + kpi('','Shifts',tot.count,'in this period');

  const scale=Math.max(2*OT_THRESH, ...rows.map(r=>r.hrs));
  const pct=v=>(v/scale*100).toFixed(2)+'%';
  const h=v=>v?v.toFixed(1):'<span class="wr-dim">0</span>';
  document.getElementById('overview-tbody').innerHTML=rows.map(r=>{
    const u=r.u, meta=[u.position, locName(u.location_id)].filter(Boolean).map(escapeHtml).join(' · ');
    return `<tr class="wr-pay-row" onclick="openUserDashboard('${u.id}')" title="Open ${escapeHtml(u.name||'')}'s schedule and pay">
      <td class="stack-full"><b>${escapeHtml(u.name||(u.email||'').split('@')[0])}</b>${u.is_active===false?' <span class="wr-tag">inactive</span>':''}<em>${meta}</em></td>
      <td class="num" data-label="Week 1">${h(r.w1Hrs)}${r.w1Ot>0?`<small> +${r.w1Ot.toFixed(1)} OT</small>`:''}</td>
      <td class="num" data-label="Week 2">${h(r.w2Hrs)}${r.w2Ot>0?`<small> +${r.w2Ot.toFixed(1)} OT</small>`:''}</td>
      <td class="wr-pay-tot" data-label="Total"><span class="wr-pay-barcell"><span class="wr-pay-bar"><i style="width:${pct(r.hrs-r.ot)}"></i><i class="ot" style="width:${pct(r.ot)}"></i></span><b>${r.hrs.toFixed(1)}</b></span></td>
      <td class="num${r.ot>0?' is-ot':''}" data-label="Overtime">${h(r.ot)}</td>
      <td class="num is-pay" data-label="Est. pay">${formatPay(r.pay)}</td>
      <td class="num" data-label="Shifts">${r.count}</td>
    </tr>`;
  }).join('')||'<tr><td colspan="7" class="wr-empty">No employees yet</td></tr>';
}

// ══════════════════════════════
//  USERS — grouped by house
// ══════════════════════════════
const POSITIONS = ['SRC','DSP','PRN'];

// ── People: a roster with where everyone is right now and this week's hours ──
let peopleFilter='active', peopleSearch='';
function setPeopleFilter(f){ peopleFilter=f; renderPeopleRoster(); }
function onPeopleSearch(v){ peopleSearch=v; renderPeopleRoster(); }

// This pay week's hours (Sunday to Saturday): worked plus still scheduled.
function weekHoursFor(u){
  const sun=PayEngine.weekSundayOf(PayEngine.ymd(new Date()));
  const ymds=Array.from({length:7},(_,i)=>PayEngine.addDays(sun,i));
  const prepared=preparedSegmentsForUser(allShifts[u.id]||[], allSchedules[u.id]||[], ymds, u.id);
  const r=PayEngine.computePay(prepared.filter(s=>s.payWeek===sun), payOptionsFor(u.id));
  return { hrs:r.totalHrs, ot:r.totalOt };
}

function renderPeopleRoster(){
  const el=document.getElementById('people-roster');
  if(!el) return;
  const m=typeof NowView!=='undefined'?nowModel():null;
  const where={};   // user id -> what they're doing now / next
  if(m) for(const h of m.houses){
    for(const p of h.onNow) where[p.user.id]={ on:true, loc:h.location, abs:p.endAbs };
    for(const p of h.soon){
      const w=where[p.user.id];
      if(!w || (!w.on && p.startAbs<w.abs)) where[p.user.id]={ on:false, loc:h.location, abs:p.startAbs };
    }
  }
  const today=toYMD(new Date());
  const leaveOf=u=>{
    const today_=(allCallOffs[u.id]||[]).filter(l=>String(l.date).slice(0,10)===today);
    if(!today_.length || !m) return null;
    for(const l of today_){
      if(l.start_time && l.end_time){
        const r=PayEngine.absRange({ date:today, start:String(l.start_time).slice(0,5), end:String(l.end_time).slice(0,5) });
        if(r.start<=m.nowAbs && m.nowAbs<r.end) return { now:true, until:r.end };
      } else if(!(parseFloat(l.hours_requested)>0)) return { now:true, until:null };
    }
    return { now:false };
  };
  const locName=id=>allLocs.find(l=>l.id===id)?.name||'';
  const rows=allUsers.map(u=>({ u, w:where[u.id], leave:leaveOf(u), wk:u.is_active===false?{hrs:0,ot:0}:weekHoursFor(u) }));
  const active=rows.filter(r=>r.u.is_active!==false);
  const counts={ active:active.length, on:active.filter(r=>r.w?.on).length, ot:active.filter(r=>r.wk.ot>0).length,
    nohome:active.filter(r=>r.u.role!=='admin' && !r.u.location_id).length, inactive:rows.length-active.length };
  const pass={ active:r=>r.u.is_active!==false, on:r=>r.u.is_active!==false && r.w?.on, ot:r=>r.u.is_active!==false && r.wk.ot>0,
    nohome:r=>r.u.is_active!==false && r.u.role!=='admin' && !r.u.location_id, inactive:r=>r.u.is_active===false }[peopleFilter];
  const q=peopleSearch.trim().toLowerCase();
  const hay=r=>[r.u.name, r.u.email, r.u.position, locName(r.u.location_id)].join(' ').toLowerCase();
  const shown=rows.filter(r=>pass(r) && (!q || q.split(/\s+/).every(w=>hay(r).includes(w))))
    .sort((a,b)=>(b.w?.on?1:0)-(a.w?.on?1:0) || String(a.u.name).localeCompare(String(b.u.name)));
  const chip=(f,label,n,tone)=>`<button class="wr-chip${peopleFilter===f?' active':''}${tone&&n?' is-'+tone:''}" role="tab" aria-selected="${peopleFilter===f}" onclick="setPeopleFilter('${f}')">${label}<b>${n}</b></button>`;
  document.getElementById('people-chips').innerHTML=
      chip('active','Active',counts.active)+chip('on','On shift now',counts.on,'accent')+chip('ot','Overtime this week',counts.ot,'amber')
    + chip('nohome','No home house',counts.nohome,'amber')+chip('inactive','Inactive',counts.inactive);
  const nowAbs=m?.nowAbs;
  el.innerHTML=shown.length?shown.map(r=>{
    const u=r.u;
    const now=u.is_active===false?'<span class="wr-dim">—</span>'
      :r.w?.on?`<span class="is-on">On at ${escapeHtml(r.w.loc.name)}</span><em>until ${cmdWhen(r.w.abs, nowAbs)}</em>`
      :r.leave?.now?`<span class="is-leave">On leave</span><em>${r.leave.until?`until ${cmdWhen(r.leave.until, nowAbs)}`:'all day'}</em>`
      :r.w?`<span>Next: ${escapeHtml(r.w.loc.name)}</span><em>${cmdWhen(r.w.abs, nowAbs)}${r.leave?' · leave today':''}</em>`
      :r.leave?'<span class="wr-dim">Off</span><em>leave today</em>'
      :'<span class="wr-dim">Off</span>';
    return `<div class="wr-pp-row${u.is_active===false?' is-inactive':''}">${userRowHTML(u, `
      <span class="wr-pp-cell wr-pp-home"><em>Home</em>${escapeHtml(locName(u.location_id))||(u.role==='admin'?'<span class="wr-dim">—</span>':'<span class="is-warn">none set</span>')}</span>
      <span class="wr-pp-cell wr-pp-now"><em>Now</em>${now}</span>
      <span class="wr-pp-cell wr-pp-wk${r.wk.ot>0?' is-ot':''}"><em>This week</em>${u.is_active===false?'<span class="wr-dim">—</span>':`${r.wk.hrs.toFixed(1)} h${r.wk.ot>0?` · ${r.wk.ot.toFixed(1)} OT`:''}`}</span>`)}</div>`;
  }).join(''):`<div class="wr-empty">${q?'Nobody matches that search.':'Nobody here.'}</div>`;
  document.getElementById('people-sum').textContent=`${shown.length} shown · ${counts.active} active`;
}

function renderUsers(){
  const root=document.getElementById('users-grouped-content');
  // Built once, so typing in the search is never wiped by a refresh; after
  // that only the roster is redrawn. Adding a person is a pop-up (acct-modal).
  if(!document.getElementById('people-roster')){
    root.innerHTML=`
    <div class="wr-toolbar">
      <div class="wr-chips" id="people-chips" role="tablist" aria-label="Show"></div>
      <input type="search" class="wr-search" placeholder="Search name, email, house…" oninput="onPeopleSearch(this.value)" autocomplete="off" aria-label="Search people"/>
      <button class="wr-btn wr-primary" onclick="openAcctModal()">＋ Add person</button>
    </div>
    <section class="wr-card users-main" aria-labelledby="people-h">
      <div class="wr-card-hd"><h2 id="people-h">Roster</h2><span id="people-sum"></span></div>
      <div id="people-roster" class="wr-desk-list"></div>
    </section>`;
  }
  populateNewLocationSelect();
  renderPeopleRoster();
}

function userRowHTML(u, extra=''){
  // A JS string inside an HTML attribute: escape for JS first, then for HTML.
  const safeName=escapeHtml((u.name||u.email.split('@')[0]).replace(/\\/g,'\\\\').replace(/'/g,"\\'"));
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
    ${extra}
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
    const noteBtn=s.isBase?'':`<button title="${s.adminNotes?escapeHtml(s.adminNotes.slice(0,40)):'Add admin note'}" onclick="editShiftNote('${s.id}',event)" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px;color:${s.adminNotes?'var(--accent)':'var(--dim)'}">${s.adminNotes?'📝':'＋'}</button>`;
    // Pulled shifts are refused by the API (undo the pull instead), so no button.
    const delBtn=s.isPulled?'':`<button title="Remove this shift" onclick="removeShiftFromDash('${s.id}','${s.date}',${!!s.isBase},event)" style="background:none;border:none;cursor:pointer;font-size:13px;padding:2px 4px;color:var(--dim)">✕</button>`;
    const pullBadge=s.isPulled?`<span style="background:rgba(255,140,0,.15);color:#ff8c00;border:1px solid rgba(255,140,0,.3);border-radius:3px;font-size:9px;font-family:var(--mono);padding:1px 5px;margin-left:4px">PULL</span>`:'';
    const locCell=s.isPulled&&s.pulledFromLocationName
      ?`<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap"><div style="width:8px;height:8px;border-radius:2px;background:${loc?.color||'#888'};flex-shrink:0"></div><span style="text-decoration:line-through;opacity:.45;font-size:11px">${escapeHtml(s.pulledFromLocationName)}</span><span style="font-size:11px;color:var(--muted)">→</span>${loc?.name||'—'}</div>`
      :`<div style="display:flex;align-items:center;gap:6px"><div style="width:8px;height:8px;border-radius:2px;background:${loc?.color||'#888'};flex-shrink:0"></div>${escapeHtml(loc?.name||'—')}</div>`;
    const payCell=s.isPulled&&s.pullBonus>0
      ?`${formatPay(s.p)} <span style="color:#ff8c00;font-size:10px">+$${s.pullBonus.toFixed(0)}</span>`
      :formatPay(s.p);
    return `<tr>
      <td class="mono" data-label="Date" style="white-space:nowrap">${d}${s.isBase?` <span style="font-size:9px;color:var(--dim);font-family:var(--mono);margin-left:4px">base</span>`:''}${pullBadge}</td>
      <td data-label="House">${locCell}</td>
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
  const ok = isBase
    ? await wrConfirm({ title:`Cancel the shift on ${label}?`, body:'Only this date is removed. Their regular schedule stays as it is.', ok:'Cancel this date', danger:true })
    : await wrConfirm({ title:`Delete the shift on ${label}?`, body:'The employee will be notified.', ok:'Delete shift', danger:true });
  if(!ok) return;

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
  document.getElementById('assign-shift-title').textContent = `Assign shift · ${name}`;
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


// ══════════════════════════════
//  PULL BONUS
// ══════════════════════════════
async function openPullModalLegacy(){
  if(!viewUserId) return;
  document.getElementById('edit-pull-id').value='';
  document.getElementById('pull-modal-title').textContent='Create pull';
  document.getElementById('pull-modal-desc').textContent='Pull this employee to a different house for one shift.';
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
  locSel.innerHTML='<option value="">Select the house…</option>'+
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
      btn.disabled=false; btn.textContent='Save pull';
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
      btn.disabled=false; btn.textContent='Save pull';
    }
    return;
  }
  btn.disabled=false; btn.textContent='Create pull';
  document.getElementById('pull-modal').classList.add('open');
}

function openPullModal(){
  if(!viewUserId) return;
  document.getElementById('edit-pull-id').value='';
  document.getElementById('pull-modal-title').textContent='Create pull';
  document.getElementById('pull-modal-desc').textContent='Pull this employee to a different house for one shift.';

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
  shiftSel.innerHTML='<option value="">Select a shift…</option>'+
    _pullShiftList.map((s,i)=>`<option value="${i}">${escapeHtml(s.label)}</option>`).join('');
  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select the house…</option>'+
    allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  document.getElementById('pull-has-bonus').checked=true;
  document.getElementById('pull-pay-rate-mode').value='destination';
  document.getElementById('pull-undo-btn').style.display='none';
  document.getElementById('pull-result').style.display='none';
  const btn=document.getElementById('pull-submit-btn');
  btn.disabled=false; btn.textContent='Create pull';
  document.getElementById('pull-modal').classList.add('open');
}

function closePullModal(){ document.getElementById('pull-modal').classList.remove('open'); }

function editPull(pullId){
  const p=(_udashPulls||[]).find(x=>x.id===pullId);
  if(!p||p.undone_at) return;
  document.getElementById('edit-pull-id').value=p.id;
  document.getElementById('pull-modal-title').textContent='Edit pull';
  document.getElementById('pull-modal-desc').textContent='Change the house, bonus or pay rate for this pull.';

  const date=new Date(String(p.pull_date).slice(0,10)+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
  const shiftSel=document.getElementById('pull-shift-sel');
  shiftSel.innerHTML=`<option value="edit">${date} · ${p.from_location_name||'Original'} · ${String(p.shift_start||'').slice(0,5)}–${String(p.shift_end||'').slice(0,5)}</option>`;
  shiftSel.value='edit';
  shiftSel.disabled=true;

  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select the house…</option>'+
    allLocs.filter(l=>l.id!==p.from_location_id).map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  locSel.value=p.to_location_id||'';

  document.getElementById('pull-has-bonus').checked=!!p.has_bonus;
  document.getElementById('pull-pay-rate-mode').value=p.pay_rate_mode||'destination';
  document.getElementById('pull-undo-btn').style.display='';
  document.getElementById('pull-result').style.display='none';
  const btn=document.getElementById('pull-submit-btn');
  btn.disabled=false; btn.textContent='Save pull';
  document.getElementById('pull-modal').classList.add('open');
}

function onPullShiftChange(){
  const idx=document.getElementById('pull-shift-sel').value;
  if(idx==='') return;
  const shift=_pullShiftList[parseInt(idx)];
  const locSel=document.getElementById('pull-to-loc-sel');
  locSel.innerHTML='<option value="">Select the house…</option>'+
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
      btn.disabled=false; btn.textContent='Save pull';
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
    btn.disabled=false; btn.textContent='Create pull';
  }
}

async function undoPull(pullId){
  if(!(await wrConfirm({ title:'Undo this pull?', body:'The shift goes back to its original house.', ok:'Undo pull', danger:true }))) return;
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
          ${date} · <span>${escapeHtml(p.from_location_name||'Base')}</span><span style="color:var(--muted)">→</span><span>${escapeHtml(p.to_location_name||'—')}</span>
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
            <td>${escapeHtml(p.from_location_name||'—')}</td>
            <td>${escapeHtml(p.to_location_name||'—')}</td>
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
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payroll — ${escapeHtml(name)}</title>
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
      <h2>${escapeHtml(name)}</h2>
      <div class="sub">Pay Period: ${escapeHtml(label)}</div>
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
  const note=await wrPrompt({ title:'Note on this shift', body:'The employee can see it but not change it. Leave it empty to remove the note.', label:'Note', value:current, ok:'Save note', maxLength:300 });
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
  document.getElementById('edit-user-title').textContent=`Edit ${u.name||u.email}`;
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


function toggleUserDetail(id){
  const el=document.getElementById('detail-'+id);
  if(el) el.classList.toggle('open');
}

async function deactivateUser(id,name){
  if(!(await wrConfirm({ title:`Deactivate ${name}?`, body:'They can no longer sign in. All their shift history is kept, and you can reactivate them later.', ok:'Deactivate', danger:true }))) return;
  const res=await apiFetch(`/api/admin/users/${id}/deactivate`,{method:'PATCH'});
  if(res?.ok){ await loadAll(); showToast('User deactivated'); }
  else showToast(res?.error||'Failed to deactivate',true);
}

async function reactivateUser(id,name){
  if(!(await wrConfirm({ title:`Reactivate ${name}?`, body:'They will be able to sign in again.', ok:'Reactivate' }))) return;
  const res=await apiFetch(`/api/admin/users/${id}/reactivate`,{method:'PATCH'});
  if(res?.ok){ await loadAll(); showToast('User reactivated'); }
  else showToast(res?.error||'Failed to reactivate',true);
}

async function permanentDeleteUser(id,name){
  if(!(await wrConfirm({ title:`Permanently delete ${name}?`, body:'This removes their account and ALL of their shift history. It cannot be undone.', ok:'Delete forever', danger:true, typeToConfirm:'DELETE' }))) return;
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

// ── Houses & regions: every house in one dense list per region, with who is on
// now, its home staff, rate, consumers, specialist and map pin. ──
let locFilter='all', locSearch='';
function setLocFilter(f){ locFilter=f; renderLocs(); }
function onLocSearch(v){ locSearch=v; renderLocs(); }

function renderLocs(){
  const container=document.getElementById('locs-container');
  if(!container) return;
  const kpis=document.getElementById('locs-kpis'), chips=document.getElementById('locs-chips');

  if(!allLocs.length && !allRegions.length){
    if(kpis) kpis.innerHTML='';
    if(chips) chips.innerHTML='';
    container.innerHTML=`<div class="wr-card"><div class="wr-empty">No houses yet. Start with a region: <button class="wr-link" onclick="openRegionModal()">create the first region</button>, then add houses to it.</div></div>`;
    return;
  }

  const m=typeof NowView!=='undefined'?nowModel():null;
  const live={}; if(m) for(const h of m.houses) live[h.location.id]=h;
  const staff={};
  for(const u of allUsers) if(u.is_active!==false && u.location_id) (staff[u.location_id]=staff[u.location_id]||[]).push(u);
  const noPin=l=>l.lat==null||l.lng==null;
  const tests={
    all:()=>true,
    empty:l=>live[l.id]?.status==='empty',
    pin:noPin,
    region:l=>!l.region_id,
    spec:l=>!l.specialist_id,
    gaps:houseNeeds247,
  };
  const n=f=>allLocs.filter(tests[f]).length;
  const chip=(f,label,tone)=>{ const c=n(f); return (f==='all'||c||locFilter===f)
    ?`<button class="wr-chip${locFilter===f?' active':''}${tone&&c?' is-'+tone:''}" role="tab" aria-selected="${locFilter===f}" onclick="setLocFilter('${f}')">${label}<b>${c}</b></button>`:''; };
  if(chips) chips.innerHTML=chip('all','All houses')+chip('empty','Empty now','red')+chip('pin','No map pin','amber')
    +(allRegions.length?chip('region','No region','amber'):'')+chip('spec','No specialist')+chip('gaps','Gaps on','red');

  const tracked=m?m.houses.filter(h=>h.status!=='other').length:0;
  const pinless=allLocs.filter(noPin);
  const staffed=allUsers.filter(u=>u.is_active!==false && u.role!=='admin');
  const kpi=(cls,label,val,sub)=>`<div class="wr-kpi ${cls}"><span class="k-label">${label}</span><span class="k-val">${val}</span><span class="k-sub">${escapeHtml(sub)}</span></div>`;
  if(kpis) kpis.innerHTML=
      kpi('','Houses',allLocs.length,`in ${allRegions.length} region${allRegions.length===1?'':'s'}`)
    + kpi(m&&m.counts.empty?'is-red':'is-accent','Covered now',m?`${m.counts.housesOn}/${tracked}`:'—',m&&m.counts.empty?`${m.counts.empty} with app staff are empty`:'houses with app staff')
    + kpi(pinless.length?'is-amber':'','No map pin',pinless.length,pinless.length?cmdListShort(pinless.map(l=>l.name),2):'every house is on the map')
    + kpi('','Staff with a home',`${staffed.filter(u=>u.location_id).length}/${staffed.length}`,'active staff');

  const q=locSearch.trim().toLowerCase();
  const regionName=id=>allRegions.find(r=>r.id===id)?.name||'';
  const hay=l=>[l.name, l.address, l.specialist_name, regionName(l.region_id), ...(staff[l.id]||[]).map(u=>u.name)].join(' ').toLowerCase();
  const shown=allLocs.filter(l=>tests[locFilter](l) && (!q || q.split(/\s+/).every(w=>hay(l).includes(w))));
  const filtering=locFilter!=='all'||!!q;

  const groups=[...allRegions].sort((a,b)=>String(a.name).localeCompare(String(b.name)))
    .map(r=>({ region:r, locs:shown.filter(l=>l.region_id===r.id) }));
  const loose=shown.filter(l=>!l.region_id || !allRegions.some(r=>r.id===l.region_id));
  if(loose.length) groups.push({ region:null, locs:loose });

  const cols='<div class="wr-h-cols"><span>HOUSE</span><span>NOW</span><span>STAFF</span><span>RATE</span><span>CONSUMERS</span><span>SPECIALIST</span><span>MAP</span><span></span></div>';
  const html=groups.filter(g=>g.locs.length || (!filtering && g.region)).map(g=>{
    const r=g.region;
    const rows=g.locs.sort((a,b)=>String(a.name).localeCompare(String(b.name))).map(l=>locRowHTML(l, live[l.id], staff[l.id]||[], m)).join('')
      || `<div class="wr-empty">No houses in this region yet.</div>`;
    const head=r
      ?`<h2>${escapeHtml(r.name)}</h2><span>${g.locs.length} house${g.locs.length===1?'':'s'}${r.office_address?` · office ${escapeHtml(r.office_address)}`:''}</span>
        <span class="wr-h-hdact"><button class="wr-btn wr-sm" onclick="openRegionModal('${r.id}')">Edit region</button><button class="wr-btn wr-sm" onclick="openLocModal(null,'${r.id}')">＋ House</button></span>`
      :`<h2>No region</h2><span>${g.locs.length} house${g.locs.length===1?'':'s'}${allRegions.length?' · edit a house to give it a region':''}</span>`;
    return `<section class="wr-card wr-h-group"><div class="wr-card-hd">${head}</div>${cols}${rows}</section>`;
  }).join('');
  container.innerHTML=html||`<div class="wr-card"><div class="wr-empty">${q?'No house matches that search.':'No house fits that filter.'}</div></div>`;
}

function locRowHTML(l, h, people, m){
  const color=/^#[0-9a-f]{3,8}$/i.test(l.color||'')?l.color:'#5b6878';
  const pos={tc:'TC',src:'SRC',dsp:'DSP'}[l.position_type];
  const gender={male:'♂ male',female:'♀ female'}[l.gender_type];
  const tags=[pos,gender].filter(Boolean).map(t=>`<span class="wr-tag">${t}</span>`).join('')
    + (houseNeeds247(l)?'<span class="wr-tag is-red" title="Staffed 24/7 and all staff use the app: empty hours show as gaps">24/7 · gaps on</span>'
      :l.needs_247===false?'<span class="wr-tag" title="Not staffed around the clock">not 24/7</span>':'');
  let now='<span class="wr-dim">—</span>';
  if(h && m){
    if(h.status==='on') now=`<button class="wr-link is-on" onclick="focusNowHouse('${l.id}')">${h.onNow.map(p=>nowName(p.user)).join(', ')}</button>`;
    else if(h.status==='empty') now=`<button class="wr-link" onclick="focusNowHouse('${l.id}')"><span class="wr-b-flag">EMPTY</span></button>${h.soon[0]?`<em>${nowName(h.soon[0].user)} ${cmdWhen(h.soon[0].startAbs, m.nowAbs)}</em>`:''}`;
    else now='<span class="wr-dim">no app staff</span>';
  }
  const names=people.map(u=>u.name||'?').sort();
  const addr=l.address
    ?`<button class="wr-link" data-addr="${escapeHtml(l.address)}" onclick="openMapAddress(this.dataset.addr)" title="${escapeHtml(l.address)}">${escapeHtml(l.address)}</button>`
    :'<span class="is-warn">no address</span>';
  const pin=l.lat==null||l.lng==null?'<span class="is-warn">no map pin</span>':'';
  return `<div class="wr-h-row">
    <span class="wr-h-name"><i style="background:${color}"></i><b>${escapeHtml(l.name)}</b>${tags}</span>
    <span class="wr-h-cell wr-h-now"><em>Now</em>${now}</span>
    <span class="wr-h-cell" title="${escapeHtml(names.join(', '))}"><em>Staff</em>${people.length?`${people.length} <small>${escapeHtml(cmdListShort(names,2))}</small>`:'<span class="wr-dim">none</span>'}</span>
    <span class="wr-h-cell wr-h-num"><em>Rate</em>$${(parseFloat(l.rate)||0).toFixed(2)}</span>
    <span class="wr-h-cell wr-h-num"><em>Consumers</em>${l.consumer_count||0}</span>
    <span class="wr-h-cell"><em>Specialist</em>${l.specialist_name?escapeHtml(l.specialist_name):'<span class="wr-dim">—</span>'}</span>
    <span class="wr-h-cell wr-h-map"><em>Map</em>${addr}${pin}${travelChipHTML(l)}</span>
    <span class="wr-h-act"><button class="wr-btn wr-sm" onclick="openLocModal('${l.id}')">Edit</button></span>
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
  document.getElementById('loc-modal-title').textContent=id?'Edit house':'Add house';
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
  document.getElementById('loc-247').checked=true;
  document.getElementById('loc-allapp').checked=false;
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
      document.getElementById('loc-247').checked=loc.needs_247!==false;
      document.getElementById('loc-allapp').checked=loc.all_staff_on_app===true;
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
  const needs_247=document.getElementById('loc-247').checked;
  const all_staff_on_app=document.getElementById('loc-allapp').checked;
  if(!name){ showToast('Enter a name',true); return; }
  if(position_type==='none'&&(isNaN(rate)||rate<0)){ showToast('Enter a valid rate',true); return; }
  const editId=document.getElementById('loc-edit-id').value;
  // The map pin, only when it was placed or moved in this form (see _locPin).
  const geo=_locPin&&_locPin.touched&&address?{lat:_locPin.lat,lng:_locPin.lng,label:address}:undefined;
  const res=await apiFetch(editId?`/api/locations/${editId}`:'/api/locations',
    {method:editId?'PUT':'POST',body:{name,rate:isNaN(rate)?0:rate,color,address,phone,region_id,specialist_id,consumer_count,position_type,gender_type,geo,needs_247,all_staff_on_app}});
  if(!res?.ok){ showToast(res?.error||'Failed to save',true); return; }
  closeLocModal(); await loadAll(); showToast('Location saved');
}

// The server refuses to delete a house that still has shifts, regular
// schedules, open shifts, swaps or pulls (deleting would erase them), and
// says what is left; that message is shown in full here.
async function deleteLoc(){
  const id=document.getElementById('loc-edit-id').value;
  const name=document.getElementById('loc-name').value.trim()||'this location';
  if(!(await wrConfirm({ title:`Delete ${name}?`, body:"This can't be undone. A house that still has shifts or schedules won't be deleted, so nothing is erased by accident.", ok:'Delete house', danger:true }))) return;
  const res=await apiFetch(`/api/locations/${id}`,{method:'DELETE'});
  if(res?.ok){ closeLocModal(); await loadAll(); showToast('Location deleted'); }
  else if(res?.in_use) await wrAlert({ title:"This house can't be deleted", body:res.error });
  else showToast(res?.error||'Failed to delete',true);
}

// ── REGION MODAL ──────────────────────────────────────────────
function openRegionModal(id=null){
  document.getElementById('region-edit-id').value=id||'';
  document.getElementById('region-modal-title').textContent=id?'Edit region':'Add region';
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

// "+ New" region from the house form: the region pop-up opens on top, and
// the house form (with whatever was typed) stays underneath. The new region
// is then picked in it.
let _regionForLoc=false;
function openRegionModalInline(){
  openRegionModal();
  _regionForLoc=true;
}

function closeRegionModal(){ _regionForLoc=false; document.getElementById('region-modal').classList.remove('open'); }

async function saveRegion(){
  const name=document.getElementById('region-name').value.trim();
  const office_address=document.getElementById('region-office-address').value.trim();
  if(!name){ showToast('Enter a region name',true); return; }
  const editId=document.getElementById('region-edit-id').value;
  const res=await apiFetch(editId?`/api/regions/${editId}`:'/api/regions',
    {method:editId?'PUT':'POST',body:{name,office_address}});
  if(!res?.ok){ showToast(res?.error||'Failed to save region',true); return; }
  const forLoc=_regionForLoc && !editId && document.getElementById('loc-modal').classList.contains('open');
  closeRegionModal(); await loadAll(); showToast('Region saved');
  if(forLoc && res.region?.id){
    const regSel=document.getElementById('loc-region');
    regSel.innerHTML='<option value="">— None —</option>'+allRegions.map(r=>`<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('');
    regSel.value=res.region.id;
  }
}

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
  if(data?.ok){
    adminFireConfetti();
    clearCreateForm();
    closeAcctModal();
    await loadAll();
    showToast('Account created ✓');
  } else {
    res.textContent=data?.error||'Failed to create account';
    res.style.display='block';
  }
}

function openAcctModal(){
  populateNewLocationSelect();
  const r=document.getElementById('create-result'); r.style.display='none'; r.textContent='';
  document.getElementById('acct-modal').classList.add('open');
  setTimeout(()=>document.getElementById('new-name').focus(),60);
}
function closeAcctModal(){ document.getElementById('acct-modal').classList.remove('open'); }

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
  document.getElementById('sched-modal-title').textContent = `Regular schedule · ${userName}`;
  document.getElementById('sched-user-id').value = userId;
  const sel = document.getElementById('sched-loc');
  sel.innerHTML = allLocs.map(l=>`<option value="${l.id}">${escapeHtml(l.name)}</option>`).join('');
  // Pre-select user's main location
  const user = allUsers.find(u=>u.id===userId);
  if(user?.location_id) sel.value = user.location_id;
  await renderSchedList();
  document.getElementById('sched-modal').classList.add('open');
}

// The regular schedule, by week and day, with its total hours.
async function renderSchedList(){
  const res = await apiFetch(`/api/admin/users/${schedUserId}/schedule`);
  const sched = res?.ok ? res.schedule : [];
  const el = document.getElementById('sched-list');
  const sum = document.getElementById('sched-sum');
  document.getElementById('sched-clear-btn').style.display = sched.length ? '' : 'none';
  const hm = t => cmdHM(cmdT2M(t));
  const len = b => { const m = (cmdT2M(b.end_time) - cmdT2M(b.start_time) + 1440) % 1440 || 1440; return m / 60; };
  const total = sched.reduce((t, b) => t + len(b), 0);
  if(sum) sum.textContent = sched.length ? `${sched.length} shift${sched.length===1?'':'s'} · ${+total.toFixed(2)} h every two weeks` : '';
  if(!sched.length){ el.innerHTML = '<div class="wr-empty">No regular shifts yet. Add the first one above.</div>'; return; }
  const sorted = [...sched].sort((x, y) => x.week - y.week || x.day_of_week - y.day_of_week || String(x.start_time).localeCompare(String(y.start_time)));
  el.innerHTML = [1, 2].map(w => {
    const rows = sorted.filter(b => Number(b.week) === w);
    const hrs = rows.reduce((t, b) => t + len(b), 0);
    return `<div class="wr-sched-week"><div class="wr-sched-wk"><b>Week ${w}</b><span>${rows.length ? `${+hrs.toFixed(2)} h` : 'nothing scheduled'}</span></div>${
      rows.map(b => {
        const color = /^#[0-9a-f]{3,8}$/i.test(b.color || '') ? b.color : '#5b8fff';
        return `<div class="wr-sched-row">
          <span class="wr-sched-day">${DAYS_FULL[b.day_of_week]}</span>
          <span class="wr-sched-house"><i style="background:${color}"></i>${escapeHtml(b.location_name || '')}</span>
          <span class="wr-sched-time">${hm(b.start_time)} – ${hm(b.end_time)} <em>${+len(b).toFixed(2)} h</em></span>
          <button type="button" class="wr-btn wr-sm wr-icon-x" onclick="deleteSchedEntry('${b.id}')" aria-label="Remove this shift" title="Remove">✕</button>
        </div>`;
      }).join('')}</div>`;
  }).join('');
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
  if(!(await wrConfirm({ title:'Clear the whole regular schedule?', body:'Every regular shift for this employee is removed. Shifts they already logged stay.', ok:'Clear schedule', danger:true }))) return;
  const res = await apiFetch(`/api/admin/users/${schedUserId}/schedule`,{method:'DELETE'});
  if(!res?.ok){ showToast('Failed to clear schedule',true); return; }
  await renderSchedList();
  showToast('Schedule cleared');
}

function closeSchedModal(){ document.getElementById('sched-modal').classList.remove('open'); }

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
//  COVERAGE: every house over a day (a timeline of who is there), a week
//  (24-hour strips) or a month (a heat map), plus the problems in that range.
//  Built on CommandView.coverage, so approved leave and call-offs are taken
//  out, exactly as on the Command center. Click a house and day for detail.
// ══════════════════════════════
let staffingView = 'week';
let staffingAnchor = new Date();

function staffingGoToday(){ staffingAnchor = new Date(); renderStaffing(); }

function setStfView(v){
  staffingView = v;
  document.querySelectorAll('.stf-vtog').forEach(el => el.classList.toggle('active', el.id === 'stf-v-' + v));
  renderStaffing();
}

function staffingNav(dir){
  const a = new Date(staffingAnchor);
  if(staffingView === 'month') staffingAnchor = new Date(a.getFullYear(), a.getMonth() + dir, 1);
  else { a.setDate(a.getDate() + (staffingView === 'week' ? 7 : 1) * dir); staffingAnchor = a; }
  renderStaffing();
}

// The days the current view covers: { from, days, label }.
function stfRange(){
  const a = new Date(staffingAnchor); a.setHours(12,0,0,0);
  if(staffingView === 'month'){
    const first = new Date(a.getFullYear(), a.getMonth(), 1, 12);
    return { from: toYMD(first), days: new Date(a.getFullYear(), a.getMonth()+1, 0).getDate(),
      label: first.toLocaleDateString('en-US', { month:'long', year:'numeric' }) };
  }
  if(staffingView === 'week'){
    const sun = new Date(a); sun.setDate(a.getDate() - a.getDay());
    const sat = new Date(sun); sat.setDate(sun.getDate() + 6);
    return { from: toYMD(sun), days: 7, label: `${fmtShort(sun)} – ${fmtShort(sat)}` };
  }
  return { from: toYMD(a), days: 1, label: a.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric', year:'numeric' }) };
}

function stfCoverage(){
  const r = stfRange();
  return { r, cov: CommandView.coverage({ now:new Date(), users:allUsers, locations:allLocs, regions:allRegions, needs247:houseNeeds247,
    shiftsByUser:allShifts, basesByUser:allSchedules, suppressedByUser:allSuppressed,
    leaveByUser:allCallOffs, payWeekOf, openShifts:allOpenShifts, from:r.from, days:r.days }) };
}

// Houses in region order ("No region" last), then by name.
function stfGroups(houses){
  const regionName = id => allRegions.find(r => r.id === id)?.name;
  const groups = new Map();
  for(const h of houses){
    const key = regionName(h.location.region_id) ? h.location.region_id : '';
    if(!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  return [...groups.keys()]
    .sort((a,b) => (a===''?1:0) - (b===''?1:0) || String(regionName(a)).localeCompare(String(regionName(b))))
    .map(key => ({ name: regionName(key) || 'No region', houses: groups.get(key).sort(cmdByName) }));
}

const stfFirst = u => escapeHtml(String(u.name || (u.email||'').split('@')[0]).split(/\s+/)[0]);
const stfPct = v => (v/14.4).toFixed(3) + '%';
let stfLast = null;   // the last coverage drawn, for the detail popup

function renderStaffing(){
  const body = document.getElementById('staffing-body');
  if(!body || typeof CommandView === 'undefined') return;
  const { r, cov } = stfCoverage();
  stfLast = cov;
  document.getElementById('staffing-label').textContent = r.label;
  document.querySelectorAll('.stf-vtog').forEach(el => el.classList.toggle('active', el.id === 'stf-v-' + staffingView));
  const people = new Set(cov.houses.flatMap(h => h.days.flatMap(d => d.people.map(p => p.user.id))));
  const tracked = cov.houses.length, others = allLocs.length - tracked;
  document.getElementById('stf-card-sum').textContent =
    `${tracked} ${tracked===1?'house':'houses'} · ${people.size} ${people.size===1?'person':'people'}${others>0?` · ${others} with no app staff not shown`:''}`;
  const today = toYMD(new Date());
  if(!cov.houses.length) body.innerHTML = '<div class="wr-empty">No house has app staff in this range.</div>';
  else if(staffingView === 'day') body.innerHTML = stfDayHTML(cov, today);
  else if(staffingView === 'week') body.innerHTML = stfWeekHTML(cov, today);
  else body.innerHTML = stfMonthHTML(cov, today);
  renderStaffingProblems(cov);
}

// ── Day: one timeline per house, a lane per person ──
function stfDayHTML(cov, today){
  const date = cov.dates[0];
  const nowMin = date === today ? (new Date().getHours()*60 + new Date().getMinutes()) : null;
  const ticks = [0,3,6,9,12,15,18,21].map(h => `<span style="left:${stfPct(h*60)}">${h%12||12}${h<12?'A':'P'}</span>`).join('');
  const row = h => {
    const d = h.days[0];
    const bars = [
      ...d.people.map(p => ({ kind:'on', from:p.from, to:p.to, label:`${stfFirst(p.user)} ${cmdHM(p.startAbs)}–${cmdHM(p.endAbs)}`, tip:`${p.user.name||''} · ${cmdHM(p.startAbs)} – ${cmdHM(p.endAbs)}${p.isBase?' (regular schedule)':''}` })),
      ...d.lostBy.map(x => ({ kind:'lost', from:x.from, to:x.to, label:`${stfFirst(x.user)} off`, tip:`${x.user.name||''} is off (leave or call-off), nobody from the app covers ${cmdHM(x.startAbs)} – ${cmdHM(x.endAbs)}` })),
      ...d.openBy.map(x => ({ kind:'open', from:x.from, to:x.to, label:'Open shift', tip:`Open shift not filled · ${cmdHM(x.startAbs)} – ${cmdHM(x.endAbs)}` })),
      ...d.segs.filter(s => s.kind==='gap').map(s => ({ kind:'gap', from:s.from, to:s.to, label:'Nobody', tip:`Nobody scheduled · ${s.from===0&&s.to===1440?"all day":`${cmdHM(s.from)} – ${cmdHM(s.to)}`} (24/7 house)` })),
    ].sort((a,b) => a.from - b.from);
    const lanes = [];
    for(const b of bars){
      let i = lanes.findIndex(end => end <= b.from);
      if(i < 0){ i = lanes.length; lanes.push(0); }
      lanes[i] = b.to; b.lane = i;
    }
    const n = Math.max(1, lanes.length);
    const name = escapeHtml(h.location.name);
    return `<button class="wr-gantt-row" style="--lanes:${n}" onclick="stfDetail('${h.location.id}','${date}')" title="${name}">
      <span class="wr-gantt-name">${name}${h.problems?` <b>${h.problems}</b>`:''}</span>
      <span class="wr-gantt-track">${bars.map(b => `<i class="${b.kind}" style="left:${stfPct(b.from)};width:${stfPct(b.to-b.from)};top:calc(${b.lane} * var(--lane))" title="${escapeHtml(b.tip)}">${b.to-b.from>=150?b.label:''}</i>`).join('')}
        ${nowMin!=null?`<em class="wr-now" style="left:${stfPct(nowMin)}"></em>`:''}</span>
    </button>`;
  };
  return `<div class="wr-scroll"><div class="wr-gantt">
    <div class="wr-gantt-head"><span></span><span class="wr-gantt-ruler">${ticks}</span></div>
    ${stfGroups(cov.houses).map(g => `<div class="wr-stf-region">${escapeHtml(g.name)}</div>${g.houses.map(row).join('')}`).join('')}
  </div></div>`;
}

// ── Week: a 24-hour strip per house and day, with who works it ──
function stfWeekHTML(cov, today){
  const head = `<span></span>${cov.dates.map(d => `<span class="wr-cov-day${d===today?' is-today':''}">${d===today?'TODAY':cmdDayShort(d)}</span>`).join('')}<span class="wr-cov-hn">GAPS</span>`;
  const row = h => {
    const name = escapeHtml(h.location.name);
    return `<span class="wr-cov-name" title="${name}">${name}</span>`
      + h.days.map(d => {
          const who = [...new Map(d.people.map(p => [p.user.id, p.user])).values()];
          const names = who.slice(0,2).map(stfFirst).join(', ') + (who.length>2?` +${who.length-2}`:'');
          return `<button class="wr-wk-cell${d.date===today?' is-today':''}${d.problems?' has-problem':''}" onclick="stfDetail('${h.location.id}','${d.date}')" title="${escapeHtml(cmdCellTip(h.location.name, d))}">
            <span class="wr-cov-cell">${d.segs.map(s => `<i class="${s.kind}" style="left:${stfPct(s.from)};width:${stfPct(s.to-s.from)}"></i>`).join('')}</span>
            <span class="wr-wk-names">${names || '<em>—</em>'}</span></button>`;
        }).join('')
      + `<span class="wr-cov-n${h.problems?'':' is-zero'}">${h.problems||'·'}</span>`;
  };
  return `<div class="wr-scroll"><div class="wr-cov-grid wr-wk-grid">${head}
    ${stfGroups(cov.houses).map(g => `<div class="wr-stf-region" style="grid-column:1/-1">${escapeHtml(g.name)}</div>${g.houses.map(row).join('')}`).join('')}
  </div></div>`;
}

// ── Month: one square per house and day, brighter = more hours covered ──
function stfMonthHTML(cov, today){
  const n = cov.dates.length;
  const dow = d => new Date(d+'T12:00:00').getDay();
  const head = `<span></span>${cov.dates.map(d => `<span class="wr-mo-day${d===today?' is-today':''}${[0,6].includes(dow(d))?' is-wkend':''}">${'SMTWTFS'[dow(d)]}<b>${+d.slice(8)}</b></span>`).join('')}<span class="wr-cov-hn">GAPS</span>`;
  const row = h => {
    const name = escapeHtml(h.location.name);
    return `<span class="wr-cov-name" title="${name}">${name}</span>`
      + h.days.map(d => {
          const f = Math.min(1, d.onMinutes/1440);
          const lost = d.segs.some(s => s.kind==='lost'), open = d.segs.some(s => s.kind==='open'||s.kind==='gap');
          return `<button class="wr-mo-cell${d.date===today?' is-today':''}${open?' is-open':lost?' is-lost':''}" style="--f:${f.toFixed(2)}" onclick="stfDetail('${h.location.id}','${d.date}')" title="${escapeHtml(cmdCellTip(h.location.name, d))}">${d.onMinutes?Math.round(d.onMinutes/60):''}</button>`;
        }).join('')
      + `<span class="wr-cov-n${h.problems?'':' is-zero'}">${h.problems||'·'}</span>`;
  };
  return `<div class="wr-scroll"><div class="wr-mo-grid" style="--n:${n}">${head}
    ${stfGroups(cov.houses).map(g => `<div class="wr-stf-region" style="grid-column:1/-1">${escapeHtml(g.name)}</div>${g.houses.map(row).join('')}`).join('')}
  </div></div>`;
}

// ── Problems in the range: lost time and unfilled open shifts, by time ──
function renderStaffingProblems(cov){
  const el = document.getElementById('staffing-gaps-panel');
  const nowAbs = NowView.absOf(new Date());
  const items = [
    ...cov.lostItems.map(x => ({ kind:'lost', at:x.startAbs, x })),
    ...cov.openItems.map(x => ({ kind:'open', at:x.startAbs, x })),
    ...(cov.gapItems||[]).map(x => ({ kind:'gap', at:x.startAbs, x })),
  ].sort((a,b) => a.at - b.at);
  document.getElementById('stf-p-sum').textContent = items.length ? `${items.length} in this range` : 'none';
  document.getElementById('stf-p-sum').className = items.length ? 'is-red' : '';
  if(!items.length){ el.innerHTML = '<div class="wr-empty">No lost time, unfilled open shifts or gaps in this range.</div>'; return; }
  el.innerHTML = items.map(({kind, x}) => {
    const sDay = cmdDateOfAbs(x.startAbs), eDay = cmdDateOfAbs(x.endAbs - 1);
    const when = sDay === eDay
      ? `${escapeHtml(cmdDateLabel(sDay))} · ${cmdHM(x.startAbs)} – ${cmdHM(x.endAbs)}`
      : `${escapeHtml(cmdDateLabel(sDay))} ${cmdHM(x.startAbs)} – ${escapeHtml(cmdDateLabel(cmdDateOfAbs(x.endAbs)))} ${cmdHM(x.endAbs)} · ${cmdDur(x.endAbs - x.startAbs)}`;
    const past = x.endAbs <= nowAbs;
    const due = past ? 'past' : x.startAbs <= nowAbs ? 'NOW' : `in ${cmdDur(x.startAbs - nowAbs)}`;
    if(kind === 'lost') return cmdQ('Cover', past?'grey':'red', `${escapeHtml(x.location.name)} · ${when}`,
      `${nowName(x.user)} is off and nobody from the app covers it`, due, past?'muted':x.startAbs<=nowAbs?'red':'amber',
      past ? '' : `<button class="wr-btn wr-go" onclick="cmdPostOpenShift('${x.location.id}',${x.startAbs},${x.endAbs})">Post open shift</button>`);
    if(kind === 'gap'){
      return cmdQ('Gap', past?'grey':'red', `${escapeHtml(x.location.name)} · ${when}`,
        'Nobody scheduled at a 24/7 house', due, past?'muted':x.startAbs<=nowAbs?'red':'amber',
        past ? '' : `<button class="wr-btn wr-go" onclick="cmdPostOpenShift('${x.location.id}',${x.startAbs},${cmdGapEnd(x.startAbs,x.endAbs,nowAbs)})">Post open shift</button>`);
    }
    return cmdQ('Open shift', past?'grey':'amber', `${escapeHtml(x.location.name)} · ${when}`,
      'Posted, not filled yet', due, past?'muted':'amber', `<button class="wr-btn" onclick="switchTab('openshifts')">Open</button>`);
  }).join('');
}

// "10 PM – 6 AM", with the weekday on an end that falls on another day:
// "Mon 10 PM – 6 AM" seen from Tuesday.
function stfSpan(s, e, date){
  const ds=PayEngine.dayNumber(date)*1440, de=ds+1440;
  const wd=abs=>new Date(Math.floor(abs/1440)*86400000).toLocaleDateString("en-US",{weekday:"short",timeZone:"UTC"});
  return `${s<ds?wd(s)+" ":""}${cmdHM(s)} – ${e>de?wd(e)+" ":""}${cmdHM(e)}`;
}

// ── One house on one day: a timeline and everyone in it ──
function stfDetail(locId, date){
  const h = stfLast?.houses.find(x => x.location.id === locId);
  const d = h?.days.find(x => x.date === date);
  if(!h || !d) return;
  const nowAbs = NowView.absOf(new Date());
  document.getElementById('staffing-day-title').textContent =
    `${h.location.name} · ${new Date(date+'T12:00:00').toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'})}`;
  const strip = `<div class="wr-cov-cell wr-detail-strip">${d.segs.map(s => `<i class="${s.kind}" style="left:${stfPct(s.from)};width:${stfPct(s.to-s.from)}"></i>`).join('')}</div>
    <div class="wr-detail-ruler"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></div>`;
  const rows = [
    ...d.people.map(p => ({ at:p.startAbs, html:`<div class="wr-detail-row"><i class="on"></i><b>${nowName(p.user)}</b>${nowPos(p.user)}
        <span>${stfSpan(p.startAbs, p.endAbs, date)}${p.isBase?' · regular schedule':''}</span></div>` })),
    ...d.lostBy.map(x => ({ at:x.startAbs, html:`<div class="wr-detail-row"><i class="lost"></i><b>${nowName(x.user)}</b>
        <span>off ${stfSpan(x.startAbs, x.endAbs, date)} · nobody covers it</span>
        ${x.endAbs>nowAbs?`<button class="wr-btn wr-go wr-sm" onclick="document.getElementById('staffing-day-modal').classList.remove('open');cmdPostOpenShift('${locId}',${x.startAbs},${x.endAbs})">Post open shift</button>`:''}</div>` })),
    ...d.openBy.map(x => ({ at:x.startAbs, html:`<div class="wr-detail-row"><i class="open"></i><b>Open shift</b>
        <span>${stfSpan(x.startAbs, x.endAbs, date)} · not filled</span></div>` })),
    ...d.segs.filter(s => s.kind==='gap').map(s => { const ds = PayEngine.dayNumber(date)*1440, gs = ds+s.from, ge = ds+s.to;
      return { at:gs, html:`<div class="wr-detail-row"><i class="gap"></i><b>Nobody</b>
        <span>${s.from===0&&s.to===1440?"all day":stfSpan(gs, ge, date)} · 24/7 house, nobody scheduled</span>
        ${ge>nowAbs?`<button class="wr-btn wr-go wr-sm" onclick="document.getElementById('staffing-day-modal').classList.remove('open');cmdPostOpenShift('${locId}',${gs},${cmdGapEnd(gs,ge,nowAbs)})">Post open shift</button>`:''}</div>` }; }),
  ].sort((a,b) => a.at - b.at).map(r => r.html).join('');
  document.getElementById('staffing-day-content').innerHTML = strip
    + (rows || '<div class="wr-empty">Nobody from the app is scheduled this day.</div>');
  document.getElementById('staffing-day-modal').classList.add('open');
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
      <div class="emp-avatar">${escapeHtml(initials)}</div>
      <div class="emp-item-info">
        <div class="emp-item-name">${escapeHtml(name)}</div>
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
    return `<div class="emp-chip"><span>${escapeHtml(name)}</span><span class="emp-chip-x" onclick="removeEmpItem('${id}')">×</span></div>`;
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

// ── Open shifts desk: four numbers, then open shifts (soonest first), then
// the last 60 days of taken and expired ones. ──
function osRowHTML(s){
  const loc=allLocs.find(l=>l.id===s.location_id);
  const color=/^#[0-9a-f]{3,8}$/i.test(loc?.color||s.location_color||'')?(loc?.color||s.location_color):'#5b6878';
  const name=escapeHtml(s.location_name||loc?.name||'House');
  const st=cmdT2M(s.start_time), en=cmdT2M(s.end_time);
  const hrs=((en-st+1440)%1440||1440)/60;
  const minsLeft=Math.round((new Date(s.deadline).getTime()-Date.now())/60000);
  const claims=s.claims||[];
  const said={ claimed:'want it', rejected:'said no' };
  const counts={}; for(const c of claims) counts[c.response]=(counts[c.response]||0)+1;
  const target={ everyone:'Everyone', house:'House staff, by seniority', specific:'Chosen staff' }[s.target_type]||s.target_type||'';
  let state, tone;
  if(s.status==='open'){ state=Number.isFinite(minsLeft)&&minsLeft>0?`closes in ${cmdDur(minsLeft)}`:'deadline passed'; tone=minsLeft<=120?'red':'amber'; }
  else if(s.status==='claimed'){ state=`Taken by ${escapeHtml(s.claimed_by_name||'someone')}`; tone='accent'; }
  else { state='Expired, not filled'; tone='muted'; }
  const resp=claims.length
    ? `<details class="wr-os-resp"><summary>${Object.entries(counts).map(([k,v])=>`${v} ${said[k]||escapeHtml(k)}`).join(' · ')}</summary>${
        claims.map((c,i)=>`<div class="${c.response==='claimed'?'is-yes':''}">${i===0&&s.target_type==='house'?'★ ':''}${escapeHtml(c.name||c.email||'?')} · ${said[c.response]||escapeHtml(c.response)}${c.hire_date?` · hired ${escapeHtml(String(c.hire_date).slice(0,10))}`:''}</div>`).join('')}</details>`
    : '<em>no responses yet</em>';
  const btn=s.status==='open'?`<button class="wr-btn" onclick="cancelOpenShift('${s.id}','open')">Cancel</button>`
    :s.status==='claimed'?`<button class="wr-btn" onclick="cancelOpenShift('${s.id}','claimed')">Undo</button>`:'';
  return `<div class="wr-os-row is-${escapeHtml(s.status)}">
    <span class="wr-os-house"><i style="background:${color}"></i><b>${name}</b><em>${escapeHtml(cmdDateLabel(s.date))}</em></span>
    <span class="wr-os-time"><b>${cmdHM(st)} – ${cmdHM(en)}</b><em>${+hrs.toFixed(2)} h</em></span>
    <span class="wr-os-state t-${tone}">${state}</span>
    <span class="wr-os-who"><em>${escapeHtml(target)}</em>${resp}</span>
    <span class="wr-os-act">${btn}</span>
    ${s.notes?`<span class="wr-os-note">“${escapeHtml(s.notes)}”</span>`:''}
  </div>`;
}

function renderOpenShiftsList(shifts){
  _osLast = shifts;
  const el = document.getElementById('os-list');
  const today = toYMD(new Date());
  const daysAgo = n => toYMD(new Date(Date.now() - n*86400000));
  const day = s => String(s.date||'').slice(0,10);
  const byStart = (a,b) => day(a).localeCompare(day(b)) || String(a.start_time).localeCompare(String(b.start_time));
  const isRecent = s => day(s) >= daysAgo(60);
  const open = shifts.filter(s=>s.status==='open').sort(byStart);
  const claimedAll = shifts.filter(s=>s.status==='claimed');
  const expiredAll = shifts.filter(s=>s.status==='expired');
  const claimed = (osShowOlder?claimedAll:claimedAll.filter(isRecent)).sort((a,b)=>byStart(b,a));
  const expired = (osShowOlder?expiredAll:expiredAll.filter(isRecent)).sort((a,b)=>byStart(b,a));
  const olderOs = (claimedAll.length-claimed.length)+(expiredAll.length-expired.length);

  const closing = open.filter(s=>{ const m=(new Date(s.deadline).getTime()-Date.now())/60000; return m>0 && m<=120; }).length;
  const taken7 = claimedAll.filter(s=>day(s)>=daysAgo(7) && day(s)<=today).length;
  const lost30 = expiredAll.filter(s=>day(s)>=daysAgo(30)).length;
  const kpi=(cls,label,val,sub)=>`<div class="wr-kpi ${cls}"><span class="k-label">${label}</span><span class="k-val">${val}</span><span class="k-sub">${sub}</span></div>`;
  const k=document.getElementById('os-kpis');
  if(k) k.innerHTML = kpi(open.length?'is-amber':'','Open',open.length,'waiting for someone')
    + kpi(closing?'is-red':'','Closing ≤ 2 h',closing,'deadline coming up')
    + kpi('is-accent','Taken, last 7 days',taken7,'filled by staff')
    + kpi(lost30?'is-red':'','Expired, last 30 days',lost30,'nobody took them');
  const sum=document.getElementById('os-sum');
  if(sum) sum.textContent = `${open.length} open · ${claimed.length} taken · ${expired.length} expired`;

  const cols = '<div class="wr-os-cols"><span>HOUSE · DAY</span><span>HOURS</span><span>STATUS</span><span>OFFERED TO · ANSWERS</span><span></span></div>';
  const sec = (title, list, cls, isOpen) => list.length
    ? `<details class="wr-os-sec ${cls}"${isOpen?' open':''}><summary>${title}<b>${list.length}</b></summary>${list.map(osRowHTML).join('')}</details>` : '';
  el.innerHTML = cols
    + (open.length ? sec('Open', open, 'is-open', true) : '<div class="wr-empty">No open shifts waiting. Post one with the form.</div>')
    + sec('Taken', claimed, 'is-claimed', true)
    + sec('Expired, not filled', expired, 'is-expired', false)
    + (!osShowOlder && olderOs ? `<button class="wr-btn wr-sm wr-q-all" onclick="osShowOlder=true;renderOpenShiftsList(_osLast)">Show ${olderOs} older</button>` : '');
}
let osShowOlder=false, _osLast=[];
function osGoForm(){
  const el=document.getElementById('os-form-card');
  if(el){ el.scrollIntoView({behavior:'smooth',block:'start'}); document.getElementById('os-location')?.focus({preventScroll:true}); }
}


async function cancelOpenShift(id, status='open'){
  const ok = status==='claimed'
    ? await wrConfirm({ title:'Undo this claimed shift?', body:"It is removed from the employee's schedule.", ok:'Undo', danger:true })
    : await wrConfirm({ title:'Cancel this open shift?', body:'Staff can no longer claim it.', ok:'Cancel open shift', danger:true });
  if(!ok) return;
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
  if(!swaps.length){ el.innerHTML='<div class="wr-empty">No swap requests yet.</div>'; const sm=document.getElementById('sw-sum'); if(sm) sm.textContent='none'; return; }
  // Pending ones always, the rest from the last 60 days unless asked for more,
  // so the list stays short as history builds up.
  const cutoff = Date.now() - 60*86400000;
  const recent = swaps.filter(s => s.status==='pending' || new Date(s.created_at).getTime() >= cutoff);
  const olderCount = swaps.length - recent.length;
  const list = swapsShowOlder ? swaps : recent;

  const label = {
    pending:  s => [`Waiting on ${escapeHtml(s.target_name)}`, 'amber'],
    accepted: () => ['Swapped', 'accent'],
    rejected: () => ['Rejected', 'red'],
    cancelled:() => ['Cancelled', 'muted'],
  };
  const side = (who, loc, date, st, en) => `<span class="wr-sw-side"><b>${escapeHtml(who)}</b> gives
    <strong>${escapeHtml(loc)}</strong> · ${escapeHtml(cmdDateLabel(date))}${st&&en?` · ${cmdHM(cmdT2M(st))} – ${cmdHM(cmdT2M(en))}`:''}</span>`;
  const pending = swaps.filter(s => s.status==='pending').length;
  const sum = document.getElementById('sw-sum');
  if(sum) sum.textContent = `${pending} waiting · ${swaps.length} in all`;

  el.innerHTML = list.map(s => {
    const canReject = s.status === 'pending' || s.status === 'accepted';
    const [state, tone] = (label[s.status] || label.cancelled)(s);
    const created = new Date(s.created_at).toLocaleDateString('en-US',{month:'short',day:'numeric'});
    return `<div class="wr-sw-row is-${escapeHtml(s.status)}">
      <span class="wr-sw-who"><b>${escapeHtml(s.initiator_name)}</b> ↔ <b>${escapeHtml(s.target_name)}</b><em>asked ${created}</em></span>
      <span class="wr-sw-sides">${side(s.initiator_name, s.initiator_location_name, s.initiator_date, s.initiator_start, s.initiator_end)}
        ${side(s.target_name, s.target_location_name, s.target_date, s.target_start, s.target_end)}</span>
      <span class="wr-os-state t-${tone}">${state}</span>
      <span class="wr-os-act">${canReject ? `<button class="wr-btn" onclick="rejectAdminSwap('${s.id}',this)">${s.status==='accepted'?'Undo':'Reject'}</button>` : ''}</span>
    </div>`;
  }).join('') + (!swapsShowOlder && olderCount
    ? `<button class="wr-btn wr-sm wr-q-all" onclick="swapsShowOlder=true;loadAdminSwaps()">Show ${olderCount} older</button>`
    : '');
}
let swapsShowOlder=false;

async function rejectAdminSwap(id, btn){
  const label = btn.textContent;
  if(!(await wrConfirm({ title:`${label} this swap?`, body:'This cannot be undone.', ok:label, danger:true }))) return;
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
  if (!(await wrConfirm({ title:'Reverse this approval?', body:'The hours go back to the employee.', ok:'Reverse', danger:true }))) return;
  btn.disabled = true;
  const res = await apiFetch(`/api/leave/requests/${id}/reverse`, { method:'PATCH' });
  if (!res?.ok) { showToast(res?.error || 'Failed to reverse', true); btn.disabled=false; return; }
  showToast('Request reversed — hours restored');
  await loadLeavePanel();
}

async function convertToSick(id, btn) {
  if (!(await wrConfirm({ title:'Use sick time for this call-off?', body:'Available sick hours are applied to it.', ok:'Use sick time' }))) return;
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
