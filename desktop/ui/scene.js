// Draws the background of the window: a globe with the route from this laptop to the UK address.
// What moves means something: day and night follow the real sun, pulses are attempts while
// connecting and real traffic when connected. It also draws the two small live speed graphs.
const Scene = (() => {
  const SAMPLES = 30; // seconds of speed shown
  const RAD = Math.PI / 180;
  const HERE = [73.05, 33.68];
  const PLACES = {
    GB: [-0.12, 51.5], IE: [-6.26, 53.35], FR: [2.35, 48.86], DE: [13.4, 52.52], NL: [4.9, 52.37],
    AE: [55.27, 25.2], US: [-74, 40.71], CA: [-79.38, 43.65], AU: [151.2, -33.87],
  };
  // Longitude and latitude of big cities. Their lights come on after sunset.
  const CITIES = [
    -0.1, 51.5, -2.2, 53.5, -4.3, 55.9, -6.3, 53.3, 2.3, 48.9, 4.8, 45.8, 5.4, 43.3, 4.9, 52.4, 4.4, 50.8, 6.9, 51.2, 10, 53.6, 13.4, 52.5,
    11.6, 48.1, 8.7, 50.1, 8.5, 47.4, 16.4, 48.2, 14.4, 50.1, 19, 47.5, 21, 52.2, 12.5, 41.9, 9.2, 45.5, 14.3, 40.9, -3.7, 40.4, 2.2, 41.4,
    -9.1, 38.7, 12.6, 55.7, 18.1, 59.3, 10.8, 59.9, 24.9, 60.2, 30.3, 59.9, 37.6, 55.8, 30.5, 50.5, 36.2, 50, 26.1, 44.4, 23.3, 42.7,
    23.7, 38, 20.5, 44.8, 29, 41, 32.9, 39.9, 27.1, 38.4, 44, 56.3, 49.1, 55.8, 50.2, 53.2, 60.6, 56.8, 73.4, 55, 82.9, 55, 44.8, 41.7,
    49.9, 40.4, 44.5, 40.2, 51.4, 35.7, 59.6, 36.3, 51.7, 32.7, 52.5, 29.6, 44.4, 33.3, 47.8, 30.5, 36.3, 33.5, 35.5, 33.9, 34.8, 32.1,
    31.2, 30, 29.9, 31.2, 46.7, 24.7, 39.2, 21.5, 50.6, 26.2, 51.5, 25.3, 55.3, 25.2, 58.4, 23.6, 44.2, 15.4, 69.2, 41.3, 76.9, 43.2,
    69.2, 34.5, 67, 24.9, 73, 33.7, 74.3, 31.5, 71.5, 34, 77.2, 28.6, 72.9, 19.1, 72.6, 23, 75.8, 26.9, 80.9, 26.8, 88.4, 22.6, 90.4, 23.8,
    78.5, 17.4, 77.6, 13, 80.3, 13.1, 79.9, 6.9, 85.3, 27.7, 96.2, 16.8, 100.5, 13.8, 106.7, 10.8, 105.8, 21, 101.7, 3.1, 103.8, 1.4,
    106.8, -6.2, 112.7, -7.3, 121, 14.6, 114.2, 22.3, 113.3, 23.1, 121.5, 31.2, 116.4, 39.9, 104.1, 30.7, 108.9, 34.3, 114.3, 30.6, 87.6, 43.8,
    127, 37.6, 139.7, 35.7, 135.5, 34.7, 151.2, -33.9, 145, -37.8, 153, -27.5, 115.9, -32, 174.8, -36.8,
    13.2, 32.9, 10.2, 36.8, 3.1, 36.8, -7.6, 33.6, 32.5, 15.6, 38.7, 9, 36.8, -1.3, 32.6, 0.3, 39.3, -6.8, 3.4, 6.5, 7.5, 9.1, 8.5, 12,
    -0.2, 5.6, -4, 5.3, -17.4, 14.7, 15.3, -4.3, 13.2, -8.8, 28, -26.2, 18.4, -33.9, 31, -29.9, 45.3, 2,
    -74, 40.7, -71.1, 42.4, -77, 38.9, -79.4, 43.7, -73.6, 45.5, -87.6, 41.9, -83, 42.3, -84.4, 33.7, -80.2, 25.8, -95.4, 29.8, -96.8, 32.8,
    -104.9, 39.7, -112, 33.4, -118.2, 34.1, -122.4, 37.8, -122.3, 47.6, -99.1, 19.4, -74.1, 4.7, -77, -12, -46.6, -23.5, -43.2, -22.9, -58.4, -34.6,
  ];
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
  // The globe rests between these two lines: below the words, above the glass.
  let clear = 150;
  let floor = 400;
  const goal = { clear, floor };
  let samples = { down: Array(SAMPLES + 2).fill(0), up: Array(SAMPLES + 2).fill(0) };
  let sampledAt = 0;
  const top = { down: 1, up: 1 };
  let speed = 0;
  let pulses = [];
  let nextPulse = 0;
  let ripples = [];
  let layout = null;
  let started = 0;
  let routeAt = 0;
  let last = 0;
  let frame = 0;
  let pointer = [0, 0]; // where the mouse is, from -1 to 1
  const lean = [0, 0]; // the globe follows it slowly
  let focus = 0; // -1 looks towards this laptop, 1 towards the other end

  const ease = (t) => 1 - (1 - t) ** 3;
  const limit = (n, a, b) => Math.min(b, Math.max(a, n));
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  // The same colour, see-through. Fading to plain "transparent" would turn grey on the way.
  const faded = (colour, part = 0) => `rgb(${rgb(colour).join(' ')} / ${part})`;
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const onGlobe = (lon, lat) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];

  function isLand(lon, lat) {
    const row = Math.floor(78 - lat);
    if (row < 0 || row >= 134) return false;
    const i = row * 360 + Math.floor((lon + 540) % 360);
    return Boolean((land[i >> 3] >> (i & 7)) & 1);
  }

  // Evenly spread dots, kept where there is land.
  const DOTS = [];
  for (let lat = -55, row = 0; lat < 78; lat += 1.62, row++) {
    const count = Math.round((360 * Math.cos(lat * RAD)) / 1.75);
    for (let i = 0; i < count; i++) {
      const lon = ((i + (row % 2) / 2) * 360) / count - 180;
      if (isLand(lon, lat)) DOTS.push(onGlobe(lon, lat));
    }
  }
  const LIGHTS = [];
  for (let i = 0; i < CITIES.length; i += 2) LIGHTS.push(onGlobe(CITIES[i], CITIES[i + 1]));

  // The direction of the real sun right now. Accurate to about a degree, plenty for this.
  function sunlight() {
    const now = new Date();
    const day = (now - Date.UTC(now.getUTCFullYear(), 0, 0)) / 864e5;
    const hours = now.getUTCHours() + now.getUTCMinutes() / 60;
    const b = ((day - 81) * 2 * Math.PI) / 364;
    const equation = (9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b)) / 60;
    return onGlobe((12 - hours - equation) * 15, -23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365.25));
  }

  const landAt = (lon, lat) => {
    const [x, y] = [lon - 0.5, lat - 0.5];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [u, v] = [x - i, y - j];
    return (isLand(i + 0.5, j + 0.5) * (1 - u) + isLand(i + 1.5, j + 0.5) * u) * (1 - v)
      + (isLand(i + 0.5, j + 1.5) * (1 - u) + isLand(i + 1.5, j + 1.5) * u) * v;
  };
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.length === 4 ? hex[(i + 1) / 2].repeat(2) : hex.slice(i, i + 2), 16));

  // Painted small and stretched, which is quick and gives soft coasts and a soft dusk.
  const ground = document.createElement('canvas');
  const brush = ground.getContext('2d');
  function paintGround(width, base, cx, cy, radius, view, sun, tone) {
    const step = 2.5;
    const [w, h] = [Math.ceil(width / step), Math.ceil(base / step)];
    if (ground.width !== w || ground.height !== h) Object.assign(ground, { width: w, height: h });
    const picture = brush.createImageData(w, h);
    const [bright, night, accent] = [tone.day, tone.night, tone.accent].map(rgb);
    const { right, up, front } = view;
    for (let row = Math.max(0, Math.floor((cy - radius) / step)); row < h; row++) {
      const y = (cy - (row + 0.5) * (base / h)) / radius;
      for (let column = 0; column < w; column++) {
        const x = ((column + 0.5) * (width / w) - cx) / radius;
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
        const p = [right[0] * x + up[0] * y + front[0] * z, right[1] * x + up[1] * y + front[1] * z, right[2] * x + up[2] * y + front[2] * z];
        const lit = limit(dot(p, sun) * 2.6 + 0.35, 0, 1);
        const soil = landAt(Math.atan2(p[1], p[0]) / RAD, Math.asin(limit(p[2], -1, 1)) / RAD) * (0.1 + lit * 0.12);
        const rim = z < 0.45 ? (1 - z / 0.45) ** 2 * 0.22 : 0; // light in the air at the horizon
        const i = (row * w + column) * 4;
        for (let k = 0; k < 3; k++) {
          const base0 = night[k] + (bright[k] - night[k]) * lit * 0.8;
          picture.data[i + k] = base0 + (accent[k] - base0) * Math.min(1, soil + rim);
        }
        picture.data[i + 3] = 255;
      }
    }
    brush.putImageData(picture, 0, 0);
    return ground;
  }

  const camera = (lon, lat) => {
    const [cl, sl, cp, sp] = [Math.cos(lon * RAD), Math.sin(lon * RAD), Math.cos(lat * RAD), Math.sin(lat * RAD)];
    return { right: [-sl, cl, 0], up: [-sp * cl, -sp * sl, cp], front: [cp * cl, cp * sl, sp] };
  };

  // Chooses the size and resting position of the globe, so both ends of the route are in view.
  function plan(width) {
    const base = floor;
    const key = [width, country, Math.round(clear), Math.round(base)].join();
    if (layout?.key === key) return layout;
    const a = onGlobe(...HERE);
    const b = onGlobe(...(PLACES[country] || PLACES.GB));
    const apart = Math.acos(limit(dot(a, b), -1, 1));
    const middle = a.map((n, i) => n + b[i]);
    const lon = Math.atan2(middle[1], middle[0]) / RAD;
    const lat = Math.asin(middle[2] / Math.hypot(...middle)) / RAD - 42;
    const rest = camera(lon, lat);
    const [ax, bx] = [dot(a, rest.right), dot(b, rest.right)];
    const [ay, by] = [dot(a, rest.up), dot(b, rest.up)];
    const lowest = Math.min(ay, by);
    // Wide enough for the two names, and low enough to stay clear of the text.
    const radius = limit(Math.min((width - 196) / Math.abs(ax - bx), (base - clear - 92) / Math.abs(ay - by), (base - clear - 66) / (1 - lowest)), 90, 330);
    // A point on the route, lifted off the ground in the middle.
    const along = (t) => {
      const [u, v] = [Math.sin((1 - t) * apart) / Math.sin(apart), Math.sin(t * apart) / Math.sin(apart)];
      const lift = 1 + Math.min(0.34, apart * 0.3) * Math.sin(Math.PI * t);
      return a.map((n, i) => (n * u + b[i] * v) * lift);
    };
    layout = {
      key, a, b, lon, lat, radius, along, toward: Math.sign(bx - ax) || 1,
      cx: width / 2 - ((ax + bx) / 2) * radius, 
      // With little room, the globe sinks behind the glass instead of rising into the words.
      cy: Math.max(base - 60 + lowest * radius, clear + 10 + radius),
    };
    return layout;
  }

  // A soft wave of the last half minute, sliding along behind the number.
  function drawGraph(name, time) {
    const graph = document.getElementById(`${name}-graph`);
    if (!graph) return;
    const values = samples[name];
    top[name] += (Math.max(1, ...values) - top[name]) * (still.matches ? 1 : 0.08);
    const [w, h, ratio] = [graph.clientWidth, graph.clientHeight, devicePixelRatio];
    Object.assign(graph, { width: w * ratio, height: h * ratio }); // also clears it
    const brush = graph.getContext('2d');
    brush.scale(ratio, ratio);
    const slide = still.matches ? 1 : Math.min(1, (time - sampledAt) / 1000);
    const line = [];
    for (let x = 0; x <= w + 2; x += 2) {
      const at = (x / w) * (SAMPLES - 1) + slide;
      const i = Math.floor(at);
      const t = (at - i) ** 2 * (3 - 2 * (at - i));
      line.push([x, h - 2 - (h - 6) * ((values[i] || 0) * (1 - t) + (values[i + 1] || 0) * t) / top[name]]);
    }
    brush.beginPath();
    for (const [x, y] of line) brush.lineTo(x, y);
    const colour = getComputedStyle(document.body).getPropertyValue('--link').trim();
    brush.strokeStyle = faded(colour, 0.6);
    brush.lineWidth = 1.5;
    brush.stroke();
    brush.lineTo(w + 2, h);
    brush.lineTo(0, h);
    const fill = brush.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, faded(colour, 0.32));
    fill.addColorStop(1, faded(colour, 0.03));
    brush.fillStyle = fill;
    brush.fill();
  }

  function addPulses(time) {
    if (time < nextPulse || still.matches) return;
    if (mode === 'idle') {
      // A slow hint of what the app does.
      pulses.push({ at: 0, step: 1 / 2600 });
      nextPulse = time + 3400;
    } else if (mode === 'sending') {
      pulses.push({ at: 0, step: 1 / 1300 });
      nextPulse = time + 620;
    } else if (mode === 'live') {
      // More traffic, more pulses. Most come from the UK side, because most traffic is download.
      const busy = Math.log2(1 + speed);
      const incoming = Math.random() < 0.7;
      pulses.push({ at: incoming ? 1 : 0, step: (incoming ? -1 : 1) / (1500 - busy * 130) });
      nextPulse = time + 1000 / (1 + busy * 1.6);
    } else if (mode === 'broken') {
      pulses.push({ at: 0, step: 1 / 1700, stop: 0.46 });
      nextPulse = time + 1700;
    }
  }

  function disc([x, y], radius) {
    pen.beginPath();
    pen.arc(x, y, Math.max(0, radius), 0, 7);
    pen.fill();
  }

  function drawGlobe(width, base, time, gap, tone) {
    const map = plan(width);
    const age = still.matches ? 1e5 : time - started;
    const arrival = ease(limit(age / 2300, 0, 1));
    const settle = still.matches ? 1 : 1 - Math.exp(-gap / 700);
    lean[0] += (pointer[0] - lean[0]) * settle;
    lean[1] += (pointer[1] - lean[1]) * settle;
    focus += ({ idle: -0.35, sending: 0.1, live: 0.5, broken: -0.35 }[mode] - focus) * (still.matches ? 1 : 1 - Math.exp(-gap / 1100));
    const sway = still.matches ? 0 : Math.sin(time / 5200) * 4.5;
    const { right, up, front } = camera(
      map.lon + (1 - arrival) * 150 + sway + focus * 9 * map.toward - lean[0] * 6,
      map.lat + (still.matches ? 0 : Math.sin(time / 7100) * 1.4) + lean[1] * 3,
    );
    const { radius, cx } = map;
    const cy = map.cy + (1 - arrival) * 70;
    const spot = (p) => [cx + dot(p, right) * radius, cy - dot(p, up) * radius];
    // Points lifted off the ground stay visible a little beyond the horizon.
    const facing = (p) => dot(p, front) > 0 || Math.hypot(dot(p, right), dot(p, up)) > 1;
    const sun = sunlight();
    const day = (p) => limit(dot(p, sun) * 5 + 0.5, 0, 1); // dusk is a soft band

    // Two coloured lights drift slowly. The glass picks them up and blurs them.
    const drift = still.matches ? 0 : time / 9000;
    const lamp = (colour, x, y, size, strength) => {
      const glow = pen.createRadialGradient(x, y, 0, x, y, size);
      glow.addColorStop(0, colour);
      glow.addColorStop(0.5, faded(colour, 0.36));
      glow.addColorStop(1, faded(colour));
      pen.globalAlpha = strength;
      pen.fillStyle = glow;
      disc([x, y], size);
    };
    lamp(tone.warm, width * (0.86 + 0.1 * Math.sin(drift)), clear * 0.7 + 30 * Math.cos(drift * 1.3), 210, 0.42);
    lamp(tone.cool, width * (0.08 + 0.1 * Math.cos(drift * 0.8)), clear + 60, 190, 0.34);

    // Air around the globe, breathing slowly.
    const breath = still.matches ? 0.5 : 0.5 + 0.5 * Math.sin(time / 1900);
    const air = pen.createRadialGradient(cx, cy, radius * 0.96, cx, cy, radius * 1.26);
    air.addColorStop(0, tone.accent);
    air.addColorStop(0.25, faded(tone.accent, 0.38));
    air.addColorStop(1, faded(tone.accent));
    pen.globalAlpha = (0.2 + breath * 0.09 + (mode === 'sending' ? 0.1 : 0)) * arrival;
    pen.fillStyle = air;
    disc([cx, cy], radius * 1.26);

    // The globe itself: sea, land, and where the sun is shining on it.
    pen.globalAlpha = 1;
    pen.fillStyle = tone.night;
    disc([cx, cy], radius);
    pen.save();
    pen.beginPath();
    pen.arc(cx, cy, radius - 0.5, 0, 7);
    pen.clip();
    pen.imageSmoothingQuality = 'high';
    pen.drawImage(paintGround(width, base, cx, cy, radius, { right, up, front }, sun, tone), 0, 0, width, base);
    pen.restore();

    lamp(tone.warm, width * (0.2 + 0.16 * Math.sin(drift * 1.1)), base * 0.86, 230, 0.5);
    lamp(tone.cool, width * (0.86 + 0.12 * Math.cos(drift * 0.9)), base * 0.74, 220, 0.5);
    pen.globalAlpha = 1;

    // Pulses and the ripples they leave.
    for (const pulse of pulses) pulse.at += pulse.step * gap;
    for (const pulse of pulses) {
      if (pulse.at > 1 && pulse.step > 0) ripples.push({ start: time, from: map.b, reach: 0.3, life: 1500 });
      if (pulse.at < 0 && speed > 1 && ripples.length < 4) ripples.push({ start: time, from: map.a, reach: 0.16, life: 1100 });
    }
    pulses = pulses.filter((p) => p.at >= 0 && p.at <= (p.stop || 1));
    ripples = ripples.filter((r) => time - r.start < r.life);
    const heads = pulses.map((p) => {
      const point = map.along(p.at);
      const length = Math.hypot(...point);
      return point.map((n) => n / length);
    });
    const waves = ripples.map((r) => {
      const t = (time - r.start) / r.life;
      return { from: r.from, front: ease(t) * r.reach, strength: 1 - t };
    });

    // Dots and lights make room for the two names.
    const names = [map.a, map.b].map(spot).map(([x, y]) => [limit(x, 44, width - 44), y + 27]);
    const room = (x, y) => Math.min(...names.map(([nx, ny]) => limit((Math.hypot((x - nx) / 34, (y - ny) / 19) - 0.85) * 3, 0, 1)));

    // Land. Dots with the same look are drawn together, which keeps this light on old laptops.
    const groups = new Map();
    for (const p of DOTS) {
      const deep = dot(p, front);
      if (deep < 0.04) continue;
      const [x, y] = spot(p);
      if (y < clear - 4 || y > base + 4 || x < -4 || x > width + 4) continue;
      let glow = 0;
      for (const w of waves) glow = Math.max(glow, (1 - Math.abs(Math.acos(limit(dot(p, w.from), -1, 1)) - w.front) / 0.06) * w.strength);
      for (const h of heads) glow = Math.max(glow, 1 - (1 - dot(p, h)) / 0.012);
      const fade = limit((y - clear) / 34, 0, 1) * limit(deep * 3.2, 0, 1) * room(x, y);
      const bright = Math.round(fade * (0.2 + day(p) * 0.42) * 12);
      const lit = Math.round(limit(glow, 0, 1) * fade * 6);
      if (!bright && !lit) continue;
      const look = lit ? 100 + lit : bright;
      if (!groups.has(look)) groups.set(look, []);
      groups.get(look).push(x, y, (0.72 + deep * 0.68) * (radius / 250) + lit * 0.17);
    }
    for (const [look, spots] of groups) {
      pen.globalAlpha = look > 100 ? 0.4 + (look - 100) * 0.1 : look / 12;
      pen.fillStyle = look > 100 ? tone.accent : tone.ink;
      pen.beginPath();
      for (let i = 0; i < spots.length; i += 3) {
        pen.moveTo(spots[i] + spots[i + 2], spots[i + 1]);
        pen.arc(spots[i], spots[i + 1], spots[i + 2], 0, 7);
      }
      pen.fill();
    }

    // City lights on the night side.
    pen.fillStyle = tone.city;
    LIGHTS.forEach((p, i) => {
      const deep = dot(p, front);
      const dusk = 1 - day(p);
      if (deep < 0.08 || dusk < 0.1) return;
      const at = spot(p);
      const fade = limit((at[1] - clear) / 34, 0, 1) * limit(deep * 3, 0, 1) * dusk * room(...at);
      const twinkle = still.matches ? 1 : 0.78 + 0.22 * Math.sin(time / (420 + (i % 7) * 90) + i * 2.4);
      pen.globalAlpha = fade * 0.2 * twinkle;
      disc(at, 5);
      pen.globalAlpha = fade * twinkle;
      disc(at, 1.5);
    });

    // Ripples hug the surface, so they turn into ovals towards the horizon.
    pen.strokeStyle = tone.accent;
    for (const w of waves) {
      const side = [w.from[1], -w.from[0], 0].map((n) => n / Math.hypot(w.from[0], w.from[1]));
      const rise = [w.from[1] * side[2] - w.from[2] * side[1], w.from[2] * side[0] - w.from[0] * side[2], w.from[0] * side[1] - w.from[1] * side[0]];
      pen.globalAlpha = w.strength * 0.75;
      pen.lineWidth = 0.6 + w.strength * 1.5;
      pen.beginPath();
      let open = false;
      for (let i = 0; i <= 40; i++) {
        const turn = (i / 40) * 2 * Math.PI;
        const p = w.from.map((n, k) => n * Math.cos(w.front) + (side[k] * Math.cos(turn) + rise[k] * Math.sin(turn)) * Math.sin(w.front));
        if (dot(p, front) < 0) { open = false; continue; }
        pen[open ? 'lineTo' : 'moveTo'](...spot(p));
        open = true;
      }
      pen.stroke();
    }

    // The route, with its shadow on the ground.
    const line = (t0, t1, lifted) => {
      pen.beginPath();
      let open = false;
      for (let i = 0; i <= 48; i++) {
        let p = map.along(t0 + ((t1 - t0) * i) / 48);
        if (!lifted) { const length = Math.hypot(...p); p = p.map((n) => n / length); }
        if (!facing(p)) { open = false; continue; }
        pen[open ? 'lineTo' : 'moveTo'](...spot(p));
        open = true;
      }
      pen.stroke();
    };
    const drawn = still.matches ? 1 : ease(limit(Math.min((age - 1300) / 1200, (time - routeAt) / 900), 0, 1));
    pen.lineCap = 'round';
    if (drawn > 0) {
      pen.strokeStyle = tone.night;
      pen.globalAlpha = 0.16;
      pen.lineWidth = 5;
      line(0, drawn, false);
      pen.strokeStyle = tone.accent;
      if (mode === 'broken') {
        const shake = still.matches ? 0 : 0.012 * Math.sin(time / 90) * Math.max(0, Math.sin(time / 850));
        pen.globalAlpha = 0.8;
        pen.lineWidth = 2;
        line(0, 0.44 + shake, true);
        line(0.56 - shake, 1, true);
      } else if (mode === 'live') {
        for (const [thick, strength] of [[11, 0.1 + breath * 0.05], [5.5, 0.18], [2.3, 1]]) {
          pen.globalAlpha = strength;
          pen.lineWidth = thick;
          line(0, drawn, true);
        }
      } else {
        // The dashes walk towards the other end, faster while connecting.
        pen.globalAlpha = 1;
        pen.lineWidth = 2.6;
        pen.setLineDash([5, 7]);
        pen.lineDashOffset = still.matches ? 0 : -(time / (mode === 'sending' ? 16 : 70)) % 12;
        line(0, drawn, true);
        pen.setLineDash([]);
      }
    }

    pen.fillStyle = tone.accent;
    if (drawn === 1) {
      for (const pulse of pulses) {
        for (let i = 13; i >= 0; i--) {
          const t = pulse.at - Math.sign(pulse.step) * 0.013 * i;
          if (t < 0 || t > 1) continue;
          const p = map.along(t);
          if (!facing(p)) continue;
          pen.globalAlpha = (1 - i / 14) ** 1.7;
          disc(spot(p), 4.1 - i * 0.24);
          if (i) continue;
          pen.globalAlpha = 0.2;
          disc(spot(p), 10);
        }
      }
    }

    const beat = still.matches ? 0.4 : (time % 2600) / 2600;
    const shown = limit((age - 1000) / 500, 0, 1);
    [[map.a, labels[0], shown], [map.b, labels[1], drawn === 1 ? 1 : 0]].forEach(([place, label, visible], i) => {
      if (!visible) return;
      const at = spot(place);
      if (mode === 'broken' ? i === 0 : i === (mode === 'live' ? 1 : 0)) {
        for (const b of [beat, (beat + 0.5) % 1]) {
          pen.globalAlpha = (1 - b) * 0.7 * visible;
          pen.strokeStyle = tone.accent;
          pen.lineWidth = 1.5;
          pen.beginPath();
          pen.arc(...at, 6 + ease(b) * 19, 0, 7);
          pen.stroke();
        }
      }
      pen.fillStyle = tone.accent;
      pen.globalAlpha = 0.22 * visible;
      disc(at, 10);
      pen.globalAlpha = visible;
      disc(at, 5);
      const [name, clock] = label;
      if (!name) return;
      const x = limit(at[0], 44, width - 44);
      pen.textAlign = 'center';
      pen.fillStyle = tone.ink;
      pen.font = '700 12.5px Manrope';
      pen.fillText(name, x, at[1] + 23);
      pen.font = '600 11.5px Manrope';
      pen.globalAlpha = 0.85 * visible;
      pen.fillText(clock, x, at[1] + 38);
    });
    pen.globalAlpha = 1;
    return { a: spot(map.a), b: spot(map.b) };
  }

  let ends = null;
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
    const glide = still.matches ? 1 : 1 - Math.exp(-gap / 260);
    clear += (goal.clear - clear) * glide;
    floor += (goal.floor - floor) * glide;
    addPulses(time);

    const tone = (name) => ({ back: css(name), ...Object.fromEntries(['ink', 'accent', 'day', 'night', 'city', 'warm', 'cool'].map((part) => [part, css(`${name}-${part}`)])) });
    const moved = still.matches ? 1 : limit((time - changedAt) / 900, 0, 1);
    pen.save();
    const fill = (colours, step) => {
      pen.globalAlpha = 1;
      pen.fillStyle = colours.back;
      pen.fillRect(0, 0, width, base);
      return drawGlobe(width, base, time, step, colours);
    };
    if (moved < 1 && ends) {
      // The new colour spreads from the end of the route that changed, globe and all.
      fill(tone(from), 0);
      pen.beginPath();
      pen.arc(...(mode === 'live' ? ends.b : ends.a), ease(moved) * 780, 0, 7);
      pen.clip();
    }
    ends = fill(tone(to), gap);
    pen.restore();
    drawGraph('down', time);
    drawGraph('up', time);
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
  document.addEventListener('pointermove', (event) => {
    pointer = [(event.clientX / innerWidth) * 2 - 1, (event.clientY / innerHeight) * 2 - 1];
  });
  document.documentElement.addEventListener('pointerleave', () => { pointer = [0, 0]; });
  addEventListener('resize', wake);
  dark.addEventListener('change', wake);

  return {
    start() {
      started = performance.now();
      last = started;
      nextPulse = started + 2700;
      wake();
    },
    show(nextMode, nextColour, textBottom, glassTop) {
      const now = performance.now();
      Object.assign(goal, { clear: textBottom, floor: glassTop });
      if (!last || now - started < 100) [clear, floor] = [textBottom, glassTop];
      if (nextColour !== to) {
        from = to;
        to = nextColour;
        changedAt = now;
      }
      if (nextMode !== mode) {
        pulses = [];
        nextPulse = Math.max(nextPulse, now + 250);
        if (nextMode === 'live' || mode === 'live') samples = { down: Array(SAMPLES + 2).fill(0), up: Array(SAMPLES + 2).fill(0) }; // now it measures something else
        if (nextMode === 'live') {
          routeAt = now;
          const { b } = plan(canvas.clientWidth);
          for (const wait of [0, 260, 520]) ripples.push({ start: now + wait, from: b, reach: 1.15, life: 2200 });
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
    sample(down, up) {
      samples = { down: [...samples.down.slice(1), Math.max(0, down)], up: [...samples.up.slice(1), Math.max(0, up)] };
      speed = down + up;
      sampledAt = performance.now();
      wake();
    },
  };
})();
