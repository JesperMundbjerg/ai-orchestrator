// The one material of the furniture (and of whatever else in the office is made of its stuffs): a standard material, so
// the office's light, shadows and fog fall on it, that reads each vertex's stuff from the texture arrays (model.ts).
import { MeshStandardMaterial } from "three";
import type { FurnitureModel } from "./model.ts";
import { LAID, METRES, STUFFS } from "./shell.ts";

/**
 * Floors laid in pieces: boards 0.17 m wide and some 2 m long, each row begun elsewhere, or 0.5 m squares turned a quarter from
 * one to the next. Every piece is cut from another part of its stuff and has its own shade; a fine dark line runs between them.
 * Also hides the repeats of large plain surfaces under slow changes of tone.
 */
const LAYING = /* glsl */ `
  varying vec3 vAt;
  const vec2 SQUARE[ ${STUFFS.length} ] = vec2[]( ${STUFFS.map((n) => `vec2( ${METRES[n].map((m) => m.toFixed(2)).join(", ")} )`).join(", ")} );
  float stuffHash( vec2 p ) { p = fract( p * vec2( 0.1031, 0.1137 ) ); p += dot( p, p.yx + 33.33 ); return fract( ( p.x + p.y ) * p.x ); }
  float stuffDrift( vec2 p ) {
    vec2 i = floor( p ), f = fract( p );
    f = f * f * ( 3.0 - 2.0 * f );
    return mix( mix( stuffHash( i ), stuffHash( i + vec2( 1, 0 ) ), f.x ), mix( stuffHash( i + vec2( 0, 1 ) ), stuffHash( i + vec2( 1, 1 ) ), f.x ), f.y );
  }
  /** Turns metres on the floor into the piece's own squares; x: its shade, y: how much of a joint is here. */
  vec2 lay( float kind, float layer, inout vec2 at, inout vec2 dx, inout vec2 dy ) {
    vec2 own = SQUARE[ int( layer ) ], size = kind > 1.5 ? vec2( 0.5 ) : vec2( 2.1, 0.17 );
    vec2 p = at / size;
    if ( kind < 1.5 ) p.x += stuffHash( vec2( floor( p.y ), 3.0 ) ) * 7.0;
    vec2 cell = floor( p ), in01 = p - cell;
    float shade = stuffHash( cell + 11.0 );
    vec2 edge = min( in01, 1.0 - in01 ) * size, wide = vec2( abs( dx ) + abs( dy ) );
    float seam = kind > 1.5 ? 0.0012 : 0.0016;
    vec2 line = clamp( ( seam - edge ) / max( wide, vec2( 0.0008 ) ) + 0.5, 0.0, 1.0 ) * min( vec2( 1.0 ), seam * 2.0 / max( wide, vec2( 1e-5 ) ) );
    if ( kind > 1.5 && mod( cell.x + cell.y, 2.0 ) > 0.5 ) { at = vec2( at.y, - at.x ); dx = vec2( dx.y, - dx.x ); dy = vec2( dy.y, - dy.x ); }
    at = at / own + vec2( shade * 7.0, fract( shade * 13.7 ) * 5.0 );
    dx /= own; dy /= own;
    return vec2( shade, max( line.x, line.y ) );
  }`;

/**
 * Each vertex carries its tint (as its square root) and how open it is to the light, and its stuff: the layer, roughness,
 * metalness (the upper half) or how far the piece's own colour tints it (the lower), and how deep the relief reads. Cloth
 * is lighter where it is seen along its surface, as its fibres catch the light. The world has no environment map, so what
 * shines reflects a room worked out here: windows all round over a warm floor.
 */
