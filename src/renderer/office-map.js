/* global HabblaudAvatar */
// Mapa dos escritórios: todos os escritórios vistos de cima, num mundo de pixel art.
// Cada escritório é uma sala com uma mesa por funcionário, e o status vem do app ao vivo:
// quem está trabalhando digita no computador, quem está livre às vezes levanta para tomar
// café, sentar no sofá ou conversar com um colega, quem está chamando levanta a mão e
// quem está fora não aparece (sai e entra pela porta quando o status muda).
//
// Uso: OfficeMap.init({ root, t, getRooms, onOpen }), depois open(), close(), refresh().
// getRooms() devolve [{ key, name, agents: [{ id, name, profession, appearance, status, doing }] }],
// com status em 'working' | 'idle' | 'calling' | 'away'.
window.OfficeMap = (() => {
  const Av = HabblaudAvatar;
  const T = 16; // tamanho do tile em pixels do mundo
  const DESKS_PER_ROW = 4;
  const ROOM_W = 18;
  const GAP = 64; // corredor entre salas, em px do mundo
  const ROOM_COLS = 3;

  const STATUS_COLORS = { working: '#4ade80', idle: '#60a5fa', calling: '#facc15', away: '#6b7280' };
  const STATUS_ORDER = ['working', 'idle', 'calling', 'away'];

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

  // ---------- util ----------
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  function hash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
    return h >>> 0;
  }
  const hsl = (h, s, l) => `hsl(${h} ${s}% ${l}%)`;

  let opts = null; // { root, t, getRooms, onOpen }
  const t = (key, vars) => opts.t(key, vars);

  // ---------- mundo ----------
  let rooms = [];
  const people = new Map(); // id do agente -> estado de animação (sobrevive a reconstruções)
  let worldW = 0;
  let worldH = 0;
  let layoutSig = '';
  let staticLayer = null;
  let staticAt = 0;

  function newPerson(d) {
    return {
      id: d.id,
      seed: hash(d.id),
      name: d.name,
      profession: d.profession,
      look: '',
      app: null,
      status: d.status,
      live: '',
      room: null,
      desk: null,
      visible: d.status !== 'away',
      x: 0,
      y: 0,
      queue: [],
      cur: null,
      pose: 'sit',
      dir: 'up',
      seated: true,
      atSeat: true,
      bubble: null,
      alpha: 1,
      fade: 0,
      next: performance.now() / 1000 + rand(2, 12),
      doing: '',
      walkPhase: Math.random() * 4,
      placed: false,
    };
  }

  // Monta as salas de novo quando muda quem está em qual escritório. Quem continua na
  // mesma mesa não perde o que estava fazendo.
  function rebuild(data) {
    const seen = new Set();
    rooms = [];
    const list = data.filter((r) => r.agents.length);
    list.forEach((r, idx) => {
      const rows = Math.max(1, Math.ceil(r.agents.length / DESKS_PER_ROW));
      const room = {
        key: r.key,
        name: r.name,
        W: ROOM_W,
        H: 6 + rows * 3,
        theme: themeFor(idx, r.look),
        desks: [],
        agents: [],
        doorX: 8,
        ox: 0,
        oy: 0,
        sofa: [null, null],
      };
      r.agents.forEach((d, i) => {
        const c = i % DESKS_PER_ROW;
        const row = Math.floor(i / DESKS_PER_ROW);
        const desk = { tx: 2 + c * 3, ty: 4 + row * 3 };
        desk.seatX = desk.tx * T + 16;
        desk.seatY = (desk.ty + 1) * T + 11;
        let p = people.get(d.id);
        if (!p) {
          p = newPerson(d);
          people.set(d.id, p);
        }
        const moved = p.room?.key !== room.key || p.desk?.tx !== desk.tx || p.desk?.ty !== desk.ty;
        p.room = room;
        p.desk = desk;
        desk.owner = p;
        if (!p.placed || moved) {
          // Mesa nova (ou primeira vez): já aparece sentado, sem andar pela sala.
          p.placed = true;
          p.x = desk.seatX;
          p.y = desk.seatY;
          p.queue = [];
          p.cur = null;
          p.atSeat = true;
          p.fade = 0;
          p.alpha = 1;
          p.visible = d.status !== 'away';
          p.status = d.status;
        }
        room.desks.push(desk);
        room.agents.push(p);
        seen.add(d.id);
      });
      buildGrid(room);
      rooms.push(room);
    });
    for (const id of [...people.keys()]) if (!seen.has(id)) people.delete(id);

    let y = GAP;
    for (let i = 0; i < rooms.length; i += ROOM_COLS) {
      const rowRooms = rooms.slice(i, i + ROOM_COLS);
      const rowH = Math.max(...rowRooms.map((r) => r.H)) * T;
      rowRooms.forEach((r, c) => {
        r.ox = GAP + c * (ROOM_W * T + GAP);
        r.oy = y + (rowH - r.H * T);
      });
      y += rowH + GAP;
    }
    worldW = GAP + Math.min(ROOM_COLS, Math.max(1, rooms.length)) * (ROOM_W * T + GAP);
    worldH = Math.max(y, GAP * 2);
    staticLayer = null;
    updateNone();
    if (selected && !people.has(selected.id)) select(null);
    if (follow && !people.has(follow.id)) follow = null;
  }

  // Lê o estado do app: refaz o layout se preciso e passa os status novos para cada um.
  function sync() {
    dirty = false;
    const data = opts.getRooms();
    const sig = JSON.stringify(data.filter((r) => r.agents.length).map((r) => [r.key, r.name, r.look || null, r.agents.map((a) => a.id)]));
    const first = !layoutSig;
    if (sig !== layoutSig) {
      layoutSig = sig;
      rebuild(data);
      if (first) Object.assign(cam, fitAll());
    }
    for (const r of data) {
      for (const d of r.agents) {
        const p = people.get(d.id);
        if (!p) continue;
        p.name = d.name;
        p.profession = d.profession;
        p.live = d.doing || '';
        p.approval = !!d.approval;
        p.stuck = d.stuck || null;
        const look = JSON.stringify(d.appearance || null);
        if (p.look !== look) {
          p.look = look;
          p.app = Av.normalizeAppearance(d.appearance);
          for (const k of [...spriteCache.keys()]) if (k.startsWith(`${p.id}|`)) spriteCache.delete(k);
        }
        setStatus(p, d.status);
      }
    }
    refreshUi();
  }

  function buildGrid(room) {
    const { W, H } = room;
    const g = [];
    for (let y = 0; y <= H + 1; y++) {
      g.push([]);
      for (let x = 0; x < W; x++) g[y].push(y >= 3 && y < H);
    }
    for (const d of room.desks) {
      g[d.ty][d.tx] = false;
      g[d.ty][d.tx + 1] = false;
    }
    g[3][17] = false; // máquina de café
    g[3][14] = g[3][15] = g[3][16] = false; // sofá
    g[3][0] = false; // planta
    g[H - 1][0] = false;
    g[H - 1][17] = false;
    g[H][room.doorX] = g[H][room.doorX + 1] = true;
    g[H + 1][room.doorX] = g[H + 1][room.doorX + 1] = true;
    room.grid = g;
  }

  function findPath(room, from, to) {
    const g = room.grid;
    const H = g.length;
    const W = g[0].length;
    const key = (x, y) => y * W + x;
    const prev = new Map();
    const q = [from];
    prev.set(key(from.x, from.y), null);
    while (q.length) {
      const c = q.shift();
      if (c.x === to.x && c.y === to.y) break;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = c.x + dx;
        const ny = c.y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const k = key(nx, ny);
        if (prev.has(k)) continue;
        if (!g[ny][nx] && !(nx === to.x && ny === to.y)) continue;
        prev.set(k, c);
        q.push({ x: nx, y: ny });
      }
    }
    if (!prev.has(key(to.x, to.y))) return [];
    const path = [];
    let c = to;
    while (c) {
      path.unshift(c);
      c = prev.get(key(c.x, c.y));
    }
    return path;
  }

  const tileCenter = (tile) => ({ x: tile.x * T + 8, y: tile.y * T + 11 });
  const tileOf = (p) => ({ x: clamp(Math.floor(p.x / T), 0, ROOM_W - 1), y: clamp(Math.floor(p.y / T), 0, p.room.H + 1) });

  // ---------- comportamento ----------
  function basePose(p) {
    if (p.status === 'working') return { pose: 'type', dir: 'up', seated: true, bubble: null, doing: '' };
    if (p.status === 'calling') return { pose: 'raise_hand', dir: 'up', seated: true, bubble: '!', doing: '' };
    return { pose: 'sit', dir: 'up', seated: true, bubble: null, doing: t('map.doing.waitingTask') };
  }

  const walkTo = (tile, endPx, doing) => ({ type: 'walk', tile, endPx, doing });

  function goSeat(p) {
    const d = p.desk;
    return walkTo({ x: d.tx, y: d.ty + 1 }, { x: d.seatX, y: d.seatY }, t('map.doing.backToDesk'));
  }

  // Só quem está livre levanta da mesa: quem está trabalhando fica digitando.
  function chooseActivity(p) {
    if (p.status !== 'idle') return null;
    const room = p.room;
    const roll = Math.random();
    if (roll < 0.3) return coffee(p);
    if (roll < 0.55) {
      const seat = room.sofa[0] ? (room.sofa[1] ? -1 : 1) : 0;
      if (seat >= 0) return sofa(p, seat);
    }
    if (roll < 0.82) {
      const mates = room.agents.filter((o) => o !== p && o.visible && o.atSeat);
      if (mates.length) return visit(p, pick(mates));
    }
    return [{ type: 'pose', pose: 'stretch', dir: 'down', seated: false, dur: 2.2, doing: t('map.doing.stretching') }];
  }

  function coffee(p) {
    return [
      walkTo({ x: 17, y: 4 }, null, t('map.doing.goingCoffee')),
      { type: 'pose', pose: 'use', dir: 'up', seated: false, dur: 2.5, doing: t('map.doing.makingCoffee') },
      { type: 'pose', pose: 'drink', dir: 'down', seated: false, dur: 3, doing: t('map.doing.drinkingCoffee') },
      goSeat(p),
      { type: 'pose', pose: 'drink', dir: 'up', seated: true, dur: 4, doing: t('map.doing.drinkingAtDesk') },
    ];
  }

  function sofa(p, seat) {
    const sx = 14 * T + (seat === 0 ? 14 : 34);
    return [
      walkTo({ x: seat === 0 ? 14 : 16, y: 4 }, { x: sx, y: 3 * T + 9 }, t('map.doing.goingSofa')),
      { type: 'sofa', seat, pose: 'sit', dir: 'down', seated: true, dur: rand(6, 11), doing: t('map.doing.resting') },
      goSeat(p),
    ];
  }

  function visit(p, mate) {
    const d = mate.desk;
    return [
      walkTo({ x: d.tx + (Math.random() < 0.5 ? 0 : 1), y: d.ty + 2 }, null, t('map.doing.goingTalk', { name: mate.name })),
      {
        type: 'pose',
        pose: 'talk',
        dir: 'up',
        seated: false,
        dur: rand(3.5, 6),
        bubble: '…',
        doing: t('map.doing.talking', { name: mate.name }),
      },
      goSeat(p),
    ];
  }

  function setStatus(p, status) {
    if (p.status === status) return;
    p.status = status;
    releaseSofa(p);
    if (status === 'away') {
      if (!p.visible) return;
      p.queue = [walkTo({ x: p.room.doorX, y: p.room.H + 1 }, null, t('map.doing.leaving')), { type: 'leave' }];
      p.cur = null;
      p.atSeat = false;
      return;
    }
    if (!p.visible) {
      // Chega pela porta, vindo do corredor.
      p.visible = true;
      p.alpha = 0;
      p.fade = 1;
      p.x = (p.room.doorX + (Math.random() < 0.5 ? 0 : 1)) * T + 8;
      p.y = (p.room.H + 1) * T + 11;
      p.atSeat = false;
      p.queue = [{ ...goSeat(p), doing: t('map.doing.arriving') }];
      p.cur = null;
      return;
    }
    if (p.fade < 0) p.fade = 1; // estava saindo e voltou: desiste de sair
    if (!p.atSeat || p.cur) {
      p.queue = [goSeat(p)];
      p.cur = null;
    }
    if (p.atSeat) applyPose(p, basePose(p));
  }

  function releaseSofa(p) {
    const s = p.room?.sofa;
    if (!s) return;
    if (s[0] === p) s[0] = null;
    if (s[1] === p) s[1] = null;
  }

  function applyPose(p, pose) {
    p.pose = pose.pose;
    p.dir = pose.dir;
    p.seated = !!pose.seated;
    p.bubble = pose.bubble || null;
    p.doing = pose.doing || '';
  }

  function startStep(p, step, now) {
    p.cur = step;
    step.start = now;
    p.atSeat = false;
    if (step.type === 'walk') {
      const path = findPath(p.room, tileOf(p), step.tile);
      step.points = path.slice(1).map(tileCenter);
      if (step.endPx) step.points.push(step.endPx);
      p.seated = false;
      p.bubble = null;
      p.doing = step.doing || '';
    } else if (step.type === 'pose' || step.type === 'sofa') {
      if (step.type === 'sofa') p.room.sofa[step.seat] = p;
      applyPose(p, step);
    } else if (step.type === 'leave') {
      p.fade = -1;
    }
  }

  function update(p, now, dt) {
    if (!p.visible) return;
    if (p.fade) {
      p.alpha = clamp(p.alpha + p.fade * dt * 2.5, 0, 1);
      if (p.fade > 0 && p.alpha >= 1) p.fade = 0;
      if (p.fade < 0 && p.alpha <= 0) {
        p.fade = 0;
        p.visible = false;
        p.cur = null;
        p.queue = [];
        p.x = p.desk.seatX;
        p.y = p.desk.seatY;
        p.atSeat = true;
        return;
      }
    }

    if (!p.cur && p.queue.length) startStep(p, p.queue.shift(), now);

    const step = p.cur;
    if (!step) {
      // Na mesa: pose de base e, de vez em quando, uma atividade.
      const sitting = Math.abs(p.x - p.desk.seatX) < 1 && Math.abs(p.y - p.desk.seatY) < 1;
      if (!sitting) {
        p.queue.push(goSeat(p));
        return;
      }
      p.atSeat = true;
      applyPose(p, basePose(p));
      if (now > p.next) {
        p.next = now + rand(7, 18);
        const act = chooseActivity(p);
        if (act) p.queue.push(...act);
      }
      return;
    }

    if (step.type === 'walk') {
      let budget = 42 * dt;
      while (budget > 0 && step.points.length) {
        const pt = step.points[0];
        const dx = pt.x - p.x;
        const dy = pt.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (Math.abs(dx) > Math.abs(dy)) p.dir = dx > 0 ? 'right' : 'left';
        else if (dist > 0.01) p.dir = dy > 0 ? 'down' : 'up';
        if (dist <= budget) {
          p.x = pt.x;
          p.y = pt.y;
          budget -= dist;
          step.points.shift();
        } else {
          p.x += (dx / dist) * budget;
          p.y += (dy / dist) * budget;
          budget = 0;
        }
      }
      p.pose = 'walk';
      p.walkPhase += dt * 8;
      if (!step.points.length) p.cur = null;
      return;
    }

    if ((step.type === 'pose' || step.type === 'sofa') && now - step.start >= step.dur) {
      if (step.type === 'sofa') releaseSofa(p);
      p.cur = null;
      p.bubble = null;
    }
  }

  // ---------- sprites ----------
  const spriteCache = new Map();
  function sprite(p, pose, dir, frame, seated) {
    const key = `${p.id}|${pose}|${dir}|${frame}|${seated ? 1 : 0}`;
    let s = spriteCache.get(key);
    if (s) return s;
    const r = Av.renderCharacter({ appearance: p.app, pose, dir, frame, seated });
    const c = document.createElement('canvas');
    c.width = r.buf.w;
    c.height = r.buf.h;
    c.getContext('2d').putImageData(new ImageData(r.buf.data, r.buf.w, r.buf.h), 0, 0);
    s = { c, ax: r.ax, ay: r.ay };
    spriteCache.set(key, s);
    return s;
  }

  function frameFor(p, now) {
    if (p.pose === 'walk') return Math.floor(p.walkPhase) % 4;
    if (p.pose === 'type') return Math.floor(now * 7 + (p.seed % 7)) % 4;
    if (p.pose === 'talk') return Math.floor(now * 4) % 2;
    return Math.floor(now * 1.3 + (p.seed % 5) * 0.37) % 2;
  }

  // ---------- desenho estático (chão, paredes, móveis encostados) ----------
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

  function renderStatic() {
    const c = document.createElement('canvas');
    c.width = worldW;
    c.height = worldH;
    const ctx = c.getContext('2d');
    for (let y = 0; y < worldH; y += T) {
      for (let x = 0; x < worldW; x += T) {
        px(ctx, ((x + y) / T) % 2 ? '#c9c5bd' : '#d1cdc5', x, y, T, T);
        px(ctx, '#bdb9b1', x, y, T, 1);
        px(ctx, '#bdb9b1', x, y, 1, T);
      }
    }
    for (const r of rooms) drawPlant(ctx, r.ox + r.W * T + 24, r.oy + r.H * T - 20, true);
    const [skyA, skyB, night] = skyColor();
    for (const r of rooms) drawRoom(ctx, r, skyA, skyB, night);
    return c;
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

  // ---------- desenho dinâmico ----------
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

  function drawBubble(ctx, x, y, kind, now) {
    y += Math.round(Math.sin(now * 6) * 1.2);
    px(ctx, '#1f2330', x - 6, y - 10, 13, 11);
    px(ctx, '#ffffff', x - 5, y - 9, 11, 9);
    px(ctx, '#ffffff', x - 1, y - 1, 3, 2);
    px(ctx, '#1f2330', x - 1, y + 1, 3, 1);
    if (kind === '!') {
      px(ctx, '#dc2626', x, y - 8, 2, 4);
      px(ctx, '#dc2626', x, y - 3, 2, 1);
    } else if (kind === 'stuck') {
      // Travado: balão amarelo com "!" escuro.
      px(ctx, '#facc15', x - 5, y - 9, 11, 9);
      px(ctx, '#facc15', x - 1, y - 1, 3, 2);
      px(ctx, '#78350f', x, y - 8, 2, 4);
      px(ctx, '#78350f', x, y - 3, 2, 1);
    } else {
      const k = Math.floor(now * 3) % 4;
      for (let i = 0; i < 3; i++) px(ctx, i < k ? '#374151' : '#c7cbd3', x - 3 + i * 3, y - 5, 2, 2);
    }
  }

  // ---------- câmera e canvas ----------
  let el = {};
  let ctx = null;
  let dpr = 1;
  let vw = 0;
  let vh = 0;
  const cam = { x: 0, y: 0, s: 1 };
  let target = null;
  let follow = null;
  let hovered = null;
  let selected = null;
  let last = 0;
  let raf = 0;
  let isOpen = false;
  let dirty = true;
  let lastSync = 0;

  function resize() {
    dpr = window.devicePixelRatio || 1;
    vw = el.canvas.clientWidth;
    vh = el.canvas.clientHeight;
    el.canvas.width = Math.round(vw * dpr);
    el.canvas.height = Math.round(vh * dpr);
  }

  function fitRect(x, y, w, h, pad = 1.08, topPad = 56) {
    const s = Math.min(vw / (w * pad), (vh - topPad) / (h * pad));
    return { x: x + w / 2, y: y + h / 2 - topPad / 2 / s, s: clamp(s, 0.2, 8) };
  }
  const fitAll = () => fitRect(0, 0, worldW, worldH, 1.02);
  const fitRoom = (r) => fitRect(r.ox - 8, r.oy - 40, r.W * T + 16, r.H * T + 56, 1.05);

  const toWorld = (sx, sy) => ({ x: (sx - vw / 2) / cam.s + cam.x, y: (sy - vh / 2) / cam.s + cam.y });
  const toScreen = (wx, wy) => ({ x: (wx - cam.x) * cam.s + vw / 2, y: (wy - cam.y) * cam.s + vh / 2 });

  function frame() {
    raf = 0;
    if (!isOpen) return;
    const now = performance.now() / 1000;
    const dt = Math.min(0.05, now - last);
    last = now;
    // Os eventos do app marcam dirty; a cada segundo relê de qualquer jeito (nome de escritório etc.).
    if (dirty || now - lastSync > 1) {
      lastSync = now;
      sync();
    }
    if (!staticLayer || Date.now() - staticAt > 60000) {
      staticLayer = renderStatic();
      staticAt = Date.now();
    }
    if (vw !== el.canvas.clientWidth || vh !== el.canvas.clientHeight) resize();
    for (const p of people.values()) if (p.room) update(p, now, dt);

    if (follow && follow.visible) {
      target = { x: follow.room.ox + follow.x, y: follow.room.oy + follow.y - 12, s: Math.max(cam.s, 3.5) };
    }
    if (target) {
      const k = 1 - Math.pow(0.0015, dt);
      cam.x += (target.x - cam.x) * k;
      cam.y += (target.y - cam.y) * k;
      cam.s += (target.s - cam.s) * k;
      if (!follow && Math.abs(target.s - cam.s) < 0.002 && Math.hypot(target.x - cam.x, target.y - cam.y) < 0.3) target = null;
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#171a22';
    ctx.fillRect(0, 0, el.canvas.width, el.canvas.height);
    const s = cam.s * dpr;
    ctx.setTransform(s, 0, 0, s, (vw / 2 - cam.x * cam.s) * dpr, (vh / 2 - cam.y * cam.s) * dpr);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(staticLayer, 0, 0);

    const bubbles = [];
    for (const r of rooms) {
      const items = [];
      for (const d of r.desks) {
        const o = d.owner;
        items.push({ y: d.ty * T + 13, draw: () => drawDesk(ctx, d, now) });
        const occupied = o.visible && o.atSeat && !o.cur;
        const seatedHere = o.visible && o.seated && Math.abs(o.x - d.seatX) < 1 && Math.abs(o.y - d.seatY) < 1;
        items.push({ y: d.seatY - 12, draw: () => drawChairSeat(ctx, d) });
        items.push({ y: d.seatY + (seatedHere || occupied ? 0.5 : -0.5), draw: () => drawChairBack(ctx, d) });
      }
      for (const p of r.agents) {
        if (!p.visible) continue;
        items.push({ y: p.y, draw: () => drawPerson(p, now) });
        if (p.bubble || p.stuck) bubbles.push(p);
      }
      items.sort((a, b) => a.y - b.y);
      ctx.save();
      ctx.translate(r.ox, r.oy);
      for (const it of items) it.draw();
      ctx.restore();
    }
    for (const p of bubbles) {
      const top = p.seated ? 27 : 32;
      drawBubble(ctx, p.room.ox + p.x + 7, p.room.oy + p.y - top, p.stuck && p.bubble !== '!' ? 'stuck' : p.bubble, now);
    }

    drawLabels(now);
    raf = requestAnimationFrame(frame);
  }

  function drawPerson(p, now) {
    const sp = sprite(p, p.pose, p.dir, frameFor(p, now), p.seated);
    if (!p.seated) {
      ctx.globalAlpha = 0.22 * p.alpha;
      ctx.fillStyle = '#000';
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 1, 7, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = p.alpha;
    ctx.drawImage(sp.c, Math.round(p.x - sp.ax), Math.round(p.y - sp.ay));
    if (p === selected || p === hovered) {
      ctx.globalAlpha = 0.9 * p.alpha;
      ctx.strokeStyle = p === selected ? '#fde047' : 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 1 / cam.s;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + 1, 8, 3, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  function drawLabels(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textBaseline = 'middle';
    const fs = clamp(cam.s * 9, 11, 20);
    for (const r of rooms) {
      const p = toScreen(r.ox, r.oy - 4);
      const present = r.agents.filter((a) => a.status !== 'away').length;
      const calling = r.agents.some((a) => a.visible && a.status === 'calling');
      const sub = t('map.inOffice', { n: present, total: r.agents.length });
      ctx.font = `650 ${fs}px system-ui, -apple-system, sans-serif`;
      const tw = ctx.measureText(r.name).width;
      ctx.font = `500 ${fs * 0.72}px system-ui, -apple-system, sans-serif`;
      const sw = ctx.measureText(sub).width;
      const w = tw + sw + fs * 2.4 + (calling ? fs * 0.9 : 0);
      const h = fs * 1.7;
      ctx.fillStyle = 'rgba(23, 26, 34, 0.82)';
      roundRect(p.x, p.y - h - 4, w, h, 6);
      ctx.fill();
      ctx.fillStyle = r.theme.wall;
      ctx.fillRect(p.x + fs * 0.5, p.y - h / 2 - 4 - fs * 0.3, fs * 0.6, fs * 0.6);
      ctx.font = `650 ${fs}px system-ui, -apple-system, sans-serif`;
      ctx.fillStyle = '#eef0f5';
      ctx.fillText(r.name, p.x + fs * 1.4, p.y - h / 2 - 4);
      ctx.font = `500 ${fs * 0.72}px system-ui, -apple-system, sans-serif`;
      ctx.fillStyle = '#9aa1b2';
      ctx.fillText(sub, p.x + fs * 1.4 + tw + fs * 0.5, p.y - h / 2 - 4);
      if (calling) {
        ctx.fillStyle = `rgba(250, 204, 21, ${0.6 + 0.4 * Math.sin(now * 6)})`;
        ctx.beginPath();
        ctx.arc(p.x + tw + sw + fs * 2.4 + fs * 0.25, p.y - h / 2 - 4, fs * 0.28, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // nome dos funcionários quando o zoom permite, ou no hover
    const showAll = cam.s >= 2.6;
    ctx.font = `600 ${clamp(cam.s * 3.2, 10, 13)}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    for (const p of people.values()) {
      if (!p.visible || !p.room) continue;
      if (!showAll && p !== hovered && p !== selected) continue;
      const s = toScreen(p.room.ox + p.x, p.room.oy + p.y + 4);
      const w = ctx.measureText(p.name).width + 12;
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = 'rgba(17, 19, 26, 0.78)';
      roundRect(s.x - w / 2, s.y, w, 16, 8);
      ctx.fill();
      ctx.fillStyle = STATUS_COLORS[p.status];
      ctx.fillRect(s.x - w / 2 + 4, s.y + 7, 3, 3);
      ctx.fillStyle = '#f1f3f8';
      ctx.fillText(p.name, s.x + 2, s.y + 8);
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = 'left';
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ---------- interação ----------
  // Coordenadas do mouse relativas ao canvas (ele não ocupa a janela toda).
  function local(e) {
    const b = el.canvas.getBoundingClientRect();
    return { x: e.clientX - b.left, y: e.clientY - b.top };
  }

  function personAt(sx, sy) {
    const w = toWorld(sx, sy);
    let best = null;
    for (const p of people.values()) {
      if (!p.visible || !p.room) continue;
      const lx = w.x - p.room.ox;
      const ly = w.y - p.room.oy;
      const top = p.seated ? 26 : 31;
      if (lx >= p.x - 8 && lx <= p.x + 8 && ly >= p.y - top && ly <= p.y + 2 && (!best || p.y > best.y)) best = p;
    }
    return best;
  }

  function roomAt(sx, sy) {
    const w = toWorld(sx, sy);
    return rooms.find((r) => w.x >= r.ox && w.x <= r.ox + r.W * T && w.y >= r.oy - 40 && w.y <= r.oy + r.H * T);
  }

  function bindCanvas() {
    const canvas = el.canvas;
    let drag = null;
    canvas.addEventListener('pointerdown', (e) => {
      const m = local(e);
      drag = { x: m.x, y: m.y, cx: cam.x, cy: cam.y, moved: false };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      const m = local(e);
      if (drag) {
        const dx = m.x - drag.x;
        const dy = m.y - drag.y;
        if (Math.hypot(dx, dy) > 4) {
          drag.moved = true;
          canvas.classList.add('dragging');
          target = null;
          follow = null;
          updateFollowBtn();
        }
        if (drag.moved) {
          cam.x = drag.cx - dx / cam.s;
          cam.y = drag.cy - dy / cam.s;
        }
        return;
      }
      hovered = personAt(m.x, m.y);
      canvas.classList.toggle('pointing', !!hovered);
    });
    canvas.addEventListener('pointerleave', () => {
      hovered = null;
    });
    canvas.addEventListener('pointerup', (e) => {
      canvas.classList.remove('dragging');
      if (drag && !drag.moved) {
        const m = local(e);
        const p = personAt(m.x, m.y);
        if (p) select(p);
        else {
          const r = roomAt(m.x, m.y);
          if (r && cam.s < fitRoom(r).s * 0.8) {
            target = fitRoom(r);
          } else select(null);
        }
      }
      drag = null;
    });
    canvas.addEventListener('dblclick', (e) => {
      const m = local(e);
      const p = personAt(m.x, m.y);
      if (p) return opts.onOpen(p.id);
      const w = toWorld(m.x, m.y);
      target = { x: w.x, y: w.y, s: clamp(cam.s * 2, 0.4, 8) };
    });
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        target = null;
        const m = local(e);
        const before = toWorld(m.x, m.y);
        const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
        cam.s = clamp(cam.s * factor, fitAll().s * 0.7, 8);
        const after = toWorld(m.x, m.y);
        cam.x += before.x - after.x;
        cam.y += before.y - after.y;
      },
      { passive: false },
    );
    el.root.addEventListener('keydown', (e) => {
      if (e.target.closest('button') && (e.key === 'Enter' || e.key === ' ')) return;
      if (e.key === '0') goAll();
      else if (e.key === '+' || e.key === '=') target = { x: cam.x, y: cam.y, s: clamp(cam.s * 1.5, 0.4, 8) };
      else if (e.key === '-') target = { x: cam.x, y: cam.y, s: clamp(cam.s / 1.5, fitAll().s * 0.7, 8) };
      else if (e.key === 'Escape') {
        if (selected) select(null);
        else close();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  // ---------- card e barra ----------
  function select(p) {
    selected = p;
    if (!p) {
      el.card.hidden = true;
      follow = null;
      updateFollowBtn();
      return;
    }
    el.card.hidden = false;
    el.answerMsg.hidden = true;
    refreshCard();
    updateFollowBtn();
  }

  function refreshCard() {
    if (!selected) return;
    const p = selected;
    const look = p.look;
    if (el.bust.dataset.look !== `${p.id}|${look}`) {
      el.bust.dataset.look = `${p.id}|${look}`;
      el.bust.src = Av.bustCanvas(p.app, 3).toDataURL();
    }
    el.name.textContent = p.name;
    el.prof.textContent = p.profession || t('map.noProfession');
    el.office.textContent = p.room?.name || '';
    el.dot.style.background = STATUS_COLORS[p.status];
    el.status.textContent = t(`map.status.${p.status}`);
    // Trabalhando ou chamando: a frase real do app. Livre: o que a animação está fazendo.
    let doing;
    if (p.status === 'away') doing = t('map.notIn');
    else if (p.status === 'idle') doing = p.doing || p.live;
    else doing = p.live || p.doing;
    el.doing.textContent = doing || '';
    el.approve.hidden = !p.approval;
    el.stuck.hidden = !p.stuck;
    el.stuck.textContent = p.stuck ? `⚠️ ${t(`stuck.title.${p.stuck}`)}` : '';
  }

  function updateFollowBtn() {
    const on = !!follow && follow === selected;
    el.follow.classList.toggle('on', on);
    el.follow.textContent = t(on ? 'map.following' : 'map.follow');
  }

  function updateNone() {
    el.none.hidden = rooms.length > 0;
  }

  function goAll() {
    follow = null;
    target = fitAll();
    updateFollowBtn();
  }

  function refreshUi() {
    const counts = { working: 0, idle: 0, calling: 0, away: 0 };
    for (const p of people.values()) counts[p.status]++;
    el.legend.textContent = '';
    for (const k of STATUS_ORDER) {
      const span = document.createElement('span');
      const dot = document.createElement('span');
      dot.className = 'om-dot';
      dot.style.background = STATUS_COLORS[k];
      const b = document.createElement('b');
      b.textContent = counts[k];
      span.append(dot, document.createTextNode(`${t(`map.status.${k}`)} `), b);
      el.legend.appendChild(span);
    }
    refreshCard();
  }

  // ---------- API ----------
  function init(o) {
    opts = o;
    const root = o.root;
    el = {
      root,
      canvas: root.querySelector('.om-canvas'),
      legend: root.querySelector('.om-legend'),
      none: root.querySelector('.om-none'),
      card: root.querySelector('.om-card'),
      bust: root.querySelector('.om-bust img'),
      name: root.querySelector('.om-name'),
      prof: root.querySelector('.om-prof'),
      office: root.querySelector('.om-office'),
      dot: root.querySelector('.om-status-dot'),
      status: root.querySelector('.om-status'),
      doing: root.querySelector('.om-doing'),
      follow: root.querySelector('.om-follow'),
      approve: root.querySelector('.om-approve'),
      allow: root.querySelector('.om-allow'),
      deny: root.querySelector('.om-deny'),
      answerMsg: root.querySelector('.om-answer-msg'),
      stuck: root.querySelector('.om-stuck'),
    };
    ctx = el.canvas.getContext('2d');
    bindCanvas();
    root.querySelector('.om-fit').addEventListener('click', goAll);
    root.querySelector('.om-close').addEventListener('click', close);
    root.querySelector('.om-card-close').addEventListener('click', () => select(null));
    root.querySelector('.om-open').addEventListener('click', () => selected && opts.onOpen(selected.id));
    // Pedido de aprovação: responde dali mesmo, sem abrir a conversa.
    const answer = async (allow) => {
      if (!selected || !opts.onAnswer) return;
      el.allow.disabled = el.deny.disabled = true;
      const error = await opts.onAnswer(selected.id, allow);
      el.allow.disabled = el.deny.disabled = false;
      el.answerMsg.textContent = error || (allow ? '' : t('approve.denied'));
      el.answerMsg.hidden = !el.answerMsg.textContent;
    };
    el.allow.addEventListener('click', () => answer(true));
    el.deny.addEventListener('click', () => answer(false));
    el.follow.addEventListener('click', () => {
      if (!selected) return;
      if (follow === selected) {
        follow = null;
        target = null;
      } else if (selected.visible) follow = selected;
      updateFollowBtn();
    });
  }

  // focusKey: escritório para centralizar (a câmera sai da vista geral e chega nele).
  function open(focusKey) {
    if (isOpen) return focusRoom(focusKey);
    isOpen = true;
    el.root.classList.remove('hidden');
    resize();
    staticLayer = null;
    dirty = true;
    const wasEmpty = !layoutSig;
    sync();
    if (!wasEmpty) Object.assign(cam, fitAll());
    focusRoom(focusKey);
    updateFollowBtn();
    last = performance.now() / 1000;
    el.canvas.focus();
    opts.onToggle?.(true);
    if (!raf) raf = requestAnimationFrame(frame);
  }

  function focusRoom(key) {
    const r = key && rooms.find((x) => x.key === key);
    if (!r) return;
    follow = null;
    target = fitRoom(r);
    updateFollowBtn();
  }

  // Clique no funcionário na lista: a câmera desliza até ele. Fora do escritório (não aparece
  // no mapa), vai até a sala dele.
  function focusPerson(id) {
    if (!isOpen) return;
    const p = people.get(id);
    if (!p?.room) return;
    follow = null;
    target = p.visible
      ? { x: p.room.ox + p.x, y: p.room.oy + p.y - 12, s: Math.max(cam.s, 3.5) }
      : fitRoom(p.room);
    updateFollowBtn();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;
    el.root.classList.add('hidden');
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    hovered = null;
    follow = null;
    target = null;
    opts.onToggle?.(false);
  }

  // O app avisa que algo mudou (status, aparência, escritório): relê no próximo quadro.
  function refresh() {
    dirty = true;
  }

  // Textos fixos da tela, quando o idioma muda.
  function relabel() {
    if (!opts) return;
    updateFollowBtn();
    for (const p of people.values()) if (p.atSeat && !p.cur) applyPose(p, basePose(p));
    if (isOpen) refreshUi();
  }

  // Prévia de uma sala com o visual escolhido, para o formulário do escritório.
  // idx é a posição da sala no mapa (para o que ficar automático).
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

  // Índice do tema automático de cada escritório: a ordem das salas com gente no mapa.
  function autoIndex(key) {
    const list = (opts?.getRooms() || []).filter((r) => r.agents.length);
    const i = list.findIndex((r) => r.key === key);
    return i < 0 ? list.length : i;
  }

  const palette = { walls: WALLS, floors: FLOORS, sofas: SOFAS.map((h) => hsl(h, 35, 47)) };

  return { init, open, close, focusPerson, refresh, relabel, preview, autoIndex, palette, isOpen: () => isOpen };
})();
