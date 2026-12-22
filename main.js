// Engine-backed presentation data; never assumes a fixed time signature.
globalThis.AddOnLogic = {
  position(transport) {
    const bb = transport.location.value?.bar_beat;
    return {
      bar: Number.isFinite(bb?.bar) ? String(bb.bar) : '—',
      beat: Number.isFinite(bb?.beat) ? String(bb.beat) : '—',
      state: transportState(transport),
      playing: transport.playing.value === true,
    };
  },
};

function transportState(transport) {
  if (transport.countingIn.value) return 'Count-in';
  if (transport.playing.value && transport.punchedIn.value) return 'Recording';
  if (transport.recordEnabled.value) return 'Record Ready';
  return transport.playing.value ? 'Playing' : 'Stopped';
}

// Seven-segment numerals use local vector shapes, so no font or network is required.
const segments = {
  a: '12,3 48,3 54,9 48,15 12,15 6,9',
  b: '50,17 56,11 56,47 50,53 44,47 44,23',
  c: '50,57 56,63 56,99 50,105 44,99 44,63',
  d: '12,101 48,101 54,107 48,113 12,113 6,107',
  e: '4,63 10,57 16,63 16,99 10,105 4,99',
  f: '4,11 10,17 16,23 16,47 10,53 4,47',
  g: '12,52 48,52 54,58 48,64 12,64 6,58',
};
const digitSegments = {0:'abcdef',1:'bc',2:'abdeg',3:'abcdg',4:'bcfg',5:'acdfg',6:'acdefg',7:'abc',8:'abcdefg',9:'abcdfg','-':'g','—':'g'};
function drawDigits(id, value) {
  const el = document.getElementById(id);
  if (el.dataset.value === value) return;
  el.dataset.value = value;
  el.setAttribute('aria-label', value);
  const digits = /^-?\d+$/.test(value) ? value : '-';
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${digits.length * 66} 116`);
  svg.setAttribute('aria-hidden', 'true');
  for (const [i, char] of [...digits].entries()) {
    const group = document.createElementNS(ns, 'g');
    group.setAttribute('transform', `translate(${i * 66 + 3} 0)`);
    for (const [segment, points] of Object.entries(segments)) {
      if (!(digitSegments[char] || 'g').includes(segment)) continue;
      const polygon = document.createElementNS(ns, 'polygon');
      polygon.setAttribute('points', points);
      polygon.setAttribute('class', 'lit');
      group.appendChild(polygon);
    }
    svg.appendChild(group);
  }
  el.replaceChildren(svg);
}
let lastPulseKey = null;
function paintPulse(position) {
  const led = document.getElementById('beat-led');
  const countIn = position.state === 'Count-in';
  const valid = /^-?\d+$/.test(position.bar) && /^\d+$/.test(position.beat);
  if (!(position.playing || countIn) || !valid) {
    lastPulseKey = null;
    led.className = 'beat-led';
    led.setAttribute('aria-label', 'Visual metronome stopped');
    return;
  }
  const key = `${countIn}|${position.bar}|${position.beat}`;
  if (key === lastPulseKey) return;
  lastPulseKey = key;
  const downbeat = position.beat === '1';
  led.className = 'beat-led';
  // Restart only on a new beat, not on every position push.
  void led.offsetWidth;
  const color = countIn ? 'count-in' : downbeat ? 'downbeat' : 'other-beat';
  led.className = `beat-led pulse ${color}`;
  led.setAttribute('aria-label', countIn ? 'Count-in: amber' : downbeat ? 'Downbeat: white' : `Beat ${position.beat}: red`);
}
const $ = (id) => document.getElementById(id);
const remoteDevice = Luna.addOnTarget() === 'remote';
document.body.classList.toggle('remote', remoteDevice);
let luna, generation = 0;
let sessionRetry;
let disposed = false;
let activeTransport;
let releases = [];
const globalReleases = [];
const showTempoMeter = $('show-tempo-meter');
const counterColor = $('counter-color');
const counterPalette = Object.freeze({
  amber: 'var(--luna-list-color-current)',
  red: '#ff5149',
  green: '#58e878',
  cyan: '#42e6f5',
  blue: '#62a2ff',
  violet: '#b49aff',
  pink: '#ff77bd',
  white: '#f0f5f8',
});
let preferenceWrites = Promise.resolve();

function renderFooter() {
  const tempo = activeTransport?.tempo.value;
  const meter = activeTransport?.timeSignature.value;
  const bpm = Number.isFinite(tempo) && tempo > 0 ? `${Number(tempo.toFixed(2))} BPM` : '— BPM';
  const signature = meter?.numerator > 0 && meter?.denominator > 0
    ? `${meter.numerator}/${meter.denominator}`
    : '—/—';
  $('tempo-meter').hidden = !showTempoMeter.checked;
  $('tempo-meter').textContent = `${bpm} · ${signature}`;
}

function bindPreference(control, key, fallback, validate, read, apply) {
  // Remote browsers have their own local display preferences. They never write
  // the desktop preference store or invoke transport shortcuts.
  const store = remoteDevice ? undefined : (luna.storage ?? luna.preferences)?.context('com.rmcg.bar_beat');
  const localKey = 'com.rmcg.bar_beat.' + key;
  let changed = false;
  let local = fallback;
  try {
    const saved = JSON.parse(localStorage.getItem(localKey));
    if (validate(saved)) local = saved;
  } catch { /* Storage can be unavailable in some hosts. */ }
  apply(local);
  control.disabled = false;
  control.addEventListener('change', () => {
    const value = read();
    if (!validate(value)) return;
    changed = true;
    apply(value);
    try { localStorage.setItem(localKey, JSON.stringify(value)); }
    catch { /* LUNA storage is also available on supported hosts. */ }
    if (store) {
      preferenceWrites = preferenceWrites.then(() => store.set(key, value)).catch(() => {});
    }
  });
  if (store) {
    void store.get(key).then((saved) => {
      if (disposed || changed || !validate(saved)) return;
      apply(saved);
      try { localStorage.setItem(localKey, JSON.stringify(saved)); }
      catch { /* The host has retained the preference. */ }
    }).catch(() => {});
  }
}

function bindFooterPreference() {
  bindPreference(showTempoMeter, 'showTempoMeter', false,
    (value) => typeof value === 'boolean',
    () => showTempoMeter.checked,
    (value) => {
      showTempoMeter.checked = value;
      renderFooter();
    });
  bindPreference(counterColor, 'counterColor', 'amber',
    (value) => typeof value === 'string' && Object.prototype.hasOwnProperty.call(counterPalette, value),
    () => counterColor.value,
    (value) => {
      counterColor.value = value;
      document.documentElement.style.setProperty('--counter-color', counterPalette[value]);
    });
}

function clearSession() {
  releases.splice(0).forEach((off) => off());
  activeTransport = undefined;
  renderFooter();
  paintPulse({state: 'Stopped'});
  for (const id of ['bar', 'beat']) drawDigits(id, '-');
  $('state').textContent = '';
  document.body.dataset.state = '';
}
async function bindSession() {
  clearTimeout(sessionRetry);
  const ticket = ++generation;
  clearSession();
  if (luna.status.value !== 'connected') {
    $('status').textContent = 'Waiting for LUNA…';
    return;
  }
  const next = luna.sessions.current();
  if (!next) { $('status').textContent = 'Open a LUNA session'; return; }
  $('status').textContent = 'Loading session…';
  try {
    await next.ready();
    if (ticket !== generation) return;
    activeTransport = next.transport;
    renderFooter();
    const paint = () => {
      const position = AddOnLogic.position(next.transport);
      drawDigits('bar', position.bar);
      drawDigits('beat', position.beat);
      paintPulse(position);
      $('state').textContent = position.state;
      document.body.dataset.state = position.state.toLowerCase();
      $('status').textContent = next.name.value || 'LUNA session';
    };
    for (const prop of [next.name, next.transport.location, next.transport.playing, next.transport.recordEnabled, next.transport.countingIn, next.transport.punchedIn])
      releases.push(prop.onChange(paint));
    releases.push(next.transport.tempo.onChange(renderFooter), next.transport.timeSignature.onChange(renderFooter));
    paint();
  } catch (error) {
    if (ticket !== generation || disposed) return;
    $('status').textContent = error instanceof Luna.RequestTimeout ? 'Waiting for session…' : error.message;
    if (error instanceof Luna.RequestTimeout) sessionRetry = setTimeout(bindSession, 1500);
  }
}
async function connect() {
  while (!disposed) {
    try { luna = await Luna.connect(); break; }
    catch (error) {
      $('status').textContent = error instanceof Luna.NotRunning ? 'Waiting for LUNA…' : error.message;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  if (disposed) {
    await luna?.close();
    return;
  }
  bindFooterPreference();
  await luna.sessions.ready();
  if (disposed) return;
  if (!remoteDevice) globalReleases.push(Luna.bindShortcuts(luna));
  globalReleases.push(luna.sessions.focused.onChange(bindSession), luna.sessions.onChange(bindSession), luna.status.onChange(bindSession));
  await bindSession();
}
window.addEventListener('pagehide', () => {
  disposed = true;
  clearTimeout(sessionRetry);
  ++generation;
  clearSession();
  globalReleases.splice(0).forEach((off) => { if (typeof off === 'function') off(); });
  void luna?.close();
});
connect().catch((error) => { $('status').textContent = error.message; });
