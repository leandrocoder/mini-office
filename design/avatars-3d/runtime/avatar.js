// Dresses an avatar from dist/kit.glb and a look ({ skin, hair, hairStyle, ... }, as the app saves it).
// The whole avatar becomes one skinned mesh with the colours in its vertices: one draw call per person.
//
//   const kit = createKit(THREE, gltf);            // once, gltf = the loaded kit.glb
//   const a = kit.avatar(look);                    // a.object goes into the scene
//   a.play('walk'); a.update(dt); a.tint(0.8); a.fade(0.5); a.dispose();
//
// Pass THREE in: the office map has its own small build of three.js (see README.md for the parts needed).

const KEYS = ['hairStyle', 'topStyle', 'bottomStyle', 'accessory', 'facialHair'];
const HOLDS = { drink: 'prop=mug', drink_seated: 'prop=mug' };

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Same rules as kit/colors.py; each rule comes inside the .glb, from palette.json. */
function slotColor(rule, look) {
  const [r, g, b] = channels(look.skin);
  if (rule.dark && (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.38) rule = rule.dark;
  else if (rule.m && look.look === 'm') rule = rule.m;
  const pick = (v) => channels(v[0] === '#' ? v : look[v]);
  const from = pick(rule.from);
  const to = rule.mix ? pick(rule.mix) : from;
  return from.map((c, i) => {
    const v = Math.round(c + (to[i] - c) * (rule.t || 0)) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
}

const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Same as kit/fit.py: hair gives way to hats and headphones, and some parts move for others.
 * p is a point of the .glb (y up, z forward); the rules use Blender's axes (y back, z up). */
function fitter(fit, look, part, piece) {
  const rule = piece.startsWith('hairStyle=') && fit.squash[look.accessory];
  const [name, side] = part.split('.');
  const shifts = fit.shift.filter((s) => s.object === name && s.values.includes(look[s.key]));
  if (!rule && !shifts.length) return null;
  return (p) => {
    let b = [p[0], -p[2], p[1]];
    if (rule) {
      const { center: c, radius: r } = rule;
      const far = Math.hypot(...b.map((v, i) => (r[i] ? (v - c[i]) / r[i] : 0)));
      let k = smoothstep(...rule.from, b[2]);
      if (rule.slab) k *= 1 - smoothstep(...rule.slab, Math.abs(b[1] - c[1]));
      if (far > 1 && k) b = b.map((v, i) => (r[i] ? c[i] + (v - c[i]) * (1 + (1 / far - 1) * k) : v));
    }
    for (const { by } of shifts) b = [b[0] + (side?.startsWith('R') ? -by[0] : by[0]), b[1] + by[1], b[2] + by[2]];
    return [b[0], b[2], -b[1]];
  };
}

// Volume without lights: brighter or darker only by where the surface points, as seen from the camera.
const VERTEX = `
  #include <common>
  #include <skinning_pars_vertex>
  attribute vec3 tone;
  varying vec3 vTone;
  varying vec3 vN;
  void main() {
    #include <beginnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    vN = normalMatrix * objectNormal;
    vTone = tone;
    #include <begin_vertex>
    #include <skinning_vertex>
    #include <project_vertex>
  }`;
const FRAGMENT = `
  uniform float tint;
  uniform float opacity;
  varying vec3 vTone;
  varying vec3 vN;
  void main() {
    float d = dot(normalize(vN), normalize(vec3(-0.45, 0.64, 0.62)));
    gl_FragColor = vec4(vTone * mix(0.42, 1.12, smoothstep(-0.5, 1.0, d)) * tint, opacity);
    #include <colorspace_fragment>
  }`;

export function createKit(THREE, gltf) {
  const pieces = new Map(); // 'hairStyle=bob' -> skinned meshes
  let source = null;
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    source ||= o;
    const piece = o.userData.piece || o.parent.userData.piece;
    if (!pieces.has(piece)) pieces.set(piece, []);
    pieces.get(piece).push(o);
  });
  const rig = source.skeleton.bones[0].parent;
  const fit = JSON.parse(rig.userData.fit);
  const clips = new Map(gltf.animations.map((c) => [c.name, c]));

  function merge(names, look) {
    const parts = names.flatMap((n) => pieces.get(n));
    const verts = parts.reduce((n, p) => n + p.geometry.attributes.position.count, 0);
    const size = { position: 3, normal: 3, skinIndex: 4, skinWeight: 4 };
    const data = { position: new Float32Array(verts * 3), normal: new Float32Array(verts * 3), skinIndex: new Uint16Array(verts * 4), skinWeight: new Float32Array(verts * 4) };
    const tone = new Float32Array(verts * 3);
    const index = [];
    let at = 0;
    for (const p of parts) {
      const g = p.geometry;
      // Skins can list the bones in a different order: go by name.
      const bones = p.skeleton.bones.map((b) => source.skeleton.bones.findIndex((s) => s.name === b.name));
      const n = g.attributes.position.count;
      for (const key of Object.keys(size)) {
        const from = g.attributes[key];
        for (let i = 0; i < n; i++) {
          for (let k = 0; k < size[key]; k++) {
            const v = from.getComponent(i, k);
            data[key][(at + i) * size[key] + k] = key === 'skinIndex' ? bones[v] : v;
          }
        }
      }
      const tags = p.userData.part ? p.userData : p.parent.userData;
      const move = fitter(fit, look, tags.part, tags.piece);
      if (move) for (let i = 0; i < n; i++) data.position.set(move(data.position.subarray((at + i) * 3, (at + i) * 3 + 3)), (at + i) * 3);
      const c = slotColor(JSON.parse(p.material.userData.rule), look);
      for (let i = 0; i < n; i++) tone.set(c, (at + i) * 3);
      for (let i = 0; i < g.index.count; i++) index.push(g.index.getX(i) + at);
      at += n;
    }
    const out = new THREE.BufferGeometry();
    for (const key of Object.keys(size)) out.setAttribute(key, new THREE.BufferAttribute(data[key], size[key]));
    out.setAttribute('tone', new THREE.BufferAttribute(tone, 3));
    out.setIndex(index);
    return out;
  }

  const has = (name) => pieces.has(name);
  const styles = (key) => [...pieces.keys()].filter((n) => n.startsWith(`${key}=`)).map((n) => n.split('=')[1]);
  /** Pieces the look asks for that the kit does not have yet. */
  const missing = (look) => KEYS.filter((k) => look[k] && look[k] !== 'none' && !has(`${k}=${look[k]}`));

  function avatar(look) {
    const object = rig.clone(true);
    for (const o of [...object.children]) if (!o.isBone) object.remove(o);
    const byName = new Map();
    object.traverse((o) => o.isBone && byName.set(o.name, o));
    const skeleton = new THREE.Skeleton(source.skeleton.bones.map((b) => byName.get(b.name)), source.skeleton.boneInverses);
    const material = new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader: FRAGMENT, uniforms: { tint: { value: 1 }, opacity: { value: 1 } } });
    const skin = (names) => {
      const m = new THREE.SkinnedMesh(merge(names, look), material);
      m.bind(skeleton, new THREE.Matrix4());
      // Bounds of the rest pose, with room for raised arms and steps: off screen, it is not drawn.
      m.geometry.computeBoundingSphere();
      m.boundingSphere = m.geometry.boundingSphere.clone();
      m.boundingSphere.radius *= 1.5;
      object.add(m);
      return m;
    };
    const body = skin(['body=base', ...KEYS.map((k) => `${k}=${look[k]}`).filter(has)]);
    const props = new Map();
    const mixer = new THREE.AnimationMixer(object);
    let current = null;
    let name = '';

    /** Plays a clip, blending from the one before. speed: for walk, (units per second) / 4.2. */
    function play(clip, { fade = 0.2, speed = 1, at: time } = {}) {
      if (clip !== name) {
        const next = mixer.clipAction(clips.get(clip));
        next.reset().play();
        if (current && fade) next.crossFadeFrom(current, fade, false);
        else current?.stop();
        current = next;
        name = clip;
        const held = HOLDS[clip];
        if (held && !props.has(held)) props.set(held, skin([held]));
        for (const [prop, mesh] of props) mesh.visible = prop === held;
      }
      current.timeScale = speed;
      if (time !== undefined) current.time = time * current.getClip().duration;
    }
    body.geometry.computeBoundingBox();
    return {
      object,
      body,
      /** Top of the head, hair and hat included, standing. */
      height: body.geometry.boundingBox.max.y,
      play,
      update: (dt) => mixer.update(dt),
      /** Night, or any other change of light: multiplies every colour. */
      tint: (v) => (material.uniforms.tint.value = v),
      fade(v) {
        material.uniforms.opacity.value = v;
        material.transparent = v < 1;
      },
      dispose() {
        mixer.stopAllAction();
        mixer.uncacheRoot(object);
        for (const m of [body, ...props.values()]) m.geometry.dispose();
        material.dispose();
        skeleton.dispose();
        object.removeFromParent();
      },
    };
  }
  return { avatar, missing, styles, clips: [...clips.keys()], has };
}
