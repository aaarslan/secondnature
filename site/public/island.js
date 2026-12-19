const size = 1254;
const pad = 180;
const extent = size + 2 * pad;

function createScene(ctx, source, clouds) {
  const canvas = ctx.canvas;
  const tau = Math.PI * 2;
  const { sin, round, floor, abs, min, max } = Math;
  const wave = (v) => sin(tau * v);
  const frac = (n) => n - floor(n);
  const clamp = (u) => min(1, max(0, u));
  const ease = (u) => clamp(u) ** 2 * (3 - 2 * clamp(u));
  const range = (a, b, t) => ease((t - a) / (b - a));
  const snap = (n, u = 4) => u * round(n / u);
  let seed = 4175;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }

  function layer(w, h) {
    const page = document.createElement('canvas');
    page.width = w;
    page.height = h;
    return page.getContext('2d');
  }

  const base = layer(size, size);
  base.drawImage(source, 0, 0);
  function clearSteam() {
    const patch = base.getImageData(750, 560, 100, 96);
    const rgba = patch.data;
    const sample = (x, y) => ((y - 560) * patch.width + x - 750) * 4;
    for (let y = 580; y < 651; y++) {
      for (let x = 779; x < 820; x++) {
        const i = sample(x, y);
        if (rgba[i + 2] < 76 || rgba[i + 1] < 84) continue;
        const neighbor = x < 800 ? sample(x - 19, min(647, y + 13)) : sample(x + 18, y - 16);
        rgba.copyWithin(i, neighbor, neighbor + 4);
      }
    }
    base.putImageData(patch, 750, 560);
  }

  clearSteam();
  base.clearRect(245, 938, 133, 108);
  base.clearRect(200, 1046, 173, 39);
  base.clearRect(200, 1085, 214, 169);

  const branches = [];
  const body = layer(size, size);
  function separate(shape, bounds, amplitude, phase, frequency) {
    const [x, y, w, h] = bounds;
    const path = new Path2D(shape);
    const piece = layer(w, h);
    piece.translate(-x, -y);
    piece.clip(path);
    piece.drawImage(base.canvas, 0, 0);
    base.save();
    base.clip(path);
    base.clearRect(x, y, w, h);
    base.restore();
    branches.push({ image: piece.canvas, x, y, w, h, amplitude, phase, frequency });
  }

  separate(
    'M250 0 H1200 V443 H980 L906 458 L837 434 L794 385 L684 365 L544 331 L470 329 L325 352 H250 Z',
    [250, 0, 950, 458],
    -1,
    0,
    3
  );
  separate('M120 904 H186 L202 911 L217 930 V1024 H120 Z', [120, 904, 97, 120], 1, 0.33, 4);
  separate('M962 947 L994 919 L1005 897 H1054 V1070 H962 Z', [962, 897, 92, 173], 1, 0.1, 3);
  separate('M95 395 H390 V513 L307 512 L263 526 H95 Z', [95, 395, 295, 131], -0.46, 0.27, 4);
  separate('M958 525 H1150 V643 H1064 L987 619 L958 578 Z', [958, 525, 192, 118], -0.34, 0.44, 4);

  const lightMap = new Map();
  function glow(x, y, w, h, color, opacity) {
    if (opacity <= 0) return;
    if (!lightMap.has(color)) {
      const tile = layer(160, 160);
      const a = tile.createRadialGradient(80, 80, 0, 80, 80, 80);
      a.addColorStop(0, color);
      a.addColorStop(0.32, color + 'a0');
      a.addColorStop(0.64, color + '3b');
      a.addColorStop(1, color + '00');
      tile.fillStyle = a;
      tile.fillRect(0, 0, 160, 160);
      lightMap.set(color, tile.canvas);
    }
    ctx.globalAlpha = clamp(opacity);
    ctx.drawImage(lightMap.get(color), x - w, y - h, w * 2, h * 2);
    ctx.globalAlpha = 1;
  }

  function block(x, y, w, h, c, a = 1) {
    ctx.fillStyle = c;
    ctx.globalAlpha = clamp(a);
    ctx.fillRect(x, y, w, h);
    ctx.globalAlpha = 1;
  }

  function star(x, y, s, lime = false, opacity = 1) {
    if (s < 0.65) return;
    const p = round(s * 2) / 2;
    x = round(x);
    y = round(y);
    const tint = lime ? '#d5ff86' : '#ffca47';
    glow(x, y, p * 10, p * 10, tint, 0.42 * opacity);
    block(x - p * 4.5, y - p * 0.5, p * 9, p, tint, opacity);
    block(x - p * 0.5, y - p * 4.5, p, p * 9, tint, opacity);
    block(x - p * 1.5, y - p * 1.5, p * 3, p * 3, tint, opacity);
    block(x - p * 2.5, y - p * 0.5, p * 5, p, '#ffffcd', opacity);
    block(x - p * 0.5, y - p * 2.5, p, p * 5, '#ffffe8', opacity);
  }

  const motes = Array.from({ length: 39 }, (_, i) => ({
    x: i % 2 ? -22 + random() * 284 : 1000 + random() * 323,
    y: 120 + random() * 1085,
    s: 2 + floor(random() * 5),
    p: random(),
    rate: 1 + floor(random() * 3),
    d: random() * 115 + 25,
    f: 1 + floor(random() * 3)
  }));

  function air(t, dark, front) {
    for (const [i, m] of motes.entries()) {
      if ((i % 3 === 0) !== front) continue;
      const u = frac(m.p + t * m.rate);
      const x = round(m.x + 40 * wave(t * m.f + m.p) + 80 * (u - 0.5));
      const y = round(m.y - m.d * u + 11 * wave(t * 5 + m.p));
      const tint = dark ? (i % 4 === 0 ? '#9efee4' : '#ffdf54') : '#9da71d';
      const a = wave(u / 2) ** 2 * (0.62 + 0.38 * wave(7 * t + m.p * 4)) * range(-24, 55, x);
      glow(x, y, m.s * 4, m.s * 4, tint, a * 0.32);
      block(x - m.s * 0.5, y - m.s * 0.5, m.s, m.s, dark ? '#fffaac' : '#85a923', a * 1.35);
    }
  }

  function sky(t, dark, lift, px, py) {
    glow(683, 544, 754, 714, dark ? '#46dd80' : '#9deec2', dark ? 0.14 : 0.24);
    glow(450, 185, 480, 362, dark ? '#b9db39' : '#fffbc2', dark ? 0.085 : 0.56);
    glow(
      630,
      1269,
      391 - lift * 1.5,
      56 - lift * 0.32,
      dark ? '#031610' : '#478f76',
      dark ? 0.61 - lift * 0.005 : 0.28 - lift * 0.002
    );
    glow(
      639,
      1270,
      305 - lift * 1.4,
      24 - lift * 0.21,
      dark ? '#02140f' : '#287555',
      dark ? 0.5 - lift * 0.005 : 0.23 - lift * 0.003
    );
    ctx.globalAlpha = dark ? 0.15 : 0.82;
    ctx.drawImage(clouds, -48 + 66 * wave(t - 0.27) - px * 26, 43 + 10 * wave(t) - py * 14, 341, 101);
    ctx.globalAlpha = dark ? 0.19 : 0.94;
    ctx.drawImage(clouds, 1037 + 61 * wave(t + 0.11) - px * 32, 510 + 15 * wave(t + 0.12) - py * 20, 302, 90);
    ctx.globalAlpha = 1;
    air(t, dark, false);
    const shimmer = (p, n) => 0.34 + 0.66 * (0.5 + 0.5 * wave(t * n + p)) ** 2;
    star(58 - px * 24, 439 + 16 * wave(t * 2), 5.9 * shimmer(0.12, 5), dark);
    star(1154 - px * 29, 957 + 15 * wave(t * 2 + 0.45), 6 * shimmer(0.45, 4), dark);
    star(1081 - px * 18, 1039 + 14 * wave(t * 2 + 0.2), 3.3 * shimmer(0.61, 5), dark);
    star(1086, 99 + 19 * wave(t), 3.1 * shimmer(0.91, 3));
    star(123, 928 + 9 * wave(t * 2), 2.6 * shimmer(0.2, 4));
  }

  let windFrame;
  function plants(t) {
    const current = round(t * 288);
    if (current === windFrame) {
      ctx.drawImage(body.canvas, 0, 0);
      return;
    }
    windFrame = current;
    t = current / 288;
    body.clearRect(0, 0, size, size);
    body.drawImage(base.canvas, 0, 0);
    for (const { image, x, y, w, h, amplitude, phase, frequency } of branches) {
      const crown = y === 0;
      const wind =
        wave(t * frequency + phase) * 0.72 + wave(t * 5 + phase * 1.3) * 0.22 + wave(t * 8 + phase) * 0.12;
      const magnitude = crown ? 18 : 22;
      const step = crown ? 6 : 4;
      for (let i = 0; i < h; i += step) {
        const u = amplitude < 0 ? 1 - i / h : i / h;
        const k = ease((u - 0.23) / 0.77);
        const curl = wave(t * 6 + phase + u * 0.66);
        const dx = round((wind + 0.25 * curl) * k * magnitude * abs(amplitude));
        const height = min(step, h - i);
        body.drawImage(image, 0, i, w, height, x + dx, y + i, w, height);
      }
    }
    ctx.drawImage(body.canvas, 0, 0);
  }

  const water = layer(64, 116);
  const waterData = water.createImageData(64, 116);
  const palette = [
    [4, 62, 73],
    [3, 104, 112],
    [0, 144, 156],
    [3, 170, 181],
    [9, 193, 198],
    [36, 213, 218],
    [80, 232, 231],
    [130, 250, 246],
    [191, 255, 252],
    [236, 255, 255],
    [255, 255, 255]
  ];
  function cascade(t) {
    const flow = t * 12;
    const end = 1145 + 9 * wave(t * 9) + 4 * wave(t * 19);
    const data = waterData.data;
    data.fill(0);
    for (let row = 0; row < 85; row++) {
      const y = 856 + row * 4;
      const d = (y - 856) / 300;
      const width = 131 - 23 * d * d + 3 * wave(t * 8 + d * 2);
      const center = 312 + 3 * wave(t * 3 - d * 0.6) * d + 7 * wave(t * 5 - d * 0.5) * d * d;
      const start = round((center - width * 0.5 - 184) / 4);
      const count = round(width / 4);
      const travel = Math.sqrt(d + 0.08);
      const bend = wave(t * 9 - travel * 2) * 0.54 + wave(t * 11 - travel * 3) * 0.33;
      for (let j = 0; j < count; j++) {
        const u = j / count;
        const x = (j + bend + u * 2) / count;
        const f = wave(x * 3.28 + travel * 0.49 + 0.4) + 0.68 * wave(x * 7 + travel * 0.38 - 0.3);
        const flash = wave(t * 18 - travel * 4.6 + x * 0.7) + 0.43 * wave(t * 38 - travel * 9.3 + x * 2.2);
        const ridge = wave(x * 4 + travel * 0.47 + 0.16 * wave(t * 5 - travel * 1.8));
        if (y > end + 14 * ridge + 5 * flash) continue;
        let intensity = 4.35 + 1.48 * ridge + 1.02 * f + 0.91 * flash + 2.4 * max(0, flash - 0.4);
        if (j < 1 || j >= count - 1) intensity = 1.4 + 0.51 * f;
        else if (j === 1 || j === count - 2) intensity = 6 + 0.9 * flash;
        if (y > end - 30) intensity += range(end - 30, end, y) * 3;
        const col = palette[min(10, max(0, round(intensity)))];
        const i = (row * 64 + start + j) * 4;
        data[i] = col[0];
        data[i + 1] = col[1];
        data[i + 2] = col[2];
        data[i + 3] = 255 * range(885, 936, y);
      }
    }
    water.putImageData(waterData, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(water.canvas, 184, 856, 256, 464);
    ctx.imageSmoothingEnabled = true;
    glow(319, 1080, 172, 315, '#00efff', 0.14);
    glow(302, 1172, 178, 125, '#24f9fc', 0.18);
    for (let i = 0; i < 24; i++) {
      const p = frac(flow * (1.5 + (i % 4) / 12) + i * 0.663);
      const x = 267 + ((i * 19) % 86);
      const y = 858 + 263 * (0.46 * p + 0.54 * p * p);
      const thick = i % 3 === 1 ? 7 : 4;
      const h = 12 + (i % 4) * 11;
      const a = 0.94 * wave(p / 2) ** 0.55;
      block(snap(x + 5 * wave(t * 3 - p)), snap(y), thick, h, '#d2ffff', a);
      block(snap(x + 5 * wave(t * 3 - p)) + thick, snap(y) + h * 0.36, 4, h * 0.85, '#ffffff', a * 0.59);
    }
    for (let i = 0; i < 14; i++) {
      const u = frac(t * (14 + (i % 4)) + i * 0.382);
      const x = 408 + ((i * 41) % 55) - u * 41;
      const y = 779 + ((i * 9) % 23) + u * 24;
      block(snap(x), snap(y), 8 + (i % 5) * 4, 4, i % 2 ? '#f0ffff' : '#40f3fa', 0.94 * wave(u / 2));
    }
    for (let j = 0; j < 8; j++) {
      const shift = j * 14;
      const u = frac(t * (17 + (j % 4)) + j * 0.476);
      for (let k = 0; k < 6; k++) {
        const v = u - k * 0.032;
        if (v < 0) continue;
        const q = (1 - v) ** 3;
        const x = 266 + shift + q * 102;
        const y = 820 + shift * 0.22 + v * 22 + v * v * 114;
        block(
          snap(x),
          snap(y),
          j % 3 === 0 ? 8 : 5,
          8,
          j % 2 === 1 ? '#00ced5' : '#ffffff',
          wave(v / 2) * 0.85
        );
      }
    }
    for (let i = 0; i < 13; i++) {
      const x = 258 + i * 9 + 5 * wave(t * 5);
      const y = end + 10 + 10 * wave(i * 0.105 + 0.5) + 7 * wave(t * 12 + i * 0.23);
      const r = round(15 + 4 * wave(t * 19 + i * 0.12));
      const a = snap(x),
        b = snap(y);
      block(a - r, b - r * 0.5, 2 * r, r * 1.7, '#0cb7c5');
      block(a - r * 1.2, b - r * 0.35, r * 2.4, r * 1.18, '#34dbdd');
      block(a - r * 0.88, b - r * 0.83, r * 1.8, r * 1.54, '#68ecec');
      block(a - r * 0.62, b - r, r * 1.2, r * 1.37, '#d8ffff');
    }
    for (let i = 0; i < 23; i++) {
      const p = frac(t * (14 + (i % 4)) + i * 0.618);
      const x = snap(252 + ((i * 31) % 126) + 6 * wave(t * 6 + i * 0.16));
      const y = snap(end + 10 + 8 * wave(i * 0.21) - 12 * wave(p / 2));
      const r = snap(6 + 6 * wave(p / 2), 2);
      block(x - r * 1.5, y - r * 0.5, r * 3, r * 1.3, '#c0ffff', 0.9);
      block(x - r, y - r, 2 * r, 2 * r, '#edffff');
      block(x - r * 0.5, y - 1.5 * r, r, 2.8 * r, '#ffffff');
    }
    for (let i = 0; i < 22; i++) {
      const u = frac(t * (13 + (i % 7)) + i * 0.724);
      const high = i % 6 === 1;
      const side = (high ? i % 12 === 1 : i % 2 === 1) ? 1 : -1;
      const x = 314 + side * (high ? 49 + u * 44 : 13 + (i % 6) * 6 + u * ((i % 3) * 18 + 31));
      const y = high ? 976 + u * 72 + u * u * 189 : end - 3 - 155 * u + 284 * u * u;
      const r = (i % 3 === 0 ? 9 : 6) * (1 - u * 0.4);
      const a = wave(u / 2) ** 0.72;
      block(snap(x) - r, snap(y), r * 2, r * 2.7, '#18c8d0', a);
      block(snap(x) - r * 0.47, snap(y) - r * 0.88, r, r * 2.72, '#bbffff', a);
      block(snap(x) - r * 0.4, snap(y) + r * 0.25, r, r, '#f8ffff', a);
    }
    for (const [i, [x, y]] of [
      [426, 788],
      [347, 844],
      [477, 815],
      [269, 961],
      [350, 1151]
    ].entries()) {
      star(x, y, 2.9 * max(0, wave(8 * t + 0.36 * i)) ** 4, true);
    }
  }

  function coffee(t) {
    glow(788, 645, 55, 64, '#ffde9a', 0.12);
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 29; j++) {
        const u = j / 29;
        const a = (1 - ease(u)) * (0.53 + 0.47 * wave(t * 6 - u * 1.48 + i * 0.32));
        const x = 790 + i * 9 + (5 + u * 12) * wave(t * 5 - u * 1.21 + i * 0.19) + 13 * u * u;
        const y = 655 - j * 4;
        const w = round(6 + 2 * wave(t * 6 - u * 1.36));
        block(snap(x, 3), y, w + 2, 4.1, '#fff9dc', 0.42 * (1 - u) + a * 0.59);
      }
    }
  }

  const glass = new Path2D(
    'M437 396 L628 439 Q637 443 637 453 L626 591 Q625 599 618 598 L439 560 Q428 557 429 547 Z'
  );
  function terminal(t) {
    const u = frac(t * 3 + 0.64);
    const pass = range(0.34, 0.4, u) * (1 - range(0.945, 0.985, u));
    const beat = Math.exp(-(((u - 0.43) * 15) ** 2));
    ctx.save();
    ctx.clip(glass);
    ctx.transform(1, 0.191, -0.033, 1, 444, 415);
    block(7, 97, 127, 42, '#022f1b');
    const lengths = [27, 27, 36, 27, 27, 24];
    const count = floor(6 * range(0.01, 0.34, u));
    for (let i = 0; i < 6; i++) {
      if (i >= count && u < 0.35) break;
      const x = 22 + (i % 3) * 32;
      const y = i < 3 ? 99 : 115;
      block(x, y, lengths[i], 7, '#6eff5c', 0.94);
    }
    if (wave(t * 16) > -0.14) {
      const idx = count === 6 ? 3 : count % 3;
      block(22 + idx * 32, count < 3 ? 98 : 114, 7, 11, '#c8ff8e');
    }
    block(57, 15, 69, 67, '#022e19', 1 - pass);
    glow(88, 51, 102, 81, '#17ff45', 0.11 + beat * 0.27);
    glow(89, 52, 165, 139, '#56ff58', 0.06 + pass * 0.04);
    for (let y = -10; y < 172; y += 6) block(-30, y, 252, 2, '#001a13', 0.23);
    const scan = frac(4 * t) * 235 - 45;
    const bar = ctx.createLinearGradient(0, scan - 22, 0, scan + 5);
    bar.addColorStop(0, '#63ffa500');
    bar.addColorStop(0.75, '#63ffa52c');
    bar.addColorStop(1, '#63ffa500');
    block(-20, scan - 22, 240, 28, bar);
    ctx.restore();
    glow(530, 498, 157, 151, '#39ff43', 0.045 + beat * 0.13);
    glow(612, 625, 28, 17, '#ff5023', 0.22 + 0.48 * pass);
    if (pass > 0.36) block(607, 622, 10, 5, '#ffce7f', pass * 0.77);
    if (beat > 0.13) star(595, 413, 4.1 * beat, true);
  }

  function foliage(t) {
    const peak = wave(3 * t - 0.13) * 0.5 + 0.5;
    ctx.globalCompositeOperation = 'screen';
    glow(486 + 76 * wave(t * 2), 187, 247, 159, '#ffcd2d', 0.08 + 0.19 * peak);
    glow(700 + 63 * wave(t * 2), 66, 196, 151, '#ffeb67', 0.055 + 0.12 * peak);
    glow(946 - 90 * wave(t * 2), 215, 185, 92, '#faff75', 0.06 + 0.11 * (1 - peak));
    glow(287, 698, 214, 119, '#ffdf4b', 0.09 + 0.09 * peak);
    glow(456, 837, 136, 107, '#38f4ec', 0.07 + 0.07 * wave(t * 6));
    ctx.globalCompositeOperation = 'source-over';
    for (const [i, [x, y, r]] of [
      [477, 103, 6],
      [320, 366, 4],
      [1027, 491, 4],
      [194, 535, 3],
      [811, 457, 3],
      [1040, 308, 3],
      [684, 76, 4],
      [915, 742, 3],
      [242, 689, 2.6]
    ].entries()) {
      const a = max(0, wave(t * ((i % 3) + 3) + 0.29 * i + 0.2)) ** 3;
      if (i === 0) canopyStar(x, y, r, a);
      else star(x, y, a * r);
    }
    function canopyStar(x, y, r, a) {
      const dx = round(
        (wave(t * 3) * 0.72 + wave(t * 5) * 0.22 + wave(t * 8) * 0.12 + 0.25 * wave(t * 6 + 0.51)) * 14
      );
      star(x + dx, y, a * r);
    }
  }

  function leaf(x, y, angle, turn, scale, opacity) {
    ctx.save();
    ctx.translate(round(x), round(y));
    ctx.rotate(angle);
    ctx.scale(scale, scale * turn);
    const colors = ['#435f0b', '#88b91c', '#c6ed31', '#f2ff72'];
    for (const [j, row] of [
      '    0000',
      '  022321',
      ' 0233210',
      '0232110 ',
      '021110  ',
      '0100    '
    ].entries()) {
      for (let i = 0; i < row.length; i++) {
        if (row[i] !== ' ') block((i - 4) * 4, (j - 3) * 4, 4.4, 4.4, colors[row[i]], opacity);
      }
    }
    ctx.restore();
  }

  function leaves(t, front) {
    const leaves = [
      [356, 281, -247, 433, 0.89, 0, 0.285],
      [1130, 288, 124, 527, 1.08, 0.36, 0.359],
      [931, 101, 318, 403, 0.68, 0.72, 0.253],
      [522, 205, -382, 326, 0.72, 0.48, 0.246],
      [1023, 341, 67, 337, 0.93, 0.075, 0.211],
      [377, 185, -350, 382, 1.02, 0.824, 0.246]
    ];
    for (const [i, [x, y, dx, dy, s, p, d]] of leaves.entries()) {
      if ((i === 3 || i === 4) !== front) continue;
      const u = frac(t - p) / d;
      if (u > 1) continue;
      const alpha = range(0, 0.16, u) * (1 - range(0.73, 1, u));
      const gust = wave(u * 1.63 + i * 0.14);
      const turn = 0.3 + 0.7 * abs(wave(u * 2.3 + 0.2));
      leaf(
        x + dx * u + 58 * gust,
        y + dy * u - 22 * wave(u * 2.7),
        gust * 0.86 - 0.2 + u * 0.82,
        turn,
        s,
        alpha
      );
    }
  }

  const flight = [
    [0, 1102, 580],
    [0.04, 1041, 562],
    [0.105, 936, 633],
    [0.145, 942, 683],
    [0.212, 942, 683],
    [0.243, 985, 624],
    [0.28, 1130, 532],
    [0.323, 1210, 380],
    [0.392, 1134, 174],
    [0.431, 972, 96],
    [0.468, 813, 61],
    [0.522, 684, 84],
    [0.592, 426, 81],
    [0.64, 256, 192],
    [0.695, 212, 336],
    [0.754, 302, 411],
    [0.82, 478, 293],
    [0.892, 778, 196],
    [0.954, 1129, 491],
    [1, 1102, 580]
  ];
  const wingPixels = [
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
  const wingColors = ['', '#112c36', '#1550a0', '#209aee', '#44e9ff', '#edffff'];
  function butterfly(t, front) {
    if ((t < 0.326 || t > 0.633) !== front) return;
    const idx = flight.findIndex(([s]) => s > t) - 1;
    const m = flight.length - 1;
    const p = flight[idx],
      q = flight[idx + 1];
    const v = (t - p[0]) / (q[0] - p[0]);
    function pos(k) {
      if (p[k] === q[k]) return p[k];
      const a = flight[(idx + m - 1) % m][k],
        b = flight[(idx + 2) % m][k];
      return (
        p[k] + 0.5 * v * (q[k] - a + v * (2 * a - 5 * p[k] + 4 * q[k] - b + v * (3 * (p[k] - q[k]) + b - a)))
      );
    }
    const hover = range(0.11, 0.145, t) * (1 - range(0.212, 0.244, t));
    const speed = 1 - hover;
    const x = pos(1) + 8 * wave(18 * t) * speed;
    const y = pos(2) + 12 * wave(22 * t) * speed;
    const scale = 0.95 + speed * 0.17;
    const flap = wave(t * 57 + 0.14 * wave(t * 7)) * 0.5 + 0.5;
    const w = 0.23 + 0.77 * (Math.sqrt(flap) * speed + hover * (0.6 + 0.32 * wave(t * 9)));
    ctx.save();
    ctx.translate(round(x), round(y));
    ctx.rotate(speed * (0.26 * wave(t * 7) + 0.28 * wave(t * 2)));
    ctx.scale(scale, scale);
    glow(0, 0, 58, 58, '#49eeff', 0.12 + 0.15 * w);
    for (const sign of [-1, 1]) {
      ctx.save();
      ctx.transform(sign * w, w * 0.39 - 0.35, 0, 1, sign * 2, 0);
      for (const [j, row] of wingPixels.entries()) {
        for (let i = 0; i < row.length; i++) {
          if (row[i] !== ' ') block(4 * i, 4 * j - 24, 4.4, 4.6, wingColors[row[i]]);
        }
      }
      ctx.restore();
    }
    block(-3, -11, 6, 24, '#112c36');
    block(-4, -12, 8, 8, '#172e33');
    block(-2, -8, 3, 10, '#8dfaf9');
    block(-7, -16, 4, 5, '#12222a');
    block(3, -16, 4, 5, '#12222a');
    ctx.restore();
  }

  return function render(seconds, dark, px, py) {
    const t = frac(seconds / 12);
    const lift = 41 * wave(2 * t - 0.04) + 4 * wave(4 * t + 0.21) + 4;
    const dx = 13 * wave(t + 0.18) + px * 15;
    const dy = -lift + py * 9;
    const scale = canvas.width / extent;
    ctx.setTransform(scale, 0, 0, scale, pad * scale, pad * scale);
    ctx.clearRect(-pad, -pad, extent, extent);
    sky(t, dark, lift, px, py);
    ctx.save();
    ctx.translate(627 + dx, 627 + dy);
    ctx.rotate(0.009 * wave(2 * t + 0.22) + px * 0.009);
    ctx.translate(-627, -627);
    leaves(t, false);
    butterfly(t, false);
    plants(t);
    cascade(t);
    terminal(t);
    coffee(t);
    foliage(t);
    leaves(t, true);
    butterfly(t, true);
    ctx.restore();
    air(t, dark, true);
  };
}

