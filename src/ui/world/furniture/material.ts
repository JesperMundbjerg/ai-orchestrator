// The one material of the furniture (and of whatever else in the office is made of its stuffs): a standard material, so
// the office's light, shadows and fog fall on it, that reads each vertex's stuff from the texture arrays (model.ts).
import { MeshStandardMaterial } from "three";
import type { FurnitureModel } from "./model.ts";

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
      .replace("#include <common>", "#include <common>\nattribute vec4 stuff;\nvarying vec4 vStuff;\nvarying vec3 vPiece;\nvarying vec2 vSquare;\nflat varying float vLayer;")
      .replace("#include <color_vertex>", /* glsl */ `
        vColor = color;
        vStuff = stuff;
        vSquare = uv;
        vLayer = floor( stuff.r * 255.0 + 0.5 );
        vPiece = ${batched ? "getBatchingColor( getIndirectIndex( gl_DrawID ) ).rgb" : "vec3( 1.0 )"};`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nprecision highp sampler2DArray;\nuniform sampler2DArray stuffs;\nuniform sampler2DArray reliefs;\nvarying vec4 vStuff;\nvarying vec3 vPiece;\nvarying vec2 vSquare;\nflat varying float vLayer;")
      .replace("#include <color_fragment>", /* glsl */ `
        vec4 stuffSeen = texture( stuffs, vec3( vSquare, vLayer ) );
        float stuffMetal = step( 0.5, vStuff.b );
        vec3 stuffTint = vColor.rgb * vColor.rgb * mix( vec3( 1.0 ), vPiece, ( 1.0 - stuffMetal ) * min( 1.0, vStuff.b / 0.49 ) );
        diffuseColor.rgb = stuffSeen.rgb * stuffTint;
        bool stuffCloth = ${cloth.map((i) => `vLayer == ${i}.0`).join(" || ")};`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = clamp( vStuff.g + ( 0.5 - stuffSeen.a ) * 0.22 * vStuff.g, 0.08, 1.0 );")
      .replace("#include <metalnessmap_fragment>", "float metalnessFactor = stuffMetal * 0.75;")
      .replace("#include <normal_fragment_maps>", /* glsl */ `
        vec2 stuffSlope = ( texture( reliefs, vec3( vSquare, vLayer ) ).rg * 2.0 - 1.0 ) * vStuff.a;
        {
          // The way the stuff lies, from how its squares run over the screen.
          vec3 px = dFdx( - vViewPosition ), py = dFdy( - vViewPosition );
          vec2 ux = dFdx( vSquare ), uy = dFdy( vSquare );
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
          float nap = vLayer == ${velvet}.0 ? 0.85 : 0.35;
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
