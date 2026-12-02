/* ==========================================================================
   KILLJOY "pyramid eye" backdrop. Procedural Three.js night scene, no assets.

   Usage
     import { mount, unmount } from "./pyramid-scene.js";
     const scene = mount(document.querySelector("#rulebook .bg"), { sweep: 3 });
     unmount(container);            // or unmount() to tear down every instance
   Any element with [data-pyramid-scene] is mounted automatically.

   opts: sweep (seconds, default 3), parallax (default true), debug (log frame
   time; also enabled by ?pyrdebug in the URL), replay (re-run the LED sweep
   every time the scene re-enters the viewport, default false), forceMotion
   (animate even under prefers-reduced-motion; for review only, also ?pyrmotion).
   ========================================================================== */
import * as THREE from "three";
import { tier, governor } from "./perf.js";

const TAU = Math.PI * 2;
const instances = new Map();

/* ---------- shared GLSL ---------- */
export const NOISE = /* glsl */`
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + 1.), f.x), f.y);
}
float fbm(vec2 p){ float a = .5, s = 0.; for (int i = 0; i < 4; i++){ s += a * vn(p); p = p * 2.03 + 17.1; a *= .5; } return s; }
`;

export const HAZE = /* glsl */`
vec3 haze(vec3 c, vec3 hazeCol, float dist, float k){ return mix(c, hazeCol, 1. - exp(-dist * k)); }
`;

/* sky + moon bloom, shared so fog and veiling glare match the backdrop */
const SKY = /* glsl */`
uniform vec3 uMoon; uniform float uK;     // uK scales the bloom for narrow frames
const vec3 GRN = vec3(.2, 1., .4);
const vec3 WHT = vec3(.9, 1., .96);
vec2 moonDelta(vec3 d){
  return vec2(atan(d.x, -d.z) - atan(uMoon.x, -uMoon.z), asin(clamp(d.y, -1., 1.)) - asin(uMoon.y));
}
vec3 glare(vec3 d){               // lens bloom only (no clouds), cheap
  vec2 dd = moonDelta(d) / uK; float a = length(dd);
  return GRN * (exp(-a / .10) * .55 + exp(-a / .2) * .2 * smoothstep(1., .3, a)) + WHT * exp(-a * a / .0026) * .8;
}
vec3 skyCol(vec3 d){
  d.y = max(d.y, 0.); d = normalize(d);
  vec2 dd = moonDelta(d) / uK; float a = length(dd);
  float az = atan(d.x, -d.z), el = asin(d.y);
  float c1 = fbm(vec2(az * 2.4 + 3., el * 8.5 - az * 1.2));
  float c2 = fbm(vec2(az * 7. - 5., el * 21. + 9.));
  float clouds = smoothstep(.28, .78, c1 * .68 + c2 * .32);
  float wisp = smoothstep(.35, .7, c2);
  vec3 c = vec3(.016, .09, .043) * exp(-d.y * 6.5) * (.03 + .97 * exp(-abs(dd.x) * 2.8)) * smoothstep(1.1, .35, a);
  c += GRN * exp(-a / .2) * .36 * (.1 + 1.5 * clouds) * smoothstep(.95, .3, a);
  c += GRN * exp(-a / .12) * .8 * (.7 + .3 * wisp);
  c += GRN * exp(-abs(dd.y + dd.x * .05) / .018) * exp(-abs(dd.x + .06) / .26) * .28;   // anamorphic smear
  c += WHT * (exp(-a * a / .0026) * .8 + smoothstep(.03, .013, a));
  return c;
}
`;

const SKY_VS = /* glsl */`
varying vec3 vDir;
void main(){ vDir = position; vec4 p = modelViewMatrix * vec4(position, 1.); gl_Position = projectionMatrix * p; gl_Position.z = gl_Position.w; }
`;
const SKY_FS = NOISE + SKY + /* glsl */`
varying vec3 vDir;
void main(){ gl_FragColor = vec4(skyCol(normalize(vDir)), 1.); }
`;

const WORLD_VS = /* glsl */`
attribute vec3 aFace;
varying vec3 vW; varying vec3 vN; varying vec3 vF;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); vF = aFace;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const PYR_FS = NOISE + HAZE + SKY + /* glsl */`
uniform vec3 uLight; uniform vec4 uDim;      // half base, height, slant length, course height
uniform float uEye, uSweep, uBreath, uCarve, uSeed, uTime;
varying vec3 vW; varying vec3 vN; varying vec3 vF;
const float TAU = 6.2831853;
const vec2 IRIS = vec2(0., .05);
float uNotchA;
float gr(float d, float w){ return smoothstep(w, 0., abs(d)); }
float lens(vec2 q){ return max(length(q - vec2(0., -.75)) - 1.25, length(q - vec2(0., 1.126)) - 1.506); }

/* carve depth of the eye, unit eye = half width 1 */
float eyeH(vec2 q, float px){
  float w = max(.024, px * 1.6);
  float du = length(q - vec2(0., -.75)) - 1.25;
  float dw = length(q - vec2(0., 1.126)) - 1.506;
  float dl = max(du, dw);
  float h = gr(dl, w * 1.35);
  h += .55 * gr(du - .075, w) * smoothstep(.98, .55, abs(q.x)) * step(-.05, q.y);      // upper lid crease
  h += .28 * gr(dw - .06, w) * smoothstep(.8, .35, abs(q.x)) * step(q.y, .05);         // lower lid
  float o = step(0., dl);
  h += o * (.34 * gr(dl - .21, w) + .22 * gr(dl - .38, w) + .13 * gr(dl - .57, w));    // ripples in the stone
  vec2 p = q - IRIS; float r = length(p), a = atan(p.x, p.y);
  float inside = smoothstep(0., -.02, dl);
  h += inside * .5 * gr(r - .405, w);
  float band = smoothstep(.168, .182, r) * smoothstep(.3, .286, r);
  float da = abs(mod(a - uNotchA + 3.14159, TAU) - 3.14159);
  float ribs = (.5 + .5 * cos(a * 40.)) * smoothstep(.034, .014, px) * smoothstep(.07, .13, da);
  h += band * (.28 + .55 * ribs);
  h += .45 * gr(r - .168, w) + .45 * gr(r - .3, w);
  h += 1.15 * smoothstep(.128, .104, r);                                               // pupil bore
  float ka = floor(a / TAU * 24. + .5) * TAU / 24.;
  float dL = length(p - .352 * vec2(sin(ka), cos(ka)));
  h += .8 * smoothstep(.026, .014, dL);                                                // LED sockets
  return h;
}

