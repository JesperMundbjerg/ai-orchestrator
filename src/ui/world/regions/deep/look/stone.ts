// The stone's close surface as one tiling picture, made on the GPU the first time the caves are neared
// (nothing to download): angular broken faces at four sizes, cracks, grain. Its slope (rg), height (b)
// and mineral speckle (a), with mips and anisotropic filtering, so a wall seen along its face stays
// sharp one way without shimmering the other. Drawn a strip at a time, so no frame waits for it.
import { GLSL3, LinearFilter, LinearMipmapLinearFilter, Mesh, NoBlending, OrthographicCamera, PlaneGeometry, RawShaderMaterial, RepeatWrapping, Scene, WebGLRenderTarget, type Texture, type WebGLRenderer } from "three";

const SIZE = 1024, STRIPS = 16;
/** The slope is stored divided by this (height per width of the picture). */
export const STONE_SLOPE = 9;

const FRAGMENT = /* glsl */ `
precision highp float; precision highp int;
uniform float uSize;
out vec4 color;
float rnd(ivec2 c, int s) {
  uint h = uint(c.x) * 374761393u ^ uint(c.y) * 668265263u ^ uint(s) * 2246822519u;
  h = (h ^ (h >> 13)) * 1274126177u; return float((h ^ (h >> 16)) >> 8) / 16777216.0;
}
// Stone broken into faces: every cell a flat face at its own depth and tilt, met at a sharp edge. x: height, y: how near an edge (0 on it).
vec2 broken(vec2 uv, ivec2 cells, int s, float tilt, float sharp) {
  vec2 p = uv * vec2(cells); ivec2 i = ivec2(floor(p)); vec2 f = p - vec2(i);
  float sum = 0.0, all = 0.0, near = 9.0, next = 9.0;
  for (int b = -1; b <= 1; b++) for (int a = -1; a <= 1; a++) { 
    ivec2 c = i + ivec2(a, b), w = ivec2((c.x % cells.x + cells.x) % cells.x, (c.y % cells.y + cells.y) % cells.y);
    vec2 v = vec2(a, b) + 0.1 + 0.8 * vec2(rnd(w, s), rnd(w, s + 1)) - f; float d = length(v);
    if (d < near) { next = near; near = d; } else next = min(next, d);
    float weight = exp(-d * sharp);
    sum += weight * (rnd(w, s + 2) - 0.5 + dot(v, vec2(rnd(w, s + 3), rnd(w, s + 4)) - 0.5) * tilt); all += weight;
  }
  return vec2(sum / all, next - near);
}
float soft(vec2 uv, int n, int s) {
  vec2 p = uv * float(n); ivec2 i = ivec2(floor(p)); vec2 f = p - vec2(i); f = f * f * (3.0 - 2.0 * f);
  #define AT(a, b) rnd(ivec2((i.x + a) % n, (i.y + b) % n), s)
  return mix(mix(AT(0, 0), AT(1, 0), f.x), mix(AT(0, 1), AT(1, 1), f.x), f.y) - 0.5;
}
float height(vec2 uv) {
  // The edges wander a little, or they would be ruled lines.
  uv += vec2(soft(uv, 24, 90), soft(uv, 24, 91)) * 0.01 + vec2(soft(uv, 64, 92), soft(uv, 64, 93)) * 0.0025;
  vec2 a = broken(uv, ivec2(4, 6), 1, 1.6, 26.0), b = broken(uv, ivec2(9, 14), 11, 1.7, 22.0), c = broken(uv, ivec2(23, 31), 21, 1.8, 16.0), d = broken(uv, ivec2(57, 71), 31, 1.9, 12.0);
  float worn = smoothstep(-0.25, 0.3, soft(uv, 5, 95) + 0.5 * soft(uv, 11, 96));
  float h = a.x * 0.52 + b.x * 0.26 * mix(0.5, 1.0, worn) + c.x * 0.115 * worn + d.x * 0.045;
  // Cracks run along some of the faces' edges.
  h -= 0.16 * (1.0 - smoothstep(0.0, 0.05, a.y)) * smoothstep(0.0, 0.25, soft(uv, 7, 97) + 0.1);
  h -= 0.03 * (1.0 - smoothstep(0.0, 0.07, b.y)) * smoothstep(0.0, 0.2, soft(uv, 9, 98));
  return h + soft(uv, 128, 99) * 0.014 + soft(uv, 256, 100) * 0.007;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uSize; float e = 1.0 / uSize, h = height(uv);
  vec2 slope = vec2(height(uv + vec2(e, 0.0)) - height(uv - vec2(e, 0.0)), height(uv + vec2(0.0, e)) - height(uv - vec2(0.0, e))) / (2.0 * e);
  float speck = 0.5 + 0.6 * soft(uv, 200, 101) + 0.5 * soft(uv, 90, 102) + 0.4 * soft(uv, 31, 103);
  color = vec4(slope / ${(STONE_SLOPE * 2).toFixed(1)} + 0.5, clamp(h + 0.5, 0.0, 1.0), clamp(speck, 0.0, 1.0));
}`;

/** Draws the picture, a strip every few milliseconds. `ready` resolves when it may be used. */
export function stoneTexture(gl: WebGLRenderer): { texture: Texture; ready: Promise<void>; dispose(): void } {
  const target = new WebGLRenderTarget(SIZE, SIZE, {
    depthBuffer: false, generateMipmaps: false, wrapS: RepeatWrapping, wrapT: RepeatWrapping,
    minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, anisotropy: Math.min(8, gl.capabilities.getMaxAnisotropy()),
  });
  const material = new RawShaderMaterial({
    glslVersion: GLSL3, uniforms: { uSize: { value: SIZE } }, depthTest: false, depthWrite: false, blending: NoBlending,
    vertexShader: "in vec3 position; void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }", fragmentShader: FRAGMENT,
  });
  const mesh = new Mesh(new PlaneGeometry(2, 2), material), scene = new Scene(), camera = new OrthographicCamera();
  mesh.frustumCulled = false;
  scene.add(mesh);
  let gone = false;
  const draw = async () => {
    await gl.compileAsync(scene, camera).catch(() => {});
    const tall = SIZE / STRIPS;
    for (let i = 0; i < STRIPS && !gone; i++) {
      const before = gl.getRenderTarget(), clears = gl.autoClear;
      target.scissorTest = true;
      target.scissor.set(0, i * tall, SIZE, tall);
      // The mips with the last strip.
      target.texture.generateMipmaps = i === STRIPS - 1;
      gl.autoClear = false;
      gl.setRenderTarget(target);
      gl.render(scene, camera);
      gl.setRenderTarget(before);
      gl.autoClear = clears;
      await new Promise((r) => setTimeout(r, 4));
    }
    mesh.geometry.dispose(); material.dispose();
  };
  return { texture: target.texture, ready: draw(), dispose() { gone = true; target.dispose(); } };
}
