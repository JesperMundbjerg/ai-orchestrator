// Dev-only page for `PEOPLE_MIXES=1 node test/people.viewer.mjs OUT`: every hair, thing on the head and set of clothes the
// office can give out (look.ts), in the office's poses, each from eight sides. `__sheet` draws them as contact sheets;
// `__audit` looks for holes by counting: drawn again flat, a colour a kind of surface, a spot where the inside of a shell
// is seen, or a small one of skin, shirt or hair in the middle of what covers it, is a fault.
import { AmbientLight, Color, DirectionalLight, Group, HemisphereLight, Matrix4, NearestFilter, NoToneMapping, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer, WebGLRenderTarget, Euler, type MeshStandardMaterial } from "three";
import { Crowd, COLOURS, type Person } from "../src/ui/world/people/crowd.ts";
import { PeopleStore } from "../src/ui/world/people/model.ts";
import { newPose } from "../src/ui/world/people/figure.ts";
import { colleague } from "../src/ui/world/people/office.ts";
import { lined } from "../src/ui/world/people/staff.ts";
import { rigPose, type Bearing, type RigJoints } from "../src/ui/world/people/rig.ts";
import { ACCESSORIES, BOTTOMS, HAIR_STYLES, lookFor, TOPS, type Look } from "../src/ui/world/look.ts";

interface Mix { name: string; look: Look; head: boolean }
const base = lookFor("someone"), uniq = <T,>(a: readonly T[]) => [...new Set(a)], mixes: Mix[] = [];
for (const who of ["m", "w"] as const) {
  for (const accessory of uniq(ACCESSORIES)) for (const hairStyle of HAIR_STYLES) mixes.push({ head: true, name: `${who} ${hairStyle} ${accessory}`, look: { ...base, who, hairStyle, accessory, top: "tee", bottoms: "trousers" } });
  for (const top of uniq(TOPS)) for (const bottoms of uniq(BOTTOMS)) if (who === "w" || bottoms !== "skirt") mixes.push({ head: false, name: `${who} ${top} ${bottoms}`, look: { ...base, who, top, bottoms, hairStyle: "short", accessory: "none" } });
}
/** Joint turns as the office makes them: back, head, thighs, knees, upper arms (forward, out), elbows. The first of a pair is at -x. */
type Turns = { back?: number; legs?: [number, number]; knees?: [number, number]; arms?: [number, number]; out?: [number, number]; elbows?: [number, number]; on?: Partial<Bearing> };
const POSES: Record<string, Turns> = {
  stand: { on: { loose: 1 } },
  walk: { legs: [0.5, -0.5], arms: [-0.45, 0.45], on: { loose: 1 } },
  work: { back: 0.32, arms: [-0.9, -1.2], elbows: [-0.5, -0.4] },
  sit: { legs: [-1.5, -1.5], knees: [1.5, 1.5], arms: [-0.45, -0.45], elbows: [-0.7, -0.7], on: { stance: "sit" } },
  hang: { arms: [-2.9, -2.9], out: [-0.25, 0.25], on: { stance: "hang", bar: true, planted: false } },
  squat: { back: 0.5, legs: [-1.5, -1.5], knees: [1.9, 1.9], arms: [-1.9, -1.9], on: { planted: true } },
};
const SIDES: Record<string, [yaw: number, tip: number]> = { front: [0, 0.05], left: [-1.57, 0.05], behind: [Math.PI, 0.1], right: [1.57, 0.05], above: [0.3, 1.15], "above behind": [Math.PI, 0.75], "behind left": [-2.4, 0.3], "front right": [0.8, 0.35] };

