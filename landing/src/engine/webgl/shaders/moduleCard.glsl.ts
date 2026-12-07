export const moduleCardVertexShader = /* glsl */ `
  uniform float uHover;
  uniform float uScrollVel;
  uniform vec2 uPointerLocal;

  varying vec2 vUv;
  varying vec2 vScreenUv;
  varying vec2 vTilt;

  void main() {
    vUv = uv;
    vec3 pos = position;
    vec2 p = (uv - 0.5) * 2.0;

    // Subtle 3D parallax tilt toward hovered pointer
    vec2 pointerCentered = (uPointerLocal - 0.5) * 2.0;
    float tiltZ = (p.x * pointerCentered.x + p.y * pointerCentered.y) * uHover * 0.045;
    float liftZ = uHover * 0.06;

    // Gentle scroll-stream inertia arch
    float velArch = (1.0 - p.x * p.x) * clamp(uScrollVel * 0.0022, -0.075, 0.075);
    pos.z += tiltZ + liftZ + velArch;

    vTilt = pointerCentered;

    vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    vScreenUv = clipPos.xy / max(0.0001, clipPos.w) * 0.5 + 0.5;
    gl_Position = clipPos;
  }
`;

export const moduleCardFragmentShader = /* glsl */ `
  precision highp float;

  uniform sampler2D uMap;
  uniform sampler2D uScreenPaint;
  uniform vec2 uSizePx;
  uniform float uRadiusPx;
  uniform float uTexAspect;
  uniform float uHover;
  uniform float uZoom;
  uniform float uRipple;
  uniform float uTime;
  uniform float uOpacity;
  uniform vec2 uPointerLocal;
  uniform vec3 uAccentColor;

  varying vec2 vUv;
  varying vec2 vScreenUv;
  varying vec2 vTilt;

  float roundedBoxSDF(vec2 p, vec2 halfSize, float radius) {
    vec2 q = abs(p) - halfSize + vec2(radius);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - radius;
  }

  vec2 coverUv(vec2 uv, float planeAspect, float texAspect) {
    vec2 outUv = uv;
    if (planeAspect > texAspect) {
      float scale = texAspect / max(0.001, planeAspect);
      outUv.y = (uv.y - 0.5) * scale + 0.5;
    } else {
      float scale = planeAspect / max(0.001, texAspect);
      outUv.x = (uv.x - 0.5) * scale + 0.5;
    }
    return outUv;
  }

  void main() {
    vec2 halfSize = uSizePx * 0.5;
    vec2 pxCoord = (vUv - 0.5) * uSizePx;
    float radius = min(uRadiusPx, min(halfSize.x, halfSize.y));
    float sdf = roundedBoxSDF(pxCoord, halfSize, radius);
    float aa = max(0.75, fwidth(sdf));
    float mask = 1.0 - smoothstep(-aa, aa, sdf);

    if (mask <= 0.002 || uOpacity <= 0.002) discard;

    float planeAspect = uSizePx.x / max(1.0, uSizePx.y);
    vec2 uv = coverUv(vUv, planeAspect, uTexAspect);

    // SecondOrderDynamics-driven hover zoom + subtle inner parallax shift
    float invZoom = 1.0 / max(1.0, uZoom);
    vec2 parallax = (uPointerLocal - 0.5) * 0.028 * uHover;
    uv = (uv - 0.5) * invZoom + 0.5 - parallax;

    // Interactive hover ripple pulse
    vec2 delta = vUv - uPointerLocal;
    delta.x *= planeAspect;
    float dist = length(delta);
    float ringWave = sin(dist * 22.0 - uTime * 5.6) * exp(-dist * 4.5) * uRipple;
    vec2 dir = dist > 0.0001 ? delta / dist : vec2(0.0);

    // Subtle velocity wake distortion from shared ScreenPaintFBO
    vec4 paint = texture2D(uScreenPaint, clamp(vScreenUv, vec2(0.0), vec2(1.0)));
    vec2 wakeVel = (paint.rg - 0.5) * 2.0;
    float wakeEnergy = paint.b;

    uv += dir * ringWave * 0.011 + wakeVel * 0.006 * uHover * (0.4 + wakeEnergy);
    uv = clamp(uv, vec2(0.001), vec2(0.999));

    float ca = abs(ringWave) * 0.0026 + wakeEnergy * 0.0014 * uHover;
    float r = texture2D(uMap, clamp(uv + vec2(ca, 0.0), vec2(0.0), vec2(1.0))).r;
    float g = texture2D(uMap, uv).g;
    float b = texture2D(uMap, clamp(uv - vec2(ca, 0.0), vec2(0.0), vec2(1.0))).b;
    vec3 col = vec3(r, g, b);

    // Soft radial pointer specular sheen on hover (linear space)
    float sheen = exp(-dist * dist * 3.8) * uHover * 0.042;
    col += mix(vec3(1.0), uAccentColor, 0.35) * sheen;

    // Crisp hairline border transitioning subtly toward card accent on hover
    float border = smoothstep(-2.1, -0.5, sdf) * (1.0 - smoothstep(-0.2, 0.7, sdf));
    vec3 rimCol = mix(vec3(0.65), uAccentColor, uHover * 0.78);
    col = mix(col, rimCol, border * (0.14 + uHover * 0.44));

    gl_FragColor = vec4(col, mask * uOpacity);
    #include <colorspace_fragment>
  }
`;
