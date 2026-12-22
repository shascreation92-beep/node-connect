// Draws the coloured area. Its lower edge shows what the connection is really doing:
// flat when off, a travelling pulse while something is happening, and live traffic when connected.
const Edge = (() => {
  const SAMPLES = 30; // seconds shown
  const PEAK = 46;
  const canvas = document.getElementById('edge');
  const pen = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');

  let mode = 'flat'; // flat, pulse, traffic
  let from = 'field';
  let to = 'field';
  let changedAt = -1e4;
  let samples = Array(SAMPLES + 2).fill(0);
  let sampledAt = 0;
  let top = 1;
  let frame = 0;
  let drawnAt = 0;

  const colour = (name) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  const ease = (t) => 1 - (1 - t) ** 3;

  function height(x, width, time) {
    if (mode === 'pulse') {
      const centre = still.matches ? 0.5 : ((time / 1900) % 1.5) - 0.25;
      const distance = (x / width - centre) / 0.085;
      return 24 * Math.exp(-distance * distance);
    }
    if (mode !== 'traffic') return 0;
    const slide = still.matches ? 1 : Math.min(1, (time - sampledAt) / 1000);
    const at = (x / width) * (SAMPLES - 1) + slide;
    const i = Math.floor(at);
    const t = at - i;
    const smooth = t * t * (3 - 2 * t);
    return PEAK * ((samples[i] || 0) * (1 - smooth) + (samples[i + 1] || 0) * smooth) / top;
  }

  function shape(width, base, time) {
    pen.beginPath();
    pen.moveTo(0, 0);
    pen.lineTo(width, 0);
    for (let x = width; x >= 0; x -= 2) pen.lineTo(x, base - height(x, width, time));
    pen.closePath();
  }

  function draw(time) {
    const ratio = devicePixelRatio;
    const width = canvas.clientWidth;
    const base = canvas.clientHeight - 8;
    const [w, h] = [Math.round(width * ratio), Math.round(canvas.clientHeight * ratio)];
    if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, width, canvas.clientHeight);

    const moved = still.matches ? 1 : Math.min(1, (time - changedAt) / 750);
    top += (Math.max(1, ...samples) - top) * (still.matches ? 1 : 0.08);
    shape(width, base, time);
    pen.fillStyle = colour(moved < 1 ? from : to);
    pen.fill();
    if (moved < 1) {
      // The new colour sweeps across from the left.
      const reach = ease(moved) * (width + 90);
      pen.save();
      pen.clip();
      pen.beginPath();
      pen.moveTo(0, 0);
      pen.lineTo(reach, 0);
      pen.lineTo(reach - 90, base);
      pen.lineTo(0, base);
      pen.closePath();
      pen.fillStyle = colour(to);
      pen.fill();
      pen.restore();
    }
    return moved < 1 || (mode !== 'flat' && !still.matches);
  }

  function loop(time) {
    frame = 0;
    // About 30 pictures a second is smooth here and easy on older laptops.
    if (time - drawnAt < 30) return wake();
    drawnAt = time;
    if (draw(time)) wake();
    return undefined;
  }

  function wake() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(loop);
  }

  document.addEventListener('visibilitychange', wake);
  addEventListener('resize', wake);
  dark.addEventListener('change', wake);

  return {
    show(nextMode, nextColour) {
      if (nextMode === mode && nextColour === to) return;
      if (nextColour !== to) {
        from = to;
        to = nextColour;
        changedAt = performance.now();
      }
      if (nextMode === 'traffic' && mode !== 'traffic') samples = Array(SAMPLES + 2).fill(0);
      mode = nextMode;
      wake();
    },
    sample(speed) {
      samples = [...samples.slice(1), Math.max(0, speed)];
      sampledAt = performance.now();
      wake();
    },
    wake,
  };
})();