const W = 1600, H = 1000, gl = new WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
gl.setSize(W, H); gl.setPixelRatio(1); gl.toneMapping = NoToneMapping;
document.body.append(gl.domElement);
const scene = new Scene();
scene.background = new Color("#bcd6ea");
scene.add(new HemisphereLight("#dcecff", "#b9a98c", 1.25), new AmbientLight("#ffffff", 0.35));
const sun = new DirectionalLight("#fff1d8", 2.6);
sun.position.set(3, 7, 9);
scene.add(sun);
const flat = { value: 0 }, pose = newPose(), camera = new PerspectiveCamera(12, 1, 0.1, 50);
/** Flat: each surface in the number of its first colour; the inside of the body, whose skin nobody is to see from behind, as INSIDE. */
const INSIDE = 20;
function numbered(m: MeshStandardMaterial): MeshStandardMaterial {
  const was = m.onBeforeCompile;
  m.onBeforeCompile = (shader, gl) => {
    was.call(m, shader, gl);
    shader.uniforms.flatly = flat;
    shader.vertexShader = shader.vertexShader.replace("void main() {", "varying float vKind;\nvoid main() {\n vKind = look.x;");
    const end = shader.fragmentShader.lastIndexOf("}");
    shader.fragmentShader = `uniform float flatly;\nvarying float vKind;\n${shader.fragmentShader.slice(0, end)}
if ( flatly > 0.5 ) {
  gl_FragColor = vec4( ( gl_FrontFacing || vKind > ${COLOURS.indexOf("skin")}.5 ? vKind + 1.0 : ${INSIDE}.0 ) / 255.0, 0.0, 0.0, 1.0 );
}
}`;
  };
  m.customProgramCacheKey = () => "people-mixes";
  return m;
}