export function furnitureMaterial(model: FurnitureModel, batched: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ vertexColors: true });
  material.name = "furniture";
  const cloth = model.layers.map((l, i) => (["weave", "boucle", "velvet", "knit", "carpet"].includes(l.name) ? i : -1)).filter((i) => i >= 0), velvet = model.layers.findIndex((l) => l.name === "velvet");
  material.customProgramCacheKey = () => `furniture-${batched}`;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { stuffs: { value: model.colour }, reliefs: { value: model.slope } });
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 stuff;\nvarying vec4 vStuff;\nvarying vec3 vPiece;\nvarying vec2 vSquare;\nflat varying float vLayer;" + (batched ? "" : "\nvarying vec3 vAt;"))
      .replace("#include <color_vertex>", /* glsl */ `
        vColor = color;
        vStuff = stuff;
        vSquare = uv;
        vLayer = floor( stuff.r * 255.0 + 0.5 );
        ${batched ? "" : "vAt = ( modelMatrix * vec4( position, 1.0 ) ).xyz;"}
        vPiece = ${batched ? "getBatchingColor( getIndirectIndex( gl_DrawID ) ).rgb" : "vec3( 1.0 )"};`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nprecision highp sampler2DArray;\nuniform sampler2DArray stuffs;\nuniform sampler2DArray reliefs;\nvarying vec4 vStuff;\nvarying vec3 vPiece;\nvarying vec2 vSquare;\nflat varying float vLayer;" + (batched ? "" : LAYING))
      .replace("#include <color_fragment>", /* glsl */ `
        vec2 stuffAt = vSquare, stuffX = dFdx( vSquare ), stuffY = dFdy( vSquare );
        float stuffLayer = vLayer;
        ${batched ? "" : /* glsl */ `
        vec2 stuffPiece = vec2( 0.5, 0.0 );
        float stuffKind = floor( vLayer / ${LAID.boards}.0 );
        stuffLayer -= stuffKind * ${LAID.boards}.0;
        if ( stuffKind > 0.5 ) stuffPiece = lay( stuffKind, stuffLayer, stuffAt, stuffX, stuffY );`}
        vec4 stuffSeen = textureGrad( stuffs, vec3( stuffAt, stuffLayer ), stuffX, stuffY );
        float stuffMetal = step( 0.5, vStuff.b );
        vec3 stuffTint = vColor.rgb * vColor.rgb * mix( vec3( 1.0 ), vPiece, ( 1.0 - stuffMetal ) * min( 1.0, vStuff.b / 0.49 ) );
        diffuseColor.rgb = stuffSeen.rgb * stuffTint;
        ${batched ? "" : /* glsl */ `
        float stuffWood = stuffKind == 1.0 ? 0.3 : 0.07;
        diffuseColor.rgb *= ( 1.0 - stuffWood * 0.5 + stuffWood * stuffPiece.x ) * ( 1.0 - 0.6 * stuffPiece.y );
        diffuseColor.rgb *= 0.95 + 0.1 * stuffDrift( vAt.xz * 0.55 + vAt.y * 0.8 );`}
        bool stuffCloth = ${cloth.map((i) => `stuffLayer == ${i}.0`).join(" || ")};`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp( vStuff.g + ( 0.5 - stuffSeen.a ) * 0.22 * vStuff.g, 0.08, 1.0 );")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = stuffMetal * 0.75;")
      .replace("#include <normal_fragment_maps>", /* glsl */ `
        vec2 stuffSlope = ( textureGrad( reliefs, vec3( stuffAt, stuffLayer ), stuffX, stuffY ).rg * 2.0 - 1.0 ) * vStuff.a;
        {
          // The way the stuff lies, from how its squares run over the screen.
          vec3 px = dFdx( - vViewPosition ), py = dFdy( - vViewPosition );
          vec2 ux = stuffX, uy = stuffY;
          vec3 across = cross( py, normal ), down = cross( normal, px );
          vec3 t = across * ux.x + down * uy.x, b = across * ux.y + down * uy.y;
          float size = max( dot( t, t ), dot( b, b ) );
          if ( size > 0.0 ) normal = normalize( normal + ( t * stuffSlope.x + b * stuffSlope.y ) * inversesqrt( size ) * faceDirection );
        }`)
      .replace("#include <aomap_fragment>", /* glsl */ `
        float stuffOpen = mix( 0.28, 1.0, vColor.a );
        reflectedLight.indirectDiffuse *= stuffOpen;
        reflectedLight.directDiffuse *= mix( 1.0, stuffOpen, 0.35 );
        vec3 stuffEye = normalize( vViewPosition );
        float stuffEdge = 1.0 - saturate( dot( normal, stuffEye ) );
        if ( stuffCloth ) {
          float nap = stuffLayer == ${velvet}.0 ? 0.85 : 0.35;
          reflectedLight.indirectDiffuse += ( diffuseColor.rgb * 0.8 + 0.02 ) * nap * stuffEdge * stuffEdge * stuffOpen;
        } else {
          vec3 see = inverseTransformDirection( reflect( - stuffEye, normal ), viewMatrix );
          float window = smoothstep( 0.05, 0.3, see.y ) * ( 0.55 + 0.45 * smoothstep( -0.2, 0.2, sin( atan( see.z, see.x ) * 5.0 ) ) );
          vec3 room = mix( vec3( 0.2, 0.18, 0.16 ), vec3( 0.95, 1.0, 1.05 ), window );
          float gloss = ( 1.0 - roughnessFactor ) * ( 1.0 - roughnessFactor );
          reflectedLight.indirectSpecular += room * ( mix( vec3( 0.04 ), diffuseColor.rgb, metalnessFactor ) + 0.5 * pow( stuffEdge, 5.0 ) ) * gloss * stuffOpen;
        }`);
  };
  return material;
}
