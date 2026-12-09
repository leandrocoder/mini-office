// Office map extension: every office seen from above, in a pixel-art world. Each office is a room
// with one desk per employee, and the status comes live from the app: who is working types at the
// computer, who is free sometimes gets up for a coffee, the sofa or a chat with a coworker, who is
// calling raises a hand and who is away is not there (walks out and in through the door).
//
// Its icon on the activity bar opens the map on its own screen; the office panel's room and the
// palette (⌘P) open it too. The room art (walls, floor, desks) comes from the app (ext.art.room),
// the same the office panel and the office form use.
MiniOffice.extension((ext) => {
  const Av = ext.art.avatar;
  const { T, ROOM_W, DESKS_PER_ROW, themeFor, hash, hsl, clamp, px, skyColor, drawPlant, drawRoom, drawDesk, drawChairBack, drawChairSeat } = ext.art.room;

  // ---------- Engine (world, people, camera, drawing, input) ----------
  // Engine.init({ root, t, getRooms, onOpen, onAnswer }) binds a screen; then open(), close(),
  // refresh(). getRooms() returns [{ key, name, look, agents: [{ id, name, profession,
  // appearance, status, doing, approval, stuck }] }], status 'working' | 'idle' | 'calling' | 'away'.
  const Engine = (() => {
    const GAP = 64; // corredor entre salas, em px do mundo
    const ROOM_COLS = 3;

    const STATUS_COLORS = { working: '#4ade80', idle: '#60a5fa', calling: '#facc15', away: '#6b7280' };
    const STATUS_ORDER = ['working', 'idle', 'calling', 'away'];

    // ---------- util ----------
    const rand = (a, b) => a + Math.random() * (b - a);
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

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

    // ---------- desenho dinâmico ----------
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
        else return;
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
      el.stuck.textContent = p.stuck ? `⚠️ ${ext.appT(`stuck.title.${p.stuck}`)}` : '';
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
      root.querySelector('.om-card-close').addEventListener('click', () => select(null));
      root.querySelector('.om-open').addEventListener('click', () => selected && opts.onOpen(selected.id));
      // Pedido de aprovação: responde dali mesmo, sem abrir a conversa.
      const answer = async (allow) => {
        if (!selected || !opts.onAnswer) return;
        el.allow.disabled = el.deny.disabled = true;
        const error = await opts.onAnswer(selected.id, allow);
        el.allow.disabled = el.deny.disabled = false;
        el.answerMsg.textContent = error || (allow ? '' : ext.appT('approve.denied'));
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

    // Esc on the screen: closes the card first (true = handled, the screen stays open).
    function escape() {
      if (!selected) return false;
      select(null);
      return true;
    }

    return { init, open, close, focusPerson, refresh, relabel, escape, isOpen: () => isOpen };
  })();

  // ---------- Screen ----------

  const t = ext.t;
  let focusKey = null; // office to center on when the screen opens

  const getRooms = () =>
    ext.offices.list().map((office) => ({
      key: office.cwd,
      name: office.name,
      look: office.look,
      agents: ext.agents.list(office.cwd).map((a) => ({
        id: a.id,
        name: a.name,
        profession: a.profession,
        appearance: a.appearance,
        status: a.status,
        doing: a.doing,
        approval: a.approval,
        stuck: a.stuck,
      })),
    }));

  function markup() {
    const root = document.createElement('div');
    root.className = 'om-root';
    root.innerHTML = `
      <canvas class="om-canvas" tabindex="0"></canvas>
      <div class="om-bar">
        <span class="om-spacer"></span>
        <button class="om-btn om-fit" type="button"></button>
      </div>
      <p class="om-none hint" hidden></p>
      <div class="om-legend"></div>
      <div class="om-card" hidden>
        <button class="om-card-close" type="button">×</button>
        <div class="om-head">
          <div class="om-bust"><img alt="" draggable="false" /></div>
          <div>
            <h3 class="om-name"></h3>
            <div class="om-sub om-prof"></div>
            <div class="om-sub om-office"></div>
          </div>
        </div>
        <div class="om-row"><span class="om-dot om-status-dot"></span><span class="om-status"></span></div>
        <div class="om-doing"></div>
        <div class="om-stuck" hidden></div>
        <div class="om-approve" hidden>
          <span class="om-approve-label"></span>
          <div class="om-approve-buttons">
            <button class="om-btn om-allow" type="button"></button>
            <button class="om-btn om-deny" type="button"></button>
          </div>
          <div class="om-answer-msg hint" hidden></div>
        </div>
        <div class="om-actions">
          <button class="om-btn om-follow" type="button"></button>
          <button class="om-btn om-open" type="button"></button>
        </div>
      </div>`;
    const text = (sel, key) => (root.querySelector(sel).textContent = t(key));
    const appText = (sel, key) => (root.querySelector(sel).textContent = ext.appT(key)); // the app's approval texts
    text('.om-fit', 'map.fit');
    text('.om-none', 'map.none');
    appText('.om-approve-label', 'approve.asking');
    appText('.om-allow', 'approve.allow');
    appText('.om-deny', 'approve.deny');
    text('.om-open', 'map.open');
    root.querySelector('.om-card-close').setAttribute('aria-label', t('map.closeCard'));
    return root;
  }

  ext.view.set({
    title: () => ext.t('map.title'),
    render(body) {
      Engine.close(); // a repaint (language) builds the screen again
      const root = markup();
      body.append(root);
      Engine.init({
        root,
        t,
        getRooms,
        onOpen: (id) => ext.agents.open(id), // the conversation takes the main stage
        onAnswer: (id, allow) => ext.agents.answer(id, allow),
      });
      requestAnimationFrame(() => {
        Engine.open(focusKey);
        focusKey = null;
      });
    },
    keep: () => Engine.isOpen(), // the map draws itself; app changes go through refresh()
    escape: () => Engine.escape(),
    leave() {
      Engine.close();
    },
  });

  // Opens the map, centered on an office if given (the office panel's room).
  function openMap(cwd) {
    if (ext.view.isOpen()) {
      if (cwd) Engine.open(cwd);
      return;
    }
    focusKey = cwd || null;
    ext.view.open();
  }

  ext.offices.setRoomAction(openMap);
  ext.palette.add(() => [{ icon: '🗺', label: ext.t('palette.map'), run: () => (ext.view.isOpen() ? ext.view.close() : openMap()) }]);
  ext.agents.onChange(() => Engine.refresh());
});
