export const ribbonVertexShader = /* glsl */ `
  attribute float aLineRatio;
  attribute float aSide;
  attribute float aOverlapAo;

  varying float vLineRatio;
  varying float vSide;
  varying float vOverlapAo;

  void main() {
    vLineRatio = aLineRatio;
    vSide = aSide;
    vOverlapAo = aOverlapAo;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const ribbonFragmentShader = /* glsl */ `
  precision highp float;

  uniform float uShowRatio;
  uniform float uOpacity;
  uniform vec3 uHsvStart; // #2A38EE
  uniform vec3 uHsvEnd;   // #5A90FF

  varying float vLineRatio;
  varying float vSide;
  varying float vOverlapAo;

  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }

  void main() {
    if (vLineRatio > uShowRatio || uOpacity <= 0.002) discard;

    // Smooth quadratic HSV progression from deep royal #2A38EE to luminous cobalt #5A90FF
    float mixRatio = 1.0 - pow(1.0 - clamp(vLineRatio, 0.0, 1.0), 2.0);
    vec3 col = hsv2rgb(mix(uHsvStart, uHsvEnd, mixRatio)) * vOverlapAo;

    // Vector-sharp screen-space fwidth edge antialiasing (zero specular / zero 3D hose shading)
    float d = abs(vSide - 0.5);
    float alpha = clamp((0.5 - d) / max(fwidth(d), 0.001), 0.0, 1.0) * uOpacity;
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
  uniform float uOpacity;
  uniform vec3 uHsvStart;
  uniform vec3 uHsvEnd;

  varying vec2 vUv;

  vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
  }

  void main() {
    if (uOpacity <= 0.002) discard;

    vec2 p = vUv * 2.0 - 1.0;
    float dist = length(p);
    float aa = max(fwidth(dist), 0.004);
    float alpha = smoothstep(1.0, 1.0 - aa, dist) * uOpacity;
    if (alpha <= 0.002) discard;

    // Identical flat HSV color at the active stroke tip for a seamless round cap
    float mixRatio = 1.0 - pow(1.0 - clamp(uTipRatio, 0.0, 1.0), 2.0);
    vec3 col = hsv2rgb(mix(uHsvStart, uHsvEnd, mixRatio));

    gl_FragColor = vec4(col, alpha);
  }
`;
