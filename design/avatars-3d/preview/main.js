// Test bench: the kit in the same engine as the office map, with the map's furniture at its real size.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createKit } from '../runtime/avatar.js';
import kitFile from '../dist/kit.glb';
import larissa from '../larissa/look.json';
import marcelinho from '../marcelinho/look.json';

const LOOKS = { larissa, marcelinho };
const LABELS = {
  stand: 'Parado', walk: 'Andar', sit: 'Sentar', type: 'Digitar', raise_hand: 'Levantar a mão', raise_hand_seated: 'Levantar a mão (sentado)',
  talk: 'Conversar', drink: 'Beber', drink_seated: 'Beber (sentado)', use: 'Usar a cafeteira', stretch: 'Espreguiçar',
  hairStyle: 'Cabelo', topStyle: 'Parte de cima', bottomStyle: 'Parte de baixo', accessory: 'Acessório', none: 'Nenhum', bob: 'Chanel', short: 'Curto',
  tshirt: 'Camiseta', skirt: 'Saia', pants: 'Calça', beanie: 'Gorro', skin: 'Pele', hair: 'Cabelo', top: 'Camiseta', topAccent: 'Detalhe',
  bottom: 'Parte de baixo', facialHair: 'Barba', buzz: 'Raspado', spiky: 'Espetado', side_part: 'Repartido', curly: 'Cacheado', afro: 'Black power',
  long: 'Longo', ponytail: 'Rabo de cavalo', bun: 'Coque', pigtails: 'Maria-chiquinha', mohawk: 'Moicano', bald: 'Careca', wavy: 'Ondulado',
  saiyan: 'Saiyajin', hoodie: 'Moletom', shirt_tie: 'Camisa e gravata', sweater: 'Suéter', jacket: 'Jaqueta', blouse: 'Blusa', polo: 'Polo',
  shorts: 'Short', glasses: 'Óculos', sunglasses: 'Óculos escuros', headphones: 'Fones', cap: 'Boné', earrings: 'Brincos', bow: 'Laço',
  stubble: 'Por fazer', beard: 'Barba', mustache: 'Bigode', goatee: 'Cavanhaque', shoes: 'Sapatos', accessoryColor: 'Acessório', eyes: 'Olhos',
};
const q = new URLSearchParams(location.hash.slice(1));
const $ = (id) => document.getElementById(id);

const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true, preserveDrawingBuffer: true });
const scene = new THREE.Scene();
scene.background = new THREE.Color('#cfdbe2');
scene.add(new THREE.HemisphereLight('#ffffff', '#8a8273', 2));
const sun = new THREE.DirectionalLight('#ffffff', 1.6);
sun.position.set(-0.45, 1, 0.75);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 500);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 1.4, 0);

const set = new THREE.Group();
scene.add(set);
// Same calls as box() in the map, in world units (10 = 1 here).
const box = (color, x0, y0, z0, x1, y1, z1) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry((x1 - x0) / 10, (y1 - y0) / 10, (z1 - z0) / 10), new THREE.MeshLambertMaterial({ color }));
  m.position.set((x0 + x1) / 20, (y0 + y1) / 20, (z0 + z1) / 20);
  set.add(m);
};
const floor = () => {
  for (let i = -3; i < 3; i++) for (let j = -3; j < 3; j++) box((i + j) % 2 ? '#c99d6d' : '#c19363', i * 16, -1, j * 16, i * 16 + 16, 0, j * 16 + 16);
};
// z = 0 is where the avatar stands; each scene puts the furniture around it.
const SETS = {
  desk() {
    // Looking away from the viewer in the map (dir 'up'); here the desk is turned so we see the face.
    const z = -19.5, f = (a, b) => [-(z + b), -(z + a)]; // map z -> mirrored
    const b = (c, x0, y0, z0, x1, y1, z1) => { const [a, d] = f(z0, z1); box(c, x0 - 16, y0, a, x1 - 16, y1, d); };
    for (const [x, zz] of [[2, 0], [28, 0], [2, 9], [28, 9]]) b('#4f3c2a', x, 0, zz, x + 2, 11, zz + 2);
    b('#a47f5b', 0, 11, -2, 32, 13, 12);
    if (!$('hide').checked) b('#23262e', 6, 15, -0.5, 26, 29, 1.5);
    b('#23262e', 14, 13, 0, 18, 16, 2);
    b('#d6d9e0', 10, 13, 8, 22, 13.8, 11);
    b('#2a2d35', 11, 0, 22, 21, 1, 24);
    b('#2a2d35', 15, 1, 22, 17, 6, 24);
    b('#353a46', 10, 6, 18, 22, 8, 28);
    b('#3c4250', 10, 8, 28, 22, 14, 30);
  },
  sofa() {
    const z = -13;
    box('#59728b', -22, 0, z, 22, 7, z + 16);
    box('#6f8aa5', -19, 7, z + 5, 19, 9, z + 16);
    box('#59728b', -22, 7, z, 22, 21, z + 5);
    box('#59728b', -24, 0, z, -19, 13, z + 16);
    box('#59728b', 19, 0, z, 24, 13, z + 16);
  },
  coffee() {
    box('#3d4049', -5, 0, 8, 9, 28, 18);
    box('#222222', -2, 6, 7.5, 6, 16, 8);
    box('#ef4444', 5, 23, 7.2, 7, 25, 8);
  },
};
const SET_OF = { type: 'desk', raise_hand_seated: 'desk', drink_seated: 'desk', sit: 'sofa', use: 'coffee' };

