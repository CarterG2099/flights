import { picker } from './picker.js';
import { whereIs } from './places.js';
import { addDays, blockedNote, DAYS, listPrice, duration, esc, eta, filterTrips, flightLegs, formFields, money, needsHomeScreen, NO_FILTERS, searchBody, seenAgo, standbyLines, upcomingMonths, vapidKeyBytes, whenText } from './ui.js';

const app = document.getElementById('app');
let me = null;
let poll = null;
let places = null;

/** Every airport and place for the pickers; fetched once, the first time the form opens. */
function placesData() {
  places ??= fetch('/airports.json', { credentials: 'same-origin' }).then((r) => {
    if (!r.ok) throw new Error(`Couldn't load the airport list (${r.status})`);
    return r.json();
  });
  places.catch(() => (places = null));
  return places;
}

const QUICK_PLACES = ['anywhere', 'continent:EU', 'continent:SA', 'continent:NA', 'continent:AS', 'continent:OC', 'continent:AF'];

async function api(path, init = {}) {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: init.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------- notifications ----------

async function renderNotify() {
  const el = document.getElementById('notify');
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if (needsHomeScreen(navigator.userAgent, standalone)) {
    el.innerHTML = `<div class="banner"><strong>Want price alerts on this iPhone?</strong>
      Tap the Share button, choose <em>Add to Home Screen</em>, then open Flights from your Home Screen
      and turn notifications on there. iPhones only send alerts to apps added that way.</div>`;
    return;
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    el.innerHTML = '';
    return;
  }
  const reg = await navigator.serviceWorker.register('/sw.js');
  const sub = await reg.pushManager.getSubscription();
  if (sub && Notification.permission === 'granted') {
    el.innerHTML = `<div class="banner row"><span>Notifications are on for this device.</span>
      <span><button class="secondary" id="push-test">Send a test</button>
      <button class="secondary" id="push-off">Turn off</button></span></div>`;
    document.getElementById('push-test').onclick = () => api('/api/push/test', { method: 'POST' });
    document.getElementById('push-off').onclick = async () => {
      await api('/api/push', { method: 'DELETE', body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
      renderNotify();
    };
    return;
  }
  if (Notification.permission === 'denied') {
    el.innerHTML = `<div class="banner">Notifications are blocked for this site. Allow them in your browser's site settings to get price alerts.</div>`;
    return;
  }
  el.innerHTML = `<div class="banner row"><span>Get a notification when results are ready or a watched price drops.</span>
    <button id="push-on">Turn on notifications</button></div>`;
  document.getElementById('push-on').onclick = async () => {
    // Must run straight from the tap: iOS only shows the permission prompt for a user gesture.
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') return renderNotify();
    const fresh = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKeyBytes(me.vapidPublicKey) });
    await api('/api/push', { method: 'POST', body: JSON.stringify(fresh.toJSON()) });
    renderNotify();
  };
}

// ---------- list ----------

async function renderList() {
  const searches = await api('/api/searches');
  app.innerHTML = `
    <div class="row"><h1>Searches</h1><a class="button" href="#/new">New search</a></div>
    ${searches.length ? '' : '<p class="muted">No searches yet. Start one to find the cheapest way somewhere.</p>'}
    ${searches
      .map((s) => {
        const p = s.params;
        return `<a class="card" href="#/search/${s.id}" style="display:block;text-decoration:none;color:inherit">
          <div class="row"><span class="route">${esc(p.name)}</span>
            <span>${listPrice(s)}</span></div>
          <div class="muted small">${esc(whenText(p))} · ${esc(s.owner.split('@')[0])}
            ${p.watch ? '<span class="tag watch">Watching</span>' : ''}${p.buddyPass ? '<span class="tag buddy">Buddy pass</span>' : ''}</div>
        </a>`;
      })
      .join('')}`;
}

// ---------- new search ----------

/** Leave or return: exact date ± days, a date range, or whole months, optionally only on some weekdays. */
function whenSide(side, title, tomorrow, months) {
  const flex = [0, 1, 2, 3].map((n) => `<option value="${n}">${n ? `± ${n} day${n === 1 ? '' : 's'}` : 'Exact date'}</option>`).join('');
  return `<div class="when-side" id="${side}-side">
    <div class="row"><strong>${title}</strong>
      <div class="seg" role="radiogroup" aria-label="${title} dates">
        <label><input type="radio" name="${side}Mode" value="exact" checked><span>Date</span></label>
        <label><input type="radio" name="${side}Mode" value="range"><span>Range</span></label>
        <label><input type="radio" name="${side}Mode" value="months"><span>Months</span></label>
      </div></div>
    <div class="grid" data-mode="exact">
      <div class="field"><label>Date</label><input type="date" name="${side}Date" min="${tomorrow}"></div>
      <div class="field"><label>Flexible by</label><select name="${side}Flex">${flex}</select></div>
    </div>
    <div class="grid" data-mode="range" hidden>
      <div class="field"><label>Earliest</label><input type="date" name="${side}Start" min="${tomorrow}"></div>
      <div class="field"><label>Latest</label><input type="date" name="${side}End" min="${tomorrow}"></div>
    </div>
    <div class="checks" data-mode="months" hidden>
      ${months.map((m) => `<label class="chip"><input type="checkbox" name="${side}Months" value="${m.value}"> ${esc(m.label)}</label>`).join('')}
    </div>
    <div class="field"><label>Only on <span class="hint">optional, any day if none</span></label>
      <div class="checks days">${DAYS.map((d, i) => `<label class="chip"><input type="checkbox" name="${side}Days" value="${i}"> ${d}</label>`).join('')}</div></div>
  </div>`;
}

/** Puts saved values into the form's fields; the place pickers are filled separately. */
const PLACEMENT_CHOICES = [
  ['first', 'First: home to a hub, then a ticket'],
  ['middle', 'Middle: between two tickets'],
  ['last', 'Last: a ticket to a hub, then standby there'],
  ['whole', 'The whole way, free'],
];

function fillForm(form, fields) {
  for (const [name, value] of Object.entries(fields)) {
    const el = form.elements[name];
    if (!el) continue;
    if (Array.isArray(value)) {
      for (const box of form.querySelectorAll(`input[name="${name}"]`)) box.checked = value.includes(box.value);
    } else if (el instanceof RadioNodeList) {
      el.value = value;
    } else if (el.type === 'checkbox') {
      el.checked = Boolean(value);
    } else {
      el.value = value;
    }
  }
}

/**
 * The search form: empty for a new search, or started from a saved one's
 * settings (`start`, from formFields) to duplicate it, or to edit it in place
 * when `editing` is its id.
 */
async function renderForm(start = null, editing = null) {
  const data = await placesData();
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const months = upcomingMonths(new Date().toISOString().slice(0, 10));
  app.innerHTML = `
    <h1>${editing ? `Edit ${esc(start.name)}` : 'New search'}</h1>
    ${editing ? '<p class="muted small">Saving clears this search\'s results and searches again with the new settings.</p>' : ''}
    <form id="f">
      <div class="field"><label>Name <span class="hint">optional</span></label><input type="text" name="name" placeholder="Spring break"></div>

      <fieldset><legend>Where</legend>
        <div class="field"><label>From <span class="hint">airports you'd buy a ticket from, or a whole state or country</span></label>
          <div id="from"></div></div>
        <div class="field"><label>To <span class="hint">airports, states, countries, continents, mixed any way</span></label>
          <div id="to"></div>
          <div class="checks quick">
            ${QUICK_PLACES.map((k) => `<button type="button" class="chip" data-place="${k}">+ ${esc(data.places[k].name)}</button>`).join('')}
          </div></div>
      </fieldset>

      <fieldset><legend>When</legend>
        <div class="field"><label>Trip</label><select name="tripType"><option value="rt">Round trip</option><option value="ow">One way</option></select></div>
        ${whenSide('leave', 'Leave', tomorrow, months)}
        ${whenSide('ret', 'Return', tomorrow, months)}
        <div class="grid" id="nights-field">
          <div class="field"><label>Fewest nights <span class="hint">optional</span></label><input type="number" name="minNights" min="1" max="365" placeholder="Any"></div>
          <div class="field"><label>Most nights <span class="hint">optional</span></label><input type="number" name="maxNights" min="1" max="365" placeholder="Any"></div>
        </div>
      </fieldset>

      <fieldset><legend>Limits</legend>
        <div class="grid">
          <div class="field"><label>Stops</label><select name="maxStops">
            <option value="">Any</option><option value="0">Nonstop only</option><option value="1">1 stop max</option><option value="2">2 stops max</option></select></div>
          <div class="field"><label>Max hours <span class="hint">each way</span></label><input type="number" name="maxHours" min="1" max="60" placeholder="Any"></div>
          <div class="field"><label>Travelers</label><input type="number" name="travelers" value="2" min="1" max="9"></div>
        </div>
        <label class="toggle"><input type="checkbox" name="hideSlow" checked> Hide very slow trips <span class="hint">over twice the route's fastest, or more than one night in a layover</span></label>
      </fieldset>

      <fieldset><legend>Buddy pass</legend>
        <label class="toggle"><input type="checkbox" name="buddyPass" checked> Also try flying Southwest standby on a buddy pass</label>
        <div id="buddy-fields" class="grid">
          <div class="field" style="grid-column: 1 / -1"><label>Where the standby can go <span class="hint">each change between standby and a ticket counts as a stop</span></label>
            <div class="checks">${PLACEMENT_CHOICES.map(([value, label]) => `<label class="chip"><input type="checkbox" name="standby" value="${value}" checked> ${label}</label>`).join('')}</div></div>
          <div class="field"><label>Home</label><div id="home"></div></div>
          <div class="field" style="grid-column: span 2"><label>Southwest hubs <span class="hint">where standby meets a ticket</span></label><div id="hubs"></div></div>
          <div class="field"><label>Time at the hub <span class="hint">minutes between the Southwest and the paid flight, each way</span></label><input type="number" name="hubBufferMin" value="60" min="0" max="720"></div>
        </div>
      </fieldset>

      <fieldset><legend>Watch</legend>
        <label class="toggle"><input type="checkbox" name="watch"> Keep checking every 6 hours and alert me when it gets cheaper</label>
        <div class="field" id="target-field"><label>Also alert when it's under <span class="hint">per person, optional</span></label>
          <input type="number" name="targetPrice" min="1" placeholder="$"></div>
      </fieldset>

      <p class="estimate" id="estimate"></p>
      <p class="error" id="error"></p>
      <button type="submit">${editing ? 'Save and search again' : 'Search'}</button>
    </form>`;

  const form = document.getElementById('f');
  const changed = () => form.dispatchEvent(new Event('input'));
  const pick = (id, opts) => picker(document.getElementById(id), { data, onChange: changed, ...opts });
  const from = pick('from', { picks: start?.origins ?? ['SLC'], placeholder: 'Type an airport, city, state, or country' });
  const to = pick('to', { picks: start?.destinations ?? [], placeholder: 'Type a city, airport, state, country, or continent' });
  const home = pick('home', { picks: start?.home ?? ['SLC'], places: false, max: 1, placeholder: 'Airport' });
  const hubs = pick('hubs', { picks: start?.hubs ?? me.defaultHubs, places: false, placeholder: 'Add a city' });
  if (start) fillForm(form, start);
  form.querySelector('.quick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-place]');
    if (b) to.add(b.dataset.place);
  });

  const values = () => {
    const fd = new FormData(form);
    const multi = Object.fromEntries(['leaveMonths', 'leaveDays', 'retMonths', 'retDays', 'standby'].map((k) => [k, fd.getAll(k)]));
    return searchBody({
      ...Object.fromEntries(fd),
      ...multi,
      origins: from.value,
      destinations: to.value,
      home: home.value,
      hubs: hubs.value,
      buddyPass: fd.has('buddyPass'),
      hideSlow: fd.has('hideSlow'),
      watch: fd.has('watch'),
    });
  };
  const sync = () => {
    const v = values();
    for (const [side, rule] of [['leave', v.leave], ['ret', v.ret ?? v.leave]]) {
      for (const el of document.querySelectorAll(`#${side}-side [data-mode]`)) el.hidden = el.dataset.mode !== rule.mode;
    }
    document.getElementById('ret-side').hidden = v.tripType === 'ow';
    document.getElementById('nights-field').hidden = v.tripType === 'ow';
    document.getElementById('buddy-fields').hidden = !v.buddyPass;
    document.getElementById('target-field').hidden = !v.watch;
  };
  let timer = null;
  const estimate = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const el = document.getElementById('estimate');
      // The form may be gone by now: submitted, or navigated away from.
      if (!el || !form.isConnected) return;
      try {
        const e = await api('/api/estimate', { method: 'POST', body: JSON.stringify(values()) });
        if (!form.isConnected) return;
        const parts = [];
        if (e.pairs > 1) parts.push(`${e.pairs} leave/return date combinations.`);
        parts.push(`${e.lookups} lookup${e.lookups === 1 ? '' : 's'} to start${e.samples > 1 ? ` (${e.samples} sample dates per route)` : ''}.`);
        if (e.refine > e.samples) {
          parts.push(`Then the cheapest routes try ${e.refine === e.pairs ? 'every combination' : `${e.refine} combinations spread across your dates`}.`);
        }
        parts.push(`All in, ${eta(e.lookups + e.later)}.`);
        el.textContent = parts.join(' ');
        document.getElementById('error').textContent = '';
      } catch (e) {
        if (!form.isConnected) return;
        el.textContent = '';
        const l = values().leave;
        if (l.date || l.start || l.months?.length) document.getElementById('error').textContent = e.message;
      }
    }, 400);
  };
  form.addEventListener('input', () => {
    sync();
    estimate();
  });
  // A leave date with no return yet gets a week-long trip to start from.
  form.leaveDate.addEventListener('change', () => {
    if (form.leaveDate.value && !form.retDate.value) form.retDate.value = addDays(form.leaveDate.value, 7);
  });
  sync();
  if (start) estimate(); // a filled-in form shows its size straight away
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const { id } = editing
        ? await api(`/api/searches/${editing}`, { method: 'PUT', body: JSON.stringify(values()) })
        : await api('/api/searches', { method: 'POST', body: JSON.stringify(values()) });
      location.hash = `#/search/${id}`;
    } catch (err) {
      document.getElementById('error').textContent = err.message;
      button.disabled = false;
    }
  });
}

