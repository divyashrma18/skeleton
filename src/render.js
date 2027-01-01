import * as THREE from 'three';

export const MAX_WINDOWS = 12;

const boneMaterial = (shared, gain, extra) => new THREE.ShaderMaterial({
  uniforms: { ...shared, gain: { value: gain } },
  vertexShader: `
    uniform float focal;
    uniform vec3 anchor;
    attribute vec4 shell; // xyz normal, w = 1 on teeth
    varying vec3 vNormal;
    varying float vTooth;
    void main() {
      vec4 p = modelMatrix * vec4(position, 1.0);
      // Tracking space is flat pixels; add the camera's perspective back. It is
      // centred on the face because the tracked rotation is relative to that ray.
      if (focal > 0.0) p.xy = anchor.xy + (p.xy - anchor.xy) * focal / max(focal - (p.z - anchor.z), focal * 0.3);
      vNormal = normalMatrix * shell.xyz;
      vTooth = shell.w;
      gl_Position = projectionMatrix * viewMatrix * p;
    }`,
  // Thickness of bone wall crossed by the ray: thin face-on, dense at grazing angles.
  fragmentShader: `
    uniform float gain;
    varying vec3 vNormal;
    varying float vTooth;
    void main() {
      float rim = 1.0 - abs(normalize(vNormal).z);
      float d = 0.03 + 0.16 * rim * rim + 1.35 * pow(rim, 4.5);
      d += vTooth * (0.1 + 1.1 * rim * rim);
      gl_FragColor = vec4(d * gain, 0.0, 0.0, 1.0);
    }`,
  side: THREE.DoubleSide,
  depthTest: false,
  depthWrite: false,
  transparent: true,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  ...extra,
});

const quadVertex = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';

