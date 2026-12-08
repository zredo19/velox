
import React, { useEffect, useRef } from "react";
import { docRect, useMotionEngine } from "@/components/motion/SmoothScrollProvider";
import { prefersReducedMotion } from "@/lib/motion";

interface FBO {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  attach: (id: number) => number;
}

interface DoubleFBO {
  width: number;
  height: number;
  texelSizeX: number;
  texelSizeY: number;
  read: FBO;
  write: FBO;
  swap: () => void;
}

/**
 * GPU Navier-Stokes wake for the mouse, rendered as clear liquid (lusion.co style):
 * the dye is a single "thickness" field; the display pass derives surface normals from
 * its gradient and only draws a faint body, a thin specular glint, a warm/cool fresnel
 * fringe on the rims and a soft contact shadow. No colored ink, no click bursts.
 * The simulation sleeps (and the canvas stays cleared) while the pointer is still.
 */
export const FluidCursorCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { addFrameListener, addLayoutListener, scrollYRef, viewportRef } = useMotionEngine();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const isFine = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    const reduced = prefersReducedMotion();
    if (!isFine || reduced) return;

    const gl = canvas.getContext("webgl2", {
      alpha: true,
      depth: false,
      stencil: false,
      antialias: false,
      premultipliedAlpha: true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });

    if (!gl) return;

    // Require color buffer float/half-float support for fluid ping-pong FBOs
    const extFloat = gl.getExtension("EXT_color_buffer_float");
    const extHalfLinear =
      gl.getExtension("OES_texture_half_float_linear") ||
      gl.getExtension("OES_texture_float_linear");
    if (!extFloat) return;

    const filtering = extHalfLinear ? gl.LINEAR : gl.NEAREST;

    const compileShader = (type: number, source: string): WebGLShader | null => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };

    const createProgram = (vsSrc: string, fsSrc: string) => {
      const vs = compileShader(gl.VERTEX_SHADER, vsSrc);
      const fs = compileShader(gl.FRAGMENT_SHADER, fsSrc);
      if (!vs || !fs) return null;
      const program = gl.createProgram();
      if (!program) return null;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(program);
        return null;
      }
      const uniforms: Record<string, WebGLUniformLocation | null> = {};
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const info = gl.getActiveUniform(program, i);
        if (info) {
          uniforms[info.name] = gl.getUniformLocation(program, info.name);
        }
      }
      return { program, uniforms };
    };

    const baseVertexShader = `#version 300 es
      precision highp float;
      in vec2 aPosition;
      out vec2 vUv;
      out vec2 vL;
      out vec2 vR;
      out vec2 vT;
      out vec2 vB;
      uniform vec2 texelSize;
      void main() {
        vUv = aPosition * 0.5 + 0.5;
        vL = vUv - vec2(texelSize.x, 0.0);
        vR = vUv + vec2(texelSize.x, 0.0);
        vT = vUv + vec2(0.0, texelSize.y);
        vB = vUv - vec2(0.0, texelSize.y);
        gl_Position = vec4(aPosition, 0.0, 1.0);
      }
    `;

    const splatShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision highp float;
        in vec2 vUv;
        out vec4 fragColor;
        uniform sampler2D uTarget;
        uniform float aspectRatio;
        uniform vec3 color;
        uniform vec2 point;
        uniform float radius;
        void main() {
          vec2 p = vUv - point.xy;
          p.x *= aspectRatio;
          vec3 splat = exp(-dot(p, p) / radius) * color;
          vec3 base = texture(uTarget, vUv).xyz;
          fragColor = vec4(base + splat, 1.0);
        }
      `
    );

    const advectionShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision highp float;
        in vec2 vUv;
        out vec4 fragColor;
        uniform sampler2D uVelocity;
        uniform sampler2D uSource;
        uniform vec2 texelSize;
        uniform float dt;
        uniform float dissipation;
        void main() {
          vec2 coord = vUv - dt * texture(uVelocity, vUv).xy * texelSize;
          vec4 result = texture(uSource, coord);
          float decay = 1.0 + dissipation * dt;
          fragColor = result / decay;
        }
      `
    );

    const divergenceShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision mediump float;
        in vec2 vUv;
        in vec2 vL;
        in vec2 vR;
        in vec2 vT;
        in vec2 vB;
        out vec4 fragColor;
        uniform sampler2D uVelocity;
        void main() {
          float L = texture(uVelocity, vL).x;
          float R = texture(uVelocity, vR).x;
          float T = texture(uVelocity, vT).y;
          float B = texture(uVelocity, vB).y;
          vec2 C = texture(uVelocity, vUv).xy;
          if (vL.x < 0.0) L = -C.x;
          if (vR.x > 1.0) R = -C.x;
          if (vT.y > 1.0) T = -C.y;
          if (vB.y < 0.0) B = -C.y;
          float div = 0.5 * (R - L + T - B);
          fragColor = vec4(div, 0.0, 0.0, 1.0);
        }
      `
    );

    const curlShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision mediump float;
        in vec2 vUv;
        in vec2 vL;
        in vec2 vR;
        in vec2 vT;
        in vec2 vB;
        out vec4 fragColor;
        uniform sampler2D uVelocity;
        void main() {
          float L = texture(uVelocity, vL).y;
          float R = texture(uVelocity, vR).y;
          float T = texture(uVelocity, vT).x;
          float B = texture(uVelocity, vB).x;
          float vorticity = R - L - T + B;
          fragColor = vec4(0.5 * vorticity, 0.0, 0.0, 1.0);
        }
      `
    );

    const vorticityShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision highp float;
        in vec2 vUv;
        in vec2 vL;
        in vec2 vR;
        in vec2 vT;
        in vec2 vB;
        out vec4 fragColor;
        uniform sampler2D uVelocity;
        uniform sampler2D uCurl;
        uniform float curl;
        uniform float dt;
        void main() {
          float L = texture(uCurl, vL).x;
          float R = texture(uCurl, vR).x;
          float T = texture(uCurl, vT).x;
          float B = texture(uCurl, vB).x;
          float C = texture(uCurl, vUv).x;
          vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
          force /= length(force) + 0.0001;
          force *= curl * C;
          force.y *= -1.0;
          vec2 vel = texture(uVelocity, vUv).xy;
          vel += force * dt;
          vel = min(max(vel, -1000.0), 1000.0);
          fragColor = vec4(vel, 0.0, 1.0);
        }
      `
    );

    const pressureShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision mediump float;
        in vec2 vUv;
        in vec2 vL;
        in vec2 vR;
        in vec2 vT;
        in vec2 vB;
        out vec4 fragColor;
        uniform sampler2D uPressure;
        uniform sampler2D uDivergence;
        void main() {
          float L = texture(uPressure, vL).x;
          float R = texture(uPressure, vR).x;
          float T = texture(uPressure, vT).x;
          float B = texture(uPressure, vB).x;
          float divergence = texture(uDivergence, vUv).x;
          float pressure = (L + R + B + T - divergence) * 0.25;
          fragColor = vec4(pressure, 0.0, 0.0, 1.0);
        }
      `
    );

    const gradientSubtractShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision mediump float;
        in vec2 vUv;
        in vec2 vL;
        in vec2 vR;
        in vec2 vT;
        in vec2 vB;
        out vec4 fragColor;
        uniform sampler2D uPressure;
        uniform sampler2D uVelocity;
        void main() {
          float L = texture(uPressure, vL).x;
          float R = texture(uPressure, vR).x;
          float T = texture(uPressure, vT).x;
          float B = texture(uPressure, vB).x;
          vec2 velocity = texture(uVelocity, vUv).xy;
          velocity.xy -= vec2(R - L, T - B);
          fragColor = vec4(velocity, 0.0, 1.0);
        }
      `
    );

    const clearShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision mediump float;
        in vec2 vUv;
        out vec4 fragColor;
        uniform sampler2D uTexture;
        uniform float value;
        void main() {
          fragColor = value * texture(uTexture, vUv);
        }
      `
    );

    // Clear-liquid display: thickness -> normal -> glint, fresnel fringe, contact shadow.
    // Output is premultiplied alpha.
    const displayShader = createProgram(
      baseVertexShader,
      `#version 300 es
        precision highp float;
        in vec2 vUv;
        in vec2 vL;
        in vec2 vR;
        in vec2 vT;
        in vec2 vB;
        out vec4 fragColor;
        uniform sampler2D uTexture;
        uniform float uOpacity;
        uniform float uDarkMode;
        uniform float uBump;

        float thick(vec2 uv) {
          float d = texture(uTexture, uv).r;
          return 1.0 - exp(-max(d, 0.0) * 2.4);
        }

        void main() {
          float h = thick(vUv);
          if (h < 0.003) {
            fragColor = vec4(0.0);
            return;
          }
          vec2 g = vec2(thick(vR) - thick(vL), thick(vT) - thick(vB));
          vec3 n = normalize(vec3(-g * uBump, 1.0));
          vec3 L = normalize(vec3(-0.42, 0.62, 0.66));
          vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));

          float slope = clamp(1.0 - n.z, 0.0, 1.0);
          float fres = smoothstep(0.06, 0.5, slope);
          float spec = pow(max(dot(n, H), 0.0), 70.0) * smoothstep(0.04, 0.3, h);
          float lit = dot(n, L) - L.z;            // >0 on the rim facing the light

          // Warm on the lit rim, cool on the far rim (Lusion's orange / blue fringe)
          float side = clamp(lit * 3.0, -1.0, 1.0) * 0.5 + 0.5;
          vec3 fringe = mix(vec3(0.72, 0.6, 1.0), vec3(1.0, 0.62, 0.86), side);

          float aBody = h * mix(0.035, 0.05, uDarkMode);
          float aFringe = fres * mix(0.13, 0.2, uDarkMode);
          float aGlint = clamp(spec * 0.9 + max(lit, 0.0) * 0.3, 0.0, 1.0) * mix(0.5, 0.75, uDarkMode);
          float aShadow = clamp(-lit * 1.6, 0.0, 1.0) * mix(0.12, 0.08, uDarkMode);

          vec3 bodyCol = mix(vec3(0.97, 0.95, 1.0), vec3(0.92, 0.9, 1.0), uDarkMode);
          vec3 shadowCol = vec3(0.11, 0.05, 0.2);
          vec3 rgb = bodyCol * aBody + fringe * aFringe + vec3(1.0, 0.98, 0.95) * aGlint + shadowCol * aShadow;
          float a = clamp(aBody + aFringe + aGlint + aShadow, 0.0, 1.0);
          fragColor = vec4(min(rgb, vec3(a)), a) * uOpacity;
        }
      `
    );

    if (
      !splatShader ||
      !advectionShader ||
      !divergenceShader ||
      !curlShader ||
      !vorticityShader ||
      !pressureShader ||
      !gradientSubtractShader ||
      !clearShader ||
      !displayShader
    ) {
      return;
    }

    // Fullscreen quad geometry
    const quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]),
      gl.STATIC_DRAW
    );
    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(
      gl.ELEMENT_ARRAY_BUFFER,
      new Uint16Array([0, 1, 2, 0, 2, 3]),
      gl.STATIC_DRAW
    );

    const blit = (target: FBO | null) => {
      if (target == null) {
        gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      } else {
        gl.viewport(0, 0, target.width, target.height);
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      }
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    };

    const createFBO = (
      w: number,
      h: number,
      internalFormat: number,
      format: number,
      type: number,
      param: number
    ): FBO => {
      gl.activeTexture(gl.TEXTURE0);
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, param);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, param);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);

      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0
      );
      gl.viewport(0, 0, w, h);
      gl.clear(gl.COLOR_BUFFER_BIT);

      return {
        texture,
        fbo,
        width: w,
        height: h,
        texelSizeX: 1 / w,
        texelSizeY: 1 / h,
        attach(id: number) {
          gl.activeTexture(gl.TEXTURE0 + id);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          return id;
        },
      };
    };

    const createDoubleFBO = (
      w: number,
      h: number,
      internalFormat: number,
      format: number,
      type: number,
      param: number
    ): DoubleFBO => {
      let fbo1 = createFBO(w, h, internalFormat, format, type, param);
      let fbo2 = createFBO(w, h, internalFormat, format, type, param);
      return {
        width: w,
        height: h,
        texelSizeX: fbo1.texelSizeX,
        texelSizeY: fbo1.texelSizeY,
        get read() {
          return fbo1;
        },
        set read(v) {
          fbo1 = v;
        },
        get write() {
          return fbo2;
        },
        set write(v) {
          fbo2 = v;
        },
        swap() {
          const temp = fbo1;
          fbo1 = fbo2;
          fbo2 = temp;
        },
      };
    };

    const SIM_RES = 128;
    const DYE_RES = 384;

    const getRes = (base: number) => {
      let aspect = gl.drawingBufferWidth / Math.max(1, gl.drawingBufferHeight);
      if (aspect < 1) aspect = 1 / aspect;
      const min = Math.round(base);
      const max = Math.round(base * aspect);
      return gl.drawingBufferWidth > gl.drawingBufferHeight
        ? { width: max, height: min }
        : { width: min, height: max };
    };

    const resizeCanvas = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.floor(window.innerWidth * dpr);
      const h = Math.floor(window.innerHeight * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    resizeCanvas();

    const simRes = getRes(SIM_RES);
    const dyeRes = getRes(DYE_RES);

    const dye = createDoubleFBO(
      dyeRes.width,
      dyeRes.height,
      gl.RGBA16F,
      gl.RGBA,
      gl.HALF_FLOAT,
      filtering
    );
    const velocity = createDoubleFBO(
      simRes.width,
      simRes.height,
      gl.RG16F,
      gl.RG,
      gl.HALF_FLOAT,
      filtering
    );
    const divergence = createFBO(
      simRes.width,
      simRes.height,
      gl.R16F,
      gl.RED,
      gl.HALF_FLOAT,
      gl.NEAREST
    );
    const curl = createFBO(
      simRes.width,
      simRes.height,
      gl.R16F,
      gl.RED,
      gl.HALF_FLOAT,
      gl.NEAREST
    );
    const pressure = createDoubleFBO(
      simRes.width,
      simRes.height,
      gl.R16F,
      gl.RED,
      gl.HALF_FLOAT,
      gl.NEAREST
    );

    const bindQuad = (program: WebGLProgram) => {
      gl.useProgram(program);
      const loc = gl.getAttribLocation(program, "aPosition");
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    };

    // Pointer path accumulated between frames (normalised, y up)
    const pointer = { x: 0.5, y: 0.5, fromX: 0.5, fromY: 0.5, moved: false, initialized: false };

    const splat = (x: number, y: number, dx: number, dy: number, amount: number, radiusScale: number) => {
      const aspect = canvas.width / Math.max(1, canvas.height);
      const radius = 0.0016 * radiusScale * (aspect > 1 ? 1 : aspect);

      bindQuad(splatShader.program);
      gl.uniform1i(splatShader.uniforms.uTarget, velocity.read.attach(0));
      gl.uniform1f(splatShader.uniforms.aspectRatio, aspect);
      gl.uniform2f(splatShader.uniforms.point, x, y);
      gl.uniform3f(splatShader.uniforms.color, dx, dy, 0.0);
      gl.uniform1f(splatShader.uniforms.radius, radius * 1.6);
      blit(velocity.write);
      velocity.swap();

      gl.uniform1i(splatShader.uniforms.uTarget, dye.read.attach(0));
      gl.uniform3f(splatShader.uniforms.color, amount, 0, 0);
      gl.uniform1f(splatShader.uniforms.radius, radius);
      blit(dye.write);
      dye.swap();
    };

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType && e.pointerType !== "mouse") return;
      const nx = e.clientX / Math.max(1, window.innerWidth);
      const ny = 1.0 - e.clientY / Math.max(1, window.innerHeight);
      if (!pointer.initialized) {
        pointer.initialized = true;
        pointer.fromX = nx;
        pointer.fromY = ny;
      } else if (!pointer.moved) {
        pointer.fromX = pointer.x;
        pointer.fromY = pointer.y;
      }
      pointer.x = nx;
      pointer.y = ny;
      pointer.moved = true;
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("resize", resizeCanvas, { passive: true });

    const darkBands = { portalTop: 0, darkTop: 0, darkBottom: 0 };
    const offLayout = addLayoutListener(() => {
      const portal = docRect(document.getElementById("portal"));
      if (portal) darkBands.portalTop = portal.top + portal.height * 0.35;
      const exp = docRect(document.getElementById("experience"));
      if (exp) {
        darkBands.darkTop = exp.top;
        darkBands.darkBottom = exp.bottom;
      }
    });

    let energy = 0;
    let canvasClear = true;

    const step = (_now: number, frameDt: number) => {
      const dt = Math.min(1 / 60, Math.max(1 / 240, frameDt));

      if (pointer.moved) {
        pointer.moved = false;
        const aspect = canvas.width / Math.max(1, canvas.height);
        const ax = aspect > 1 ? aspect : 1;
        const ay = aspect < 1 ? 1 / aspect : 1;
        const mx = (pointer.x - pointer.fromX) * ax;
        const my = (pointer.y - pointer.fromY) * ay;
        const dist = Math.hypot(mx, my);
        if (dist > 0.00005) {
          // A short brushed stroke from the previous frame's position: no dotted trail
          const steps = Math.min(6, Math.max(1, Math.ceil(dist / 0.012)));
          const speed = dist / dt; // screen-heights per second
          const amount = Math.min(0.42, 0.06 + speed * 0.06) / steps;
          const force = 2600;
          const radius = 1 + Math.min(1.2, speed * 0.22);
          for (let i = 1; i <= steps; i++) {
            const k = i / steps;
            splat(
              pointer.fromX + (pointer.x - pointer.fromX) * k,
              pointer.fromY + (pointer.y - pointer.fromY) * k,
              (mx / steps) * force,
              (my / steps) * force,
              amount,
              radius
            );
          }
          energy = 1;
        }
      } else {
        energy = Math.max(0, energy - dt * 0.42);
      }

      if (energy <= 0.002) {
        // Asleep: clear once, then leave the canvas (and the GPU) alone
        if (!canvasClear) {
          gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          canvasClear = true;
        }
        return;
      }
      canvasClear = false;
      gl.disable(gl.BLEND);

      // 1. Curl
      bindQuad(curlShader.program);
      gl.uniform2f(curlShader.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(curlShader.uniforms.uVelocity, velocity.read.attach(0));
      blit(curl);

      // 2. Gentle vorticity: soft eddies instead of a turbulent burst
      bindQuad(vorticityShader.program);
      gl.uniform2f(vorticityShader.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(vorticityShader.uniforms.uVelocity, velocity.read.attach(0));
      gl.uniform1i(vorticityShader.uniforms.uCurl, curl.attach(1));
      gl.uniform1f(vorticityShader.uniforms.curl, 12.0);
      gl.uniform1f(vorticityShader.uniforms.dt, dt);
      blit(velocity.write);
      velocity.swap();

      // 3. Divergence
      bindQuad(divergenceShader.program);
      gl.uniform2f(divergenceShader.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(divergenceShader.uniforms.uVelocity, velocity.read.attach(0));
      blit(divergence);

      // 4. Clear pressure
      bindQuad(clearShader.program);
      gl.uniform1i(clearShader.uniforms.uTexture, pressure.read.attach(0));
      gl.uniform1f(clearShader.uniforms.value, 0.8);
      blit(pressure.write);
      pressure.swap();

      // 5. Pressure Jacobi iterations
      bindQuad(pressureShader.program);
      gl.uniform2f(pressureShader.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(pressureShader.uniforms.uDivergence, divergence.attach(0));
      for (let i = 0; i < 14; i++) {
        gl.uniform1i(pressureShader.uniforms.uPressure, pressure.read.attach(1));
        blit(pressure.write);
        pressure.swap();
      }

      // 6. Gradient subtraction
      bindQuad(gradientSubtractShader.program);
      gl.uniform2f(gradientSubtractShader.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(gradientSubtractShader.uniforms.uPressure, pressure.read.attach(0));
      gl.uniform1i(gradientSubtractShader.uniforms.uVelocity, velocity.read.attach(1));
      blit(velocity.write);
      velocity.swap();

      // 7. Advect velocity (viscous: settles quickly)
      bindQuad(advectionShader.program);
      gl.uniform2f(advectionShader.uniforms.texelSize, velocity.texelSizeX, velocity.texelSizeY);
      gl.uniform1i(advectionShader.uniforms.uVelocity, velocity.read.attach(0));
      gl.uniform1i(advectionShader.uniforms.uSource, velocity.read.attach(0));
      gl.uniform1f(advectionShader.uniforms.dt, dt);
      gl.uniform1f(advectionShader.uniforms.dissipation, 1.9);
      blit(velocity.write);
      velocity.swap();

      // 8. Advect thickness
      gl.uniform2f(advectionShader.uniforms.texelSize, dye.texelSizeX, dye.texelSizeY);
      gl.uniform1i(advectionShader.uniforms.uVelocity, velocity.read.attach(0));
      gl.uniform1i(advectionShader.uniforms.uSource, dye.read.attach(1));
      gl.uniform1f(advectionShader.uniforms.dissipation, 1.4);
      blit(dye.write);
      dye.swap();

      // 9. Display as clear liquid (adapts specular & shadow over obsidian dark band too)
      const pointerDocY = scrollYRef.current + (1.0 - pointer.y) * viewportRef.current.h;
      const overDarkBand =
        darkBands.darkBottom > 0 &&
        pointerDocY >= (darkBands.portalTop || darkBands.darkTop) &&
        pointerDocY <= darkBands.darkBottom;
      const isDark =
        document.documentElement.classList.contains("dark") || overDarkBand ? 1.0 : 0.0;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

      bindQuad(displayShader.program);
      // Normals from a ~1.5 dye-texel neighbourhood: smooth, glassy surfaces
      gl.uniform2f(displayShader.uniforms.texelSize, dye.texelSizeX * 1.5, dye.texelSizeY * 1.5);
      gl.uniform1i(displayShader.uniforms.uTexture, dye.read.attach(0));
      gl.uniform1f(displayShader.uniforms.uOpacity, Math.min(1, energy * 4));
      gl.uniform1f(displayShader.uniforms.uDarkMode, isDark);
      gl.uniform1f(displayShader.uniforms.uBump, 7.5);
      blit(null);
    };

    const offFrame = addFrameListener(step);

    return () => {
      offFrame();
      offLayout();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("resize", resizeCanvas);
    };
  }, [addFrameListener, addLayoutListener, scrollYRef, viewportRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="fluid-cursor-canvas"
    />
  );
};