// ---------- results ----------

function tripCard(t, s, data) {
  const from = whereIs(data, t.from);
  const to = whereIs(data, t.to);
  const route = esc(t.parts[0].from) + t.parts.map((x) => (x.kind === 'standby' ? ` <span class="muted">⇢ standby ⇢</span> ` : ' → ') + esc(x.to)).join('');
  const standby = t.kind === 'buddy'
    ? `<div class="standby">${standbyLines(t)
        .filter((l) => l.text)
        .map((l) => `<div class="${l.warn ? 'warn' : ''}">${esc(l.text)}</div>`)
        .join('')}</div>`
    : '';
  const legs = flightLegs(t)
    .map((l) => `<div class="leg">
      <div class="leg-head">${esc(l.label)} · ${esc(l.day)}</div>
      ${l.pending
        ? `<div class="muted small">${esc(l.pending)}</div>`
        : `<div class="leg-times"><strong>${esc(l.leaves)}</strong> ${esc(l.from)} → <strong>${esc(l.lands)}</strong> ${esc(l.to)}${l.landsDay ? ` <span class="muted small">${esc(l.landsDay)}</span>` : ''}</div>
      <div class="muted small">${esc(l.details)}</div>`}
    </div>`)
    .join('');
  return `<div class="card">
    <div class="trip-head">
      <div>
        <div><span class="tag ${t.kind}">${t.kind === 'buddy' ? 'Buddy pass' : 'Buy direct'}</span><span class="route">${route}</span></div>
        ${from || to ? `<div class="where">${esc(from || t.from)} → <strong>${esc(to || t.to)}</strong></div>` : ''}
      </div>
      <div class="trip-price">
        <div class="price">${money(t.total)}</div>
        <div class="muted small">${money(t.perPerson)} / person</div>
        ${t.fetchedAt ? `<div class="muted small">${seenAgo(t.fetchedAt, Date.now())}</div>` : ''}
      </div>
    </div>
    <div class="legs">${legs}</div>
    ${t.hiddenCheaper ? `<div class="muted small" style="margin-top:8px">A slower trip for ${money(t.hiddenCheaper.perPerson)} / person (${duration(t.hiddenCheaper.durationMin)} each way) is hidden.</div>` : ''}
    ${t.savings > 0 ? `<div class="save">Saves ${money(t.savings)} over buying a ticket there from your own airports</div>` : ''}
    ${standby}
    <div style="margin-top:10px"><a class="button secondary" href="${esc(t.googleUrl)}" target="_blank" rel="noopener">Open in Google Flights</a></div>
  </div>`;
}