void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(vW - cameraPosition);
  float dist = length(vW - cameraPosition);
  float fid = vF.z + uSeed;

  /* eye space (main pyramid, lit face only) */
  bool eyeOn = uEye > .5 && vF.z < .5;
  vec2 q = vec2(vF.x, vF.y - uDim.z * .33) / (uDim.x * .5);
  float polish = eyeOn ? smoothstep(.03, -.03, lens(q)) : 0.;

  /* stone courses */
  float yy = vW.y / uDim.w + (vn(vec2(vF.x * .07 + fid * 9., vW.y * .05)) - .5) * .7;
  float fw = fwidth(yy);
  float det = 1. - smoothstep(.3, .95, fw);
  float ci = floor(yy), fy = fract(yy);
  float bx = vF.x / (uDim.w * 2.3) + h21(vec2(ci, fid)) * 9.;
  float bi = floor(bx), fx = fract(bx);
  float blk = h21(vec2(bi + fid * 31., ci));
  float mortar = smoothstep(0., .1 + fw, fy) ;
  float joint = smoothstep(0., .05 + fwidth(bx), fx);
  float tread = smoothstep(.72, 1., fy);
  float stone = (.62 + .3 * fy + .5 * tread) * mix(.42, 1., mortar) * mix(.78, 1., joint);
  stone *= .8 + .4 * blk;
  stone *= mix(1., .62, step(blk, .05));                                     // missing casing blocks
  stone = mix(.82, stone, det * (1. - .6 * polish));
  float weather = fbm(vF.xy * .11 + fid * 5.);
  stone *= mix(.45 + 1.1 * weather, 1., polish * .5);
  stone *= .8 + .4 * vn(vF.xy * 5.5 + fid);

  /* moonlight */
  float ndl = dot(N, uLight);
  float lit = smoothstep(.05, .8, ndl);
  float hgt = clamp(vW.y / uDim.y, 0., 1.);
  vec3 col = vec3(.0035, .011, .0065) * stone;
  col += vec3(.05, .19, .09) * stone * lit * mix(.34, 1., smoothstep(0., .8, hgt));

  /* rim catch along the moon-side edge of the lit face */
  float hw = uDim.x * (1. - vF.y / uDim.z);
  float e = hw + vF.x;
  float rw = .1 + dist * .0016;
  col += vec3(.1, .5, .22) * lit * step(vF.z, .5) * (exp(-e / rw) * .55 + exp(-e / (rw * 7.)) * .09) * (.45 + .9 * stone);

  /* engraved eye */
  vec3 emis = vec3(0.);
  if (eyeOn) {
    if (abs(q.x) < 1.75 && abs(q.y) < 1.2) {
      float px = fwidth(q.y);
      uNotchA = .5 + clamp(uSweep / 24., 0., 1.) * TAU;
      float ep = .006;
      float h0 = eyeH(q, px), hx = eyeH(q + vec2(ep, 0.), px), hy = eyeH(q + vec2(0., ep), px);
      float rel = clamp(dot((vec2(hx, hy) - h0) / ep * .022, vec2(-.6, .8)), -1., 1.);
      float carve = uCarve * (.92 + .08 * uBreath);
      float dl = lens(q);
      vec2 p = q - IRIS; float r = length(p), a = atan(p.x, p.y);
      float inside = smoothstep(.01, -.02, dl);
      float tone = 1. - carve * (.3 * inside + .28 * inside * smoothstep(.42, .39, r) + .5 * min(h0, 1.3));
      tone += carve * 1.15 * rel;
      col *= max(tone, .08);

      /* LED ring */
      float k = floor(a / TAU * 24. + .5);
      float ka = k * TAU / 24.;
      float idx = mod(k + 24., 24.);
      float dL = length(p - .352 * vec2(sin(ka), cos(ka)));
      float on = clamp(uSweep - idx, 0., 1.);
      float flash = on * exp(-max(uSweep - idx - 1., 0.) * .45);
      float rL = max(.015, px * 1.3);
      float core = smoothstep(rL, rL * .35, dL);
      float glow = exp(-dL * dL / .0016);
      float br = .8 + .2 * uBreath;
      emis += GRN * core * .16;
      emis += on * br * (mix(GRN, WHT, .55) * core * (.85 + flash) + GRN * glow * (.2 + .35 * flash));
      /* indicator notch on the dial */
      float band = smoothstep(.18, .195, r) * smoothstep(.29, .275, r);
      float da = abs(mod(a - uNotchA + 3.14159, TAU) - 3.14159);
      float started = clamp(uSweep, 0., 1.);
      emis += GRN * band * smoothstep(.045, .02, da) * (.07 + .3 * started * br);
      /* faint phosphor wash inside the iris once it is awake */
      emis += GRN * .012 * started * br * inside * smoothstep(.5, .1, r);
    }
  }

  /* stones to code: the apex dissolves into glyphs, a trickle runs down the moon-side edge */
  if (uEye > .5) {
    float top = smoothstep(.7, .97, hgt);
    float trick = step(vF.z, .5) * smoothstep(3.4, .3, e) * smoothstep(.2, .5, hgt);
    float m = max(top, trick * .9);
    if (m > .002) {
      vec2 gc = vF.xy / .62; vec2 id = floor(gc), cu = fract(gc);
      float cH = h21(vec2(id.x, fid + 3.));
      float fall = fract(id.y * .085 + uTime * (.22 + .4 * cH) + cH * 7.);
      float tk = floor(uTime * 3. + cH * 9.);
      vec2 g = floor(cu * vec2(4., 6.));
      float chg = step(.55, h21(id + tk * .37));
      float on = step(g.x, 2.) * step(g.y, 4.) * step(.46, h21(id * 1.7 + g * 3.1 + chg * tk * .13));
      float alive = step(h21(id + 11.), 1. - top * .78);
      if (top > .12 && (alive < .5 || (on < .5 && top > .55))) discard;
      col *= 1. - .6 * m;
      emis += (GRN * (.1 + .85 * pow(fall, 5.)) + WHT * pow(fall, 26.) * .7) * on * m * alive;
    }
  }

  /* haze + veiling glare */
  vec3 hd = normalize(vec3(V.x, .03, V.z));
  col = haze(col, skyCol(hd) * .42, dist, .0017);
  col += glare(V) * .055;
  gl_FragColor = vec4(col + emis, 1.);
}
`;

const GROUND_FS = NOISE + SKY + /* glsl */`
varying vec3 vW; varying vec3 vN; varying vec3 vF;
float dune(vec2 p){
  p = vec2(p.x * .82 + p.y * .57, p.y - p.x * .12);
  float w = fbm(p * vec2(.004, .009));
  return fbm(p * vec2(.007, .018) + w * 2.2) + .12 * vn(p * vec2(.05, .13));
}
void main(){
  vec3 toC = vW - cameraPosition; float dist = length(toC); vec3 V = toC / dist;
  vec2 p = vW.xz;
  float ep = .35 + dist * .012;
  float h0 = dune(p), hx = dune(p + vec2(ep, 0.)), hz = dune(p + vec2(0., ep));
  float amp = 9. / (1. + dist * .004);
  vec3 n = normalize(vec3(-(hx - h0) / ep * amp, 1., -(hz - h0) / ep * amp));
  float diff = max(dot(n, uMoon), 0.);
  float sand = .7 + .6 * vn(p * 2.3) * vn(p * 9.1 + 4.);
  vec3 col = vec3(.008, .034, .017) * (diff * diff * 4. + .1) * sand;
  vec3 R = reflect(V, n);
  float sp = pow(max(dot(R, uMoon), 0.), 90.);
  float crest = smoothstep(.58, .7, h0) * smoothstep(.22, .36, diff);
  col += vec3(.06, .42, .17) * (sp * 1.1 + crest * pow(max(dot(R, uMoon), 0.), 14.) * .5) * sand;
  col *= .35 + .65 * smoothstep(.3, .7, h0);
  /* a few thin wind-crest streaks catching the moon */
  float sw = p.y * .9 - p.x * .5 + 46. * fbm(p * .0075 + 3.);
  float line = pow(abs(sin(sw * .045)), 60.) * smoothstep(.45, .7, fbm(p * vec2(.011, .004) + 8.));
  col += vec3(.05, .34, .14) * line * (.25 + diff) * exp(-dist * .006) * sand;
  vec3 hd = normalize(vec3(V.x, .02, V.z));
  float f = 1. - exp(-dist * .0021);
  col = mix(col, skyCol(hd) * .3, f * f);
  col += glare(V) * .03;
  gl_FragColor = vec4(col, 1.);
}
`;

/* Shared look, also imported by room-scene.js so both scenes are one world:
   NOISE (smooth value noise / fbm for clouds and stone), HAZE (exponential
   depth fog) and GRADE: a clean finish. Soft bloom from the render target's
   mip chain, a gentle vignette and the green push. No grain, no pixelation.
   The only noise left is a static +-0.5/255 dither that keeps the dark
   gradients from banding; it is below what the eye can see. */
export const POST_VS = /* glsl */`void main(){ gl_Position = vec4(position.xy, 0., 1.); }`;
export const GRADE = /* glsl */`
uniform vec2 uRes;
/* soft glow: three wide, overlapping tent taps per mip level, so the halo is smooth and never blocky */
vec3 bloomTap(sampler2D t, vec2 uv, float lod){
  vec2 px = exp2(lod) / uRes;
  return (textureLod(t, uv + px * vec2(.5, .5), lod).rgb + textureLod(t, uv + px * vec2(-.5, .5), lod).rgb
        + textureLod(t, uv + px * vec2(.5, -.5), lod).rgb + textureLod(t, uv + px * vec2(-.5, -.5), lod).rgb) * .25;
}
vec3 bloom(sampler2D t, vec2 uv){
  return bloomTap(t, uv, 2.5) * .4 + bloomTap(t, uv, 4.) * .34 + bloomTap(t, uv, 5.5) * .26;
}
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }   // interleaved gradient noise
vec3 grade(vec3 c){
  vec2 v = gl_FragCoord.xy / uRes - .5;
  c *= 1. - smoothstep(.1, .85, dot(v, v) * 2.) * .5;          // smooth vignette
  float l = dot(c, vec3(.25, .65, .1));
  c = mix(c, vec3(l * .16, l * 1.06, l * .4), .32);            // push to green
  float d = ign(gl_FragCoord.xy) + ign(gl_FragCoord.yx + 37.) - 1.;   // triangular, +-1 lsb at most
  return clamp(c + d * (.5 / 255.), 0., 1.);
}
`;
const POST_FS = GRADE + /* glsl */`
uniform sampler2D tD; uniform float uBloom;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 c = texture2D(tD, uv).rgb;
  c += bloom(tD, uv) * uBloom;
  gl_FragColor = vec4(grade(c), 1.);
}
`;

/* floating code debris: instanced camera-facing quads from a text atlas */
const DEB_VS = /* glsl */`
attribute vec3 aP; attribute vec4 aUV; attribute vec4 aA; attribute vec4 aB;   // aA: w, h, seed, joins rings. aB: angle, radius, dir, chars
uniform float uTime, uAlign; uniform vec3 uEyeC, uRX, uRY;
varying vec2 vUv; varying vec4 vRect; varying vec3 vI;
void main(){
  float s = aA.z, k = uAlign * aA.w;
  vec3 drift = vec3(sin(uTime * .11 + s * 40.) * 3.2, sin(uTime * .17 + s * 23.) * 1.7, cos(uTime * .09 + s * 31.) * 3.2);
  float a = aB.x + uTime * .03 * aB.z;
  vec3 c = mix(aP + drift, uEyeC + (uRX * cos(a) + uRY * sin(a)) * aB.y, k * k * (3. - 2. * k));
  vec4 mv = viewMatrix * vec4(c, 1.);
  float roll = (s - .5) * .5 * (1. - k);
  vec2 q = position.xy * aA.xy * (1. - .25 * k);
  mv.xy += vec2(q.x * cos(roll) - q.y * sin(roll), q.x * sin(roll) + q.y * cos(roll));
  gl_Position = projectionMatrix * mv;
  vUv = uv; vRect = aUV;
  vI = vec3(s, aB.w, smoothstep(6., 22., -mv.z) * exp(mv.z * .0035));
}`;
const DEB_FS = NOISE + /* glsl */`
uniform sampler2D tA; uniform float uTime, uGain;
varying vec2 vUv; varying vec4 vRect; varying vec3 vI;
void main(){
  float s = vI.x;
  float broken = step(.45, fract(s * 7.31));                                  // about half the fragments are damaged
  float br = broken * (.12 + .88 * smoothstep(.2, .95, sin(uTime * .21 + s * 50.) * .5 + .5));   // break apart, reassemble
  float cx = floor(vUv.x * vI.y);
  float hC = h21(vec2(cx, floor(s * 100.)));
  vec2 uv = vUv;                                                              // no flicker, no scrambled glyphs: the fragments only drift apart and reassemble
  uv.y += (hC - .5) * 2.4 * smoothstep(.25, 1., br);                          // glyph slices slide out of the row
  float inRow = step(0., uv.y) * step(uv.y, 1.);
  float a = texture2D(tA, mix(vRect.xy, vRect.zw, clamp(uv, 0., 1.))).r * inRow;
  a *= 1. - step(hC, br * .55);                                               // missing chunks
  gl_FragColor = vec4(vec3(.2, 1., .4) * a * vI.z * uGain, 1.);
}`;
/* holographic candlestick charts, fully procedural */
const CH_VS = /* glsl */`
attribute vec3 aP; attribute vec4 aA;                                         // w, h, seed, type (0 up, 1 crash, 2 flat)
uniform float uTime;
varying vec2 vUv; varying vec3 vI;
void main(){
  float s = aA.z;
  vec3 c = aP + vec3(sin(uTime * .07 + s * 9.) * 1.5, sin(uTime * .1 + s * 17.) * .8, 0.);
  vec4 mv = viewMatrix * vec4(c, 1.);
  vec2 q = position.xy * aA.xy;
  q.x *= 1. - .12 * sin(uTime * .13 + s * 5.);                                // slight turn towards / away from camera
  mv.xy += q;
  gl_Position = projectionMatrix * mv;
  vUv = uv * 1.1 - .05;
  vI = vec3(s, aA.w, smoothstep(8., 26., -mv.z) * exp(mv.z * .003));
}`;
const CH_FS = NOISE + /* glsl */`
uniform float uTime, uGain;
varying vec2 vUv; varying vec3 vI;
const float N = 20.;
float price(float x){
  float n = vn(vec2(x * .5 + vI.x * 37., vI.x * 11.)) * .7 + vn(vec2(x * 1.9 + vI.x * 5., 3.)) * .5;
  if (vI.y < .5) return .05 + x / N * .5 + n * .36;
  if (vI.y < 1.5) return .1 + min(x, 12.) / N * .95 - max(x - 12., 0.) / N * 1.85 + n * .22;
  return .5 + (n - .6) * .03;
}
void main(){
  vec2 uv = vUv;
  float inb = step(0., uv.x) * step(uv.x, 1.) * step(0., uv.y) * step(uv.y, 1.);
  float xi = uv.x * N, i = floor(xi), fx = fract(xi);
  float o = price(i), c = price(i + 1.), w = h21(vec2(i, vI.x * 13.)) * .05 + .012;
  float body = step(.2, fx) * step(fx, .8) * step(min(o, c) - .012, uv.y) * step(uv.y, max(o, c) + .012);
  float wick = step(abs(fx - .5), .07) * step(min(o, c) - w, uv.y) * step(uv.y, max(o, c) + w);
  float live = step(i / N, fract(uTime * .04 + vI.x * 3.) * 1.6);             // candles print left to right
  vec3 col = mix(vec3(.6, .08, .05), vec3(.2, 1., .4), step(o, c)) * max(body, wick * .7) * live * inb * 1.6;
  float ax = max(step(abs(uv.x), .006), step(abs(uv.y), .008)) * step(-.01, uv.x) * step(uv.x, 1.) * step(-.01, uv.y) * step(uv.y, 1.);
  float gridl = (step(abs(fract(uv.y * 4.) - .5), .012) + step(abs(fract(uv.x * 5.) - .5), .008)) * inb;
  col += vec3(.2, 1., .4) * (ax * .45 + gridl * .06);
  col *= .8 + .2 * sin(uv.y * 160.);
  gl_FragColor = vec4(col * vI.z * uGain, 1.);
}`;
const SNIPS = [
  "if (pnl <= -maxLoss) lock();", "trades++ // one more", "stop_loss = null; // ERROR", "seal(rulebook)",
  "while (tilted) { revenge(); }", "return flat;", "NY_OPEN 13:30Z", "risk = 0.5%", ">> RULE BROKEN: no_sl",
  "if (losses >= 3) killSwitch.arm();", "size *= 2; // make it back", "assert(stop.moved === false)",
  "cooldown(90 * MIN)", "maxTrades = 3;", "rule[04] = NO_REVENGE", "session.end(); dial.lock();"
];

/* ---------- geometry ---------- */
function pyramidGeo(b, h) {
  const L = Math.hypot(b, h), pos = [], nor = [], face = [];
  const nl = Math.hypot(b, h);
  for (let k = 0; k < 4; k++) {
    const c = Math.cos(k * Math.PI / 2), s = Math.sin(k * Math.PI / 2);
    const rot = (x, y, z) => [x * c + z * s, y, -x * s + z * c];
    pos.push(...rot(-b, 0, b), ...rot(b, 0, b), ...rot(0, h, 0));
    const n = rot(0, b / nl, h / nl);
    nor.push(...n, ...n, ...n);
    face.push(-b, 0, k, b, 0, k, 0, L, k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("aFace", new THREE.Float32BufferAttribute(face, 3));
  return g;
}

/* ---------- static fallback ---------- */
function fallback(container) {
  const dots = Array.from({ length: 24 }, (_, i) => {
    const a = i / 24 * TAU;
    return `<circle cx="${(668 + Math.sin(a) * 30).toFixed(1)}" cy="${(352 - Math.cos(a) * 30).toFixed(1)}" r="1.3"/>`;
  }).join("");
  const el = document.createElement("div");
  el.className = "pyramid-scene-fallback";
  el.style.cssText = "position:absolute;inset:0;overflow:hidden;background:#000";
  el.innerHTML = `<svg viewBox="0 0 1000 600" preserveAspectRatio="xMidYMid slice" width="100%" height="100%" aria-hidden="true">
