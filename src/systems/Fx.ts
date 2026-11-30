import * as THREE from 'three';

const MAX_PARTICLES = 1400;
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
const BLACK = new THREE.Color(0, 0, 0);
const tmpObj = new THREE.Object3D();
const tmpCol = new THREE.Color();

interface Particle {
  life: number;
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
  size: number;
  grow: number;
  gravity: number;
  drag: number;
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export class Fx {
  readonly group = new THREE.Group();
  private readonly positions = new Float32Array(MAX_PARTICLES * 3);
  private readonly colors = new Float32Array(MAX_PARTICLES * 4);
  private readonly sizes = new Float32Array(MAX_PARTICLES);
  private readonly parts: Particle[] = [];
  private readonly points: THREE.Points;
  private cursor = 0;

  // tracers, muzzle flashes and ground decals are each ONE instanced draw call
  private readonly tracerMesh: THREE.InstancedMesh;
  private readonly tracerLife = new Float32Array(160);
  private readonly tracerColor: THREE.Color[] = [];
  private tracerCursor = 0;
  private readonly flashMesh: THREE.InstancedMesh;
  private readonly flashLife = new Float32Array(40);
  private flashCursor = 0;
  private readonly decalMesh: THREE.InstancedMesh;
  private decalCursor = 0;
  private dirty = { tracer: false, flash: false, decal: false };
  /** particle count multiplier from the graphics quality setting */
  density = 1;
  private readonly light = new THREE.PointLight('#ffb35c', 0, 14, 1.6);
  private lightLife = 0;
  trauma = 0;

  constructor(private readonly rng: () => number) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `
        attribute float size;
        attribute vec4 color;
        varying vec4 vColor;
        void main() {
          vColor = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * (420.0 / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vColor;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float a = smoothstep(0.5, 0.15, d) * vColor.a;
          gl_FragColor = vec4(vColor.rgb, a);
        }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.group.add(this.points);
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      this.parts.push({ life: 0, maxLife: 1, vx: 0, vy: 0, vz: 0, size: 0, grow: 0, gravity: 0, drag: 0, r: 0, g: 0, b: 0, alpha: 0 });
      this.sizes[i] = 0;
    }

    const tracerGeo = new THREE.BoxGeometry(1, 0.05, 0.05);
    tracerGeo.translate(0.5, 0, 0);
    this.tracerMesh = new THREE.InstancedMesh(
      tracerGeo,
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      this.tracerLife.length,
    );
    for (let i = 0; i < this.tracerLife.length; i += 1) {
      this.tracerMesh.setMatrixAt(i, ZERO);
      this.tracerMesh.setColorAt(i, BLACK);
      this.tracerColor.push(new THREE.Color());
    }
    this.tracerMesh.frustumCulled = false;
    this.group.add(this.tracerMesh);

    const flashGeo = new THREE.PlaneGeometry(1, 1);
    flashGeo.rotateX(-Math.PI / 2);
    this.flashMesh = new THREE.InstancedMesh(
      flashGeo,
      new THREE.MeshBasicMaterial({ map: makeFlashTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }),
      this.flashLife.length,
    );
    for (let i = 0; i < this.flashLife.length; i += 1) this.flashMesh.setMatrixAt(i, ZERO);
    this.flashMesh.frustumCulled = false;
    this.group.add(this.flashMesh);

    const decalGeo = new THREE.CircleGeometry(1, 12);
    decalGeo.rotateX(-Math.PI / 2);
    this.decalMesh = new THREE.InstancedMesh(
      decalGeo,
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false }),
      90,
    );
    for (let i = 0; i < 90; i += 1) {
      this.decalMesh.setMatrixAt(i, ZERO);
      this.decalMesh.setColorAt(i, BLACK);
    }
    this.decalMesh.frustumCulled = false;
    this.group.add(this.decalMesh);
    this.group.add(this.light);
  }

  emit(
    x: number, y: number, z: number,
    vx: number, vy: number, vz: number,
    life: number, size: number, color: THREE.ColorRepresentation, alpha = 1,
    opts: { grow?: number; gravity?: number; drag?: number } = {},
  ): void {
    if (this.density < 1 && Math.random() > this.density) return;
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    const p = this.parts[i];
    const c = new THREE.Color(color);
    p.life = life;
    p.maxLife = life;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.size = size;
    p.grow = opts.grow ?? 0;
    p.gravity = opts.gravity ?? 0;
    p.drag = opts.drag ?? 0;
    p.r = c.r;
    p.g = c.g;
    p.b = c.b;
    p.alpha = alpha;
    this.positions[i * 3] = x;
    this.positions[i * 3 + 1] = y;
    this.positions[i * 3 + 2] = z;
  }

  tracer(from: THREE.Vector3, to: THREE.Vector3, enemy: boolean): void {
    const i = this.tracerCursor;
    this.tracerCursor = (this.tracerCursor + 1) % this.tracerLife.length;
    const len = from.distanceTo(to);
    tmpObj.position.copy(from);
    tmpObj.rotation.set(0, -Math.atan2(to.z - from.z, to.x - from.x), 0);
    tmpObj.scale.set(len, enemy ? 1.3 : 1, enemy ? 1.3 : 1);
    tmpObj.updateMatrix();
    this.tracerMesh.setMatrixAt(i, tmpObj.matrix);
    this.tracerColor[i].set(enemy ? '#ff9a6a' : '#fff0b8');
    this.tracerMesh.setColorAt(i, this.tracerColor[i]);
    this.tracerLife[i] = 0.07;
    this.dirty.tracer = true;
  }

  muzzleFlash(pos: THREE.Vector3, angle: number, scale = 1): void {
    const i = this.flashCursor;
    this.flashCursor = (this.flashCursor + 1) % this.flashLife.length;
    const sc = (0.8 + this.rng() * 0.5) * scale;
    tmpObj.position.set(pos.x + Math.cos(angle) * 0.2, pos.y, pos.z + Math.sin(angle) * 0.2);
    tmpObj.rotation.set(0, -angle, 0);
    tmpObj.scale.set(sc * 1.4, 1, sc * 0.8);
    tmpObj.updateMatrix();
    this.flashMesh.setMatrixAt(i, tmpObj.matrix);
    this.flashLife[i] = 0.05;
    this.dirty.flash = true;
    for (let i = 0; i < 2; i += 1) {
      this.emit(pos.x, pos.y, pos.z, Math.cos(angle) * 1.5 + (this.rng() - 0.5), 0.6, Math.sin(angle) * 1.5 + (this.rng() - 0.5),
        0.5, 0.25, '#bdb6a6', 0.25, { grow: 0.8, drag: 2 });
    }
  }

  playerLight(pos: THREE.Vector3): void {
    this.light.position.set(pos.x, 1.8, pos.z);
    this.light.intensity = 6;
    this.light.color.set('#ffb35c');
    this.light.distance = 9;
    this.lightLife = 0.05;
  }

  impact(pos: THREE.Vector3, kind: 'dirt' | 'wall' | 'flesh' | 'bag'): void {
    const color = kind === 'flesh' ? '#7a1010' : kind === 'wall' ? '#b8ad98' : kind === 'bag' ? '#bfae83' : '#5c5038';
    const n = kind === 'flesh' ? 7 : 5;
    for (let i = 0; i < n; i += 1) {
      this.emit(pos.x, pos.y, pos.z,
        (this.rng() - 0.5) * 3, 1 + this.rng() * 2.5, (this.rng() - 0.5) * 3,
        0.35 + this.rng() * 0.3, kind === 'flesh' ? 0.18 : 0.14, color, 0.95, { gravity: 9 });
    }
    if (kind !== 'flesh') {
      this.emit(pos.x, pos.y, pos.z, 0, 0.4, 0, 0.6, 0.3, color, 0.35, { grow: 1.2, drag: 1 });
    } else {
      this.decal(pos.x + (this.rng() - 0.5) * 0.6, pos.z + (this.rng() - 0.5) * 0.6, 0.25 + this.rng() * 0.2, '#4a0c0a', 0.7);
    }
  }

  explosion(pos: THREE.Vector3, radius: number): void {
    for (let i = 0; i < 26; i += 1) {
      const a = this.rng() * Math.PI * 2;
      const s = 2 + this.rng() * 6;
      this.emit(pos.x, 0.4, pos.z, Math.cos(a) * s, 2 + this.rng() * 7, Math.sin(a) * s, 0.5 + this.rng() * 0.4, 0.22, '#4a3e2c', 1, { gravity: 14 });
    }
    for (let i = 0; i < 14; i += 1) {
      const a = this.rng() * Math.PI * 2;
      const s = this.rng() * 3;
      this.emit(pos.x, 0.6, pos.z, Math.cos(a) * s, 1 + this.rng() * 2, Math.sin(a) * s, 0.35, 1.2, '#ffb046', 0.9, { grow: 2, drag: 3 });
    }
    for (let i = 0; i < 16; i += 1) {
      const a = this.rng() * Math.PI * 2;
      const s = this.rng() * 2.4;
      this.emit(pos.x, 0.8, pos.z, Math.cos(a) * s, 1.2 + this.rng() * 1.5, Math.sin(a) * s, 1.8 + this.rng(), 1.3, '#3d3a35', 0.55, { grow: 1.6, drag: 1.4 });
    }
    this.decal(pos.x, pos.z, radius * 0.45, '#1e1a14', 0.75);
    this.light.position.set(pos.x, 2.5, pos.z);
    this.light.intensity = 40;
    this.light.distance = 16;
    this.light.color.set('#ffa040');
    this.lightLife = 0.18;
    this.addTrauma(0.55);
  }

  smoke(x: number, z: number, color: string): void {
    this.emit(x + (this.rng() - 0.5) * 0.5, 0.3, z + (this.rng() - 0.5) * 0.5,
      (this.rng() - 0.5) * 0.4 + 0.5, 1.2 + this.rng(), (this.rng() - 0.5) * 0.4, 3.5, 0.9, color, 0.45, { grow: 1.1, drag: 0.3 });
  }

  decal(x: number, z: number, r: number, color: string, opacity: number): void {
    const i = this.decalCursor;
    this.decalCursor = (this.decalCursor + 1) % 90;
    tmpObj.position.set(x, 0.02 + i * 0.0001, z);
    tmpObj.rotation.set(0, 0, 0);
    tmpObj.scale.setScalar(r);
    tmpObj.updateMatrix();
    this.decalMesh.setMatrixAt(i, tmpObj.matrix);
    // opacity is shared by the batch; fold the requested opacity into the colour
    tmpCol.set(color).multiplyScalar(Math.min(1, opacity / 0.7));
    this.decalMesh.setColorAt(i, tmpCol);
    this.dirty.decal = true;
  }

  addTrauma(t: number): void {
    this.trauma = Math.min(1, this.trauma + t);
  }

  clear(): void {
    for (const p of this.parts) p.life = 0;
    this.sizes.fill(0);
    for (let i = 0; i < this.tracerLife.length; i += 1) {
      this.tracerLife[i] = 0;
      this.tracerMesh.setMatrixAt(i, ZERO);
    }
    for (let i = 0; i < this.flashLife.length; i += 1) {
      this.flashLife[i] = 0;
      this.flashMesh.setMatrixAt(i, ZERO);
    }
    for (let i = 0; i < 90; i += 1) this.decalMesh.setMatrixAt(i, ZERO);
    this.dirty = { tracer: true, flash: true, decal: true };
    this.trauma = 0;
    this.light.intensity = 0;
  }

  update(dt: number): void {
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      const p = this.parts[i];
      if (p.life <= 0) {
        this.sizes[i] = 0;
        continue;
      }
      p.life -= dt;
      const k = Math.max(0, p.life / p.maxLife);
      const drag = Math.max(0, 1 - p.drag * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.vy = p.vy * drag - p.gravity * dt;
      let y = this.positions[i * 3 + 1] + p.vy * dt;
      if (y < 0.05 && p.gravity > 0) {
        y = 0.05;
        p.vy *= -0.2;
        p.vx *= 0.5;
        p.vz *= 0.5;
      }
      this.positions[i * 3] += p.vx * dt;
      this.positions[i * 3 + 1] = y;
      this.positions[i * 3 + 2] += p.vz * dt;
      p.size += p.grow * dt;
      this.sizes[i] = p.size;
      this.colors[i * 4] = p.r;
      this.colors[i * 4 + 1] = p.g;
      this.colors[i * 4 + 2] = p.b;
      this.colors[i * 4 + 3] = p.alpha * k;
    }
    const geo = this.points.geometry;
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.attributes.size.needsUpdate = true;

    for (let i = 0; i < this.tracerLife.length; i += 1) {
      if (this.tracerLife[i] <= 0) continue;
      this.tracerLife[i] -= dt;
      if (this.tracerLife[i] <= 0) {
        this.tracerMesh.setMatrixAt(i, ZERO);
      } else {
        // additive blending: fading the colour to black fades the tracer
        tmpCol.copy(this.tracerColor[i]).multiplyScalar(this.tracerLife[i] / 0.07);
        this.tracerMesh.setColorAt(i, tmpCol);
      }
      this.dirty.tracer = true;
    }
    for (let i = 0; i < this.flashLife.length; i += 1) {
      if (this.flashLife[i] <= 0) continue;
      this.flashLife[i] -= dt;
      if (this.flashLife[i] <= 0) {
        this.flashMesh.setMatrixAt(i, ZERO);
        this.dirty.flash = true;
      }
    }
    if (this.dirty.tracer) {
      this.tracerMesh.instanceMatrix.needsUpdate = true;
      if (this.tracerMesh.instanceColor) this.tracerMesh.instanceColor.needsUpdate = true;
    }
    if (this.dirty.flash) this.flashMesh.instanceMatrix.needsUpdate = true;
    if (this.dirty.decal) {
      this.decalMesh.instanceMatrix.needsUpdate = true;
      if (this.decalMesh.instanceColor) this.decalMesh.instanceColor.needsUpdate = true;
    }
    this.dirty = { tracer: false, flash: false, decal: false };
    if (this.lightLife > 0) {
      this.lightLife -= dt;
      if (this.lightLife <= 0) this.light.intensity = 0;
    }
    this.trauma = Math.max(0, this.trauma - 1.6 * dt);
  }
}

function makeFlashTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,230,1)');
  grad.addColorStop(0.3, 'rgba(255,200,90,0.8)');
  grad.addColorStop(1, 'rgba(255,120,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
