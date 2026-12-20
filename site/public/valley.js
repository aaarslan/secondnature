const width = 2172;
const height = 724;
const period = 16;

export function dimensions(host) {
  const pixels = 6 * Math.round(Math.min(width, host.clientWidth * devicePixelRatio) / 6);
  const aspect = Math.round(host.clientWidth / host.clientHeight);
  return [pixels, pixels / aspect];
}

export function createScene(g, image) {
  const canvas = g.canvas;
  let extra = 0;
  const { sin, cos, PI, round, abs, max, min, floor } = Math;
  const wave = (u) => sin(2 * PI * u);
  const frac = (n) => n - floor(n);
  const clamp = (n) => max(0, min(1, n));
  const ramp = (a, b, n) => clamp((n - a) / (b - a));
  const mix = (a, b, t) => a + (b - a) * t;
  const snap = (n, s = 4) => round(n / s) * s;
  let seed = 829;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  function buffer(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c.getContext('2d');
  }

  function rect(x, y, w, h, c, a = 1) {
    g.globalAlpha = clamp(a);
    g.fillStyle = c;
    g.fillRect(x, y, w, h);
    g.globalAlpha = 1;
  }

  const lights = new Map();
  function glow(x, y, w, h, color, opacity) {
    if (opacity < 0.002) return;
    if (!lights.has(color)) {
      const b = buffer(256, 256);
      const grad = b.createRadialGradient(128, 128, 0, 128, 128, 128);
      for (const [p, s] of [
        [0, 'ff'],
        [0.22, 'af'],
        [0.55, '4f'],
        [0.78, '15'],
        [1, '00']
      ])
        grad.addColorStop(p, color + s);
      b.fillStyle = grad;
      b.fillRect(0, 0, 256, 256);
      lights.set(color, b.canvas);
    }
    g.globalAlpha = clamp(opacity);
    g.drawImage(lights.get(color), x - w, y - h, w * 2, h * 2);
    g.globalAlpha = 1;
  }

  function glint(x, y, s, tint = '#ffdf76', a = 1) {
    if (s < 0.54) return;
    s = round(s * 2) / 2;
    x = round(x);
    y = round(y);
    glow(x, y, s * 9, s * 9, tint, 0.42 * a);
    rect(x - 4.5 * s, y - s * 0.5, s * 9, s, tint, a);
    rect(x - s * 0.5, y - 5 * s, s, s * 10, tint, a);
    rect(x - s * 1.5, y - s * 1.5, s * 3, s * 3, tint, a);
    rect(x - 2 * s, y - s * 0.5, s * 4, s, '#ffffdc', a);
    rect(x - s * 0.5, y - 2 * s, s, s * 4, '#fffff3', a);
  }

  const stars = Array.from({ length: 101 }, () => ({
    x: rnd() * width,
    y: 50 + rnd() * 233,
    size: 1 + rnd() * 3,
    p: rnd(),
    f: 2 + floor(rnd() * 4)
  })).filter(({ x, y }) => y > 125 || abs(x - 1086) > 345);

  function twilight(t, night, px, py) {
    const sky = g.createLinearGradient(0, 45 - extra, 0, 490);
    for (const [k, c] of night
      ? [
          [0, '#0a251e00'],
          [0.17, '#0b353c26'],
          [0.36, '#07485caa'],
          [0.58, '#257699'],
          [0.72, '#cc8381'],
          [0.84, '#ffa05d'],
          [1, '#ffed97']
        ]
      : [
          [0, '#eafff900'],
          [0.23, '#9cdfef4c'],
          [0.46, '#64c7f1da'],
          [0.65, '#85d7f9'],
          [1, '#fff6ca']
        ])
      sky.addColorStop(k, c);
    rect(0, 45 - extra, width, 485 + extra, sky);
    const x = 1190 + 7 * wave(t) - px * 4,
      y = 376 + 11 * wave(t + 0.45) - extra * 0.11 - py * 3;
    glow(x, y, 870, 315, night ? '#ff9a66' : '#ffe592', night ? 0.65 : 0.61);
    glow(x, y, 520, 238, night ? '#ffb54e' : '#fff6b9', 0.67);
    glow(x, y, 290, 212, '#ffd955', 0.76);
    if (night) {
      for (const s of stars) {
        const a = (0.57 + 0.4 * wave(t * s.f + s.p)) * ramp(300, 159, s.y);
        const xx = s.x - px * 7,
          yy = s.y - ((318 - s.y) * extra) / 304 - py * 4;
        rect(xx, yy, s.size, s.size, '#ffefb5', a * 0.89);
        if (s.size > 3.5) glint(xx, yy, 2.4 * a, '#fff7a0', 0.77);
      }
      for (const [i, [sx, sy]] of [
        [1760, 85],
        [820, 124]
      ].entries()) {
        const p = frac(t + 0.82 - i * 0.55) / 0.09;
        if (p >= 1) continue;
        const syOffset = extra * 0.62;
        const a = wave(p * 0.5) ** 2;
        for (let j = 0; j < 28; j++) {
          rect(
            snap(sx - 304 * p + j * 6, 2),
            snap(sy - syOffset + 100 * p - j * 2, 2),
            7,
            3,
            '#fff2ae',
            a * (1 - j / 28) ** 2
          );
        }
        glint(sx - 304 * p, sy - syOffset + 100 * p, 2.2 * a, '#fff3ae');
      }
    }
    glow(x, y, 137, 143, '#fff4a0', 0.88);
    for (let j = -18; j < 19; j++) {
      const pixel = extra ? 6 : 4;
      const w = pixel * round(Math.sqrt(18.5 ** 2 - j * j));
      rect(
        snap(x) - w,
        snap(y) + pixel * j,
        w * 2,
        pixel + 0.5,
        j < -8 ? '#ffffef' : j < -3 ? '#fffed6' : '#fffcb1'
      );
    }
    if (night) glow(983, 302, 920, 124, '#ffbea5', 0.13);
  }

  function cloud(s, variant) {
    const b = buffer(560, 132);
    const colors =
      variant === 0
        ? ['#ffe995', '#ffc07a', '#f8966e', '#c16c70', '#744c70']
        : variant === 1
          ? ['#ffface', '#ffecad', '#ffe19a', '#ffa67b', '#fa9581']
          : ['#ffffff', '#fcffff', '#d6f5fa', '#bae6ee', '#a4d8e3'];
    const parts = [
      [15, 28, 13, 3],
      [30, 25, 12, 6],
      [40, 21, 10, 11],
      [50, 24, 14, 7],
      [61, 17, 15, 14],
      [68, 11, 11, 9],
      [72, 18, 16, 13],
      [88, 23, 11, 8],
      [101, 22, 9, 9],
      [111, 27, 18, 4],
      [130, 29, 8, 2]
    ];
    for (let i = 3; i < 138; i++) {
      let top = 31;
      for (const [x, y, w, h] of parts) {
        if (abs(i - x) > w) continue;
        const hill = 1 - ((i - x) / w) ** 2;
        top = min(
          top,
          y -
            h * 0.84 * Math.sqrt(hill) +
            sin(i * 0.65 + s) * 0.9 +
            sin(i * 0.22 + s * 2) * 1.4 +
            sin(i * 0.1 + s * 8) * 3.25
        );
      }
      top = round(top);
      if (top >= 31) continue;
      const offset = sin(i * 0.22 + s) + sin(i * 0.48);
      for (let j = top; j <= 30; j++) {
        let index = j <= top + 1 ? 0 : j < top + 3 ? 1 : j < top + 6 ? 2 : j > 26 + offset ? 4 : 3;
        if (j > 19 && j < 25 && j - top > 5 && sin(i * 0.15 - j * 0.61 + s) > 0.36) index = 2;
        if (j === 29 && i % 35 > 14) index = 3;
        b.fillStyle = colors[index];
        b.fillRect(i * 4, j * 4, 4, 4);
      }
    }
    for (const [x, y, w] of [
      [0, 29, 9],
      [20, 32, 42],
      [104, 32, 16],
      [125, 27, 8],
      [4, 26, 15],
      [77, 30, 23]
    ]) {
      b.fillStyle = colors[y > 30 ? 2 : 1];
      b.fillRect(x * 4, y * 4, w * 4, 4);
    }
    return b.canvas;
  }
  const clouds = Array.from({ length: 3 }, (_, v) => [cloud(1.2, v), cloud(3.9, v), cloud(0.3, v)]);
  const vapor = [
    [-125, 205, 409, 0.61, 0],
    [286, 174, 275, 0.64, 1],
    [502, 298, 435, 0.72, 0],
    [958, 299, 182, 0.67, 1],
    [1225, 314, 305, 0.84, 1],
    [1470, 222, 442, 0.75, 0],
    [1890, 141, 370, 0.52, 1],
    [240, 335, 208, 0.56, 1],
    [843, 221, 154, 0.57, 1],
    [1334, 168, 229, 0.59, 1]
  ];

  function cloudsAt(t, night, px, py) {
    for (const [i, [x, y, w, alpha, v]] of vapor.entries()) {
      const offset = (i % 3) * 0.23;
      const dx = (w / 7 + 6) * wave(t + offset + 0.4) - px * w * 0.035;
      const dy = 6 * wave(2 * t + offset) - py * w * 0.02 - ((400 - y) * extra) / 362;
      const tone = night ? v : 2;
      g.save();
      g.globalAlpha = alpha * (0.91 + 0.09 * wave(t + i * 0.14));
      g.translate(round(x + dx), round(y + dy));
      if (i % 2) {
        g.translate(w, 0);
        g.scale(-1, 1);
      }
      g.drawImage(clouds[tone][i % 3], 0, 0, w, w * (i % 3 === 0 ? 0.152 : i % 3 === 1 ? 0.092 : 0.135));
      g.restore();
    }
  }

  const treeZones = [
    [0, 215, 351, 200],
    [1748, 154, 424, 263]
  ];
  const blossoms = [
    [0, 589, 167, 135],
    [333, 607, 92, 117],
    [442, 638, 146, 86],
    [780, 677, 94, 47],
    [1300, 672, 105, 52],
    [1576, 650, 148, 74],
    [1918, 594, 251, 130]
  ];
  const land = buffer(width, height);
  let lastWind = -1;
  function wind(t) {
    const frame = round(t * 384);
    if (lastWind !== frame) {
      lastWind = frame;
      land.clearRect(0, 0, width, height);
      land.drawImage(image, 0, 0);
      t = frame / 384;
      for (const [i, [x, y, w, h]] of treeZones.entries()) {
        const gust = wave(t * 3 + i * 0.37) * 0.8 + wave(t * 6 + 0.23) * 0.32 + wave(t * 9 + i * 0.41) * 0.12;
        land.clearRect(x, y, w, h);
        for (let j = 0; j < h; j += 4) {
          const f = j / h,
            k = 1 - f * f * (3 - 2 * f);
          const delta = round(k * (gust + 0.19 * wave(t * 5 + f + i)) * 17);
          const span = min(h - j, 4);
          const edge = i === 0 ? min(x + delta, 0) : x + delta;
          land.drawImage(image, x, y + j, w, span, edge, y + j, w + delta - (edge - x), span);
          if (i === 1 && delta < 0)
            land.drawImage(image, width - 4, y + j, 4, span, width + delta, y + j, -delta, span);
        }
      }
      for (const [x, y, w, h] of blossoms) {
        const move = wave(t * 5 + x / 770) + 0.34 * wave(t * 9 + x / 850);
        for (let j = 0; j < h; j += 3) {
          const k = (1 - j / h) * ramp(0, 12, j);
          const dx = round(6 * k * move);
          const row = min(3, h - j);
          if (!dx) {
            land.drawImage(image, x, y + j, w, row, x, y + j, w, row);
            continue;
          }
          for (let start = 0; start < w; start += 12) {
            const next = min(w, start + 12);
            const a = round(dx * sin((PI * start) / w)),
              b = round(dx * sin((PI * next) / w));
            land.drawImage(
              image,
              x + start,
              y + j,
              next - start,
              row,
              x + start + a,
              y + j,
              next - start + b - a,
              row
            );
          }
        }
      }
    }
    g.drawImage(land.canvas, 0, 0);
  }

  function sunset(t, night) {
    const x = 1190 + 7 * wave(t),
      y = 376 + 11 * wave(t + 0.45) - extra * 0.11;
    const tint = g.createLinearGradient(0, 375, 0, 724);
    tint.addColorStop(0, '#57366400');
    tint.addColorStop(0.41, night ? '#22225940' : '#59548c0a');
    tint.addColorStop(0.74, night ? '#27213b32' : '#59548c06');
    tint.addColorStop(1, night ? '#0d122953' : '#19363c10');
    rect(0, 375, width, 349, tint);
    g.save();
    g.globalCompositeOperation = 'screen';
    glow(x, y + 20, 720, 185, '#ffa054', night ? 0.67 : 0.33);
    glow(x, y, 354, 125, '#ffbd4f', night ? 0.8 : 0.5);
    glow(x, y, 171, 106, '#fff2ac', night ? 0.79 : 0.49);
    glow(x - 72, y + 163, 384, 113, '#ffce4b', night ? 0.27 : 0.17);
    glow(121 + 57 * wave(t * 3), 320, 145, 131, '#ffb54a', 0.25);
    glow(2057 - 56 * wave(t * 3), 296, 190, 185, '#ffd870', 0.24);
    for (let j = 0; j < 6; j++) {
      const a = [-1040, -677, -381, 219, 549, 839][j] + 54 * wave(2 * t + j * 0.24);
      const alpha = (0.78 + 0.22 * wave(t * 3 + j * 0.43)) * (night ? 0.16 : 0.1);
      const z = y + 300;
      const grad = g.createLinearGradient(x, y, x, z);
      grad.addColorStop(0, '#ffe798');
      grad.addColorStop(1, '#ffcf4b00');
      g.fillStyle = grad;
      g.globalAlpha = alpha;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + a - 27 - j * 9, z);
      g.lineTo(x + a + 35 + j * 12, z);
      g.closePath();
      g.fill();
    }
    g.restore();
  }

  function balloonEnvelope() {
    const b = buffer(33, 35);
    const radii = [
      5, 8, 10, 11, 12, 13, 14, 14, 15, 15, 15, 15, 15, 15, 15, 14, 14, 13, 13, 12, 11, 10, 9, 8, 7, 6, 5, 5,
      4, 4, 4, 4
    ];
    const scarlet = ['#7c2532', '#a63136', '#cf3933', '#f05431', '#ff753b', '#ffae5c'];
    const linen = ['#8b4835', '#bb6c46', '#eba955', '#ffdd86', '#fff0b2', '#fffbe0'];
    const trim = ['#753632', '#b4542b', '#d9782e', '#fbab35', '#ffd474', '#fff0a1'];
    for (let j = 0; j < radii.length; j++) {
      const r = radii[j];
      for (let i = -r; i <= r; i++) {
        const u = i / (r + 0.1);
        const curvature = Math.sqrt(1 - u * u);
        const phi = Math.asin(u) * 3.25 + 0.17;
        const angle = sin(phi) ** 2;
        const fold = cos(phi * 4);
        const lateral = 0.85 * u + 0.2 * curvature;
        let light = 2.65 + 1.55 * lateral + 0.51 * fold + (12 - j) * 0.064;
        let palette = angle > 0.52 ? linen : scarlet;
        const row = j + round(3 * curvature);
        if (row === 5 || row === 24 || row === 26 || row > 30) palette = trim;
        if (row === 25 || row < 4) palette = scarlet;
        if (j > 23) light -= 0.42;
        let ink = palette[round(max(0, min(5, light)))];
        if (row === 25 && abs(i % 4) === 1) ink = '#ffdc65';
        if (abs(i) === r || j === 0 || j === 31) ink = i > 9 && j < 16 ? '#ffb34c' : '#6b2b30';
        b.fillStyle = ink;
        b.fillRect(i + 16, j, 1, 1);
      }
    }
    return b.canvas;
  }
  const envelope = balloonEnvelope();
  function balloon(t, px, py) {
    const bob = wave(2 * t + 0.55);
    const x = 646 + 102 * wave(t - 0.17) + 10 * wave(3 * t) + px * 17;
    const y = 219 + 24 * bob + 8 * wave(t * 3 + 0.35) + py * 9 - extra * 0.56;
    const swing = wave(t * 3 + 0.12);
    const pulse = max(0, wave(3 * t + 0.27)) ** 5;
    g.save();
    g.translate(round(x), round(y));
    if (extra) g.scale(1.55, 1.55);
    g.rotate(0.036 * swing + 0.019 * wave(2 * t + 0.68));
    glow(9, 7, 104, 112, '#ffa64c', 0.09 + 0.21 * pulse);
    for (let i = 0; i < 9; i++) {
      const xx = -16 - 3 * i;
      const yy = snap(37 + sin(i * 0.63 - t * PI * 24) * 3.8, 2);
      rect(xx, yy, 3.2, 7 - i * 0.54, i < 4 ? '#fa6134' : '#ffc743');
    }
    g.imageSmoothingEnabled = false;
    g.drawImage(envelope, -49.5, -48, 99, 105);
    g.imageSmoothingEnabled = true;
    g.save();
    g.translate(0, 46);
    g.rotate(0.045 * wave(t * 5 - 0.24) - 0.04 * swing);
    rect(-12, -1, 24, 4, '#5f2b2e');
    rect(-10, 0, 19, 2, '#ffbd40');
    for (const side of [-1, 1]) {
      rect(side * 9 - 1, 3, 2.5, 12, '#48283a');
      rect(side * 8 - 1, 13, 2.5, 6, '#48283a');
    }
    if (pulse > 0.025) {
      glow(0, 6, 30, 30, '#ff9d1c', 0.74 * pulse);
      rect(-3, 5, 6, 7, '#ffb123', pulse);
      rect(-1.5, 0, 3, 10, '#fff4ac', pulse);
    }
    rect(-11, 16, 22, 5, '#502336');
    rect(-9, 20, 18, 11, '#542736');
    rect(-7, 29, 14, 4, '#492638');
    rect(-7, 20, 13, 9, '#a9512a');
    rect(-1, 20, 7, 9, '#df832e');
    rect(-8, 17, 17, 2, '#ffcb64');
    rect(1, 22, 4, 4, '#ffd378');
    rect(-5, 22, 3, 4, '#d68638');
    g.restore();
    glow(0, 34, 29, 33, '#ff9b12', pulse * 0.63);
    glow(0, 40, 12, 15, '#fff683', pulse * 0.66);
    g.restore();
  }

  function birds(t, night) {
    for (let flock = 0; flock < 2; flock++) {
      const u = frac(t + (flock ? 0.83 : 0.394));
      const dir = flock ? -1 : 1;
      const lead = flock ? 2450 - u * 2730 : -293 + u * 2839;
      const baseY = flock ? 172 - 0.7 * extra : 289 - 0.29 * extra;
      for (let j = 0; j < (flock ? 3 : 5); j++) {
        const group = round(j * 0.5);
        const side = j % 2 ? 1 : -1;
        const x = lead - dir * group * (58 + 8 * side) + 12 * wave(3 * t + j * 0.35);
        const y =
          baseY + group * 15 * side + 15 * wave(3 * t + j * 0.018) + 16 * wave(t) + 5 * wave(t * 9 + j * 0.2);
        const lift = wave(t * (flock ? 38 : 34) + j * 0.24 + 0.16 * wave(4 * t + j * 0.26));
        const size = (extra ? 1.45 : 1) * (flock ? 0.78 : 1.15) * (1 - j * 0.074);
        const shade = night && flock ? '#ffe5a2' : '#293144';
        g.save();
        g.translate(snap(x, 1), snap(y, 1));
        g.scale(size * dir, size);
        rect(-4, -1, 9, 3, shade);
        rect(2, -3, 4, 3, shade);
        for (let i = 0; i < 6; i++) {
          const top = round(-2 * (i + 1) * lift - 2 * sin(i * 0.58));
          rect(i * 2 - 1, top, 3.3, 3.5, shade);
          rect(-i * 2 - 3, top - 1.2, 3.4, 3.6, shade);
        }
        g.restore();
      }
    }
  }

  const river = [
    [1143, 587, 4],
    [1148, 590, 7],
    [1131, 594, 7],
    [1103, 602, 9],
    [1053, 615, 12],
    [1046, 620, 13],
    [1067, 627, 13],
    [1090, 635, 17],
    [1106, 644, 18],
    [1102, 649, 23],
    [1077, 659, 24],
    [1052, 666, 27],
    [1032, 673, 30],
    [1036, 680, 36],
    [1038, 689, 41],
    [1045, 693, 46],
    [1087, 700, 35],
    [1124, 702, 26]
  ];
  function current(t) {
    g.save();
    g.globalCompositeOperation = 'screen';
    glow(1062, 669, 120, 85, '#66edff', 0.18 + 0.06 * wave(6 * t));
    glow(1087, 611, 108, 46, '#ffb343', 0.12 + 0.08 * wave(5 * t));
    for (let i = 0; i < 74; i++) {
      const f = frac(t * (2 + (i % 3)) + i * 0.61803) * (river.length - 1);
      const idx = floor(f);
      const a = river[idx],
        b = river[idx + 1];
      const s = frac(f);
      const w = mix(a[2], b[2], s);
      const shift = wave(i * 0.315) * w * 0.44;
      const x = mix(a[0], b[0], s) + shift;
      const y = mix(a[1], b[1], s) + wave(i * 0.82) * 1.7;
      const pulse = (0.53 + 0.47 * wave(t * 13 + i * 0.94)) ** 0.6;
      if (y < 677 || y > 693) {
        const span = round(w * (0.2 + 0.32 * pulse));
        rect(
          snap(x - span * 0.5, 2),
          snap(y, 2),
          span,
          2.5,
          i % 3 === 0 ? '#fff8c4' : '#63f8ff',
          pulse * 0.88
        );
      }
    }
    for (let i = 0; i < 14; i++) {
      const f = frac(t * (22 + (i % 5)) + i * 0.307);
      const x = 1013 + 3.1 * i + 3 * f;
      const y = 675 + 16 * f * f;
      rect(snap(x, 2), snap(y, 2), 2.5, 4 + f * 4, '#c0ffff', wave(f * 0.5) * 0.88);
      rect(snap(x - 3, 2), snap(690 - 4 * wave(f * 0.5), 2), 3.1, 3.1, '#ffffff', wave(f * 0.5) * 0.9);
    }
    for (const [i, [x, y]] of [
      [1140, 589],
      [1061, 618],
      [1104, 645],
      [1076, 663],
      [1025, 677],
      [1039, 694],
      [1086, 699]
    ].entries()) {
      const w = max(0, wave(t * (6 + (i % 3)) + i * 0.682));
      glint(x + 2 * wave(t * 8), y, 1.35 * w ** 3 + i * 0.22 * w ** 3, '#baffff');
    }
    g.restore();
  }

  const blades = [];
  for (const [x, y, w, h] of [
    [12, 710, 165, 16],
    [277, 714, 170, 14],
    [509, 716, 88, 12],
    [685, 719, 297, 10],
    [1180, 722, 346, 9],
    [1540, 714, 244, 13],
    [1901, 709, 263, 16]
  ]) {
    for (let i = 0; i < w / 6; i++) {
      blades.push({
        x: round(x + rnd() * w),
        y: round(y + rnd() * 12),
        h: h * (0.4 + rnd()),
        lean: rnd() * 13 - 6.5,
        p: rnd()
      });
    }
  }
  const bugs = Array.from({ length: 80 }, () => ({
    x: 18 + rnd() * (width - 36),
    y: 536 + rnd() * 194,
    p: rnd(),
    s: 1.7 + rnd() * 3.3,
    speed: 1 + floor(rnd() * 4),
    lift: 16 + rnd() * 98,
    light: rnd()
  }));
  function meadow(t, night) {
    for (const b of blades) {
      const sway = b.lean + 6 * wave(6 * t + b.x / 560) + 1.8 * wave(12 * t + b.p);
      for (let i = 0; i < 5; i++) {
        const u = i / 4;
        rect(
          snap(b.x + u * u * sway, 2),
          snap(b.y - u * b.h, 2),
          i === 4 ? 2.5 : 3.6,
          b.h * 0.3 + 1,
          i < 3 ? '#296122' : b.p < 0.35 ? '#85ae19' : '#c2dd27',
          0.62
        );
      }
    }
    for (const [i, m] of bugs.entries()) {
      const x = m.x + 25 * wave(t * m.speed + m.p) + 9 * wave(5 * t + m.light);
      const u = frac(t * ((i % 2) + 1) + m.p);
      const y = m.y - u * m.lift + 15 * wave(t * 5 + m.p);
      const a = (extra ? 1.4 : 1) * wave(u / 2) ** 1.4 * (0.63 + 0.37 * wave(t * (5 + (i % 4)) + 2 * m.p));
      glow(x, y, m.s * 4.5, m.s * 4.5, i % 3 === 0 ? '#ffe64d' : '#fff077', a * (night ? 0.92 : 0.48));
      rect(round(x), round(y), m.s, m.s, night ? '#fffcc6' : '#fff9bc', a);
      if (i % 7 === 3) glint(x, y, m.s * 0.63 * a, '#fff771', 0.93);
    }
  }

  const routes = [
    [
      [109, 587],
      [109, 587],
      [188, 544],
      [261, 487],
      [395, 526],
      [542, 574],
      [539, 580],
      [539, 580],
      [519, 542],
      [395, 492],
      [277, 483],
      [172, 541],
      [109, 587]
    ],
    [
      [1833, 515],
      [1950, 464],
      [2047, 548],
      [2087, 593],
      [2087, 593],
      [2024, 548],
      [1907, 507],
      [1824, 563],
      [1729, 619],
      [1646, 609],
      [1646, 609],
      [1721, 577],
      [1833, 515]
    ]
  ];
  const shapes = [
    '     1111',
    '   115451',
    '  1344451',
    ' 13444331',
    '13443331 ',
    '1233221  ',
    '122211   ',
    '1433211  ',
    '1344431  ',
    ' 13451   ',
    '  111    '
  ];
  const inks = [
    ['', '#122334', '#1550a0', '#209aee', '#44e9ff', '#edffff'],
    ['', '#552330', '#963146', '#fc6531', '#ffbd31', '#fffbc7']
  ];

  function butterfly(t, id) {
    const path = routes[id];
    const cycle = frac(t + id * 0.073) * (path.length - 1);
    const i = floor(cycle),
      u = frac(cycle);
    const p = path[i],
      q = path[i + 1],
      m = path.length - 1;
    const moving = p[0] !== q[0];
    function point(axis) {
      if (!moving) return p[axis];
      const a = path[(i - 1 + m) % m][axis],
        b = path[(i + 2) % m][axis];
      return (
        p[axis] +
        0.5 *
          u *
          (q[axis] - a + u * (2 * a - 5 * p[axis] + 4 * q[axis] - b + u * (3 * (p[axis] - q[axis]) + b - a)))
      );
    }
    const f = moving ? wave(0.5 * u) : 0;
    const x = point(0) + 9 * f * wave(t * 17 + id * 0.5);
    const y = point(1) + 13 * f * wave(t * 22) + 7 * f * wave(t * 37);
    const a = wave(t * (id ? 65 : 68) + 0.17 * wave(t * 9)) * 0.5 + 0.5;
    const flap = 0.2 + 0.8 * mix(0.56 + 0.43 * wave(t * 11), Math.sqrt(a), f);
    const scale = (extra ? 1.52 : 1) * (id ? 2.1 : 2.25);
    g.save();
    g.translate(x, y);
    g.rotate((0.33 * wave(t * 7) + 0.29 * wave(t * 2)) * f);
    glow(0, 0, 32, 32, id ? '#ffb23f' : '#28e8ff', 0.17 + 0.16 * flap);
    g.scale(scale, scale);
    for (const sign of [-1, 1]) {
      g.save();
      g.transform(sign * flap, flap * 0.43 - 0.43, 0, 1, sign * 0.44, 0);
      for (const [j, row] of shapes.entries()) {
        for (let k = 0; k < row.length; k++) {
          if (row[k] !== ' ') rect(k, j - 6, 1.18, 1.17, inks[id][row[k]]);
        }
      }
      g.restore();
    }
    rect(-0.85, -3, 1.7, 6, inks[id][1]);
    rect(-0.5, -2, 0.8, 3, inks[id][4]);
    rect(-2, -4, 1.2, 1.5, inks[id][1]);
    rect(0.9, -4, 1.2, 1.5, inks[id][1]);
    g.restore();
  }

  const leafColors = [
    ['#587609', '#91ac0b', '#d3e820', '#fcff7c'],
    ['#935420', '#d98911', '#ffc431', '#ffe975']
  ];
  const leafPath = [
    [210, 350, 363, 280, 0.064, 0.3, 0.94],
    [1918, 351, -251, 271, 0.236, 0.24, 0.83],
    [1923, 267, -426, 188, 0.572, 0.29, 0.79],
    [202, 347, 169, 293, 0.688, 0.243, 0.9],
    [1994, 375, -189, 242, 0.846, 0.255, 0.96],
    [267, 347, 283, 154, 0.424, 0.209, 0.75],
    [1990, 271, -433, 398, 0.04, 0.406, 1],
    [267, 302, 392, 221, 0.853, 0.299, 0.8]
  ];
  function foreground(t) {
    for (const [i, [x, y, dx, dy, p, life, s]] of leafPath.entries()) {
      const u = frac(t - p) / life;
      if (u > 1) continue;
      const alpha = ramp(0, 0.17, u) * ramp(1, 0.69, u);
      const gust = wave(1.5 * u + 0.15 * i);
      const turn = 0.22 + 0.78 * abs(wave(u * 2 + i * 0.3));
      g.save();
      g.translate(round(x + dx * u + 45 * gust), round(y + dy * u - 21 * wave(2 * u + 0.4 * i)));
      g.rotate(0.77 * gust + u * 0.54 - 0.3);
      g.scale(s, s * turn);
      const colors = leafColors[i % 2];
      for (const [j, row] of [
        '    0000',
        '  022321',
        ' 0233210',
        '0232110 ',
        '021110  ',
        '0100    '
      ].entries()) {
        for (let k = 0; k < row.length; k++) {
          if (row[k] !== ' ') rect((k - 4) * 3, (j - 3) * 3, 3.45, 3.45, colors[row[k]], alpha);
        }
      }
      g.restore();
    }
    butterfly(t, 0);
    butterfly(t, 1);
    for (const [i, [x, y]] of [
      [147, 285],
      [250, 366],
      [1859, 337],
      [1967, 241],
      [2098, 320],
      [99, 622],
      [2086, 617]
    ].entries()) {
      const a = max(0, wave(t * ((i % 3) + 3) + 0.28 * i + 0.2)) ** 3;
      glint(x, y, a * 3.2, '#fff276');
    }
  }

  return function render(time, dark, px, py) {
    extra = canvas.width === 2 * canvas.height ? height / 2 : 0;
    const t = frac(time / period);
    const scale = canvas.width / width;
    g.setTransform(scale, 0, 0, scale, 0, extra * scale);
    g.clearRect(0, -extra, width, height + extra);
    twilight(t, dark, px, py);
    cloudsAt(t, dark, px, py);
    birds(t, dark);
    balloon(t, px, py);
    wind(t);
    sunset(t, dark);
    current(t);
    meadow(t, dark);
    foreground(t);
  };
}