export function controlPlayback(render, button, motion) {
  let frame;
  let previous;
  let elapsed = 0;
  let visible = false;
  let paused = motion.matches;

  function draw(now) {
    const dt = previous === undefined ? 0 : Math.min(0.07, (now - previous) / 1000);
    previous = now;
    elapsed = (elapsed + dt) % 12;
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
    const label = paused ? 'Play island animation' : 'Pause island animation';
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

async function startIsland(host) {
  const source = host.querySelector('img');
  const clouds = new Image();
  clouds.src = '/assets/cloud.svg';
  await Promise.all([source.decode(), clouds.decode()]);
  if (source.naturalWidth !== size || source.naturalHeight !== size) return;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const paint = createScene(ctx, source, clouds);
  const scheme = document.querySelector('meta[name=color-scheme]');
  const colors = matchMedia('(prefers-color-scheme: dark)');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const button = host.querySelector('.island-motion');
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
    motion
  );

  function updateTheme() {
    dark = scheme.content === 'dark' || (scheme.content !== 'light' && colors.matches);
    playback.refresh();
  }

  function resize() {
    const width = Math.round(Math.min(extent, ((host.clientWidth * extent) / size) * devicePixelRatio));
    if (!width || canvas.width === width) return;
    canvas.width = canvas.height = width;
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

if (typeof document !== 'undefined') {
  const host = document.querySelector('.art');
  if (
    host &&
    'IntersectionObserver' in window &&
    'ResizeObserver' in window &&
    CSS.supports('selector(:has(canvas))')
  ) {
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      startIsland(host).catch(() => host.querySelector('canvas')?.remove());
    });
    observer.observe(host);
  }
}
