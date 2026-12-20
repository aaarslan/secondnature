export function controlPlayback(render, button, motion, name) {
  let frame;
  let previous;
  let elapsed = 0;
  let visible = false;
  let paused = motion.matches;

  function draw(now) {
    const dt = previous === undefined ? 0 : Math.min(0.07, (now - previous) / 1000);
    previous = now;
    elapsed += dt;
    render(elapsed, dt);
    frame = requestAnimationFrame(draw);
  }

  function refresh() {
    cancelAnimationFrame(frame);
    previous = undefined;
    if (!visible || document.hidden) return;
    render(elapsed, 0);
    if (!paused) frame = requestAnimationFrame(draw);
  }

  function setPaused(value) {
    paused = value;
    const label = `${paused ? 'Play' : 'Pause'} ${name} animation`;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.classList.toggle('paused', paused);
    refresh();
  }

  setPaused(paused);
  button.addEventListener('click', () => setPaused(!paused));
  motion.addEventListener('change', () => setPaused(motion.matches));
  document.addEventListener('visibilitychange', refresh);

  return {
    refresh,
    setVisible(value) {
      visible = value;
      refresh();
    }
  };
}

async function startScene(host, name, load) {
  const source = host.querySelector('img');
  const [scene] = await Promise.all([load(), source.decode()]);
  if (
    source.naturalWidth !== Number(source.getAttribute('width')) ||
    source.naturalHeight !== Number(source.getAttribute('height'))
  )
    return;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const paint = await scene.createScene(ctx, source);
  const scheme = document.querySelector('meta[name=color-scheme]');
  const colors = matchMedia('(prefers-color-scheme: dark)');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const button = host.querySelector('.scene-motion');
  let px = 0,
    py = 0,
    targetX = 0,
    targetY = 0,
    dark;

  const playback = controlPlayback(
    (seconds, dt) => {
      const follow = 1 - Math.exp(-dt * 5);
      px += (targetX - px) * follow;
      py += (targetY - py) * follow;
      paint(seconds, dark, px, py);
    },
    button,
    motion,
    name
  );

  function updateTheme() {
    dark = scheme.content === 'dark' || (scheme.content !== 'light' && colors.matches);
    playback.refresh();
  }

  function resize() {
    if (!host.clientWidth || !host.clientHeight) return;
    const [width, height] = scene.dimensions(host);
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    playback.refresh();
  }

  host.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || motion.matches) return;
    const rect = host.getBoundingClientRect();
    targetX = (2 * (event.clientX - rect.left)) / rect.width - 1;
    targetY = (2 * (event.clientY - rect.top)) / rect.height - 1;
  });
  host.addEventListener('pointerleave', () => {
    targetX = targetY = 0;
  });
  colors.addEventListener('change', updateTheme);
  new MutationObserver(updateTheme).observe(scheme, { attributes: true, attributeFilter: ['content'] });
  new IntersectionObserver(([entry]) => playback.setVisible(entry.isIntersecting)).observe(host);
  new ResizeObserver(resize).observe(host);
  updateTheme();
  resize();
  playback.setVisible(true);
  host.prepend(canvas);
  button.hidden = false;
}

function observeScene(selector, name, load) {
  const host = document.querySelector(selector);
  if (!host) return;
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    startScene(host, name, load).catch(() => host.querySelector('canvas')?.remove());
  });
  observer.observe(host);
}

if (
  typeof document !== 'undefined' &&
  'IntersectionObserver' in window &&
  'ResizeObserver' in window &&
  CSS.supports('selector(:has(canvas))')
) {
  observeScene('.art', 'island', () => import('./island.js'));
  observeScene('.valley', 'valley', () => import('./valley.js'));
}
