export const curvedPlaneVertexShader = /* glsl */ `
  uniform float uShowRatio;
  uniform vec2 uFromCenter;
  uniform vec2 uFromSize;
  uniform vec2 uFromSizePx;
  uniform vec2 uToCenter;
  uniform vec2 uToSize;
  uniform vec2 uToSizePx;
  uniform float uTime;
  uniform float uHover;
  uniform vec2 uPointerLocal;

  varying vec2 vUv;
  varying vec2 vScreenUv;
  varying float vLocalRatio;
  varying vec2 vSizePx;

  void main() {
    vUv = uv;

    // Exact Lusion-style vertex-staggered placement weight for liquid trapezoid morph
    float placementWeight = 1.0 - (pow(uv.x * uv.x, 0.75) + pow(1.0 - uv.y, 1.5)) * 0.5;
    float localRatio = smoothstep(placementWeight * 0.3, 0.7 + placementWeight * 0.3, uShowRatio);

    vec2 curCenter = mix(uFromCenter, uToCenter, localRatio);
    vec2 curSize = mix(uFromSize, uToSize, localRatio);

    // Iconic horizontal sweep arc in mid-flight
    float flightArc = sin(localRatio * 3.14159265);
    curCenter.x += flightArc * curSize.x * 0.085;

    // Organic S-curve Z rotation during expansion
    float rot = (smoothstep(0.0, 1.0, localRatio) - localRatio) * -0.45;
    float c = cos(rot);
    float s = sin(rot);
    vec2 localOffset = position.xy * curSize;
    vec2 rotated = vec2(
      localOffset.x * c - localOffset.y * s,
      localOffset.x * s + localOffset.y * c
    );

    // Subtle forward depth lift during flight + tactile cursor wave once settled
    float flightZ = flightArc * 0.42;
    float dist = length(uv - uPointerLocal);
    float wave = sin(dist * 18.0 - uTime * 4.4) * exp(-dist * 4.6) * uHover * localRatio * 0.022;

    vec3 worldPos = vec3(curCenter + rotated, flightZ + wave);

    vLocalRatio = localRatio;
    vSizePx = mix(uFromSizePx, uToSizePx, localRatio);

    vec4 clipPos = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
    vScreenUv = clipPos.xy / max(0.0001, clipPos.w) * 0.5 + 0.5;
    gl_Position = clipPos;
  }
`;

export const curvedPlaneFragmentShader = /* glsl */ `
  precision highp float;

  uniform sampler2D uMap;
  uniform sampler2D uScreenPaint;
  uniform float uRadiusPx;
  uniform float uTexAspect;
  uniform float uOpacity;
  uniform float uHover;
  uniform float uTime;
  uniform vec2 uPointerLocal;

  varying vec2 vUv;
  varying vec2 vScreenUv;
  varying float vLocalRatio;
  varying vec2 vSizePx;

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
    vec2 halfSize = vSizePx * 0.5;
    vec2 pxCoord = (vUv - 0.5) * vSizePx;
    float radius = min(uRadiusPx, min(halfSize.x, halfSize.y));
    float sdf = roundedBoxSDF(pxCoord, halfSize, radius);
    float aa = max(0.75, fwidth(sdf));
    float mask = 1.0 - smoothstep(-aa, aa, sdf);

    if (mask <= 0.002 || uOpacity <= 0.002) discard;

    // Subtle fluid cursor wake distortion when settled on the large stage
    vec4 paint = texture2D(uScreenPaint, clamp(vScreenUv, vec2(0.0), vec2(1.0)));
    vec2 wakeVel = (paint.rg - 0.5) * 2.0;
    float wakeEnergy = paint.b;

    vec2 toCursor = vUv - uPointerLocal;
    float dist = length(toCursor);
    float ripple = sin(dist * 22.0 - uTime * 4.8) * exp(-dist * 5.2) * uHover * vLocalRatio;
    vec2 rippleDir = dist > 0.0001 ? toCursor / dist : vec2(0.0);

    float planeAspect = vSizePx.x / max(1.0, vSizePx.y);
    vec2 uv = coverUv(vUv, planeAspect, uTexAspect);
    uv += wakeVel * 0.007 * vLocalRatio * (0.35 + wakeEnergy * 0.85);
    uv += rippleDir * ripple * 0.005;
    uv = clamp(uv, vec2(0.001), vec2(0.999));

    float ca = (wakeEnergy * 0.0018 + abs(ripple) * 0.0014) * vLocalRatio;
    float r = texture2D(uMap, clamp(uv + vec2(ca, 0.0), vec2(0.0), vec2(1.0))).r;
    float g = texture2D(uMap, uv).g;
    float b = texture2D(uMap, clamp(uv - vec2(ca, 0.0), vec2(0.0), vec2(1.0))).b;
    vec3 fullCol = vec3(r, g, b);

    // Iconic cobalt duotone in thumbnail state -> blooms to full Velox color on expansion
    float luma = dot(fullCol, vec3(0.299, 0.587, 0.114));
    vec3 tinted = max(vec3(0.11, 0.21, 0.96), vec3(luma * 1.15));
    vec3 col = mix(tinted, fullCol, smoothstep(0.06, 0.88, vLocalRatio));

    // Crisp 1.25px bezel hairline along the 20px rounded perimeter
    float borderBand = smoothstep(-2.2, -0.5, sdf) * (1.0 - smoothstep(-0.2, 0.8, sdf));
    vec3 rimCol = mix(vec3(0.35, 0.54, 1.0), vec3(0.42, 0.52, 0.78), vLocalRatio);
    col = mix(col, rimCol, borderBand * (0.28 + uHover * 0.18));

    gl_FragColor = vec4(col, mask * uOpacity);
  }
`;
