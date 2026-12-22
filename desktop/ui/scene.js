// Draws the coloured area: a map of the route from this laptop to the UK address.
// Everything that moves means something: pulses while connecting, real traffic when connected,
// and the lower edge is the live speed graph.
const Scene = (() => {
  const SAMPLES = 30; // seconds of speed shown
  const PEAK = 34;
  const SPACING = 7.5;
  const HERE = [73.05, 33.68];
  const PLACES = {
    GB: [-0.12, 51.5], IE: [-6.26, 53.35], FR: [2.35, 48.86], DE: [13.4, 52.52], NL: [4.9, 52.37],
    AE: [55.27, 25.2], US: [-74, 40.71], CA: [-79.38, 43.65], AU: [151.2, -33.87],
  };
  const land = Uint8Array.from(atob(LAND), (c) => c.charCodeAt(0));
  const canvas = document.getElementById('scene');
  const pen = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');

  let mode = 'idle'; // idle, sending, live, broken
  let from = 'field';
  let to = 'field';
  let changedAt = -1e4;
  let country = 'GB';
  let labels = ['', ''];
  let clear = 150; // the map stays below this line, so it never sits behind text
  let samples = Array(SAMPLES + 2).fill(0);
  let sampledAt = 0;
  let top = 1;
  let speed = 0;
  let pulses = [];
  let nextPulse = 0;
  let waves = [];
  let layout = null;
  let started = 0;
  let last = 0;
  let frame = 0;

  const ease = (t) => 1 - (1 - t) ** 3;
  const limit = (n, a, b) => Math.min(b, Math.max(a, n));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

  function isLand(lon, lat) {
    const column = Math.floor(((lon + 540) % 360));
    const row = Math.floor(78 - lat);
    if (row < 0 || row >= 134) return false;
    const i = row * 360 + column;
    return Boolean((land[i >> 3] >> (i & 7)) & 1);
  }

  // Places both ends of the route, then keeps every dot that falls on land.
  function plan(width, base) {
    const key = [width, base, country, Math.round(clear)].join();
    if (layout?.key === key) return layout;
    const there = PLACES[country] || PLACES.GB;
    const flip = there[0] > HERE[0];
    const [left, right] = flip ? [HERE, there] : [there, HERE];
    const x0 = 66;
    const x1 = width - 60;
    const hereY = base - 62;
    const thereY = limit(base - 158, clear + 40, hereY - 24);
    const perLon = (x1 - x0) / (right[0] - left[0]);
    const perLat = (hereY - thereY) / (there[1] - HERE[1] || 1);
    const scaleLat = Math.abs(perLat) < 1 ? perLon * 1.3 : perLat;
    const point = ([lon, lat]) => [x0 + (lon - left[0]) * perLon, hereY - (lat - HERE[1]) * scaleLat];
    const a = point(HERE);
    const b = point(there);
    const middle = [(a[0] + b[0]) / 2, Math.max(clear + 4, Math.min(a[1], b[1]) - 34) * 2 - (a[1] + b[1]) / 2];
    const dots = [];
    for (let y = clear, odd = 0; y < base + 6; y += SPACING * 0.87, odd ^= 1) {
      for (let x = odd ? SPACING / 2 : 0; x < width + SPACING; x += SPACING) {
        const lon = left[0] + (x - x0) / perLon;
        const lat = HERE[1] + (hereY - y) / scaleLat;
        if (isLand(lon, lat)) dots.push({ x, y, fade: limit((y - clear) / 46, 0, 1), far: Math.hypot(x - a[0], y - a[1]) });
      }
    }
    const along = (t) => {
      const u = 1 - t;
      return [u * u * a[0] + 2 * u * t * middle[0] + t * t * b[0], u * u * a[1] + 2 * u * t * middle[1] + t * t * b[1]];
    };
    layout = { key, a, b, along, dots };
    return layout;
  }

  function edge(x, width, time) {
    if (mode !== 'live') return 0;
    const slide = still.matches ? 1 : Math.min(1, (time - sampledAt) / 1000);
    const at = (x / width) * (SAMPLES - 1) + slide;
    const i = Math.floor(at);
    const t = at - i;
    const smooth = t * t * (3 - 2 * t);
    return PEAK * ((samples[i] || 0) * (1 - smooth) + (samples[i + 1] || 0) * smooth) / top;
  }

  function field(width, base, time) {
    pen.beginPath();
    pen.moveTo(0, 0);
    pen.lineTo(width, 0);
    for (let x = width; x >= 0; x -= 2) pen.lineTo(x, base - edge(x, width, time));
    pen.closePath();
  }

  function addPulses(time) {
    if (time < nextPulse || still.matches) return;
    if (mode === 'idle') {
      // A slow hint of what the app does.
      pulses.push({ at: 0, step: 1 / 2400 });
      nextPulse = time + 3800;
    } else if (mode === 'sending') {
      pulses.push({ at: 0, step: 1 / 1500 });
      nextPulse = time + 1250;
    } else if (mode === 'live') {
      // More traffic, more pulses. Most come from the UK side, because most traffic is download.
      const busy = Math.log2(1 + speed);
      const incoming = Math.random() < 0.7;
      pulses.push({ at: incoming ? 1 : 0, step: (incoming ? -1 : 1) / (1500 - busy * 130) });
      nextPulse = time + 1100 / (1 + busy * 1.6);
    } else if (mode === 'broken') {
      pulses.push({ at: 0, step: 1 / 1700, stop: 0.46 });
      nextPulse = time + 1700;
    }
  }

  function ring(point, radius, strength, ink) {
    pen.globalAlpha = strength;
    pen.strokeStyle = ink;
    pen.lineWidth = 1.5;
    pen.beginPath();
    pen.arc(point[0], point[1], radius, 0, 7);
    pen.stroke();
  }

  function route(from0, to0, map) {
    pen.beginPath();
    for (let t = from0; t <= to0 + 0.001; t += 0.02) pen[t === from0 ? 'moveTo' : 'lineTo'](...map.along(Math.min(t, to0)));
  }

  function drawMap(width, base, time, gap, ink, accent) {
    const map = plan(width, base);
    const shown = still.matches ? 1e4 : ((time - started) / 1500) * 620;
    waves = waves.filter((w) => time - w.start < 1500);
    for (const pulse of pulses) pulse.at += pulse.step * gap;
    const arrived = pulses.filter((p) => p.at > 1 && (mode === 'sending' || mode === 'idle'));
    for (const _ of arrived) waves.push({ start: time, from: map.b, reach: 90 });
    pulses = pulses.filter((p) => p.at >= 0 && p.at <= (p.stop || 1));
    const heads = pulses.map((p) => map.along(p.at));

    // The map: dots appear outward from the laptop, and light up as a pulse passes.
    for (const dot of map.dots) {
      if (dot.far > shown) continue;
      let glow = limit(1 - (shown - dot.far) / 120, 0, 1);
      for (const w of waves) {
        const front = ((time - w.start) / 1500) * w.reach * 1.15;
        const away = Math.abs(Math.hypot(dot.x - w.from[0], dot.y - w.from[1]) - front);
        glow = Math.max(glow, (1 - away / 22) * (1 - (time - w.start) / 1500));
      }
      for (const [x, y] of heads) glow = Math.max(glow, 1 - Math.hypot(dot.x - x, dot.y - y) / 30);
      glow = limit(glow, 0, 1);
      pen.globalAlpha = dot.fade * (0.27 + glow * 0.7);
      pen.fillStyle = glow > 0.05 ? accent : ink;
      pen.beginPath();
      pen.arc(dot.x, dot.y, 1.35 + glow * 1.25, 0, 7);
      pen.fill();
    }

    // The route draws itself after the map arrives.
    const drawn = still.matches ? 1 : ease(limit((time - started - 550) / 1100, 0, 1));
    pen.lineCap = 'round';
    pen.strokeStyle = accent;
    if (mode === 'broken') {
      pen.globalAlpha = 0.75;
      pen.lineWidth = 2;
      for (const [s, e] of [[0, 0.44], [0.56, 1]]) { route(s, e, map); pen.stroke(); }
    } else {
      pen.globalAlpha = mode === 'live' ? 0.9 : 0.6;
      pen.lineWidth = mode === 'live' ? 2.2 : 1.8;
      pen.setLineDash(mode === 'live' ? [] : [1, 7]);
      route(0, drawn, map);
      pen.stroke();
      pen.setLineDash([]);
    }

    for (const pulse of pulses) {
      const back = Math.sign(pulse.step) * 0.013;
      for (let i = 9; i >= 0; i--) {
        const t = pulse.at - back * i;
        if (t < 0 || t > 1) continue;
        pen.globalAlpha = (1 - i / 10) ** 1.6;
        pen.fillStyle = accent;
        pen.beginPath();
        pen.arc(...map.along(t), 4.2 - i * 0.3, 0, 7);
        pen.fill();
      }
    }

    const beat = still.matches ? 0.4 : (time % 2600) / 2600;
    const ends = [[map.a, labels[0], drawn > 0], [map.b, labels[1], drawn > 0.97]];
    ends.forEach(([point, label, visible], i) => {
      if (!visible) return;
      const active = i === 0 ? mode !== 'live' : mode === 'live';
      if (active) ring(point, 6 + ease(beat) * 20, (1 - beat) * 0.8, accent);
      pen.globalAlpha = 1;
      pen.fillStyle = accent;
      pen.beginPath();
      pen.arc(...point, 5, 0, 7);
      pen.fill();
      const [name, clock] = label;
      if (!name) return;
      pen.textAlign = 'center';
      pen.fillStyle = ink;
      pen.font = '700 12.5px Manrope';
      const x = limit(point[0], 48, width - 48);
      pen.fillText(name, x, point[1] + 22);
      pen.font = '600 11.5px Manrope';
      pen.globalAlpha = 0.78;
      pen.fillText(clock, x, point[1] + 37);
    });
    pen.globalAlpha = 1;
  }

  function draw(time) {
    const ratio = devicePixelRatio;
    const width = canvas.clientWidth;
    const base = canvas.clientHeight;
    const [w, h] = [Math.round(width * ratio), Math.round(base * ratio)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, width, base);
    const gap = Math.min(100, time - last);
    last = time;
    top += (Math.max(1, ...samples) - top) * (still.matches ? 1 : 0.08);

    const moved = still.matches ? 1 : limit((time - changedAt) / 800, 0, 1);
    pen.save();
    field(width, base, time);
    pen.clip();
    pen.fillStyle = css(moved < 1 ? from : to);
    pen.fillRect(0, 0, width, base);
    if (moved < 1) {
      // The new colour spreads from the end of the route that changed.
      const map = plan(width, base);
      pen.fillStyle = css(to);
      pen.beginPath();
      pen.arc(...(mode === 'live' ? map.b : map.a), ease(moved) * 620, 0, 7);
      pen.fill();
    }
    addPulses(time);
    drawMap(width, base, time, gap, css(`${to}-ink`), css(`${to}-accent`));
    pen.restore();
  }

  function loop(time) {
    frame = 0;
    // About 30 pictures a second is smooth here and easy on older laptops.
    if (time - last >= 30) draw(time);
    if (!still.matches) wake();
  }

  function wake() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(loop);
  }

  document.addEventListener('visibilitychange', wake);
  addEventListener('resize', wake);
  dark.addEventListener('change', wake);

  return {
    start() {
      started = performance.now();
      last = started;
      nextPulse = started + 2000;
      wake();
    },
    show(nextMode, nextColour, textBottom) {
      const now = performance.now();
      clear = textBottom;
      if (nextColour !== to) {
        from = to;
        to = nextColour;
        changedAt = now;
      }
      if (nextMode !== mode) {
        pulses = [];
        nextPulse = now + 250;
        if (nextMode === 'live') {
          samples = Array(SAMPLES + 2).fill(0);
          const map = plan(canvas.clientWidth, canvas.clientHeight);
          waves.push({ start: now, from: map.b, reach: 460 });
        }
        mode = nextMode;
      }
      wake();
    },
    label(here, there, code) {
      labels = [here, there];
      country = code;
      wake();
    },
    sample(mbps) {
      samples = [...samples.slice(1), Math.max(0, mbps)];
      speed = mbps;
      sampledAt = performance.now();
      wake();
    },
  };
})();
