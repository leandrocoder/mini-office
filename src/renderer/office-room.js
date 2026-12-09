// Office room art: the pixel-art room of an office (walls, floor, sofa, desks, chairs), with the
// look picked in the office form. The app uses it for the room on the office panel and the look
// preview; extensions get it as ext.art.room (the office map draws its rooms with it).
window.OfficeRoom = (() => {
  const T = 16; // tamanho do tile em pixels do mundo
  const DESKS_PER_ROW = 4;
  const ROOM_W = 18;

  const THEMES = [
    { wall: '#cdb89e', wallD: '#ad977c', trim: '#6f5c48', fa: '#b5865a', fb: '#a37650', style: 'wood' },
    { wall: '#a9c6cc', wallD: '#88a8ae', trim: '#55747a', fa: '#dcd6c8', fb: '#ccc5b5', style: 'tile' },
    { wall: '#c8b5d3', wallD: '#a994b6', trim: '#6f5c84', fa: '#6f7ca3', fb: '#66739a', style: 'carpet' },
    { wall: '#bad3a8', wallD: '#99b486', trim: '#617d53', fa: '#c49a6c', fb: '#b28a5e', style: 'wood' },
    { wall: '#e4c682', wallD: '#c8a866', trim: '#8a703c', fa: '#e6e1d7', fb: '#d5cfc2', style: 'tile' },
    { wall: '#e8b9b2', wallD: '#cc9a92', trim: '#956660', fa: '#a77c5a', fb: '#976f4f', style: 'wood' },
    { wall: '#a2d1b3', wallD: '#81b395', trim: '#4f7d61', fa: '#5f8c74', fb: '#57836b', style: 'carpet' },
    { wall: '#aab8da', wallD: '#8998be', trim: '#56648c', fa: '#c08f63', fb: '#ae8058', style: 'wood' },
    { wall: '#4b5066', wallD: '#3b3f51', trim: '#24273a', fa: '#3a3e52', fb: '#34384b', style: 'carpet' },
  ];

  // Visual escolhido no escritório ({ wall, floor, sofa }, cada um opcional). O que não foi
  // escolhido vem do tema automático da sala, pela posição dela no mapa.
  const WALLS = THEMES.map(({ wall, wallD, trim }) => ({ wall, wallD, trim }));
  const FLOORS = [
    { style: 'wood', fa: '#b5865a', fb: '#a37650' },
    { style: 'wood', fa: '#c49a6c', fb: '#b28a5e' },
    { style: 'wood', fa: '#8a5f3e', fb: '#7a5336' },
    { style: 'tile', fa: '#e6e1d7', fb: '#d5cfc2' },
    { style: 'tile', fa: '#bcd3dc', fb: '#a9c2cc' },
    { style: 'tile', fa: '#eeeeee', fb: '#4a4a52' },
    { style: 'carpet', fa: '#6f7ca3', fb: '#66739a' },
    { style: 'carpet', fa: '#5f8c74', fb: '#57836b' },
    { style: 'carpet', fa: '#9a5a5a', fb: '#8d5252' },
    { style: 'carpet', fa: '#3a3e52', fb: '#34384b' },
  ];
  const SOFAS = [0, 25, 45, 140, 190, 220, 270, 320];

  function themeFor(idx, look) {
    const th = { ...THEMES[idx % THEMES.length], sofa: null };
    if (!look) return th;
    if (WALLS[look.wall]) Object.assign(th, WALLS[look.wall]);
    if (FLOORS[look.floor]) Object.assign(th, FLOORS[look.floor]);
    if (Number.isInteger(look.sofa) && SOFAS[look.sofa] !== undefined) th.sofa = SOFAS[look.sofa];
    return th;
  }

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  const hsl = (h, s, l) => `hsl(${h} ${s}% ${l}%)`;

  function skyColor() {
    const h = new Date().getHours() + new Date().getMinutes() / 60;
    if (h < 5.5 || h >= 20) return ['#121a3a', '#24305c', true];
    if (h < 7) return ['#f4a46b', '#8fb3e8', false];
    if (h < 17.5) return ['#7ec3f2', '#bfe3fb', false];
    return ['#f08a5d', '#6b6fb8', false];
  }

  function px(ctx, color, x, y, w, h) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }

  function drawPlant(ctx, x, y, big) {
    px(ctx, 'rgba(0,0,0,0.18)', x + 2, y + 13, 12, 3);
    px(ctx, '#8b5a3c', x + 4, y + 7, 8, 7);
    px(ctx, '#a36a47', x + 3, y + 6, 10, 2);
    const g = ['#3f8f4e', '#4fa85d', '#367a43'];
    const top = big ? -10 : -4;
    px(ctx, g[2], x + 3, y + top + 4, 10, 8);
    px(ctx, g[0], x + 1, y + top + 6, 5, 5);
    px(ctx, g[0], x + 10, y + top + 5, 5, 5);
    px(ctx, g[1], x + 5, y + top, 6, 8);
    px(ctx, g[1], x + 2, y + top + 3, 3, 3);
    px(ctx, g[1], x + 11, y + top + 2, 3, 3);
  }

  function drawRoom(ctx, r, skyA, skyB, night) {
    const th = r.theme;
    ctx.save();
    ctx.translate(r.ox, r.oy);
    const W = r.W * T;
    const H = r.H * T;
    px(ctx, 'rgba(0,0,0,0.18)', 4, 6, W + 4, H + 2);
    for (let ty = 3; ty < r.H; ty++) {
      for (let tx = 0; tx < r.W; tx++) {
        const x = tx * T;
        const y = ty * T;
        if (th.style === 'wood') {
          px(ctx, th.fa, x, y, T, T);
          for (let k = 0; k < 4; k++) {
            px(ctx, k % 2 ? th.fb : th.fa, x, y + k * 4, T, 4);
            px(ctx, 'rgba(0,0,0,0.12)', x, y + k * 4 + 3, T, 1);
            const seam = (tx * 7 + ty * 3 + k * 5) % 16;
            px(ctx, 'rgba(0,0,0,0.12)', x + seam, y + k * 4, 1, 3);
          }
        } else if (th.style === 'tile') {
          px(ctx, (tx + ty) % 2 ? th.fa : th.fb, x, y, T, T);
          px(ctx, 'rgba(0,0,0,0.08)', x, y, T, 1);
          px(ctx, 'rgba(0,0,0,0.08)', x, y, 1, T);
        } else {
          px(ctx, th.fa, x, y, T, T);
          const h = hash(`${tx},${ty}`);
          for (let k = 0; k < 4; k++) px(ctx, th.fb, x + ((h >> (k * 4)) & 15), y + ((h >> (k * 4 + 2)) & 15), 1, 1);
        }
      }
    }
    // parede
    px(ctx, th.wall, 0, 0, W, 48);
    px(ctx, th.wallD, 0, 30, W, 14);
    px(ctx, th.trim, 0, 29, W, 1);
    px(ctx, th.trim, 0, 44, W, 4);
    px(ctx, th.trim, 0, 0, W, 4);
    px(ctx, 'rgba(0,0,0,0.16)', 0, 48, W, 4);
    // janelas
    for (const wx of [5, 9]) {
      const x = wx * T;
      px(ctx, th.trim, x - 2, 6, 3 * T + 4, 22);
      const grad = ctx.createLinearGradient(0, 8, 0, 26);
      grad.addColorStop(0, skyA);
      grad.addColorStop(1, skyB);
      ctx.fillStyle = grad;
      ctx.fillRect(x, 8, 3 * T, 18);
      if (night) {
        px(ctx, '#fff6c8', x + 9, 11, 1, 1);
        px(ctx, '#fff6c8', x + 30, 14, 1, 1);
        px(ctx, '#fff6c8', x + 40, 10, 1, 1);
      } else {
        px(ctx, 'rgba(255,255,255,0.8)', x + 6, 13, 10, 3);
        px(ctx, 'rgba(255,255,255,0.8)', x + 9, 11, 5, 2);
      }
      px(ctx, 'rgba(255,255,255,0.25)', x + 2, 9, 3, 16);
      px(ctx, th.trim, x + 23, 8, 2, 18);
      px(ctx, th.trim, x, 16, 3 * T, 1);
      px(ctx, '#e9e4dc', x - 3, 27, 3 * T + 6, 3);
    }
    // quadro branco
    px(ctx, '#8d929c', 14, 7, 48, 24);
    px(ctx, '#f5f6f8', 16, 9, 44, 19);
    const hc = hash(r.key);
    const inks = ['#3b82f6', '#ef4444', '#16a34a', '#a855f7'];
    for (let k = 0; k < 4; k++) px(ctx, inks[(hc >> k) & 3], 19, 12 + k * 4, 10 + ((hc >> (k * 3)) & 15) * 1.6, 1);
    px(ctx, '#f59e0b', 48, 12, 7, 6);
    px(ctx, '#8d929c', 18, 28, 40, 2);
    // relógio
    const ck = 13 * T + 8;
    ctx.fillStyle = th.trim;
    ctx.beginPath();
    ctx.arc(ck, 15, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f8f8f8';
    ctx.beginPath();
    ctx.arc(ck, 15, 5, 0, Math.PI * 2);
    ctx.fill();
    const now = new Date();
    const hand = (frac, len, w) => {
      ctx.strokeStyle = '#222';
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(ck, 15);
      ctx.lineTo(ck + Math.sin(frac * Math.PI * 2) * len, 15 - Math.cos(frac * Math.PI * 2) * len);
      ctx.stroke();
    };
    hand(((now.getHours() % 12) + now.getMinutes() / 60) / 12, 2.6, 1.2);
    hand(now.getMinutes() / 60, 4, 0.8);
    // quadro acima do sofá
    px(ctx, '#3a2f2a', 14 * T + 10, 8, 28, 18);
    px(ctx, hsl(hc % 360, 45, 62), 14 * T + 12, 10, 24, 14);
    px(ctx, hsl((hc >> 8) % 360, 50, 45), 14 * T + 16, 16, 9, 8);
    px(ctx, '#fde68a', 14 * T + 28, 12, 4, 4);
    // sofá
    const sx = 14 * T + 2;
    const sy = 3 * T - 6;
    const sofaH = th.sofa ?? (hc >> 4) % 360;
    const sofaC = hsl(sofaH, 35, 42);
    const sofaL = hsl(sofaH, 35, 52);
    px(ctx, 'rgba(0,0,0,0.2)', sx, sy + 22, 44, 3);
    px(ctx, sofaC, sx, sy, 44, 12);
    px(ctx, sofaL, sx + 1, sy + 1, 42, 3);
    px(ctx, sofaL, sx + 3, sy + 11, 38, 9);
    px(ctx, 'rgba(0,0,0,0.15)', sx + 22, sy + 11, 1, 9);
    px(ctx, sofaC, sx + 3, sy + 18, 38, 4);
    px(ctx, sofaC, sx - 1, sy + 6, 5, 16);
    px(ctx, sofaC, sx + 40, sy + 6, 5, 16);
    // máquina de café
    const cx = 17 * T + 1;
    const cy = 3 * T - 14;
    px(ctx, 'rgba(0,0,0,0.2)', cx, cy + 27, 14, 3);
    px(ctx, '#3d4049', cx, cy, 14, 28);
    px(ctx, '#555a66', cx + 1, cy + 1, 12, 8);
    px(ctx, '#222', cx + 3, cy + 12, 8, 9);
    px(ctx, '#f8f8f8', cx + 5, cy + 16, 4, 4);
    px(ctx, '#ef4444', cx + 10, cy + 4, 2, 2);
    px(ctx, '#4ade80', cx + 2, cy + 4, 2, 2);
    // tapete na área do café
    if (r.H > 9) {
      px(ctx, 'rgba(0,0,0,0.08)', 14 * T + 2, 6 * T + 2, 4 * T - 4, (r.H - 8) * T);
      px(ctx, hsl((hc >> 6) % 360, 18, 46), 14 * T + 4, 6 * T + 4, 4 * T - 8, (r.H - 8) * T - 4);
      px(ctx, hsl((hc >> 6) % 360, 18, 54), 14 * T + 7, 6 * T + 7, 4 * T - 14, (r.H - 8) * T - 10);
    }
    drawPlant(ctx, 0, 3 * T, true);
    drawPlant(ctx, 0, (r.H - 1) * T, false);
    drawPlant(ctx, 17 * T, (r.H - 1) * T, false);
    // paredes laterais e de baixo
    const wallC = '#2c2b36';
    px(ctx, wallC, -4, 0, 4, H + 4);
    px(ctx, wallC, W, 0, 4, H + 4);
    px(ctx, wallC, -4, -4, W + 8, 4);
    px(ctx, wallC, -4, H, r.doorX * T + 4, 4);
    px(ctx, wallC, (r.doorX + 2) * T, H, W - (r.doorX + 2) * T + 4, 4);
    // capacho
    px(ctx, '#6b4f3a', r.doorX * T + 2, H - 7, 28, 6);
    px(ctx, '#7d5d45', r.doorX * T + 4, H - 6, 24, 4);
    ctx.restore();
  }

  const CODE_COLORS = ['#7dd3fc', '#f9a8d4', '#86efac', '#fde68a', '#c4b5fd'];

  function drawDesk(ctx, d, now) {
    const x = d.tx * T;
    const y = d.ty * T;
    const p = d.owner;
    px(ctx, 'rgba(0,0,0,0.2)', x + 1, y + 14, 31, 3);
    px(ctx, '#4f3c2a', x + 2, y + 9, 2, 6);
    px(ctx, '#4f3c2a', x + 28, y + 9, 2, 6);
    px(ctx, '#8b6a4a', x, y - 2, 32, 12);
    px(ctx, '#a47f5b', x, y - 2, 32, 2);
    px(ctx, '#6c5037', x, y + 10, 32, 3);
    // monitor
    px(ctx, '#23262e', x + 6, y - 15, 20, 14);
    px(ctx, '#23262e', x + 14, y - 1, 4, 2);
    px(ctx, '#3a3e48', x + 11, y + 1, 10, 1);
    const sx = x + 7;
    const sy = y - 14;
    const sw = 18;
    const sh = 11;
    const atDesk = p.visible && p.atSeat && !p.cur;
    if (!p.visible) {
      px(ctx, '#0b0d12', sx, sy, sw, sh);
      px(ctx, '#7f1d1d', x + 24, y - 3, 1, 1);
    } else if (atDesk && p.status === 'working') {
      px(ctx, '#141c30', sx, sy, sw, sh);
      const shift = Math.floor(now * 5 + (p.seed % 11));
      for (let i = 0; i < 5; i++) {
        const h = hash(`${p.id}:${shift + i}`);
        const indent = (h & 3) * 2;
        const w = 3 + ((h >> 3) % 10);
        px(ctx, CODE_COLORS[(h >> 7) % CODE_COLORS.length], sx + 1 + indent, sy + 1 + i * 2, Math.min(w, sw - 2 - indent), 1);
      }
      px(ctx, 'rgba(125, 211, 252, 0.12)', x + 2, y - 2, 28, 12);
    } else if (atDesk && p.status === 'calling') {
      const on = Math.floor(now * 2.5) % 2 === 0;
      px(ctx, on ? '#facc15' : '#3b3413', sx, sy, sw, sh);
      px(ctx, on ? '#3b3413' : '#facc15', sx + 8, sy + 2, 2, 5);
      px(ctx, on ? '#3b3413' : '#facc15', sx + 8, sy + 8, 2, 1);
      if (on) px(ctx, 'rgba(250, 204, 21, 0.15)', x + 2, y - 2, 28, 12);
    } else {
      // descanso de tela
      px(ctx, '#1b2f4d', sx, sy, sw, sh);
      const k = now * 0.6 + (p.seed % 13);
      const bx = Math.floor(Math.abs(((k * 7) % 30) - 15));
      const by = Math.floor(Math.abs(((k * 4) % 16) - 8));
      px(ctx, '#60a5fa', sx + clamp(bx, 0, sw - 2), sy + clamp(by, 0, sh - 2), 2, 2);
    }
    // teclado e mouse
    px(ctx, '#d6d9e0', x + 10, y + 4, 12, 3);
    px(ctx, '#b4b8c2', x + 10, y + 6, 12, 1);
    px(ctx, '#d6d9e0', x + 24, y + 4, 2, 3);
    // caneca e papéis, variando por mesa
    if (p.seed & 1) {
      px(ctx, '#f3f4f6', x + 2, y + 1, 4, 4);
      px(ctx, '#6b4f3a', x + 2, y + 1, 4, 1);
    }
    if (p.seed & 2) {
      px(ctx, '#fef3c7', x + 27, y - 1, 4, 5);
      px(ctx, '#fde68a', x + 27, y - 1, 4, 1);
    }
  }

  function drawChairBack(ctx, d) {
    const x = d.seatX;
    const y = d.seatY;
    px(ctx, '#2a2d35', x - 1, y - 1, 2, 3);
    px(ctx, '#2a2d35', x - 4, y + 2, 8, 1);
    px(ctx, '#3c4250', x - 6, y - 8, 12, 7);
    px(ctx, '#4b5263', x - 5, y - 7, 10, 2);
  }

  function drawChairSeat(ctx, d) {
    px(ctx, '#353a46', d.seatX - 6, d.seatY - 11, 12, 4);
  }

  // Preview of a room with a look, for the office form and the office panel.
  // key: the office (cwd); idx: the room's position on the map (for the parts left automatic).
  function preview(canvas, key, idx, look) {
    const room = { key, W: ROOM_W, H: 9, theme: themeFor(idx, look), doorX: 8, ox: 6, oy: 6 };
    canvas.width = ROOM_W * T + 12;
    canvas.height = room.H * T + 12;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const [skyA, skyB, night] = skyColor();
    drawRoom(ctx, room, skyA, skyB, night);
    for (let c = 0; c < DESKS_PER_ROW; c++) {
      const d = { tx: 2 + c * 3, ty: 4 };
      d.seatX = d.tx * T + 16;
      d.seatY = (d.ty + 1) * T + 11;
      d.owner = { id: `preview${c}`, seed: c * 3 + 1, visible: true, atSeat: true, cur: null, status: 'idle' };
      ctx.save();
      ctx.translate(room.ox, room.oy);
      drawChairBack(ctx, d);
      drawDesk(ctx, d, 0);
      drawChairSeat(ctx, d);
      ctx.restore();
    }
  }

  const palette = { walls: WALLS, floors: FLOORS, sofas: SOFAS.map((h) => hsl(h, 35, 47)) };


  return {
    T,
    ROOM_W,
    DESKS_PER_ROW,
    themeFor,
    palette,
    preview,
    hash,
    hsl,
    clamp,
    px,
    skyColor,
    drawPlant,
    drawRoom,
    drawDesk,
    drawChairBack,
    drawChairSeat,
  };
})();
