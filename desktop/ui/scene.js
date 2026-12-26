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
  // Where lights come on after landing.
  const LANDING = {
    GB: [-0.1, 51.5, -2.2, 53.5, -1.9, 52.5, -4.25, 55.9, -3.2, 55.95, -1.6, 55, -1.5, 53.8, -3, 53.4, -2.6, 51.45, -3.2, 51.5, -1.4, 50.9, 1.3, 52.6, -5.9, 54.6,
      -2.1, 57.15, -4.2, 57.5, -4.1, 50.4, -0.3, 53.7, -1.15, 52.95, 0.1, 52.2, -3.5, 50.7, -3, 56.5, -5.1, 56.8, -3.9, 51.6, -2.9, 54.9, -0.14, 50.8],
    US: [-74, 40.7, -71.1, 42.4, -75.2, 40, -77, 38.9, -78.9, 42.9, -80, 40.4, -81.7, 41.5, -83, 42.3, -86.2, 39.8, -87.6, 41.9, -87.9, 43, -93.3, 45, -90.2, 38.6,
      -94.6, 39.1, -90, 35.1, -86.8, 36.2, -84.4, 33.7, -80.8, 35.2, -78.6, 35.8, -81.7, 30.3, -82.5, 28, -81.4, 28.5, -80.2, 25.8, -90.1, 30, -95.4, 29.8, -96.8, 32.8,
      -98.5, 29.4, -97.5, 35.5, -104.9, 39.7, -106.6, 35.1, -112, 33.4, -111.9, 40.8, -115.1, 36.2, -117.2, 32.7, -118.2, 34.1, -121.5, 38.6, -122.4, 37.8, -122.7, 45.5, -122.3, 47.6],
  };
  const HOLD = 1500; // how long the camera stays after landing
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
  // The flight: a light leaves the button, follows the route and lands. It never runs ahead of
  // the real connection, it waits on the way until the app says the laptop has arrived.
  let trip = null;
  let zoom = 0; // 1 is close to the light
  let zoomGoal = 0; // softened on the way, so the camera starts and stops gently
  let near = 0; // closer still for the landing
  let lit = null; // the lights at the other end: { at, code, bright }
  let launch = null; // where the button was pressed
  let slow = 0; // pictures in a row that took too long
  let shownPlace = null; // glides to another country instead of jumping
  const spark = document.getElementById('spark');
  const flame = spark.getContext('2d');
  let focus = 0; // -1 looks towards this laptop, 1 towards the other end

  const ease = (t) => 1 - (1 - t) ** 3;
  const limit = (n, a, b) => Math.min(b, Math.max(a, n));
  const inOut = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
  // Small notes for this laptop. Storage can be missing, and nothing depends on it.
  const recall = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* fine without */ } };

  // A soft round light, painted once for each colour.
  const sprites = new Map();
  function glow(on, [x, y], radius, strength, colour) {
    if (strength <= 0 || radius <= 0) return;
    if (!sprites.has(colour)) {
      const sprite = Object.assign(document.createElement('canvas'), { width: 64, height: 64 });
      const ink = sprite.getContext('2d');
      const light = ink.createRadialGradient(32, 32, 0, 32, 32, 32);
      light.addColorStop(0, colour);
      light.addColorStop(0.25, faded(colour, 0.42));
      light.addColorStop(1, faded(colour));
      ink.fillStyle = light;
      ink.fillRect(0, 0, 64, 64);
      sprites.set(colour, sprite);
    }
    on.globalAlpha = Math.min(1, strength);
    on.drawImage(sprites.get(colour), x - radius, y - radius, radius * 2, radius * 2);
  }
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
      const lift = 1 + (apart > 1.3 ? 0.17 : Math.min(0.34, apart * 0.3)) * Math.sin(Math.PI * t); // long routes stay lower, clear of the words
      return a.map((n, i) => (n * u + b[i] * v) * lift);
    };
    layout = {
      key, code: country, a, b, lon, lat, radius, along, toward: Math.sign(bx - ax) || 1,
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
    if (time < nextPulse || still.matches || trip) return; // the flight is the only light on the route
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

  // The full flight plays once a day. After that it is a short one, so it never gets in the way.
  function startTrip(now, u) {
    const full = !recall('slow') && recall('flight') !== new Date().toDateString();
    const pressed = launch && now - launch.at < 1500;
    trip = { u, goal: u, full, start: now + (pressed ? 780 : 0), landAt: 0, landed: 0 };
    if (!pressed) launch = null;
    lit = null;
  }

  function finishTrip(now) {
    if (!trip || trip.landed || trip.home) return;
    Object.assign(trip, { u: 1, landed: now });
    if (trip.full) remember('flight', new Date().toDateString());
    lit = { at: now, code: country, full: trip.full };
    nextPulse = now + (trip.full ? 1400 : 500);
    trip.done?.();
  }

  function moveTrip(time, gap) {
    if (trip?.home) {
      trip.u = trip.from * (1 - inOut((time - trip.start) / 950));
      if (time - trip.start > 950) trip = null;
    } else if (trip?.landAt && !trip.landed) {
      trip.u = trip.from + (1 - trip.from) * inOut((time - trip.landAt) / trip.takes);
      if (trip.u >= 1) finishTrip(time);
    } else if (trip && !trip.landed && time > trip.start) {
      trip.u += (trip.goal - trip.u) * (1 - Math.exp(-gap / 850));
    }
    const close = trip?.full && !trip.home && time > trip.start - 300 && (!trip.landed || time - trip.landed < HOLD);
    zoomGoal += ((close ? 1 : 0) - zoomGoal) * (1 - Math.exp(-gap / 260));
    zoom += (zoomGoal - zoom) * (1 - Math.exp(-gap / 260));
    const nearGoal = close ? limit((trip.u - 0.6) / 0.4, 0, 1) : 0;
    near += (nearGoal - near) * (1 - Math.exp(-gap / 380));
    if (trip?.landed && time - trip.landed > HOLD && zoom < 0.004) trip = null;
    if (!trip && zoom < 0.004) zoom = 0;
    if (lit && time - lit.at > (lit.full ? 4600 : 2400)) lit = null;
  }

  // The flying light with its tail, and the lights at the other end.
  function drawTrip(time, tone, map, spot, facing) {
    const deep = rgb(tone.back).reduce((sum, n) => sum + n, 0) < 400; // on a light background, light has to be violet
    const [core, tail, city] = deep ? ['#ffffff', '#b096ff', '#ffd68c'] : [tone.accent, tone.accent, tone.city];
    pen.save();
    if (deep) pen.globalCompositeOperation = 'lighter';
    if (trip && !trip.landed && time > trip.start - 120) {
      const way = trip.home ? 1 : -1; // the tail is behind it
      for (let i = 40; i >= 0; i--) {
        const t = trip.u + way * i * 0.0068;
        const p = t >= 0 && t <= 1 && map.along(t);
        if (!p || !facing(p)) continue;
        const k = 1 - i / 40;
        glow(pen, spot(p), 3 + 13 * k, k * k * 0.42, tail);
      }
      const head = map.along(limit(trip.u, 0, 1));
      if (facing(head)) {
        const flicker = mode === 'broken' ? 0.35 + 0.65 * Math.abs(Math.sin(time / 130) * Math.sin(time / 410)) : 0.92 + 0.08 * Math.sin(time / 90);
        const size = 0.7 + zoom * 0.45;
        glow(pen, spot(head), 46 * size, 0.55 * flicker, tail);
        glow(pen, spot(head), 17 * size, flicker, core);
      }
    }
    if (lit) {
      const age = time - lit.at;
      const flash = age / 1000;
      if (flash < 1) glow(pen, spot(map.b), 50 + (lit.full ? 230 : 90) * ease(flash), (1 - flash) ** 2 * 0.85, core);
      const leave = 1 - inOut((age - (lit.full ? 3300 : 1500)) / 1100);
      const size = 0.42 + zoom * 0.58;
      const cities = LANDING[lit.code] || PLACES[lit.code] || [];
      const [homeLon, homeLat] = PLACES[lit.code] || PLACES.GB;
      const reach = lit.code === 'US' ? 0.024 : 0.085; // seconds for each degree, so a big country takes as long
      for (let i = 0; i < cities.length; i += 2) {
        const far = Math.hypot((cities[i] - homeLon) * 0.8, cities[i + 1] - homeLat);
        const on = ease(limit((flash - 0.1 - far * reach) / 0.45, 0, 1));
        const p = onGlobe(cities[i], cities[i + 1]);
        if (!on || dot(p, map.front) < 0.05) continue;
        const twinkle = 0.78 + 0.22 * Math.sin(time / 210 + i);
        glow(pen, spot(p), (9 + 13 * (1 - on)) * size, on * twinkle * leave * 0.6, city);
        glow(pen, spot(p), 3.6 * size, on * leave, deep ? '#fff6e1' : city);
      }
    }
    pen.restore();
  }

  // From the button to the laptop on the globe, above the glass.
  function drawLaunch(time, ratio, width, base, target) {
    const t = launch ? (time - launch.at) / 820 : 2;
    const active = t < 1.25;
    if (spark.hidden === active) spark.hidden = !active;
    if (!active) { launch = null; return; }
    const [w, h] = [Math.round(width * ratio), Math.round(base * ratio)];
    if (spark.width !== w || spark.height !== h) Object.assign(spark, { width: w, height: h });
    flame.setTransform(ratio, 0, 0, ratio, 0, 0);
    flame.clearRect(0, 0, width, base);
    const deep = dark.matches;
    flame.globalCompositeOperation = deep ? 'lighter' : 'source-over';
    const accent = css('accent');
    const bend = [Math.max(launch.x, target[0]) + 60, (launch.y + target[1]) / 2];
    for (let i = 24; i >= 0; i--) {
      const k = inOut(t) - i * 0.017;
      if (k < 0 || (k >= 1 && i)) continue;
      const at = [launch.x, launch.y].map((n, axis) => (1 - k) ** 2 * n + 2 * (1 - k) * k * bend[axis] + k * k * target[axis]);
      const gone = 1 - limit((t - 1) / 0.25, 0, 1);
      glow(flame, at, 25 - i * 0.9, (1 - i / 25) * 0.6 * gone, i || !deep ? (deep ? '#b096ff' : accent) : '#ffffff');
    }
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
    if (shownPlace && shownPlace.code !== map.code) {
      // Another country was chosen: the globe turns there, and the route draws itself again.
      shownPlace = { ...shownPlace, code: map.code, start: { ...shownPlace.now }, at: time };
      routeAt = time;
    }
    const rest = { lon: map.lon, lat: map.lat, radius: map.radius, cx: map.cx, cy: map.cy };
    const turn = still.matches || !shownPlace?.start ? 1 : inOut((time - shownPlace.at) / 1300);
    if (turn < 1) {
      const before = shownPlace.start;
      const lonWay = ((rest.lon - before.lon + 540) % 360) - 180;
      for (const key of Object.keys(rest)) rest[key] = before[key] + (key === 'lon' ? lonWay : rest[key] - before[key]) * turn;
    }
    shownPlace = { ...shownPlace, code: map.code, now: rest, ...(turn === 1 && { start: null }) };

    const mix = (a, b) => a + (b - a) * zoom;
    const aim = map.along(trip ? limit(trip.u, 0, 1) : 1);
    const aimed = aim.map((n) => n / Math.hypot(...aim));
    const middle = (clear + floor) / 2 + 26;
    const close = 400 + 300 * near;
    // Tilted just enough to keep the horizon below the numbers.
    const tilt = Math.asin(limit(1 - (middle - clear - 16) / close, 0.3, 0.8)) / RAD;
    const restLon = rest.lon + (1 - arrival) * 150 + sway + focus * 9 * map.toward - lean[0] * 6;
    const aimLon = ((Math.atan2(aimed[1], aimed[0]) / RAD - restLon + 540) % 360) - 180 + restLon;
    const { right, up, front } = camera(
      mix(restLon, aimLon + 4),
      mix(rest.lat + (still.matches ? 0 : Math.sin(time / 7100) * 1.4) + lean[1] * 3, Math.asin(aimed[2]) / RAD - tilt),
    );
    map.front = front;
    const radius = mix(rest.radius, close);
    const cx = mix(rest.cx, width / 2 - dot(aimed, right) * radius);
    const cy = Math.max(mix(rest.cy + (1 - arrival) * 70, middle + dot(aimed, up) * radius), zoom ? clear + 8 + radius : 0);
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
    // Close up, only the name of the place it landed on is shown.
    const away = 1 - limit(zoom * 4, 0, 1);
    const named = [away, trip && trip.u < 0.97 ? away : 1];
    const room = (x, y) => Math.min(...names.map(([nx, ny], i) => 1 - named[i] * (1 - limit((Math.hypot((x - nx) / 34, (y - ny) / 19) - 0.85) * 3, 0, 1))));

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

    // The route, with its shadow on the ground. Close up, it ends below the numbers.
    pen.save();
    pen.beginPath();
    pen.rect(0, zoom > 0.05 ? clear + 2 : 0, width, base);
    pen.clip();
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

    pen.restore();

    const beat = still.matches ? 0.4 : (time % 2600) / 2600;
    const shown = limit((age - 1000) / 500, 0, 1);
    [[map.a, labels[0], shown], [map.b, labels[1], drawn === 1 ? 1 : 0]].forEach(([place, label, strength], i) => {
      let visible = strength;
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
      visible *= named[i];
      if (!name || !visible) return;
      pen.globalAlpha = visible;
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
    drawTrip(time, tone, map, spot, facing);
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
    moveTrip(time, gap);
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
    drawLaunch(time, ratio, width, base, ends.a);
    drawGraph('down', time);
    drawGraph('up', time);
  }

  function loop(time) {
    frame = 0;
    // About 30 pictures a second is smooth here and easy on older laptops.
    if (time - last >= 30) {
      draw(time);
      // On a slow laptop the close-up would stutter, so it keeps to the short flight from then on.
      if (zoom > 0.2) slow = performance.now() - time > 45 ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 6 && trip?.full) {
        trip.full = false;
        remember('slow', '1');
      }
    }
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
    // The button was pressed here, so the light starts here.
    launch(x, y) {
      if (!still.matches) launch = { x, y, at: performance.now() };
    },
    // How far the real connection is, from 0 to 1.
    progress(part) {
      if (trip && !trip.home) trip.goal = Math.max(trip.u, part);
    },
    // Brings the light down. Resolves when it touches the ground, or at once when nothing is flying.
    land() {
      if (!trip || trip.home || trip.landed || still.matches || document.hidden) {
        trip = null;
        return Promise.resolve(false);
      }
      const now = performance.now();
      const flight = trip;
      Object.assign(flight, { landAt: now, from: flight.u, takes: 300 + (flight.full ? 750 : 450) * (1 - flight.u) });
      return new Promise((resolve) => {
        flight.done = () => resolve(flight.full);
        setTimeout(() => { if (trip === flight) finishTrip(performance.now()); resolve(flight.full); }, flight.takes + 400); // a sleeping window draws nothing
      });
    },
    // Follows the glass while it changes size.
    room(textBottom, glassTop) {
      Object.assign(goal, { clear: textBottom, floor: glassTop });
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
        if (!still.matches && last) {
          const connecting = nextMode === 'sending' && nextColour === 'field';
          if (connecting && document.body.dataset.phase === 'connecting') startTrip(now, mode === 'broken' ? 0.46 : 0);
          else if (nextMode === 'broken') trip = mode === 'idle' ? null : { u: trip?.u ?? 1, goal: 0.46, full: false, start: now, landAt: 0, landed: 0 };
          else if (nextMode === 'idle') {
            trip = mode === 'idle' ? null : { home: true, start: now, u: trip?.u ?? 1, from: trip?.u ?? (mode === 'broken' ? 0.46 : 1) };
            lit = null;
          }
        }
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