let kit, avatar, look, clip;
let walked = 0;

function dress() {
  avatar?.dispose();
  avatar = kit.avatar(look);
  scene.add(avatar.object);
  avatar.play(clip, { fade: 0 });
}
function stage() {
  for (const m of [...set.children]) { m.geometry.dispose(); m.material.dispose(); set.remove(m); }
  floor();
  SETS[SET_OF[clip]]?.();
  // The sofa seat is 1 world unit higher than the chair the clips are made for.
  avatar.object.position.y = clip === 'sit' ? 0.1 : 0;
}
function choose(name) {
  clip = name;
  avatar.play(clip);
  stage();
  for (const b of $('clips').children) b.setAttribute('aria-pressed', b.dataset.clip === clip);
}
function form() {
  const el = $('look');
  el.textContent = '';
  for (const key of ['hairStyle', 'facialHair', 'topStyle', 'bottomStyle', 'accessory']) {
    const l = document.createElement('label');
    const s = document.createElement('select');
    for (const v of [...(['accessory', 'facialHair'].includes(key) ? ['none'] : []), ...kit.styles(key)]) s.add(new Option(LABELS[v] || v, v, false, look[key] === v));
    s.onchange = () => { look[key] = s.value; dress(); stage(); };
    l.append(LABELS[key], s);
    el.append(l);
  }
  for (const key of ['skin', 'hair', 'eyes', 'top', 'topAccent', 'bottom', 'shoes', 'accessoryColor']) {
    const l = document.createElement('label');
    const i = document.createElement('input');
    i.type = 'color';
    i.value = look[key];
    i.onchange = () => { look[key] = i.value; dress(); stage(); };
    l.append(LABELS[key], i);
    el.append(l);
  }
}