async function main() {
  const model = await new PeopleStore("people-office.glb").use(gl);
  const people: Person[] = mixes.map((m, i) => colleague({ ...m.look, skin: "#d49a6a", hair: "#3b2a20", shirt: "#f2c14e", pants: "#3d4a5c", jacket: "#7a2e3a", accent: "#06d6a0", shoes: "#b23a48" }, i * 4 + 2));
  // The same, bearded: a beard meets every collar and hat band.
  mixes.forEach((m, i) => { if (m.look.who === "m" && m.head) { mixes.push({ ...m, name: `${m.name} beard` }); people.push(colleague({ ...m.look, skin: "#d49a6a", hair: "#3b2a20", shirt: "#f2c14e", pants: "#3d4a5c", accent: "#06d6a0" }, i * 4 + 1)); } });
  const crowd = new Crowd(model, people, "mixes", (m) => lined(numbered(m)));
  scene.add(crowd.mesh);
  const pair = () => [new Group(), new Group()], j = { upper: new Group(), head: new Group(), legs: pair(), knees: pair(), ankles: pair(), arms: pair(), elbows: pair() } as RigJoints;
  const M = new Matrix4(), turn = new Quaternion();
  /** Person `i` alone, posed, turned to the camera's side; the middle of the picture is their head or their trunk. */
  const place = (i: number, how: string, side: string) => {
    const t = POSES[how]!, f = crowd.figure(i), m = mixes[i]!;
    j.upper!.rotation.x = t.back ?? 0;
    for (const k of [0, 1]) {
      j.legs[k]!.rotation.x = t.legs?.[k] ?? 0; j.knees[k]!.rotation.x = t.knees?.[k] ?? 0; j.ankles[k]!.rotation.x = 0;
      j.arms[k]!.rotation.set(t.arms?.[k] ?? 0, 0, t.out?.[k] ?? (k ? 0.1 : -0.1)); j.elbows[k]!.rotation.x = t.elbows?.[k] ?? -0.12;
    }
    rigPose(j, { stance: "stand", ground: 0, seat: 0.43, loose: 0, bar: false, planted: true, aside: 0, ...t.on }, 1, f, pose);
    f.solve(pose);
    f.turn.gear_L.copy(f.turn.head); f.at.gear_L.copy(f.rest.gear_L).sub(f.rest.head).add(new Vector3(0, 0, -0.014)).applyQuaternion(f.turn.head).add(f.at.head);
    const middle = m.head ? new Vector3(0, 0.12, 0).applyQuaternion(f.turn.head).add(f.at.head) : f.at.pelvis.clone().add(new Vector3(0, how === "hang" ? 0.25 : 0.05, 0.05));
    const [yaw, tip] = SIDES[side]!;
    turn.setFromEuler(new Euler(tip, yaw, 0, "XYZ"));
    mixes.forEach((_, k) => crowd.show(k, k === i));
    crowd.write(i, M.compose(middle.negate().applyQuaternion(turn), turn, new Vector3(1, 1, 1)));
  };
  /** `span` metres from the picture's top to its bottom. */
  const from = (span: number, aspect: number) => { camera.aspect = aspect; camera.position.set(0, 0, span / (2 * Math.tan(Math.PI / 30))); camera.lookAt(0, 0, 0); camera.updateProjectionMatrix(); camera.updateMatrixWorld(); };
  const span = (i: number) => (mixes[i]!.head ? 0.44 : 1.9);
  const S = 512, target = new WebGLRenderTarget(S, S, { minFilter: NearestFilter, magFilter: NearestFilter }), pixels = new Uint8Array(S * S * 4);
  const kind = (k: number) => (k === INSIDE ? "inside" : k ? COLOURS[k - 1]! : "nothing");
  const page = window as unknown as { __mixes: string[]; __poses: string[]; __sides: string[]; __sheet: unknown; __audit: unknown };
  page.__mixes = mixes.map((m) => m.name); page.__poses = Object.keys(POSES); page.__sides = Object.keys(SIDES);
  /** Cells left to right, top to bottom, `across` in a row: [mix, pose, side], and close round a spot of the audit's with its x and y, so many of the picture's 512 rows high. */
  page.__sheet = (cells: [number, string, string, number?, number?, number?][], across: number, size: number) => {
    const w = Math.floor(W / across), h = Math.floor(H / Math.ceil(cells.length / across));
    flat.value = 0;
    crowd.sized(size);
    gl.setScissorTest(false); gl.setRenderTarget(null); gl.clear();
    gl.setScissorTest(true);
    cells.forEach(([i, how, side, cx, cy, rows], n) => {
      place(i, how, side); from(span(i), cx === undefined ? w / h : 1);
      const near = rows ?? (mixes[i]!.head ? 150 : 90);
      if (cx !== undefined) camera.setViewOffset(S, S, cx - (near * w) / h / 2, cy! - near / 2, (near * w) / h, near); else camera.clearViewOffset();
      const x = (n % across) * w, y = H - (Math.floor(n / across) + 1) * h;
      gl.setViewport(x, y, w, h); gl.setScissor(x, y, w, h);
      gl.render(scene, camera);
    });
    gl.setScissorTest(false);
  };
  /** Spots of one kind smaller than `most` square centimetres, with the kind round them, in one picture. */
  page.__audit = (i: number, how: string, side: string, size: number, most = 6) => {
    flat.value = 1;
    crowd.sized(size); place(i, how, side); camera.clearViewOffset(); from(span(i), 1);
    const back = scene.background;
    scene.background = null;
    gl.setClearColor(0, 0); gl.setRenderTarget(target); gl.clear(); gl.render(scene, camera);
    gl.readRenderTargetPixels(target, 0, 0, S, S, pixels); gl.setRenderTarget(null);
    scene.background = back;
    const seen = new Uint8Array(S * S), cm = ((span(i) * 100) / S) ** 2, out: { kind: string; round: string; cm2: number; x: number; y: number }[] = [];
    for (let s = 0; s < S * S; s++) {
      if (seen[s]) continue;
      const k = pixels[s * 4]!, todo = [s], round = new Map<number, number>();
      let n = 0, sx = 0, sy = 0;
      seen[s] = 1;
      while (todo.length) {
        const p = todo.pop()!, x = p % S, y = (p - x) / S;
        n++; sx += x; sy += y;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const X = x + dx, Y = y + dy;
          if (X < 0 || Y < 0 || X >= S || Y >= S) continue;
          const q = Y * S + X, o = pixels[q * 4]!;
          if (o !== k) round.set(o, (round.get(o) ?? 0) + 1); else if (!seen[q]) { seen[q] = 1; todo.push(q); }
        }
      }
      if (k === INSIDE || n * cm < most) {
        const all = [...round.values()].reduce((a, b) => a + b, 0), [o, c] = [...round].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
        if (k === INSIDE || c > all * 0.8) out.push({ kind: kind(k), round: kind(o), cm2: Math.round(n * cm * 100) / 100, x: Math.round(sx / n), y: S - Math.round(sy / n) });
      }
    }
    return out;
  };
  document.title = "ready";
}
void main().catch((e) => { console.error(e); document.title = `failed ${e}`; });