<defs>
<radialGradient id="pyg" cx="24%" cy="30%" r="62%"><stop offset="0" stop-color="#e6fff5"/><stop offset=".03" stop-color="#7dffb0"/><stop offset=".09" stop-color="#1f9c44" stop-opacity=".8"/><stop offset=".3" stop-color="#0b3d1a" stop-opacity=".55"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
<linearGradient id="pyh" x1="0" y1="0" x2="0" y2="1"><stop offset=".45" stop-color="#000" stop-opacity="0"/><stop offset=".7" stop-color="#04170b"/><stop offset=".72" stop-color="#000"/></linearGradient>
<linearGradient id="pyf" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0c2b16"/><stop offset="1" stop-color="#030a05"/></linearGradient>
</defs>
<rect width="1000" height="600" fill="url(#pyg)"/><rect width="1000" height="600" fill="url(#pyh)"/>
<path d="M250 426 L318 372 L392 426Z" fill="#020603"/><path d="M330 426 L436 338 L560 426Z" fill="#030905"/>
<path d="M440 426 L668 170 L880 426Z" fill="url(#pyf)"/><path d="M668 170 L880 426 L940 426Z" fill="#010302"/>
<g fill="none" stroke="#1d5a30" stroke-width="1.2" opacity=".7"><path d="M572 352 Q668 290 764 352 Q668 398 572 352Z"/><circle cx="668" cy="352" r="20"/></g>
<circle cx="668" cy="352" r="9" fill="#020603"/><g fill="#33ff66" opacity=".75">${dots}</g>
<rect y="426" width="1000" height="174" fill="#000"/>
</svg>`;
  container.appendChild(el);
  return el;
}

/* ---------- mount ---------- */
export function mount(container, opts = {}) {
  if (!container) return null;
  if (instances.has(container)) return instances.get(container);
  const o = Object.assign({ sweep: 3, parallax: true, replay: false, debug: /[?&]pyrdebug/.test(location.search), forceMotion: /[?&]pyrmotion/.test(location.search) }, opts);
  if (getComputedStyle(container).position === "static") container.style.position = "relative";

  const reduced = o.forceMotion ? false : (function(){try{return localStorage.getItem("kj-motion")==="off"}catch(e){return false}})();
  const mobile = matchMedia("(pointer: coarse)").matches || Math.min(innerWidth, innerHeight) < 600;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none";

  let renderer = null;
  try {
    if (typeof ResizeObserver === "undefined" || typeof IntersectionObserver === "undefined") throw new Error("no observers");
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("no webgl2");
    renderer = new THREE.WebGLRenderer({ canvas, context: gl });
  } catch (e) {
    const el = fallback(container);
    const inst = { fallback: true, dispose() { el.remove(); instances.delete(container); }, replay() {} };
    instances.set(container, inst);
    return inst;
  }
  container.appendChild(canvas);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;   // shaders author display values directly
  renderer.autoClear = true;
  const TIER = tier(renderer.getContext());
  const dprCap = mobile || TIER === "low" ? 1 : 1.5;
  const gov = governor({ onScale: () => { layout(); } });

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.5, 4000);
  const uMoon = { value: new THREE.Vector3(-0.25, 0.26, -0.93).normalize() };
  const uK = { value: 1 };
  const uLight = { value: new THREE.Vector3(-0.62, 0.42, 0.66).normalize() };
  const uSweep = { value: reduced ? 25 : 0 };
  const uBreath = { value: 0.5 };
  const uTime = { value: 0 };

  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(1, 24, 12),
    new THREE.ShaderMaterial({ uniforms: { uMoon, uK }, vertexShader: SKY_VS, fragmentShader: SKY_FS, side: THREE.BackSide, depthWrite: false, depthTest: false })
  );
  sky.scale.setScalar(2000); sky.renderOrder = -1; sky.frustumCulled = false;
  scene.add(sky);

  const groundGeo = new THREE.PlaneGeometry(6000, 6000);
  groundGeo.rotateX(-Math.PI / 2);
  groundGeo.setAttribute("aFace", new THREE.Float32BufferAttribute(new Float32Array(12), 3));
  const ground = new THREE.Mesh(groundGeo, new THREE.ShaderMaterial({ uniforms: { uMoon, uK }, vertexShader: WORLD_VS, fragmentShader: GROUND_FS }));
  scene.add(ground);

  const disposables = [sky.geometry, sky.material, groundGeo, ground.material];
  const addPyramid = (b, h, x, z, rot, eye, seed) => {
    const geo = pyramidGeo(b, h);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMoon, uK, uLight, uSweep, uBreath, uTime,
        uDim: { value: new THREE.Vector4(b, h, Math.hypot(b, h), h / 74) },
        uEye: { value: eye ? 1 : 0 }, uCarve: { value: 0.6 }, uSeed: { value: seed }
      },
      vertexShader: WORLD_VS, fragmentShader: PYR_FS
    });
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, 0, z); m.rotation.y = rot;
    scene.add(m); disposables.push(geo, mat);
    return m;
  };
  const mainPyr = addPyramid(22, 28, 16, -100, -0.34, true, 0);
  addPyramid(19, 24, -24, -196, -0.3, false, 3);
  addPyramid(15, 19, -60, -262, -0.26, false, 7);

  /* code debris + holographic charts: one instanced draw call each */
  const N_DEB = mobile || TIER === "low" ? 28 : 64, N_CH = mobile || TIER === "low" ? 6 : 8;
  const atlasC = document.createElement("canvas"); atlasC.width = 1024; atlasC.height = 512;
  const ag = atlasC.getContext("2d"), rects = [];
  const atlas = new THREE.CanvasTexture(atlasC); atlas.colorSpace = THREE.NoColorSpace; atlas.anisotropy = 4;
  function drawAtlas() {
    ag.fillStyle = "#000"; ag.fillRect(0, 0, 1024, 512);
    ag.font = '500 22px "Geist Mono", ui-monospace, Consolas, monospace'; ag.fillStyle = "#fff"; ag.textBaseline = "middle";
    SNIPS.forEach((str, i) => {
      const w = Math.min(1016, ag.measureText(str).width + 8);
      ag.fillText(str, 4, i * 32 + 17);
      rects[i] = [0, 1 - (i * 32 + 32) / 512, w / 1024, 1 - i * 32 / 512, w / 32];
    });
    atlas.needsUpdate = true;
  }
  const instGeo = (n, attrs) => {
    const g = new THREE.InstancedBufferGeometry(), pl = new THREE.PlaneGeometry(1, 1);
    g.index = pl.index; g.setAttribute("position", pl.attributes.position); g.setAttribute("uv", pl.attributes.uv);
    attrs.forEach(([name, size]) => g.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(n * size), size)));
    g.instanceCount = n;
    return g;
  };
  const DU = {
    tA: { value: atlas }, uTime: { value: 0 }, uAlign: { value: 0 }, uGain: { value: 0.42 },
    uEyeC: { value: new THREE.Vector3() }, uRX: { value: new THREE.Vector3() }, uRY: { value: new THREE.Vector3() }
  };
  const fx = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
  const debGeo = instGeo(N_DEB, [["aP", 3], ["aUV", 4], ["aA", 4], ["aB", 4]]);
  const debMat = new THREE.ShaderMaterial(Object.assign({ uniforms: DU, vertexShader: DEB_VS, fragmentShader: DEB_FS }, fx));
  const chGeo = instGeo(N_CH, [["aP", 3], ["aA", 4]]);
  const chMat = new THREE.ShaderMaterial(Object.assign({ uniforms: { uTime: DU.uTime, uGain: { value: 0.34 } }, vertexShader: CH_VS, fragmentShader: CH_FS }, fx));
  const deb = new THREE.Mesh(debGeo, debMat), charts = new THREE.Mesh(chGeo, chMat);
  deb.frustumCulled = charts.frustumCulled = false; deb.renderOrder = 3; charts.renderOrder = 2;
  scene.add(charts, deb);
  disposables.push(atlas, debGeo, debMat, chGeo, chMat);
  /* the eye on the lit face: rings of code settle around it */
  mainPyr.updateMatrixWorld();
  const eyeC = mainPyr.localToWorld(new THREE.Vector3(0, 28 * 0.33, 22 * 0.67));
  DU.uRX.value.set(1, 0, 0).transformDirection(mainPyr.matrixWorld);
  DU.uRY.value.set(0, 28, -22).normalize().transformDirection(mainPyr.matrixWorld);
  DU.uEyeC.value.copy(eyeC).add(new THREE.Vector3(0, 22, 28).normalize().transformDirection(mainPyr.matrixWorld).multiplyScalar(2));
  const CHARTS = [[-0.8, 0.02, 70, 11, 0], [-0.2, 0.62, 170, 26, 1], [0.52, 0.8, 130, 17, 0], [0.9, 0.12, 75, 12, 2],
    [-0.5, -0.22, 48, 7, 1], [0.12, -0.5, 38, 5.5, 0], [-0.93, 0.7, 210, 34, 0], [0.68, -0.45, 36, 5, 1]];
  const vF = new THREE.Vector3(), vR = new THREE.Vector3(), vU = new THREE.Vector3(), vT = new THREE.Vector3();
  /* scatter in the base camera's frame, keeping the eye and the moon clear */
  function scatter(moonNdc) {
    let seed = 1337;
    const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const th = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)), asp = camera.aspect;
    euler.set(base.pitch, base.yaw, 0);
    vF.set(0, 0, -1).applyEuler(euler); vR.set(1, 0, 0).applyEuler(euler); vU.set(0, 1, 0).applyEuler(euler);
    const place = (nx, ny, d, out, i) => { vT.copy(vF).addScaledVector(vR, nx * th * asp).addScaledVector(vU, ny * th).multiplyScalar(d).add(base.pos); out.setXYZ(i, vT.x, vT.y, vT.z); return vT.y; };
    vT.copy(eyeC).sub(base.pos);
    const ez = vT.dot(vF), ex = vT.dot(vR) / (ez * th * asp), ey = vT.dot(vU) / (ez * th);
    const er = 17 / (ez * th);                                           // eye keep-out radius in ndc-y units
    const clear = (nx, ny, pad) => Math.hypot((nx - ex) * asp, ny - ey) > er + pad && Math.hypot((nx - moonNdc[0]) * asp, ny - moonNdc[1]) > 0.2 + pad;
    const P = debGeo.attributes.aP, UV = debGeo.attributes.aUV, A = debGeo.attributes.aA, B = debGeo.attributes.aB;
    const ringR = [13.5, 17, 20.5, 24.5], perRing = Math.ceil(N_DEB / ringR.length);
    for (let i = 0; i < N_DEB; i++) {
      let nx = 0, ny = 0, d = 60, y = 0, tries = 0;
      do { nx = rnd() * 2.1 - 1.05; ny = rnd() * 1.35 - 0.4; d = 30 + rnd() * rnd() * 210; y = place(nx, ny, d, P, i); } while ((!clear(nx, ny, 0.06) || y < 1.5) && ++tries < 40);
      const rc = rects[i % SNIPS.length], h = 0.35 + d * 0.009, ring = i % ringR.length, slot = Math.floor(i / ringR.length);
      UV.setXYZW(i, rc[0], rc[1], rc[2], rc[3]);
      A.setXYZW(i, h * rc[4], h, rnd(), 1);
      B.setXYZW(i, slot / perRing * TAU + ring * 0.9, ringR[ring], ring % 2 ? -1 : 1, SNIPS[i % SNIPS.length].length);
    }
    P.needsUpdate = UV.needsUpdate = A.needsUpdate = B.needsUpdate = true;
    const CP = chGeo.attributes.aP, CA = chGeo.attributes.aA;
    for (let i = 0; i < N_CH; i++) {
      const c = CHARTS[i], ok = clear(c[0], c[1], c[3] / (c[2] * th) * 0.75);
      place(c[0], c[1], c[2], CP, i);
      CA.setXYZW(i, ok ? c[3] * 1.1 : 0, ok ? c[3] * 0.72 : 0, (i + 1) * 0.137, c[4]);
    }
    CP.needsUpdate = CA.needsUpdate = true;
  }
  drawAtlas();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!disposed) { drawAtlas(); layout(); if (!running && inView) frame(performance.now()); } });

  /* post: soft bloom (mip chain of the target), green push, vignette */
  const rt = new THREE.WebGLRenderTarget(2, 2, {
    type: renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float") ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: mobile || TIER !== "high" ? 0 : 4, depthBuffer: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true
  });
  const postMat = new THREE.ShaderMaterial({
    uniforms: { tD: { value: rt.texture }, uRes: { value: new THREE.Vector2(2, 2) }, uBloom: { value: 0.22 } },
    vertexShader: POST_VS, fragmentShader: POST_FS, depthTest: false, depthWrite: false
  });
  const postGeo = new THREE.BufferGeometry();
  postGeo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const postScene = new THREE.Scene();
  const postQuad = new THREE.Mesh(postGeo, postMat); postQuad.frustumCulled = false;
  postScene.add(postQuad);
  const postCam = new THREE.Camera();
  disposables.push(rt, postMat, postGeo);

  /* framing: interpolates portrait -> landscape so the eye and moon stay in frame */
  const base = { pos: new THREE.Vector3(), yaw: 0, pitch: 0 };
  const lerp = (a, b, t) => a + (b - a) * t;
  const euler = new THREE.Euler(0, 0, 0, "YXZ");
  function layout() {
    const w = Math.max(1, container.clientWidth), h = Math.max(1, container.clientHeight);
    const dpr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, dprCap, Math.sqrt(1100000 / (w * h))) * gov.scale);
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    const pw = Math.floor(w * dpr), ph = Math.floor(h * dpr);
    rt.setSize(pw, ph);
    postMat.uniforms.uRes.value.set(pw, ph);
    const aspect = w / h;
    let t = THREE.MathUtils.clamp((aspect - 0.55) / (1.5 - 0.55), 0, 1); t = t * t * (3 - 2 * t);
    camera.aspect = aspect;
    camera.fov = lerp(46, 35, t);
    camera.updateProjectionMatrix();
    uK.value = lerp(0.58, 1, t);
    base.pos.set(lerp(13, 0, t), lerp(5.5, 5, t), lerp(58, -14, t));
    base.yaw = THREE.MathUtils.degToRad(lerp(1.2, 0, t));
    base.pitch = THREE.MathUtils.degToRad(lerp(8.5, 7, t));
    /* place the moon at a fixed spot of the frame (upper left) */
    const nx = lerp(-0.5, -0.5, t), ny = lerp(0.4, 0.44, t);
    const th = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    euler.set(base.pitch, base.yaw, 0);
    uMoon.value.set(nx * th * Math.min(aspect, 2.1), ny * th, -1).normalize().applyEuler(euler);
    scatter([nx * Math.min(aspect, 2.1) / aspect, ny]);
    /* in-section framing: slide the view so the eye sits mid-frame (o.eyeNdc, default 0, 0.02) instead of near the
       bottom edge. A view offset moves the whole picture, so the moon and debris keep their place relative to the eye. */
    if (o.frameEye !== false) {
      camera.clearViewOffset();
      camera.position.copy(base.pos); camera.quaternion.setFromEuler(euler); camera.updateMatrixWorld();
      const e = eyeC.clone().project(camera), tg = o.eyeNdc || [0, 0.02];
      const px = (e.x * 0.5 + 0.5) * w, py = (0.5 - e.y * 0.5) * h;
      camera.setViewOffset(w, h, px - (tg[0] * 0.5 + 0.5) * w, py - (0.5 - tg[1] * 0.5) * h, w, h);
    }
  }

  /* loop */
  let raf = 0, inView = false, running = false, disposed = false;
  let sweepStart = -1, swept = reduced, t0 = performance.now(), last = t0;
  const par = { x: 0, y: 0, tx: 0, ty: 0 };
  let pin = null;
  let acc = 0, frames = 0, align = reduced ? 1 : 0, debT = reduced ? 12 : 0;
  const sm = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

  function frame(now) {
    const t = (now - t0) / 1000, dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!reduced) {
      /* as the section scrolls to centre the debris slows and settles into rings round the eye, then the LEDs sweep */
      const r = container.getBoundingClientRect(), vh = window.innerHeight || 1;
      const aT = sm(0.45, 0.85, 1 - Math.abs(r.top + r.height / 2 - vh / 2) / vh);
      align += (aT - align) * Math.min(1, dt * 0.7);
      if (align > 0.8 && !swept) startSweep();
      if (o.replay && align < 0.05 && swept && sweepStart >= 0 && t - sweepStart > o.sweep + 1) { swept = false; sweepStart = -1; uSweep.value = 0; }
      debT += dt * (1 - 0.8 * align);
      uTime.value = t;
      if (sweepStart >= 0) uSweep.value = Math.min(1, (t - sweepStart) / o.sweep) * 25;
      uBreath.value = 0.5 + 0.5 * Math.sin(t * 0.85);
      par.x += (par.tx - par.x) * Math.min(1, dt * 2.2);
      par.y += (par.ty - par.y) * Math.min(1, dt * 2.2);
    }
    if (pin) { if (pin.align != null) align = pin.align; if (pin.sweep != null) { uSweep.value = pin.sweep; swept = true; sweepStart = -1; } }
    DU.uTime.value = debT; DU.uAlign.value = align;
    const ph = reduced ? 0 : t * TAU / 40;
    camera.position.set(base.pos.x + Math.sin(ph) * 1.6, base.pos.y + Math.sin(ph * 2) * 0.08, base.pos.z + Math.cos(ph) * 3.2);
    const d2r = Math.PI / 180;
    euler.set(base.pitch + par.y * 0.9 * d2r, base.yaw + Math.sin(ph + 0.6) * 0.35 * d2r - par.x * 1.5 * d2r, 0);
    camera.quaternion.setFromEuler(euler);
    sky.position.copy(camera.position);
    renderer.setRenderTarget(rt); renderer.render(scene, camera);
    renderer.setRenderTarget(null); renderer.render(postScene, postCam);
    if (o.debug) {
      acc += dt; frames++;
      if (frames >= 120) { inst.frameMs = acc / frames * 1000; console.log("[pyramid-scene] avg frame " + inst.frameMs.toFixed(2) + " ms"); acc = 0; frames = 0; }
    }
  }
  function tick(now) { raf = 0; if (!running) return; gov.sample(now - last); frame(now); raf = requestAnimationFrame(tick); }
  function update() {
    const should = inView && !lost && !document.hidden && !reduced && !disposed;
    if (should && !running) { running = true; last = performance.now(); gov.reset(); raf = requestAnimationFrame(tick); }
    else if (!should && running) { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }
    if (reduced && inView && !lost && !disposed) frame(performance.now());
  }
  function startSweep() { sweepStart = (performance.now() - t0) / 1000 + 0.35; uSweep.value = 0; swept = true; }

  const io = new IntersectionObserver((es) => {
    const e = es[es.length - 1];
    inView = e.isIntersecting;
    update();
  });
  const ro = new ResizeObserver(() => { if (lost) return; layout(); if (!running && inView) frame(performance.now()); });
  const onVis = () => update();
  const onMove = (e) => {
    const p = e.touches ? e.touches[0] : e; if (!p) return;
    par.tx = (p.clientX / innerWidth) * 2 - 1; par.ty = (p.clientY / innerHeight) * 2 - 1;
  };
  /* context loss (Safari, memory pressure): stop drawing, and if the context is not back within a moment show the
     static SVG picture of the scene. A restored context brings the live scene back. */
  let lost = false, lostT = 0, lostFb = null;
  const onLost = (e) => {
    e.preventDefault(); lost = true; update();
    clearTimeout(lostT);
    lostT = setTimeout(() => { if (!lost || disposed || lostFb) return; lostFb = fallback(container); canvas.style.visibility = "hidden"; }, 1200);
  };
  const onRestored = () => {
    lost = false; clearTimeout(lostT);
    if (lostFb) { lostFb.remove(); lostFb = null; }
    canvas.style.visibility = "";
    layout(); update(); if (!running && inView) frame(performance.now());
  };

  const inst = {
    canvas, renderer, frameMs: 0,
    replay() { if (!reduced) startSweep(); },
    /* draw one frame now; st = { align: 0..1, sweep: 0..25 } pins the debris / LED state (review, stills) */
    render(st) { pin = st || null; frame(performance.now()); },
    dispose() {
      disposed = true; update(); clearTimeout(lostT); if (lostFb) lostFb.remove();
      io.disconnect(); ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("touchmove", onMove);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      disposables.forEach((d) => d.dispose());
      renderer.dispose(); canvas.remove();
      instances.delete(container);
    }
  };
  instances.set(container, inst);

  layout();
  io.observe(container); ro.observe(container);
  document.addEventListener("visibilitychange", onVis);
  if (o.parallax && !reduced) {
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
  }
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  return inst;
}

export function unmount(container) {
  if (container) { const i = instances.get(container); if (i) i.dispose(); return; }
  Array.from(instances.values()).forEach((i) => i.dispose());
}

function auto() { document.querySelectorAll("[data-pyramid-scene]").forEach((el) => mount(el)); }
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto, { once: true });
  else auto();
}