// Filters chosen on each search's results, kept while the page refreshes during a run.
const chosenFilters = new Map();

function filterBar(s, data, f) {
  const opt = (value, label, current) => `<option value="${esc(value)}" ${String(current) === String(value) ? 'selected' : ''}>${esc(label)}</option>`;
  const places = [...new Set(s.results.map((t) => t.to))]
    .map((code) => ({ code, label: `${code} · ${whereIs(data, code) || code}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const buddy = s.results.some((t) => t.kind === 'buddy');
  return `<form class="card filters" id="filters">
    <div class="grid">
      <div class="field"><label>Destination</label><select name="to">${opt('', 'All', f.to)}${places.map((p) => opt(p.code, p.label, f.to)).join('')}</select></div>
      ${buddy ? `<div class="field"><label>Type</label><select name="kind">${opt('', 'All', f.kind)}${opt('buddy', 'Buddy pass', f.kind)}${opt('cash', 'Buy direct', f.kind)}</select></div>` : ''}
      <div class="field"><label>Stops <span class="hint">each way</span></label><select name="maxStops">${opt('', 'Any', f.maxStops)}${opt('0', 'Nonstop only', f.maxStops)}${opt('1', '1 stop max', f.maxStops)}</select></div>
      <div class="field"><label>Max hours <span class="hint">each way</span></label><input type="number" name="maxHours" min="1" max="60" placeholder="Any" value="${esc(f.maxHours)}"></div>
      <div class="field"><label>Max price <span class="hint">per person</span></label><input type="number" name="maxPrice" min="1" placeholder="$" value="${esc(f.maxPrice)}"></div>
      ${buddy ? `<div class="field"><label>Standby</label><select name="standby">${opt('', 'Any', f.standby)}${opt('noRisky', 'Hide risky', f.standby)}${opt('safe', 'Safe only', f.standby)}</select></div>` : ''}
      <div class="field"><label>Sort by</label><select name="sort">${opt('price', 'Cheapest', f.sort)}${opt('fastest', 'Fastest', f.sort)}${opt('savings', 'Biggest savings', f.sort)}${opt('date', 'Earliest date', f.sort)}</select></div>
    </div>
    <div class="row small"><span class="muted" id="shown"></span><button type="button" class="secondary" id="clear-filters">Clear filters</button></div>
  </form>`;
}

async function renderSearch(id, opened = true) {
  let [s, data] = await Promise.all([api(`/api/searches/${id}`), placesData()]);
  // Opening a finished search rechecks its best few prices if they're old; the server decides.
  if (opened && s.status === 'done' && s.results.length) {
    const { queued } = await api(`/api/searches/${id}/recheck`, { method: 'POST' }).catch(() => ({ queued: 0 }));
    if (queued) s = await api(`/api/searches/${id}`);
  }
  const p = s.params;
  const running = s.status === 'running';
  const pct = s.progress.total ? Math.round((s.progress.done / s.progress.total) * 100) : 0;
  app.innerHTML = `
    <p><a href="#/">← Searches</a></p>
    <div class="row"><h1>${esc(p.name)}</h1>
      <span>${s.owner === me.email ? `<button class="secondary" id="rerun" ${running ? 'disabled' : ''}>Search again</button>
        <a class="button secondary" href="#/search/${id}/edit">Edit</a>` : ''}
        <a class="button secondary" href="#/search/${id}/copy">Duplicate</a>
        ${s.owner === me.email ? '<button class="danger" id="delete">Delete</button>' : ''}</span></div>
    <p class="muted small">${p.travelers} traveler${p.travelers === 1 ? '' : 's'} · ${esc(whenText(p))}
      ${s.lastRunAt ? ` · checked ${new Date(s.lastRunAt).toLocaleString()}` : ''}
      ${p.watch ? '<span class="tag watch">Watching</span>' : ''}</p>
    ${running ? `<div class="card"><div class="row"><strong>${s.rechecking ? 'Rechecking the best prices' : s.phase === 0 ? 'Finding which places have flights' : s.phase === 1 ? 'Checking every route' : s.phase === 2 ? 'Trying nearby dates and Southwest schedules' : 'Finding the flights home'}</strong>
        <span class="muted small">${s.progress.done} of ${s.progress.total}</span></div>
        <progress max="100" value="${pct}"></progress>
        <p class="muted small">This keeps going if you close the page. With notifications on, you'll get one when it's done.</p></div>` : ''}
    ${blockedNote(s.progress, s.results.length) ? `<p class="warn">${esc(blockedNote(s.progress, s.results.length))}</p>`
      : !running && !s.results.length ? '<p>No flights matched. Try looser limits, more dates, or more airports.</p>' : ''}
    ${s.results.length ? filterBar(s, data, chosenFilters.get(id) ?? NO_FILTERS) : ''}
    <div id="trips"></div>`;

  const showTrips = () => {
    const f = chosenFilters.get(id) ?? NO_FILTERS;
    const shown = filterTrips(s.results, f);
    document.getElementById('trips').innerHTML = shown.length || !s.results.length
      ? shown.map((t) => tripCard(t, s, data)).join('')
      : '<p>No trips match these filters.</p>';
    const count = document.getElementById('shown');
    if (count) count.textContent = `Showing ${shown.length} of ${s.results.length} trips`;
  };
  const filters = document.getElementById('filters');
  if (filters) {
    filters.oninput = () => {
      chosenFilters.set(id, { ...NO_FILTERS, ...Object.fromEntries(new FormData(filters)) });
      showTrips();
    };
    filters.onsubmit = (e) => e.preventDefault();
    document.getElementById('clear-filters').onclick = () => {
      chosenFilters.delete(id);
      renderSearch(id, false).catch(showError);
    };
  }
  showTrips();

  const del = document.getElementById('delete');
  if (del) del.onclick = async () => {
    if (!confirm('Delete this search?')) return;
    await api(`/api/searches/${id}`, { method: 'DELETE' });
    location.hash = '#/';
  };
  const rerun = document.getElementById('rerun');
  if (rerun) rerun.onclick = async () => {
    await api(`/api/searches/${id}/rerun`, { method: 'POST' });
    route();
  };
  if (running) poll = setTimeout(() => renderSearch(id, false).catch(showError), 15000);
}

/** The form started from a saved search: to edit it in place, or as a new copy. */
async function renderCopy(id, editing) {
  const s = await api(`/api/searches/${id}`);
  const fields = formFields(s.params);
  if (editing) return renderForm(fields, id);
  return renderForm({ ...fields, name: `${s.params.name} (copy)` });
}

// ---------- routing ----------

function showError(e) {
  app.innerHTML = `<p class="error">${esc(e.message)}</p>`;
}

function route() {
  clearTimeout(poll);
  const hash = location.hash || '#/';
  const m = hash.match(/^#\/search\/([0-9a-f-]{36})(\/edit|\/copy)?$/);
  const go = !m ? (hash === '#/new' ? renderForm() : renderList())
    : !m[2] ? renderSearch(m[1])
    : renderCopy(m[1], m[2] === '/edit');
  go.catch(showError);
}

async function start() {
  try {
    me = await api('/api/me');
  } catch (e) {
    return showError(e);
  }
  document.getElementById('who').textContent = me.email;
  window.addEventListener('hashchange', route);
  route();
  renderNotify().catch(() => {});
}

start();
