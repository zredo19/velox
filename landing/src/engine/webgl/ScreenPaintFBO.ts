import * as THREE from "three";

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform sampler2D uPrev;
  uniform vec2 uPointer;
  uniform vec2 uVelocity;
  uniform vec2 uTexel;
  uniform float uAspect;
  uniform float uDissipation;
  uniform float uRadius;
  uniform float uActive;

  varying vec2 vUv;

  void main() {
    // Decode stored offset velocity from [0, 1] -> [-1, 1]
    vec4 center = texture2D(uPrev, vUv);
    vec2 prevVel = (center.rg - 0.5) * 2.0;

    // Gentle advection back along velocity vector + 4-tap diffusion blur
    vec2 sampleUv = clamp(vUv - prevVel * uTexel * 2.4, vec2(0.002), vec2(0.998));
    vec4 c0 = texture2D(uPrev, sampleUv);
    vec4 cx1 = texture2D(uPrev, sampleUv + vec2(uTexel.x, 0.0));
    vec4 cx2 = texture2D(uPrev, sampleUv - vec2(uTexel.x, 0.0));
    vec4 cy1 = texture2D(uPrev, sampleUv + vec2(0.0, uTexel.y));
    vec4 cy2 = texture2D(uPrev, sampleUv - vec2(0.0, uTexel.y));

    vec4 blurred = c0 * 0.52 + (cx1 + cx2 + cy1 + cy2) * 0.12;
    vec2 vel = (blurred.rg - 0.5) * 2.0 * uDissipation;
    float energy = blurred.b * (uDissipation * 0.985);

    // Gaussian cursor wake splat
    vec2 diff = vUv - uPointer;
    diff.x *= uAspect;
    float distSq = dot(diff, diff);
    float splat = exp(-distSq / max(0.0001, uRadius * uRadius)) * uActive;

    float speed = clamp(length(uVelocity), 0.0, 1.5);
    vel = clamp(vel + uVelocity * splat * 0.85, vec2(-1.0), vec2(1.0));
    energy = clamp(energy + splat * speed * 0.9, 0.0, 1.0);

    gl_FragColor = vec4(vel * 0.5 + 0.5, energy, 1.0);
  }
`;

/**
 * Lightweight ping-pong velocity/energy FBO encoding normalized 2D cursor trails
 * in unsigned RGBA8 so it stays universally renderable across WebGL2/ANGLE drivers.
 */
export class ScreenPaintFBO {
  private readTarget: THREE.WebGLRenderTarget;
  private writeTarget: THREE.WebGLRenderTarget;
  private scene: THREE.Scene;
  private camera: THREE.OrthographicCamera;
  private quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private material: THREE.ShaderMaterial;
  private width = 256;
  private height = 144;
  private initialized = false;

  constructor(viewportWidth: number, viewportHeight: number) {
    this.computeDimensions(viewportWidth, viewportHeight);
    this.readTarget = this.createTarget(this.width, this.height);
    this.writeTarget = this.createTarget(this.width, this.height);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uPrev: { value: this.readTarget.texture },
        uPointer: { value: new THREE.Vector2(0.5, 0.5) },
        uVelocity: { value: new THREE.Vector2(0, 0) },
        uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
        uAspect: { value: this.width / this.height },
        uDissipation: { value: 0.915 },
        uRadius: { value: 0.085 },
        uActive: { value: 0 },
      },
    });

    const geo = new THREE.PlaneGeometry(2, 2);
    this.quad = new THREE.Mesh(geo, this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  get texture(): THREE.Texture {
    return this.readTarget.texture;
  }

  private computeDimensions(vw: number, vh: number): void {
    const aspect = Math.max(0.4, Math.min(3.2, vw / Math.max(1, vh)));
    this.width = 256;
    this.height = Math.max(96, Math.min(256, Math.round(this.width / aspect)));
  }

  private createTarget(w: number, h: number): THREE.WebGLRenderTarget {
    return new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
    });
  }

  clear(renderer: THREE.WebGLRenderer): void {
    const prevTarget = renderer.getRenderTarget();
    const prevColor = new THREE.Color();
    renderer.getClearColor(prevColor);
    const prevAlpha = renderer.getClearAlpha();

    // Neutral velocity = (0.5, 0.5), zero energy = 0.0
    renderer.setClearColor(new THREE.Color(0.5, 0.5, 0), 1);
    renderer.setRenderTarget(this.readTarget);
    renderer.clear();
    renderer.setRenderTarget(this.writeTarget);
    renderer.clear();

    renderer.setClearColor(prevColor, prevAlpha);
    renderer.setRenderTarget(prevTarget);
    this.initialized = true;
  }

  resize(viewportWidth: number, viewportHeight: number): void {
    const prevW = this.width;
    const prevH = this.height;
    this.computeDimensions(viewportWidth, viewportHeight);
    if (prevW === this.width && prevH === this.height) return;

    this.readTarget.setSize(this.width, this.height);
    this.writeTarget.setSize(this.width, this.height);
    this.material.uniforms.uTexel.value.set(1 / this.width, 1 / this.height);
    this.material.uniforms.uAspect.value = this.width / this.height;
    this.initialized = false;
  }

  update(
    renderer: THREE.WebGLRenderer,
    pointerUvX: number,
    pointerUvY: number,
    velX: number,
    velY: number,
    dt: number,
    active: boolean,
  ): void {
    if (!this.initialized) {
      this.clear(renderer);
    }

    const frameScale = Math.min(2.5, Math.max(0.25, dt * 60));
    const dissipation = Math.pow(0.915, frameScale);

    this.material.uniforms.uPrev.value = this.readTarget.texture;
    this.material.uniforms.uPointer.value.set(pointerUvX, pointerUvY);
    this.material.uniforms.uVelocity.value.set(
      Math.max(-1.2, Math.min(1.2, velX)),
      Math.max(-1.2, Math.min(1.2, velY)),
    );
    this.material.uniforms.uDissipation.value = dissipation;
    this.material.uniforms.uActive.value = active ? 1 : 0;

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.writeTarget);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;

    const tmp = this.readTarget;
    this.readTarget = this.writeTarget;
    this.writeTarget = tmp;
  }

  dispose(): void {
    this.readTarget.dispose();
    this.writeTarget.dispose();
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
