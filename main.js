// Engine-backed presentation data; never assumes a fixed time signature.
globalThis.AddOnLogic = {
  position(transport) {
    const bb = transport.location.value?.bar_beat;
    return {
      bar: Number.isFinite(bb?.bar) ? String(bb.bar) : '—',
      beat: Number.isFinite(bb?.beat) ? String(bb.beat) : '—',
      state: transport.recordEnabled.value && transport.playing.value ? 'Recording' : transport.playing.value ? 'Playing' : 'Stopped',
    };
  },
};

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
  const running = position.state === 'Playing' || position.state === 'Recording';
  const valid = /^-?\d+$/.test(position.bar) && /^\d+$/.test(position.beat);
  if (!running || !valid) {
    lastPulseKey = null;
    led.className = 'beat-led';
    led.setAttribute('aria-label', 'Visual metronome stopped');
    return;
  }
  const key = `${position.bar}|${position.beat}`;
  if (key === lastPulseKey) return;
  lastPulseKey = key;
  const downbeat = position.beat === '1';
  led.className = 'beat-led';
  // Restart only on a new beat, not on every position push.
  void led.offsetWidth;
  led.className = `beat-led pulse ${downbeat ? 'downbeat' : 'other-beat'}`;
  led.setAttribute('aria-label', downbeat ? 'Downbeat: white' : `Beat ${position.beat}: red`);
}
const $ = (id) => document.getElementById(id);
let luna, session, generation = 0;
let releases = [];
const globalReleases = [];
function clearSession() {
  releases.splice(0).forEach((off) => off());
  session = null;
  paintPulse({state: 'Stopped'});
  for (const id of ['bar', 'beat']) drawDigits(id, '-');
  $('state').textContent = '';
  document.body.dataset.state = '';
}
async function bindSession() {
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
    session = next;
    const paint = () => {
      const position = AddOnLogic.position(next.transport);
      drawDigits('bar', position.bar);
      drawDigits('beat', position.beat);
      paintPulse(position);
      $('state').textContent = position.state;
      document.body.dataset.state = position.state.toLowerCase();
      $('status').textContent = next.name.value || 'LUNA session';
    };
    for (const prop of [next.name, next.transport.location, next.transport.playing, next.transport.recordEnabled])
      releases.push(prop.onChange(paint));
    paint();
  } catch (error) {
    if (ticket === generation) $('status').textContent = error.message;
  }
}
async function connect() {
  for (;;) {
    try { luna = await Luna.connect(); break; }
    catch (error) {
      $('status').textContent = error instanceof Luna.NotRunning ? 'Waiting for LUNA…' : error.message;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  globalReleases.push(Luna.bindShortcuts(luna));
  await luna.sessions.ready();
  globalReleases.push(luna.sessions.focused.onChange(bindSession), luna.sessions.items.onChange(bindSession), luna.status.onChange(bindSession));
  await bindSession();
}
window.addEventListener('pagehide', () => {
  ++generation;
  clearSession();
  globalReleases.splice(0).forEach((off) => { if (typeof off === 'function') off(); });
  void luna?.close();
});
connect().catch((error) => { $('status').textContent = error.message; });