function size() {
  const w = $('view').clientWidth, h = $('view').clientHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
function look_from(yaw, pitch, dist) {
  camera.position.set(Math.sin(yaw) * Math.cos(pitch) * dist, 1.4 + Math.sin(pitch) * dist, Math.cos(yaw) * Math.cos(pitch) * dist);
  controls.update();
}

function gallery() {
  // #gallery=[{...look}, ...]&yaws=0,40,90,180&w=200: one row per look, for checking the pieces.
  const looks = JSON.parse(q.get('gallery')), yaws = (q.get('yaws') || '0,40,90,180').split(',').map(Number);
  const w = +q.get('w') || 200, h = Math.round(w * (+q.get('ratio') || 1.15)), per = +q.get('per') || 1;
  const out = document.createElement('canvas');
  out.width = w * yaws.length * per;
  out.height = h * Math.ceil(looks.length / per);
  const ctx = out.getContext('2d');
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  controls.target.y = +q.get('y') || 1.5;
  looks.forEach((l, n) => {
    look = { ...look, ...l };
    dress();
    avatar.update(0);
    const missing = kit.missing(look);
    yaws.forEach((yaw, i) => {
      look_from(yaw * Math.PI / 180, (+q.get('pitch') || 8) * Math.PI / 180, +q.get('dist') || 6.6);
      renderer.render(scene, camera);
      ctx.drawImage(renderer.domElement, ((n % per) * yaws.length + i) * w, Math.floor(n / per) * h);
    });
    ctx.fillText([l.label || l.name || '', missing.length ? `missing ${missing}` : ''].join(' '), (n % per) * yaws.length * w + 6, Math.floor(n / per) * h + 12);
  });
  document.body.replaceChildren(out);
}

function crowd() {
  // #crowd=40: that many people, each with another look and clip. Prints how long a frame takes.
  const n = +q.get('crowd'), people = [], side = Math.ceil(Math.sqrt(n));
  const pick = (list, i) => list[i % list.length];
  scene.remove(avatar.object);
  let t = performance.now();
  for (let i = 0; i < n; i++) {
    const a = kit.avatar({ ...pick(Object.values(LOOKS), i), hairStyle: pick(kit.styles('hairStyle'), i), topStyle: pick(kit.styles('topStyle'), i), bottomStyle: pick(kit.styles('bottomStyle'), i), accessory: 'none' });
    a.play(pick(kit.clips, i), { at: (i * 0.37) % 1 });
    a.object.position.set((i % side - side / 2) * 2.4, 0, (Math.floor(i / side) - side / 2) * 2.4);
    scene.add(a.object);
    people.push(a);
  }
  const built = (performance.now() - t) / n;
  size();
  look_from(0.5, 0.7, side * 5);
  const gl = renderer.getContext(), px = new Uint8Array(4);
  const frame = () => {
    for (const a of people) a.update(1 / 60);
    renderer.render(scene, camera);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // waits for the GPU
  };
  for (let i = 0; i < 20; i++) frame();
  t = performance.now();
  for (let i = 0; i < 100; i++) frame();
  console.log(`crowd ${n}: ${((performance.now() - t) / 100).toFixed(1)} ms per frame, ${built.toFixed(1)} ms to dress each, ${renderer.info.render.calls} draws, ${renderer.info.render.triangles} triangles`);
}

async function contactSheet() {
  // #sheet=larissa&clips=walk,type&n=6: frames side by side, for checking the clips.
  const names = (q.get('clips') || kit.clips.join(',')).split(',');
  const n = +q.get('n') || 6, w = +q.get('w') || 200, h = Math.round(w * 1.15);
  const out = document.createElement('canvas');
  out.width = w * n;
  out.height = h * names.length;
  const ctx = out.getContext('2d');
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  look_from((+q.get('yaw') || 35) * Math.PI / 180, (+q.get('pitch') || 18) * Math.PI / 180, +q.get('dist') || 8);
  names.forEach((name, row) => {
    clip = name;
    stage();
    for (let i = 0; i < n; i++) {
      avatar.play(name, { fade: 0, at: i / n });
      avatar.update(0);
      renderer.render(scene, camera);
      ctx.drawImage(renderer.domElement, i * w, row * h);
    }
    ctx.fillText(name, 6, row * h + 12);
  });
  document.body.replaceChildren(out);
  document.title = 'ready';
}

new GLTFLoader().parse(kitFile.buffer.slice(kitFile.byteOffset, kitFile.byteOffset + kitFile.byteLength), '', (gltf) => {
  kit = createKit(THREE, gltf);
  look = { ...LOOKS[q.get('sheet') || q.get('avatar') || 'larissa'] };
  for (const k of Object.keys(look)) if (q.has(k)) look[k] = q.get(k); // e.g. &accessory=beanie
  clip = q.get('clip') || 'stand';
  dress();
  if (q.has('crowd')) return crowd();
  if (q.has('gallery')) return gallery();
  if (q.has('sheet')) return contactSheet();
  for (const name of kit.clips) {
    const b = document.createElement('button');
    b.textContent = LABELS[name] || name;
    b.dataset.clip = name;
    b.onclick = () => choose(name);
    $('clips').append(b);
  }
  for (const [key, l] of Object.entries(LOOKS)) {
    const b = document.createElement('button');
    b.textContent = l.name;
    b.onclick = () => { look = { ...LOOKS[key] }; dress(); stage(); form(); };
    $('people').append(b);
  }
  $('hide').onchange = stage;
  form();
  choose(clip);
  size();
  look_from(0.55, 0.3, 9);
  addEventListener('resize', size);
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    avatar.update(dt);
    // Walking: the floor slides back at the speed of the map, so a foot that slips shows at once.
    walked = clip === 'walk' ? (walked + 4.2 * dt) % 3.2 : 0;
    set.position.z = -walked;
    controls.update();
    renderer.render(scene, camera);
  });
}, (err) => { throw err; });
