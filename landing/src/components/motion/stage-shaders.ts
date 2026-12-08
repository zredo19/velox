/**
 * GLSL for the scroll-drawn sunset ribbon, the thumb -> stage reel morph,
 * and the Lusion-style WebGL Featured Work showcase cards.
 * All three live in an orthographic pixel-space scene (x right, y down, 1 unit = 1 CSS px).
 * Colors are passed as raw sRGB vec3 (no color management) so they match the CSS.
 */

const HSV_HELPERS = /* glsl */ `
  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }
  vec3 rgb2hsv(vec3 c) {
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    float e = 1.0e-10;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
  }
  // Shortest-path hue interpolation (Lusion's lerpHSV)
  vec3 lerpHSV(vec3 a, vec3 b, float x) {
    float hue = (mod(mod((b.x - a.x), 1.0) + 1.5, 1.0) - 0.5) * x + a.x;
    return vec3(hue, mix(a.yz, b.yz, x));
  }
  vec3 ribbonColor(vec3 c0, vec3 c1, float r) {
    float m = 1.0 - pow(1.0 - clamp(r, 0.0, 1.0), 2.0);
    return hsv2rgb(lerpHSV(rgb2hsv(c0), rgb2hsv(c1), m));
  }
`;

export const ribbonVertexShader = /* glsl */ `
  attribute float aLineRatio;
  attribute float aSide;
  attribute float aAo;
  varying float vLineRatio;
  varying float vSide;
  varying float vAo;
  void main() {
    vLineRatio = aLineRatio;
    vSide = aSide;
    vAo = aAo;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const ribbonFragmentShader = /* glsl */ `
  precision highp float;
  uniform float uShowRatio;
  uniform float uAoThreshold;
  uniform float uOpacity;
  uniform vec3 uColorStart;
  uniform vec3 uColorEnd;
  varying float vLineRatio;
  varying float vSide;
  varying float vAo;
  ${HSV_HELPERS}
  void main() {
    if (vLineRatio > uShowRatio) discard;
    // Dynamic crossing shadow appears smoothly as the upper loop crosses over the descending leg
    float ao = 0.86 + 0.14 * vAo;
    float aoRatio = clamp((uShowRatio - (uAoThreshold - 0.02)) / 0.04, 0.0, 1.0);
    vec3 col = ribbonColor(uColorStart, uColorEnd, vLineRatio) * min(1.0, ao + 1.0 - aoRatio);
    // Vector-crisp edges: flat color, antialiased with screen-space derivatives
    float d = abs(vSide - 0.5);
    float alpha = clamp((0.5 - d) / max(fwidth(d), 0.0001), 0.0, 1.0) * uOpacity;
    if (alpha <= 0.002) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

export const ribbonTipVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const ribbonTipFragmentShader = /* glsl */ `
  precision highp float;
  uniform float uTipRatio;
  uniform float uTipAo;
  uniform float uOpacity;
  uniform vec3 uColorStart;
  uniform vec3 uColorEnd;
  varying vec2 vUv;
  ${HSV_HELPERS}
  void main() {
    float dist = length(vUv * 2.0 - 1.0);
    float alpha = smoothstep(1.0, 1.0 - max(fwidth(dist), 0.004), dist) * uOpacity;
    if (alpha <= 0.002) discard;
    gl_FragColor = vec4(ribbonColor(uColorStart, uColorEnd, uTipRatio) * uTipAo, alpha);
  }
`;

/**
 * Reel plane. position.xy in [-0.5, 0.5] (PlaneGeometry 1x1), uv.y = 1 at the top.
 * Each vertex gets its own progress (Lusion's placementWeight): the top-right corner
 * leads, the bottom-left lags, which bends the card into a curved trapezoid mid-flight.
 */
export const reelVertexShader = /* glsl */ `
  uniform float uShowRatio;
  uniform float uVelocity; // spring velocity of uShowRatio (per second, signed)
  uniform vec2 uFromCenter;
  uniform vec2 uFromSize;
  uniform vec2 uToCenter;
  uniform vec2 uToSize;
  uniform float uHover;
  uniform vec2 uPointer;
  uniform float uTime;
  varying vec2 vUv;
  varying vec2 vSize;
  varying float vRatio;

  void main() {
    vUv = uv;
    float x = uv.x;
    float yDom = 1.0 - uv.y; // 0 = top, 1 = bottom (DOM convention)
    float placementWeight = 1.0 - (pow(x * x, 0.75) + pow(1.0 - yDom, 1.5)) * 0.5;
    float r = smoothstep(placementWeight * 0.3, 0.7 + placementWeight * 0.3, uShowRatio);

    vec2 size = mix(uFromSize, uToSize, r);
    vec2 center = mix(uFromCenter, uToCenter, r);
    // Sideways swing in mid flight (peaks at r = 0.5)
    center.x += size.x * 0.1 * (0.5 - 0.5 * cos(r * 6.2831853));

    // Organic S-curve tilt that settles back to zero
    float rot = (smoothstep(0.0, 1.0, r) - r) * -0.5;
    vec2 local = vec2(position.x, -position.y) * size; // y down

    // Viscous body: while the sheet travels, its middle trails behind the edges like
    // dough, then relaxes flat as the spring settles (velocity -> 0).
    float v = clamp(uVelocity, -2.6, 2.6);
    float bowX = 1.0 - pow(2.0 * x - 1.0, 2.0);
    float bowY = 1.0 - pow(2.0 * yDom - 1.0, 2.0);
    local.y -= bowX * size.y * 0.055 * v;
    local.x -= bowY * size.x * 0.012 * v;
    float c = cos(rot);
    float s = sin(rot);
    local = vec2(local.x * c - local.y * s, local.x * s + local.y * c);

    // Tactile ripple once the stage has landed and the pointer is over it
    float dist = length(uv - uPointer);
    float wave = sin(dist * 16.0 - uTime * 4.0) * exp(-dist * 4.5) * uHover * r;
    local *= 1.0 + wave * 0.006;

    vSize = size;
    vRatio = r;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(center + local, 0.0, 1.0);
  }
`;

export const reelFragmentShader = /* glsl */ `
  precision highp float;
  uniform sampler2D uTexA;
  uniform sampler2D uTexB;
  uniform float uAspectA;
  uniform float uAspectB;
  uniform float uMix;
  uniform float uRadius;
  uniform vec3 uTint;
  uniform float uOpacity;
  uniform float uHover;
  uniform vec2 uPointer;
  uniform float uTime;
  varying vec2 vUv;
  varying vec2 vSize;
  varying float vRatio;

  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  vec2 coverUv(vec2 uv, float planeAspect, float texAspect, float zoom) {
    vec2 o = uv - 0.5;
    if (planeAspect > texAspect) o.y *= texAspect / planeAspect;
    else o.x *= planeAspect / texAspect;
    return o / zoom + 0.5;
  }

  void main() {
    vec2 half_ = vSize * 0.5;
    float radius = min(uRadius, min(half_.x, half_.y));
    float d = sdRoundedBox((vUv - 0.5) * vSize, half_, radius);
    float mask = 1.0 - smoothstep(-0.75, 0.75, d);
    if (mask <= 0.002) discard;

    float planeAspect = vSize.x / max(1.0, vSize.y);
    // Slight push-in while flying, settles at 1.0
    float zoom = 1.0 + 0.08 * (1.0 - vRatio);
    vec2 toPointer = vUv - uPointer;
    float pd = length(toPointer);
    vec2 ripple = pd > 0.0001 ? toPointer / pd * sin(pd * 22.0 - uTime * 4.6) * exp(-pd * 5.0) * 0.004 * uHover : vec2(0.0);

    vec3 a = texture2D(uTexA, clamp(coverUv(vUv, planeAspect, uAspectA, zoom) + ripple, 0.001, 0.999)).rgb;
    vec3 b = texture2D(uTexB, clamp(coverUv(vUv, planeAspect, uAspectB, zoom) + ripple, 0.001, 0.999)).rgb;
    vec3 col = mix(a, b, uMix);

    // Sunset-red duotone while it is a thumbnail, full color once it lands
    float luma = dot(col, vec3(0.299, 0.587, 0.114));
    vec3 tinted = max(uTint, vec3(luma * 1.12));
    col = mix(tinted, col, smoothstep(0.08, 0.92, vRatio));

    // Thin bezel highlight on the rounded edge
    float rim = smoothstep(-2.4, -0.6, d) * (1.0 - smoothstep(-0.4, 0.8, d));
    col = mix(col, vec3(1.0), rim * 0.12);

    gl_FragColor = vec4(col, mask * uOpacity);
  }
`;

/**
 * Lusion Featured Work card shader (ProjectItem.ufxMesh equivalent):
 *  - Lateral fan-in + rotation reveal (expoOut) + SDF rounded mask growth (0.72 -> 1.0)
 *  - Scroll-velocity barrel warp (baseUv.x -= (screenUv.x - 0.5) * (1 - sin(screenUv.y * PI)) * ripple)
 *  - Spring-driven hover zoom + procedural 3D depth relief parallax + kinetic micro-shift pulse
 *  - Subtle optical depth-of-field edge softness & warm specular focus sheen
 */
export const featuredCardVertexShader = /* glsl */ `
  uniform vec2 uCenter;
  uniform vec2 uSize;
  uniform vec2 uOffset;
  uniform float uRotation;
  varying vec2 vUv;

  void main() {
    vUv = uv;
    vec2 local = vec2(position.x, -position.y) * uSize;
    float c = cos(uRotation);
    float s = sin(uRotation);
    local = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(uCenter + uOffset + local, 0.0, 1.0);
  }
`;

export const featuredCardFragmentShader = /* glsl */ `
  precision highp float;
  uniform sampler2D uTexture;
  uniform vec2 uTextureSize;
  uniform vec2 uDomSize;
  uniform vec2 uResolution;
  uniform float uShowRatio;
  uniform float uZoomRatio;
  uniform vec3 uFocusPos;
  uniform vec2 uShiftXY;
  uniform float uRippleStrength;
  uniform float uRadius;
  uniform float uHover;
  varying vec2 vUv;

  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  vec2 toCoverUv(vec2 localPx) {
    float scale = max(uDomSize.x / max(1.0, uTextureSize.x), uDomSize.y / max(1.0, uTextureSize.y));
    return localPx / (uTextureSize * scale) + 0.5;
  }

  // Smooth curved-glass depth surface (zero high-frequency text tearing on crisp UI screenshots)
  float sampleDepth(vec2 texUv) {
    vec2 c = (texUv - 0.5) * 2.0;
    float r2 = clamp(dot(c, c), 0.0, 1.5);
    return clamp(1.0 - r2 * 0.42, 0.0, 1.0);
  }

  void main() {
    // 1. Lusion scroll-velocity horizontal barrel bend
    vec2 screenUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
    vec2 baseUv = vUv;
    baseUv.x -= (screenUv.x - 0.5) * (1.0 - sin(screenUv.y * 3.1415926)) * uRippleStrength;

    // 2. Animated SDF rounded-box reveal (grows smoothly from 0.72 -> 1.0)
    vec2 maskSize = uDomSize * mix(0.72, 1.0, uShowRatio);
    vec2 halfMask = maskSize * 0.5;
    float rad = min(uRadius, min(halfMask.x, halfMask.y));
    float d = sdRoundedBox((baseUv - 0.5) * uDomSize, halfMask, rad);
    float alpha = 1.0 - smoothstep(-0.75, 0.75, d);
    if (alpha <= 0.002) discard;

    // 3. Cover coordinates + reveal unzoom + spring hover zoom
    vec2 localPx = (baseUv - 0.5) * uDomSize;
    localPx *= mix(0.78, 1.0, uShowRatio);
    localPx *= mix(1.0, 0.945, uZoomRatio);

    // 4. Smooth 3D lens-dome parallax (Lusion inertial focus tracking without text distortion)
    float depth = sampleDepth(toCoverUv(localPx));
    vec2 focusOffset = (uFocusPos.xy / max(uDomSize.y, 1.0)) * (0.022 * depth) * uZoomRatio;
    vec2 uv = toCoverUv(localPx) + focusOffset + uShiftXY * 0.011;

    vec3 col = texture2D(uTexture, clamp(uv, 0.001, 0.999)).rgb;

    // Subtle kinetic RGB separation during the brief initial micro-shift pulse
    float shiftMag = length(uShiftXY);
    if (shiftMag > 0.02) {
      vec2 ca = uShiftXY * 0.0045;
      col.r = mix(col.r, texture2D(uTexture, clamp(uv + ca, 0.001, 0.999)).r, 0.45);
      col.b = mix(col.b, texture2D(uTexture, clamp(uv - ca, 0.001, 0.999)).b, 0.45);
    }

    // Gentle warm sunset glass sheen following pointer on hover
    vec2 focusNorm = clamp(0.5 - uFocusPos.xy / max(uDomSize, vec2(1.0)) * 0.45, 0.0, 1.0);
    float sheen = exp(-distance(baseUv, focusNorm) * 3.1) * 0.085 * uHover;
    col += vec3(0.9, 0.74, 1.0) * sheen;

    // Crisp hairline edge highlight
    float rim = smoothstep(-2.0, -0.5, d) * (1.0 - smoothstep(-0.3, 0.7, d));
    col = mix(col, vec3(1.0), rim * (0.06 + 0.08 * uHover));

    gl_FragColor = vec4(col, alpha);
  }
`;
