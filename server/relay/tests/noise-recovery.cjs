const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the actual microphone and alarm code against synthetic audio and a clock.
// No real microphone, permissions, browser profile or network is involved.
const source = fs.readFileSync(path.resolve(__dirname, '../../../public/app.js'), 'utf8');
function fixture(personal, threshold = 25, delay = 3) {
  let now = 0, rawLevel = 0, nextTimer = 0;
  const timers = new Map(), elements = new Map(), noise = [];
  class Element extends EventTarget {
    constructor(id) {
      super(); this.id = id; this.value = ''; this.checked = false; this.hidden = true;
      this.disabled = false; this.textContent = ''; this.className = ''; this.style = {};
      this.classList = { add() {}, remove() {}, toggle() {} };
    }
    setAttribute(name, value) { this[name] = String(value); }
  }
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element(id));
    return elements.get(id);
  };
  const document = new EventTarget();
  document.getElementById = element;
  document.querySelector = selector => element(selector);
  document.body = element('body');
  element('threshold').value = element('quickThreshold').value = String(threshold);
  element('delay').value = String(delay); element('mode').value = 'cover'; element('pulse').checked = true;
  document.addEventListener('classe-calme:noise', event => noise.push({ at: now, alarm: event.detail.alarm }));
  const window = new EventTarget();
  if (personal) window.ClasseCalmeAuth = {};
  const track = { muted: false, stop() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  class AudioContext {
    constructor() { this.state = 'running'; }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() {
      return { fftSize: 2048, getFloatTimeDomainData(samples) {
        samples.fill(10 ** ((rawLevel * 65 / 100 - 75) / 20));
      } };
    }
  }
  const addTimer = (fn, delay, repeat = false) => {
    const id = ++nextTimer;
    timers.set(id, { fn, at: now + delay, repeat: repeat ? delay : 0 });
    return id;
  };
  vm.runInNewContext(source, {
    window, document, navigator: { mediaDevices: { getUserMedia: async () => stream } }, AudioContext,
    Event, CustomEvent, URL, Float32Array, console, performance: { now: () => now },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout: (fn, delay) => addTimer(fn, delay), setInterval: (fn, delay) => addTimer(fn, delay, true),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id)
  });
  function advance(ms) {
    const until = now + ms;
    for (;;) {
      const next = [...timers].filter(([, value]) => value.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, timer] = next; now = timer.at;
      if (timer.repeat) timer.at += timer.repeat; else timers.delete(id);
      timer.fn();
    }
    now = until;
  }
  return {
    advance, noise, element,
    advanceThrottled(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        if (timer.repeat) timer.at = now + timer.repeat; else timers.delete(id);
        timer.fn();
      }
    },
    setLevel(value) { rawLevel = value; },
    start: () => element('mic').onclick(),
    stop: () => window.ClasseCalmeDisplay.stopMicrophone(),
    get time() { return now; },
    get alarm() { return !element('alarm').hidden; }
  };
}

(async () => {
  for (const personal of [true, false]) {
    for (const threshold of [12, 25, 50]) {
      const f = fixture(personal, threshold);
      f.setLevel(threshold - 1); await f.start(); f.advance(500);
      f.setLevel(threshold + 15); f.advance(2500);
      assert.equal(f.alarm, false, 'keep the chosen delay before entering red');
      f.advance(1500); assert.equal(f.alarm, true, 'sustained loud audio activates the screen');
      f.setLevel(0); f.advance(300);
      assert.equal(f.alarm, true, 'a brief quiet dip does not flicker the screen');
      f.setLevel(threshold + 15); f.advance(1000);
      const quietAt = f.time;
      // This remains above the old threshold-minus-five cutoff: it used to stick.
      f.setLevel(threshold - 1); f.advance(2500);
      assert.equal(f.alarm, false, 'quiet below the selected threshold clears red within a few seconds');
      const clear = f.noise.find(event => event.at > quietAt && !event.alarm);
      assert.ok(clear && clear.at - quietAt <= 2500, 'the clear is also broadcast promptly');
      f.setLevel(threshold + 15); f.advance(2500);
      assert.equal(f.alarm, false, 're-entry still requires the complete loud delay');
      f.advance(1500); assert.equal(f.alarm, true);
      f.setLevel(0); f.advance(1800); assert.equal(f.alarm, false, 'full silence clears quickly');
      await f.stop();
    }
  }
  const background = fixture(true);
  background.setLevel(24); await background.start(); background.advance(500);
  background.setLevel(40);
  for (let second = 0; second < 3; second++) background.advanceThrottled(1000);
  assert.equal(background.alarm, false, 'background detection retains the configured loud delay');
  background.advanceThrottled(1000);
  assert.equal(background.alarm, true, 'background noise can still activate red');
  background.setLevel(24);
  for (let second = 0; second < 3; second++) background.advanceThrottled(1000);
  assert.equal(background.alarm, false, 'one-second background samples must not keep red stuck');
  background.setLevel(40); background.advanceThrottled(8000);
  assert.equal(background.alarm, false, 'a long suspension does not count as sustained noise');
  await background.stop();
  const manual = fixture(false); await manual.start();
  manual.element('test').onclick(); manual.advance(2000);
  assert.equal(manual.alarm, true, 'an explicit five-second test retains its duration');
  manual.advance(4500); assert.equal(manual.alarm, false);
  await manual.stop();
  console.log('PASS personal/shared microphone: quick quiet recovery at thresholds 12/25/50, broadcast clear, no brief-dip flicker, preserved trigger delay and manual test.');
})().catch(error => { console.error(error); process.exitCode = 1; });