export class Renderer {
  constructor(canvas, video, data) {
    this.gl = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    this.gl.outputColorSpace = THREE.LinearSRGBColorSpace; // video bytes pass through untouched
    this.gl.autoClear = false;
    this.video = video;
    this.texture = new THREE.VideoTexture(video);
    this.texture.colorSpace = THREE.NoColorSpace;
    const target = (samples = 0) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: samples > 0, samples });
    this.density = target(4);
    this.glow = [target(), target()];
    this.halo = [target(), target()];

    this.camera = new THREE.OrthographicCamera();
    this.camera.position.z = 5000;
    this.camera.near = 1;
    this.camera.far = 10000;
    this.scene = new THREE.Scene();
    this.lens = { focal: { value: 0 }, anchor: { value: new THREE.Vector3() } };
    const flat = { focal: { value: 0 }, anchor: { value: new THREE.Vector3() } };
    // Skull: every layer faintly, then the surface facing the camera brightly, so
    // the back of the head does not scribble over the face.
    const skullPasses = [
      boneMaterial(this.lens, 0, { depthTest: true, depthWrite: true, colorWrite: false }),
      boneMaterial(this.lens, 0.11),
      boneMaterial(this.lens, 1.15, { depthTest: true }),
    ];
    const handPasses = [boneMaterial(flat, 1.15)];
    const mesh = (part, passes) => {
      const m = new THREE.Group();
      passes.forEach((material, i) => {
        const layer = new THREE.Mesh(data.geometry(part), material);
        layer.renderOrder = i;
        layer.frustumCulled = false;
        m.add(layer);
      });
      m.matrixAutoUpdate = false;
      m.visible = false;
      this.scene.add(m);
      return m;
    };
    this.skull = mesh(data.skull, skullPasses);
    this.jaw = mesh(data.jaw, skullPasses);
    this.hands = [0, 1].map(() => ({
      carpals: mesh(data.hand.carpals, handPasses),
      bones: data.hand.bones.map((b) => mesh(b, handPasses)),
    }));

    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene().add(this.quad);
    this.blur = new THREE.ShaderMaterial({
      uniforms: { map: { value: null }, step_: { value: new THREE.Vector2() } },
      vertexShader: quadVertex,
      fragmentShader: `
        uniform sampler2D map; uniform vec2 step_; varying vec2 vUv;
        void main() {
          float s = 0.0, w = 0.0;
          for (int i = -8; i <= 8; i++) {
            float g = exp(-float(i * i) / 24.0);
            s += min(texture2D(map, vUv + step_ * float(i)).r, 2.0) * g; w += g;
          }
          gl_FragColor = vec4(s / w, 0.0, 0.0, 1.0);
        }`,
      depthTest: false,
    });
    this.composite = new THREE.ShaderMaterial({
      uniforms: {
        video: { value: this.texture }, density: { value: null }, glow: { value: null }, halo: { value: null },
        size: { value: new THREE.Vector2() }, cover: { value: new THREE.Vector2(1, 1) },
        rects: { value: Array.from({ length: MAX_WINDOWS }, () => new THREE.Vector4()) }, count: { value: 0 },
      },
      vertexShader: quadVertex,
      fragmentShader: `
        uniform sampler2D video, density, glow, halo;
        uniform vec2 size, cover; uniform vec4 rects[${MAX_WINDOWS}]; uniform int count;
        varying vec2 vUv;
        void main() {
          vec2 uv = (vUv - 0.5) * cover + 0.5;
          vec3 c = texture2D(video, vec2(1.0 - uv.x, uv.y)).rgb;
          vec2 q = vUv - 0.5;
          vec3 room = c * (0.93 - 0.55 * dot(q, q));

          vec2 px = vec2(vUv.x, 1.0 - vUv.y) * size;
          float inside = 0.0;
          for (int i = 0; i < ${MAX_WINDOWS}; i++) {
            if (i >= count) break;
            vec4 r = rects[i];
            vec2 e = min(px - r.xy, r.zw - px);
            inside = max(inside, clamp(min(e.x, e.y) + 0.5, 0.0, 1.0));
          }
          if (inside > 0.0) {
            float d = texture2D(density, vUv).r;
            float g = texture2D(glow, vUv).r;
            float h = 1.0 - exp(-5.0 * texture2D(halo, vUv).r);
            float body = 1.0 - exp(-7.0 * g);
            float luma = dot(c, vec3(0.299, 0.587, 0.114));
            vec3 flesh = mix(vec3(luma), c, 0.72) * mix(vec3(0.86, 0.85, 0.89), vec3(0.50, 0.42, 0.52), h);
            vec3 ink = 1.0 - exp(-(d * 1.5 + g * 0.22) * vec3(1.02, 0.86, 1.16));
            vec3 x = flesh * (1.0 - 0.3 * body) + vec3(0.045, 0.025, 0.07) * body;
            x = x + ink * (1.0 - x * 0.55);
            room = mix(room, x, inside);
          }
          gl_FragColor = vec4(min(room, 1.0), 1.0);
        }`,
      depthTest: false,
    });
  }

  // Maps video to the screen like CSS object-fit: cover.
  resize(w, h) {
    const vw = this.video.videoWidth || 16, vh = this.video.videoHeight || 9;
    const ratio = Math.min(devicePixelRatio, Math.max(1, 1920 / w)); // enough detail, keeps 30 fps
    const key = [w, h, vw, vh, ratio].join();
    if (key === this.key) return;
    this.key = key;
    this.gl.setPixelRatio(ratio);
    this.gl.setSize(w, h, false);
    this.density.setSize(w * ratio, h * ratio);
    this.glow.forEach((t) => t.setSize(Math.ceil(w / 3), Math.ceil(h / 3)));
    this.halo.forEach((t) => t.setSize(Math.ceil(w / 16), Math.ceil(h / 16)));
    const s = Math.max(w / vw, h / vh);
    this.stage = { w, h, vw: vw * s, vh: vh * s, ratio };
    Object.assign(this.camera, { left: w / 2, right: -w / 2, top: h / 2, bottom: -h / 2 }); // mirrored
    this.camera.updateProjectionMatrix();
    this.composite.uniforms.size.value.set(w, h);
    this.composite.uniforms.cover.value.set(w / (vw * s), h / (vh * s));
  }

  pass(material, target) {
    this.quad.material = material;
    this.gl.setRenderTarget(target);
    this.gl.render(this.quadScene, this.camera);
  }

  soften(source, [a, b], spread) {
    const u = this.blur.uniforms;
    u.map.value = source.texture;
    u.step_.value.set(spread / a.width, 0);
    this.pass(this.blur, a);
    u.map.value = a.texture;
    u.step_.value.set(0, spread / a.height);
    this.pass(this.blur, b);
  }

  draw(face, hands, focal, windows) {
    const place = (mesh, matrix) => { mesh.visible = !!matrix; if (matrix) { mesh.matrix.copy(matrix); } };
    place(this.skull, face?.skull);
    place(this.jaw, face?.jaw);
    this.lens.focal.value = focal;
    if (face?.anchor) this.lens.anchor.value.copy(face.anchor);
    this.hands.forEach((slot, i) => {
      place(slot.carpals, hands[i]?.carpals);
      slot.bones.forEach((m, b) => place(m, hands[i]?.bones[b]));
    });
    if (windows.length) {
      this.gl.setRenderTarget(this.density);
      this.gl.setClearColor(0, 1);
      this.gl.clear();
      this.gl.render(this.scene, this.camera);
      this.soften(this.density, this.glow, 1);
      this.soften(this.glow[1], this.halo, 1);
    }
    const u = this.composite.uniforms;
    u.density.value = this.density.texture;
    u.glow.value = this.glow[1].texture;
    u.halo.value = this.halo[1].texture;
    u.count.value = Math.min(windows.length, MAX_WINDOWS);
    windows.slice(0, MAX_WINDOWS).forEach((r, i) => u.rects.value[i].set(r.x, r.y, r.x + r.w, r.y + r.h));
    this.pass(this.composite, null);
  }
}

export async function loadBones() {
  const base = `${import.meta.env.BASE_URL}models/bones`;
  const get = async (ext) => {
    const r = await fetch(`${base}.${ext}`);
    if (!r.ok) throw new Error(`Could not load bones.${ext}`);
    return r;
  };
  const [data, bin] = await Promise.all([get('json').then((r) => r.json()), get('bin').then((r) => r.arrayBuffer())]);
  data.geometry = (p) => {
    p.built ??= new THREE.BufferGeometry()
      .setAttribute('position', new THREE.BufferAttribute(new Float32Array(bin, p.position, p.vertices * 3), 3))
      .setAttribute('shell', new THREE.BufferAttribute(new Int8Array(bin, p.normal, p.vertices * 4), 4, true))
      .setIndex(new THREE.BufferAttribute(new Uint32Array(bin, p.index, p.indices), 1));
    return p.built;
  };
  return data;
}
