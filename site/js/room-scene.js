/* ==========================================================================
   KILLJOY "THE ROOM". Scroll-driven fly-through: a dark phosphor-grid room, the
   device floating in it, and on the back wall one banknote: an original
   engraved portrait cropped to the eyes, whose pupils are the KILLJOY LED
   ring. The eyes follow the cursor and blink. All procedural, no asset files.

   Usage
     import { mount, unmount } from "./room-scene.js";
     const room = mount(document.querySelector("#room"));
     unmount(el);                 // or unmount() for every instance
   Any element with [data-room-scene] is mounted automatically.

   The module sets the container's height (300vh, 200vh on mobile) and pins a
   100vh stage inside it with position: sticky, so no ancestor of the container
   may have overflow hidden/auto. Under prefers-reduced-motion it renders one
   static 100vh composition with no pin.

   opts: pin (vh, default 300 / 200 mobile), parallax (default true),
   forceMotion (animate even under reduced motion; also ?motion), debug (log
   frame time; also ?roomdebug), createDevice (a (THREE, opts) => Object3D
   factory, used instead of the built-in buildDevice()).
   Instance: render(p?) draws one frame (optionally forcing progress 0..1),
   progress() returns the current scroll progress, dispose().
   ========================================================================== */
import * as THREE from "three";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import { tier, governor } from "./perf.js";
import { HAZE, GRADE, POST_VS } from "./pyramid-scene.js";   // shared fog + clean grade: one world with the Rulebook

const TAU = Math.PI * 2;
const instances = new Map();
const DEV_YAW = -0.21, DEV_TILT = 0.6;   // device pose: 12 deg of 3/4 turn, plate seen from about 34 deg above its own plane
const GREEN = "#33ff66", DEEP = "#04170b", PHOSPHOR = "#33ff66";   // one phosphor green everywhere (Rulebook palette)
const ZB = -32;                       // back wall
const EYE_X = 2.5, EYE_S = 1.35;      // eye centre / half width in band units (the band is scaled by uS on the wall)
const EYE_Y = 1.55;                   // height of the eye band's centre line on the back wall (world units)
const MICRO = "IN RULES WE TRUST · KILLJOY · THE STOP YOU CANT MOVE · ", SERIAL = "KJ 00000001 ★";
const NOSE = 0.03;                    // soft mirror about the nose: |x| -> sqrt(x^2 + NOSE), so the contour lines cross it without a crease
const GAZE_X = 0.3, GAZE_Y = 0.1;     // iris travel in eye units, keeps it inside the sclera

/* ---------- shaders ---------- */
const VS = /* glsl */`
varying vec3 vW; varying vec3 vN;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.);
  vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

/* Palette and treatment are the Rulebook's (pyramid-scene.js): near black,
   deep green haze, phosphor line light, moon-white highlights. Shaders author
   display values; toLin() stores them linear so the PBR device shares the buffer. */
const COMMON = HAZE + /* glsl */`
uniform float uTime;
varying vec3 vW; varying vec3 vN;
const float TAU = 6.2831853;
const vec3 GRN = vec3(.2, 1., .4);
const vec3 WHT = vec3(.9, 1., .96);
const vec3 DEEP = vec3(.016, .09, .043);
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + 1.), f.x), f.y);
}
/* anti-aliased grid on integer coordinates: x = crisp core, y = soft glow */
vec2 grid(vec2 c){
  vec2 fw = fwidth(c);
  vec2 d = abs(fract(c - .5) - .5);
  vec2 w = max(vec2(.013), fw * .7);
  vec2 l = (1. - smoothstep(w - fw * .6, w + fw * .6, d)) * clamp(.013 / w + .4, 0., 1.);
  l = mix(l, vec2(.07), smoothstep(.3, .65, fw));          // too dense to resolve: average, no moire
  vec2 g = exp(-d * d / .005) * (1. - smoothstep(.08, .35, fw));
  return vec2(max(l.x, l.y), max(g.x, g.y));
}
vec3 gridLight(vec2 g, float gain){
  float dist = length(vW - cameraPosition);
  float near = exp(-dist * .06);
  float scan = exp(-pow((fract(vW.z / 44. - uTime * .07) - .5) * 9., 2.));
  return GRN * (g.x * (.13 + .8 * near + .1 * scan) + g.y * .1 * near) * gain;
}
vec3 fogged(vec3 col){ return haze(col, DEEP * .85, length(vW - cameraPosition), .028); }
vec4 toLin(vec3 c){ return vec4(pow(max(c, 0.), vec3(2.2)), 1.); }`;

const ROOM_FS = COMMON + /* glsl */`
void main(){
  vec3 n = abs(vN);
  vec2 c = n.y > .5 ? vW.xz : (n.x > .5 ? vec2(vW.z, vW.y + .5) : vec2(vW.x, vW.y + .5));
  gl_FragColor = toLin(fogged(vec3(.002, .007, .004) + gridLight(grid(c), 1.)));
}`;

/* back wall: ONE banknote. An original intaglio portrait cropped to the eyes,
   cut the way money is cut: parallel lines that follow the form and swell with
   the light, a second family laid across them, stipple where a line starves.
   Round it, the furniture of a note: lathe-work rosettes, two seals, a serial
   number, a double rule with microtext. Bright phosphor ink on dark green
   paper. Nothing else is drawn on, or stands in front of, the note. */
const PANEL_FS = COMMON + /* glsl */`
uniform vec2 uB, uGazeL, uGazeR, uLid, uSer;   // uB: note half size (note units). uLid: openness of left / right eye (1 = rest, 0 = shut). uSer: centre of the serial number
uniform vec2 uRos;                              // corner rosettes: inset from the corner, radius
uniform vec3 uSealA, uSealB;                   // the two seals: xy centre, z radius (0 = none)
uniform float uLit, uS, uCy, uWinX, uTexAspect, uSerAsp, uSerU;   // uS: note scale on the wall, uCy: its centre height, uWinX: half width of the portrait window
uniform sampler2D tText;
float hatchF(float ph, float duty, float fw){
  float d = abs(fract(ph) - .5) * 2.;
  float a = 1. - smoothstep(duty - fw * 1.4, duty + fw * 1.4, d);
  return mix(a * step(.02, duty), duty, smoothstep(.4, .9, fw));
}
float hatch(float ph, float duty){ return hatchF(ph, duty, fwidth(ph)); }
float stroke(float d, float w, float aa){ return 1. - smoothstep(w - aa, w + aa, abs(d)); }
/* the engraver's line: it swells with w (0..1 of the pitch) and, as it starves, breaks into dashes and then stipple dots */
float burin(float ph, float u, float w){
  float m = smoothstep(.27, .08, w) * 1.9;
  float ww = w * max(0., 1. + m * cos(TAU * (u + .5 * floor(ph))));
  ww = mix(ww, w, smoothstep(.22, .5, fwidth(u)));
  return hatchF(ph, clamp(ww, 0., .9), fwidth(ph));
}
/* lathe work: two counter-wobbling ring families woven into a rosette. q in rosette radii */
float guilloche(vec2 q, float n, float k){
  float r = length(q), th = atan(q.y, q.x);
  float fw = fwidth(r) * (n + .6 * k / max(r, .08));
  float wob = .6 * sin(th * k) * smoothstep(.1, .45, r);
  float g = max(hatchF(r * n + wob, .2, fw), hatchF(r * n - wob, .2, fw));
  g = max(g, hatchF(r * n * .5 + .25 + .5 * sin(th * k * .5 + 1.57), .09, fw));
  g *= smoothstep(.1, .16, r);
  g = max(g, stroke(r - .97, .03, fwidth(r)));
  return g * (1. - smoothstep(1., 1. + fwidth(r), r));
}
/* seal A: the eye over the unfinished pyramid, in a ring of rays. s in seal radii */
float sealEye(vec2 s, float aa){
  float r = length(s), th = atan(s.y, s.x);
  float g = max(stroke(r - .96, .03, aa), stroke(r - .87, .012, aa));
  vec2 t = vec2(abs(s.x), s.y + .08);
  float dt = max(-(t.y + .42), dot(t - vec2(0., .6), vec2(.866, .5)));
  float inT = smoothstep(aa, -aa, dt);
  g = max(g, hatchF(th / TAU * 44., .3, 44. / TAU * aa / max(r, .05)) * smoothstep(.03, .09, dt) * smoothstep(.83, .79, r) * .8);
  g = max(g, stroke(dt, .024, aa));
  g = max(g, hatchF(t.y * 10. + .3, .3, aa * 10.) * inT * step(t.y, .1) * step(.02, -dt));
  g *= 1. - smoothstep(.1 - aa, .1 + aa, t.y) * smoothstep(.16 + aa, .16 - aa, t.y);          // the gap under the capstone
  vec2 ee = t - vec2(0., .3);
  float lens = max(length(ee - vec2(0., -.11)) - .18, length(ee - vec2(0., .11)) - .18);
  g = max(g, stroke(lens, .013, aa) * inT);
  g = max(g, smoothstep(.04 + aa, .04 - aa, length(ee)));
  return g * (1. - smoothstep(1., 1. + aa, r));
}
/* seal B: the dial. A ring of 24 LEDs round a lathe-turned centre */
float sealDial(vec2 s, float aa){
  float r = length(s), th = atan(s.x, s.y);
  float g = max(stroke(r - .96, .03, aa), stroke(r - .86 - .022 * cos(th * 24.), .011, aa));
  float ka = floor(th / TAU * 24. + .5) * TAU / 24.;
  g = max(g, smoothstep(.04 + aa, .04 - aa, length(s - .7 * vec2(sin(ka), cos(ka)))));
  g = max(g, stroke(r - .55, .014, aa));
  float fw = aa * (16. + 4. / max(r, .08));
  float w = .5 * sin(th * 8.);
  g = max(g, max(hatchF(r * 16. + w, .22, fw), hatchF(r * 16. - w, .22, fw)) * smoothstep(.53, .5, r) * smoothstep(.13, .17, r));
  g = max(g, smoothstep(.1 + aa, .1 - aa, r));
  return g * (1. - smoothstep(1., 1. + aa, r));
}
void main(){
  vec2 p = (vW.xy - vec2(0., uCy)) / uS;
  vec2 ap = vec2(sqrt(p.x * p.x + NOSE), abs(p.y));
  float sg = p.x < 0. ? -1. : 1.;
  float aw = fwidth(p.y);

  /* ---- eye space, mirrored about the nose ---- */
  vec2 e = vec2(ap.x - EYE_X, p.y) / EYE_S;
  e.y -= e.x * .07;
  float aa = aw / EYE_S;
  float open = sg < 0. ? uLid.x : uLid.y;
  float hu = max(.31 * open, .012), hl = .25 * (.5 + .5 * min(open, 1.));
  float Ru = (1. + hu * hu) / (2. * hu), Rl = (1. + hl * hl) / (2. * hl);
  float du = length(e - vec2(0., hu - Ru)) - Ru;          // upper lid arc: > 0 above it
  float dw = length(e - vec2(0., Rl - hl)) - Rl;          // lower lid arc: > 0 below it
  float ball = smoothstep(aa, -aa, max(du, dw));
  float span = smoothstep(1.12, .96, abs(e.x));           // the lids live between the two corners
  const float F = 21.;                                    // engraved lines per eye half-width

  /* ---- the portrait as light: a tone field, 0 = bare paper, 1 = full ink. Nothing is outlined;
          the eye is modelled the way an engraver would, by shading alone ---- */
  float T = .4;
  T += .2 * exp(-pow(p.x / .55, 2.)) * smoothstep(-1.6, .2, e.y);                              // bridge of the nose catches the light
  T -= .2 * exp(-pow((ap.x - 1.) / .32, 2.)) * smoothstep(.9, -.4, e.y);                       // its flanks fall away
  T -= .34 * exp(-pow((e.x + .98) / .42, 2.) - pow((e.y - .34) / .3, 2.));                     // the deep inner socket
  T += .2 * exp(-pow((e.y - .5) / .16, 2.)) * smoothstep(-.4, .5, e.x) * smoothstep(1.7, .9, e.x);   // brow bone
  T += .12 * exp(-pow((e.y - 1.22) / .25, 2.));                                                // forehead above the brow
  T -= .24 * smoothstep(1.15, 2.1, e.x);                                                       // the temple turns away
  T += .17 * smoothstep(.25, .75, dw) * smoothstep(1.5, .3, abs(e.x - .1));                    // cheekbone
  T -= .16 * exp(-pow((dw - .2) / .08, 2.)) * smoothstep(1., .2, abs(e.x + .1));               // the hollow under the eye
  T += .3 * exp(-pow((du - .075) / .04, 2.)) * span * (1. - .35 * abs(e.x));                   // the roll of the upper lid
  T -= .34 * exp(-pow((du - .165) / .028, 2.)) * smoothstep(1.1, .5, abs(e.x));                // lid crease
  T += .24 * exp(-pow((dw - .03) / .018, 2.)) * span;                                          // rim of the lower lid
  T *= 1. - .92 * exp(-pow((du - .006) / (.018 + .014 * smoothstep(-.6, .8, e.x)), 2.)) * span;   // lash line
  T *= 1. - .5 * exp(-pow((dw - .004) / .012, 2.)) * span * smoothstep(-.9, .3, e.x);
  float bc = e.y - (.86 + .1 * e.x - .2 * e.x * e.x);
  float bwd = .13 * smoothstep(1.5, .1, e.x) * smoothstep(-1.4, -.85, e.x) + .012;
  float brow = smoothstep(bwd, bwd * .3, abs(bc)) * smoothstep(-1.32, -1.1, e.x) * smoothstep(1.5, 1.2, e.x);
  T *= 1. - .82 * brow;                                                                        // the brow is dark; its hairs are drawn below

  /* eyeball: a lit sphere under the shadow of the lid */
  float Ts = .88 - .5 * smoothstep(-.2, 0., du) - .3 * smoothstep(.35, 1., abs(e.x)) - .12 * smoothstep(-.06, 0., dw);
  vec2 gz = sg < 0. ? uGazeL : uGazeR;
  vec2 ic = vec2(gz.x * sg * GAZE_X, .045 + gz.y * GAZE_Y);
  vec2 ip = e - ic; ip.x *= sg;                            // un-mirror: LEDs run clockwise in both eyes
  float r = length(ip), a = atan(ip.x, ip.y);
  vec2 il = ip - vec2(.1, -.15);
  float Ti = .3 + .14 * smoothstep(.15, .3, r) + .34 * exp(-dot(il, il) / .012);               // light pools in the iris opposite the catchlight
  Ti *= 1. - .8 * smoothstep(.27, .32, r);                                                     // the darker limbal ring
  Ti *= 1. - .6 * smoothstep(-.17, -.02, du);                                                  // lid shadow
  float iris = smoothstep(.33 + aa, .33 - aa, r) * ball;

  /* the portrait fades out to bare paper before it reaches the frame, the rosettes and the seals */
  vec2 ed = uB - abs(p);
  float fd = min(ed.x, ed.y);
  vec2 rc = uB - vec2(uRos.x);                              // centre of the corner rosettes
  float V = smoothstep(.34, .8, ed.y) * smoothstep(uWinX, uWinX - .55, ap.x);
  V *= smoothstep(uRos.y * 1.08, uRos.y * 1.08 + .4, length(abs(p) - rc));
  vec2 sb = abs(p - (p.y > 0. ? uSer : -uSer)) - vec2(.1 * uSerAsp + .06, .1);       // a clear plate under each serial number
  V *= smoothstep(.02, .3, length(max(sb, 0.)));
  V *= smoothstep(uSealA.z * 1.05, uSealA.z * 1.05 + .4, length(p - uSealA.xy)) * smoothstep(uSealB.z * 1.05, uSealB.z * 1.05 + .4, length(p - uSealB.xy));
  float tone = mix(T, Ts, ball) * V;

  /* ---- cut it: one family of lines that follows the form, a second laid across it where the light is strongest ---- */
  float fs = F / EYE_S;
  float ph1 = (e.y + .2 * e.x * e.x * exp(-e.x * e.x / 3.)) * F;
  float ink = burin(ph1, p.x * fs * .8, clamp(tone * 1.05, 0., .86));
  ink = max(ink, burin((p.x * .78 + p.y * .62) * fs * 1.07, (p.y * .78 - p.x * .62) * fs * .8, clamp((tone - .5) * 1.3, 0., .6)));
  /* iris: fine radial lines, every other one stopping short of the rim */
  float ia = a / TAU * 72.;
  float wi = Ti * V * (1. - .85 * step(.5, mod(floor(ia), 2.)) * smoothstep(.255, .265, r));
  ink = mix(ink, hatchF(ia, clamp(wi, 0., .85), 72. / TAU * aa / max(r, .01)), iris);
  float hi = smoothstep(.062 + aa, .05 - aa, length(ip - vec2(-.135, .14))) * iris;             // one sharp catchlight
  ink = max(ink, hi);
  /* lashes and brow hairs: short directional strokes */
  float lash = (1. - smoothstep(.16, .3, abs(fract(e.x * 30. - du * 26. * (.6 + e.x)) - .5))) * smoothstep(.1 + .06 * smoothstep(-.5, .9, e.x), 0., du) * step(0., du) * span;
  ink *= 1. - .9 * lash;
  ink = max(ink, hatch((e.x * .75 - e.y * 1.5 + .1 * sin(e.x * 6.)) * F * 1.25, .26) * brow * V * .9);

  /* ---- the note: rosettes, seals, serial number, a double rule with microtext ---- */
  float orn = guilloche((abs(p) - rc) / uRos.y, 7., 12.);
  if (uSealA.z > 0.) orn = max(orn, sealEye((p - uSealA.xy) / uSealA.z, aw / uSealA.z));
  if (uSealB.z > 0.) orn = max(orn, sealDial((p - uSealB.xy) / uSealB.z, aw / uSealB.z));
  vec2 sq = (p - (p.y > 0. ? uSer : -uSer)) / .2;       // top right, and again bottom left
  vec2 su = vec2(sq.x / uSerAsp + .5, sq.y + .5);
  orn = max(orn, 1.4 * texture2D(tText, vec2(su.x * uSerU, su.y * .5)).r * step(abs(su.x - .5), .5) * step(abs(su.y - .5), .5));
  ink = max(ink, orn * .66);
  ink *= smoothstep(.3 - aw, .3 + aw, fd);
  float tv = (fd - .09) / .13;
  bool horiz = ed.y < ed.x;
  float tu = (horiz ? p.x : (p.x < 0. ? p.y : -p.y)) / (.13 * uTexAspect);
  float tvv = (horiz && p.y < 0.) ? tv : 1. - tv;
  ink = max(ink, texture2D(tText, vec2(tu, .5 + .5 * clamp(tvv, .02, .98))).r * step(0., tv) * step(tv, 1.) * .7);
  ink = max(ink, stroke(fd - .04, .017, aw) * .9);
  ink = max(ink, stroke(fd - .265, .008, aw) * .75);

  float dist = length(vW - cameraPosition);
  vec3 col = vec3(.003, .017, .009) + mix(GRN, WHT, hi) * ink * (.5 + .45 * exp(-dist * .06)) * (1. + .6 * hi);   // dark green paper, bright green ink
  col = haze(col, DEEP * .9, dist, .012);

  /* ---- pupil: crisp and black at rest; the LED ring wakes as the camera comes in ---- */
  float pm = smoothstep(.15 + aa, .15 - aa, r) * ball;
  float k = floor(a / TAU * 24. + .5), ka = k * TAU / 24.;
  float dL = length(ip - .112 * vec2(sin(ka), cos(ka)));
  float lit = clamp(uLit - mod(k + 24., 24.), 0., 1.);
  float wake = clamp(uLit, 0., 1.);
  float core = smoothstep(.0095 + aa, .0095 - aa, dL);
  vec3 pc = vec3(0., .003, .001);
  float band = smoothstep(.045, .049, r) * smoothstep(.086, .082, r);
  pc += GRN * .1 * wake * band * (.35 + .65 * smoothstep(.3, .7, abs(fract(a / TAU * 40.) - .5) * 2.));
  pc += GRN * (.05 + .11 * wake) * stroke(r - .097, .004, aa);
  pc += GRN * core * (.1 + wake * (.32 + .08 * sin(uTime * 1.3)));
  pc += lit * (WHT * core + GRN * exp(-dL * dL / .0003) * .32);
  pc = mix(pc, WHT * 1.5, hi);
  col = mix(col, pc, pm);
  gl_FragColor = toLin(col);
}`.replace(/NOSE/g, NOSE.toFixed(3)).replace(/EYE_X/g, EYE_X.toFixed(1)).replace(/EYE_S/g, EYE_S.toFixed(2)).replace(/GAZE_X/g, GAZE_X.toFixed(2)).replace(/GAZE_Y/g, GAZE_Y.toFixed(2));

const POST_FS = GRADE + /* glsl */`
uniform sampler2D tD; uniform float uBloom;
void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  vec3 c = texture2D(tD, uv).rgb;
  c += bloom(tD, uv) * uBloom;                             // soft glow round the lit lines, the dial ring and the button
  c = c / (1. + max(c - .8, 0.));                          // soft knee for device highlights
  gl_FragColor = vec4(grade(pow(max(c, 0.), vec3(1. / 2.2))), 1.);
}`;

/* ---------- small helpers ---------- */
const clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function rrect(w, h, r) {
  const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0);
  s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2);
  s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
  s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5);
  return s;
}
const MONO = '"Geist Mono", ui-monospace, Consolas, monospace';

/* ---------- device (PHOSPHOR colourway, per hardware/DESIGN.md) ----------
   Built-in stand-in for the shared createDevice(THREE, opts) factory.
   Units are millimetres; origin at the middle of the body. Returns
   { group, tick(t) } where tick redraws the live screen.                  */
export function buildDevice() {
  const group = new THREE.Group(), inner = new THREE.Group();
  inner.position.y = -17; group.add(inner);
  const trash = [];
  const M = (m) => { trash.push(m); return m; };
  const G = (g) => { trash.push(g); return g; };
  const add = (parent, geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(G(geo), mat); m.position.set(x, y, z); parent.add(m); return m; };
  const flat = (shape, depth, bevel) => {
    const g = new THREE.ExtrudeGeometry(shape, Object.assign({ depth, bevelEnabled: false, curveSegments: 14 }, bevel));
    g.rotateX(-Math.PI / 2); return g;
  };

  const bodyMat = M(new THREE.MeshStandardMaterial({ color: 0x1a1b1e, roughness: 0.72, metalness: 0.05 }));
  const plateMat = M(new THREE.MeshPhysicalMaterial({ color: 0x0b0b0c, roughness: 0.14, clearcoat: 1, clearcoatRoughness: 0.08 }));
  const gunMat = M(new THREE.MeshStandardMaterial({ color: 0x3b3e44, roughness: 0.34, metalness: 0.9, flatShading: true }));
  const inkMat = M(new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.8 }));
  const glow = (c, k = 1) => M(new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k), toneMapped: false }));

  /* raked wedge: 190 x 150, 22 mm front to 43 mm rear */
  let body = new THREE.ExtrudeGeometry(rrect(190, 150, 20), { depth: 0.9, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 2, bevelSegments: 3, curveSegments: 18 });
  body.translate(0, 0, 0.05);
  const bp = body.attributes.position;
  for (let i = 0; i < bp.count; i++) bp.setZ(i, bp.getZ(i) * (22 + (bp.getY(i) + 75) / 150 * 21));
  body.rotateX(-Math.PI / 2);
  body = toCreasedNormals(body, 0.6);
  add(inner, body, bodyMat);
  [[-72, 55], [72, 55], [-72, -55], [72, -55]].forEach(([x, z]) => add(inner, new THREE.CylinderGeometry(5, 5, 1.6, 20), inkMat, x, -0.6, z));

  /* everything on the raked top lives in plate coordinates (x right, z towards the user) */
  const rake = Math.atan(21 / 150);
  const top = new THREE.Group(); top.position.y = 32.5; top.rotation.x = rake; inner.add(top);
  const rim = rrect(190, 150, 20); rim.holes.push(rrect(184.8, 144.8, 17.4));
  add(top, flat(rim, 1.5), bodyMat, 0, -0.1, 0);
  add(top, flat(rrect(184.8, 144.8, 17.4), 0.5), plateMat, 0, -0.2, 0);

  /* screen, top-left */
  const cv = document.createElement("canvas"); cv.width = 512; cv.height = 384;
  const g2 = cv.getContext("2d");
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; trash.push(tex);
  add(top, flat(rrect(62.4, 48, 3.4), 0.4), M(new THREE.MeshStandardMaterial({ color: 0x050805, roughness: 0.25 })), -30, 0.25, -40);
  const scr = new THREE.PlaneGeometry(57.6, 43.2); scr.rotateX(-Math.PI / 2);
  add(top, scr, M(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false })), -30, 0.75, -40);

  /* dial, front-centre: lit ring, 24 LEDs, knurled gunmetal knob, green cap */
  const ring = new THREE.RingGeometry(26.5, 36, 72); ring.rotateX(-Math.PI / 2);
  const ringMat = glow(PHOSPHOR, 0.62);
  add(top, ring, ringMat, 0, 0.4, 28);
  const dot = G(new THREE.CircleGeometry(1.9, 16)); dot.rotateX(-Math.PI / 2);
  const dotMat = glow("#d9ffc4");
  for (let i = 0; i < 24; i++) { const a = i / 24 * TAU; const m = new THREE.Mesh(dot, dotMat); m.position.set(Math.sin(a) * 31.2, 0.5, 28 - Math.cos(a) * 31.2); top.add(m); }
  add(top, new THREE.CylinderGeometry(26.5, 26.5, 2.4, 64), gunMat, 0, 2.2, 28);
  const knob = new THREE.CylinderGeometry(24, 25, 21.6, 80, 1);
  const kp = knob.attributes.position;
  for (let i = 0; i < kp.count; i++) {
    const x = kp.getX(i), z = kp.getZ(i); if (x * x + z * z < 1) continue;
    if (Math.round(Math.atan2(z, x) / TAU * 80 + 80) % 2) { kp.setX(i, x * 0.955); kp.setZ(i, z * 0.955); }
  }
  add(top, knob, gunMat, 0, 14.2, 28);
  add(top, new THREE.CylinderGeometry(17, 17, 0.8, 48), M(new THREE.MeshStandardMaterial({ color: PHOSPHOR, emissive: PHOSPHOR, emissiveIntensity: 0.35, roughness: 0.4 })), 0, 25.2, 28);

  /* kill switch, top-right: bezel, hazard inlay, red button, smoked cover */
  add(top, flat(rrect(60, 64, 6), 3.4), inkMat, 52, 0.3, -37);
  const hz = document.createElement("canvas"); hz.width = 240; hz.height = 256;
  const h2 = hz.getContext("2d");
  h2.fillStyle = "#141414"; h2.fillRect(0, 0, 240, 256);
  h2.save(); h2.beginPath(); h2.rect(4, 4, 232, 248); h2.rect(30, -1, 180, 228); h2.clip("evenodd");
  h2.fillStyle = "#1f9c44";   // phosphor-green hazard inlay (DESIGN.md alternative), keeps the palette h2.fillRect(0, 0, 240, 256);
  h2.strokeStyle = "#141414"; h2.lineWidth = 13;
  for (let i = -260; i < 520; i += 26) { h2.beginPath(); h2.moveTo(i, 0); h2.lineTo(i + 256, 256); h2.stroke(); }
  h2.restore();
  const hzTex = new THREE.CanvasTexture(hz); hzTex.colorSpace = THREE.SRGBColorSpace; trash.push(hzTex);
  const hzGeo = new THREE.PlaneGeometry(58, 62); hzGeo.rotateX(-Math.PI / 2);
  add(top, hzGeo, M(new THREE.MeshStandardMaterial({ map: hzTex, roughness: 0.7 })), 52, 3.78, -37);
  add(top, new THREE.CylinderGeometry(11.5, 12.5, 7, 32), M(new THREE.MeshStandardMaterial({ color: 0xff2b2b, roughness: 0.35, emissive: 0xff2b2b, emissiveIntensity: 0.12 })), 52, 7.2, -35);
  add(top, new THREE.BoxGeometry(44, 16, 44), M(new THREE.MeshPhysicalMaterial({ color: 0x4a4a4f, transparent: true, opacity: 0.5, roughness: 0.12, clearcoat: 1, depthWrite: false })), 52, 11.8, -35);
  [-14.4, 14.4].forEach((dx) => { const c = new THREE.CylinderGeometry(4, 4, 8, 16); c.rotateZ(Math.PI / 2); add(top, c, inkMat, 52 + dx, 8.2, -61.5); });
  add(top, new THREE.SphereGeometry(2.6, 16, 12), glow(PHOSPHOR), -68, 1.2, 58);

  /* live screen: session countdown with a lock, then a SIM ticker */
  const walk = []; let price = 5412.25;
  for (let i = 0; i < 48; i++) { price += (Math.sin(i * 1.7) + Math.cos(i * 0.6) * 1.4) * 1.5; walk.push(price); }
  let lastDraw = -1;
  function tick(t) {
    const step = Math.floor(t * 4); if (step === lastDraw) return; lastDraw = step;
    const c = g2, W = 512, H = 384, GRN = PHOSPHOR, DIM = "#0A5A0A";
    c.fillStyle = "#000"; c.fillRect(0, 0, W, H);
    c.textBaseline = "middle"; c.textAlign = "left";
    c.fillStyle = DIM; c.font = `500 20px ${MONO}`; c.fillText("KILLJOY", 26, 34);
    if (Math.floor(t / 7) % 2 === 0) {
      c.textAlign = "right"; c.fillStyle = GRN; c.fillText("LOCKED", W - 26, 34);
      /* lock */
      c.strokeStyle = GRN; c.lineWidth = 9; c.beginPath(); c.arc(W / 2, 104, 24, Math.PI, 0); c.stroke();
      c.fillStyle = GRN; c.fillRect(W / 2 - 38, 104, 76, 58);
      c.fillStyle = "#000"; c.fillRect(W / 2 - 5, 122, 10, 22);
      const s = Math.max(0, 5732 - Math.floor(t)), hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60;
      c.textAlign = "center"; c.fillStyle = GRN;
      c.font = `500 27px ${MONO}`; c.fillText("NY SESSION STARTS IN", W / 2, 214);
      c.font = `500 62px ${MONO}`; c.fillText(`${hh}H ${String(mm).padStart(2, "0")}M ${String(ss).padStart(2, "0")}S`, W / 2, 278);
      c.fillStyle = DIM; c.font = `500 19px ${MONO}`; c.fillText("THE STOP YOU CAN'T MOVE", W / 2, 344);
    } else {
      walk.push(walk[walk.length - 1] + Math.sin(step * 0.9) * 2.2 + Math.cos(step * 0.37) * 1.6); walk.shift();
      const last = walk[walk.length - 1], d = last - walk[0];
      c.textAlign = "right"; c.fillStyle = GRN; c.fillRect(W - 92, 18, 66, 32);
      c.fillStyle = "#000"; c.font = `500 22px ${MONO}`; c.fillText("SIM", W - 36, 35);
      c.textAlign = "left"; c.fillStyle = GRN;
      c.font = `500 24px ${MONO}`; c.fillText("ES · TICKER", 26, 92);
      c.font = `500 64px ${MONO}`; c.fillText((Math.round(last * 4) / 4).toFixed(2), 26, 150);
      c.font = `500 24px ${MONO}`; c.fillText(`${d >= 0 ? "+" : ""}${d.toFixed(2)} · SIMULATED`, 26, 204);
      const lo = Math.min(...walk), hi = Math.max(...walk);
      c.strokeStyle = GRN; c.lineWidth = 4; c.lineJoin = "round"; c.beginPath();
      walk.forEach((v, i) => { const x = 26 + i / 47 * 460, y = 350 - (v - lo) / (hi - lo || 1) * 104; i ? c.lineTo(x, y) : c.moveTo(x, y); });
      c.stroke();
    }
    c.fillStyle = "rgba(0,0,0,.28)"; for (let y = 0; y < H; y += 4) c.fillRect(0, y, W, 1);
    tex.needsUpdate = true;
  }
  tick(0);
  return { group, tick, dispose() { trash.forEach((d) => d.dispose()); } };
}

/* ---------- DOM ---------- */
let styled = false;
function injectStyle() {
  if (styled) return; styled = true;
  const s = document.createElement("style");
  s.textContent = `
.room-scene__stage{position:sticky;top:0;height:100vh;height:100svh;overflow:hidden;background:#000}
.room-scene__stage canvas{position:absolute;inset:0;width:100%;height:100%;display:block}
.room-scene__black{position:absolute;inset:0;background:#000;opacity:0;pointer-events:none}
.room-scene__line{position:absolute;left:0;right:0;top:50%;margin:0;padding:0 6vw;text-align:center;pointer-events:none;opacity:0;
  font:700 clamp(30px,6.2vw,96px)/.95 "Geist",system-ui,sans-serif;letter-spacing:-.035em;text-transform:uppercase;color:#f2f2ee;
  text-shadow:0 0 28px rgba(0,0,0,.9),0 0 6px rgba(0,0,0,.8);will-change:opacity,transform}
.room-scene__line b{font-weight:700;color:${GREEN}}
.room-scene__static{position:absolute;left:clamp(20px,5vw,72px);bottom:clamp(28px,8vh,84px);margin:0;max-width:90vw;
  font:700 clamp(30px,5.4vw,80px)/.95 "Geist",system-ui,sans-serif;letter-spacing:-.035em;text-transform:uppercase;color:#f2f2ee}
.room-scene__fallback{position:absolute;inset:0;background-color:#010402;
  background-image:linear-gradient(rgba(51,255,102,.28) 1px,transparent 1px),linear-gradient(90deg,rgba(51,255,102,.28) 1px,transparent 1px);
  background-size:64px 64px;background-position:center}`;
  document.head.appendChild(s);
}

/* ---------- mount ---------- */
export function mount(container, opts = {}) {
  if (!container) return null;
  if (instances.has(container)) return instances.get(container);
  const qs = location.search;
  const o = Object.assign({ parallax: true, debug: /[?&]roomdebug/.test(qs), forceMotion: /[?&]motion/.test(qs) }, opts);
  const reduced = o.forceMotion ? false : (function(){try{return localStorage.getItem("kj-motion")==="off"}catch(e){return false}})();
  const mobile = matchMedia("(pointer: coarse)").matches || Math.min(innerWidth, innerHeight) < 600;
  injectStyle();

  const prevHeight = container.style.height, prevPos = container.style.position;
  if (getComputedStyle(container).position === "static") container.style.position = "relative";
  container.style.height = reduced ? "100svh" : (o.pin || (mobile ? 200 : 300)) + "vh";
  const stage = document.createElement("div"); stage.className = "room-scene__stage";
  const canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true");
  const black = document.createElement("div"); black.className = "room-scene__black";
  const l1 = document.createElement("p"); l1.className = "room-scene__line"; l1.innerHTML = "It watches <b>your money.</b>";
  const l2 = document.createElement("p"); l2.className = "room-scene__line"; l2.innerHTML = "So you don’t have to.";
  stage.append(canvas, black, l1, l2);
  container.appendChild(stage);
  const restore = () => { stage.remove(); container.style.height = prevHeight; container.style.position = prevPos; instances.delete(container); };
  if (reduced) {
    l1.remove(); l2.remove();
    const st = document.createElement("p"); st.className = "room-scene__static"; st.innerHTML = "It watches your money.<br>So you don’t have to.";
    stage.appendChild(st);
  }

  let renderer = null;
  try {
    if (typeof ResizeObserver === "undefined" || typeof IntersectionObserver === "undefined") throw new Error("no observers");
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("no webgl2");
    renderer = new THREE.WebGLRenderer({ canvas, context: gl });
  } catch (err) {
    canvas.remove();
    const fb = document.createElement("div"); fb.className = "room-scene__fallback"; stage.prepend(fb);
    container.style.height = "100svh";
    l1.remove(); l2.remove();
    if (!reduced) { const st = document.createElement("p"); st.className = "room-scene__static"; st.innerHTML = "It watches your money.<br>So you don’t have to."; stage.appendChild(st); }
    const inst = { fallback: true, render() {}, progress: () => 0, dispose: restore };
    instances.set(container, inst);
    return inst;
  }
  const TIER = tier(renderer.getContext());
  const dprCap = TIER === "low" ? 1 : 1.5;   // the 1.1 MP budget in layout() is the real limit; phones need more than 1x for the fine line work
  const gov = governor({ onScale: () => { layout(); } });
  const trash = [];

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, 1, 0.02, 120);
  const U = { uTime: { value: 0 } };

  /* room shell: grid comes from world coordinates. Nothing stands in front of the back wall. */
  const roomMat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VS, fragmentShader: ROOM_FS, side: THREE.DoubleSide });
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const room = new THREE.Mesh(boxGeo, roomMat); scene.add(room);

  /* the note's lettering: row 1 the microtext (repeats along the border), row 2 the serial number */
  const tc = document.createElement("canvas"); tc.width = 2048; tc.height = 128;
  const tg = tc.getContext("2d");
  const textTex = new THREE.CanvasTexture(tc);
  textTex.wrapS = THREE.RepeatWrapping; textTex.anisotropy = 8; textTex.colorSpace = THREE.NoColorSpace;
  function drawText() {
    tg.fillStyle = "#000"; tg.fillRect(0, 0, 2048, 128);
    tg.fillStyle = "#fff"; tg.textBaseline = "middle"; tg.font = '600 44px "Geist", system-ui, sans-serif';
    const str = MICRO + MICRO, w = tg.measureText(str).width;
    tg.save(); tg.scale(2048 / w, 1); tg.fillText(str, 0, 33); tg.restore();
    tg.font = '500 46px "Geist Mono", ui-monospace, Consolas, monospace';
    const sw = Math.min(2040, tg.measureText(SERIAL).width);
    tg.fillText(SERIAL, 0, 98);
    PU.uSerAsp.value = sw / 64; PU.uSerU.value = sw / 2048;
    textTex.needsUpdate = true;
  }
  const PU = Object.assign({
    uB: { value: new THREE.Vector2(6.3, 2.3) }, uS: { value: 1 }, uCy: { value: EYE_Y }, uWinX: { value: 4.6 },
    uSealA: { value: new THREE.Vector3(99, 99, 0) }, uSealB: { value: new THREE.Vector3(99, 99, 0) }, uSer: { value: new THREE.Vector2(3, 1.7) }, uRos: { value: new THREE.Vector2(0.82, 0.5) },
    uTexAspect: { value: 32 }, uSerAsp: { value: 6 }, uSerU: { value: 0.2 }, tText: { value: textTex },
    uGazeL: { value: new THREE.Vector2() }, uGazeR: { value: new THREE.Vector2() }, uLid: { value: new THREE.Vector2(1, 1) }, uLit: { value: 0 }
  }, U);
  drawText();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (!disposed) { drawText(); if (!running) draw(); } });
  const panelMat = new THREE.ShaderMaterial({ uniforms: PU, vertexShader: VS, fragmentShader: PANEL_FS });
  const panelGeo = new THREE.PlaneGeometry(1, 1);
  const panel = new THREE.Mesh(panelGeo, panelMat); panel.position.set(0, EYE_Y, ZB + 0.02); scene.add(panel);

  /* device + lighting: soft key, lime bounce, lime environment */
  const env = new THREE.Scene();
  const envBox = new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.012, 0.11, 0.04), side: THREE.BackSide }));
  const envKey = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.8), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 3, 2.8), side: THREE.DoubleSide }));
  envKey.position.set(-1.5, 4.6, -3); envKey.lookAt(0, 0, 0);
  env.add(envBox, envKey);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromScene(env, 0.04);
  scene.environment = envRT.texture;
  pmrem.dispose(); envBox.geometry.dispose(); envBox.material.dispose(); envKey.geometry.dispose(); envKey.material.dispose();
  const key = new THREE.DirectionalLight(0xe6fff5, 1.5); key.position.set(-4, 7, 6); scene.add(key);
  scene.add(new THREE.HemisphereLight(new THREE.Color(GREEN), new THREE.Color(DEEP), 0.35));

  const shared = typeof o.createDevice === "function";
  const dev = shared ? { group: o.createDevice(THREE, { colourway: "phosphor" }), tick() {}, dispose() {} } : buildDevice();
  /* Both models are brought to one frame here: plate up (+Y), front edge towards the viewer (+Z).
     The shared model (device3d.js) is authored in its plate frame, Z up and Y away from the user,
     so it is stood up once; the pose below then only yaws and tips it, never rolls it. */
  if (shared) dev.group.rotation.x = -Math.PI / 2;
  const devPivot = new THREE.Group(); devPivot.rotation.order = "YXZ"; devPivot.add(dev.group); scene.add(devPivot);
  const DEV = new THREE.Vector3(0, -1.6, ZB + 12.5);
  let Z0 = ZB + 21, DA = 13, bandS = 1;      // camera start, distance from the wall where the push into the pupil starts, band scale
  dev.group.traverse((m) => { if (m.material && "envMapIntensity" in m.material) m.material.envMapIntensity = 0.5; });

  const shGeo = new THREE.PlaneGeometry(1, 1); shGeo.rotateX(-Math.PI / 2);
  const shMat = new THREE.ShaderMaterial({
    uniforms: { uA: { value: 0.85 } }, transparent: true, depthWrite: false,
    vertexShader: `varying vec2 vU; void main(){ vU = uv - .5; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: `uniform float uA; varying vec2 vU; void main(){ float r = length(vU) * 2.; gl_FragColor = vec4(0., 0., 0., uA * exp(-r * r * 3.2) * smoothstep(1., .7, r)); }`
  });
  const shadow = new THREE.Mesh(shGeo, shMat); scene.add(shadow);
  /* post: the Rulebook's clean grade (soft bloom from the target's mip chain, vignette, green push) */
  const rt = new THREE.WebGLRenderTarget(2, 2, {
    type: renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float") ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: mobile || TIER !== "high" ? 0 : 4, depthBuffer: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true
  });
  const postMat = new THREE.ShaderMaterial({
    uniforms: { tD: { value: rt.texture }, uRes: { value: new THREE.Vector2(2, 2) }, uBloom: { value: 0.3 } },
    vertexShader: POST_VS, fragmentShader: POST_FS, depthTest: false, depthWrite: false
  });
  const postGeo = new THREE.BufferGeometry();
  postGeo.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const postScene = new THREE.Scene(), postCam = new THREE.Camera();
  const postQuad = new THREE.Mesh(postGeo, postMat); postQuad.frustumCulled = false; postScene.add(postQuad);
  trash.push(roomMat, boxGeo, textTex, panelMat, panelGeo, envRT, shGeo, shMat, rt, postMat, postGeo);

  /* ---------- layout ---------- */
  let portrait = false, W = 16, H = 9, vw = 1, vh = 1;
  function layout() {
    vw = Math.max(1, stage.clientWidth); vh = Math.max(1, stage.clientHeight);
    const dpr = Math.max(0.5, Math.min(window.devicePixelRatio || 1, dprCap, Math.sqrt(1100000 / (vw * vh))) * gov.scale);
    renderer.setPixelRatio(dpr); renderer.setSize(vw, vh, false);
    const pw = Math.floor(vw * dpr), ph = Math.floor(vh * dpr);
    rt.setSize(pw, ph); postMat.uniforms.uRes.value.set(pw, ph);
    camera.aspect = vw / vh;
    portrait = camera.aspect < 0.85;
    W = portrait ? 8 : 16; H = portrait ? 13 : 9;
    room.scale.set(W, H, 46); room.position.set(0, 0, ZB + 23);
    /* the eye band: as wide as the wall allows, centred, above the device */
    const bx = portrait ? 4.5 : 6.3, by = portrait ? 2.9 : 2.3;
    PU.uWinX.value = portrait ? bx - 0.3 : 4.75;
    if (portrait) { PU.uRos.value.set(0.76, 0.42); PU.uSealA.value.set(0, by - 0.8, 0.44); PU.uSealB.value.set(0, -(by - 0.8), 0.44); PU.uSer.value.set(1.9, by - 0.6); }
    else { PU.uRos.value.set(0.84, 0.5); PU.uSealA.value.set(-(bx - 1.02), 0, 0.68); PU.uSealB.value.set(bx - 1.02, 0, 0.68); PU.uSer.value.set(3.1, by - 0.6); }
    bandS = (W / 2 - (portrait ? 0.3 : 0.9)) / bx;
    PU.uB.value.set(bx, by); PU.uS.value = bandS;
    panel.scale.set(bx * 2 * bandS, by * 2 * bandS, 1);
    Z0 = ZB + (portrait ? 13 : 17); DA = portrait ? 9 : 12;
    DEV.set(0, portrait ? -1.25 : -1.38, ZB + (portrait ? 7.5 : 9));
    dev.group.scale.setScalar((portrait ? 0.0078 * clamp(camera.aspect / 0.46, 0.8, 1.3) : 0.0126) * (shared ? 50 : 1));  // the shared model is 1 unit = 50 mm, the built-in one is mm
    shadow.position.set(DEV.x, -H / 2 + 0.02, DEV.z);
  }

  /* ---------- timeline ---------- */
  const par = { x: 0, y: 0, tx: 0, ty: 0 };
  const tgt = new THREE.Vector3(), pup = new THREE.Vector3(), tmp = new THREE.Vector3();
  /* what the eyes look at: the mouse (the device after 4 s idle), a touch for a moment, tilt, or a slow wander */
  const look = { mode: "none", x: 0, y: 0, last: -9, tilt: null, lid: [1, 1], blinkAt: 4 + Math.random() * 3 };
  const gL = PU.uGazeL.value, gR = PU.uGazeR.value;
  /* review hooks: ?roomp=0.3 holds the scroll progress, ?roomlook=0.5,-0.2 holds the cursor (-1..1, y up), ?roomlid=0.4 holds the lids */
  const hook = (k) => { const m = new RegExp("[?&]" + k + "=([-\\d.,]+)").exec(qs); return m ? m[1].split(",").map(parseFloat) : null; };
  const hLook = hook("roomlook"), hLid = hook("roomlid"), hP = hook("roomp");
  if (hLook) { look.mode = "mouse"; look.x = hLook[0] || 0; look.y = hLook[1] || 0; look.last = 1e9; }
  function eyes(p, t, dt) {
    if (reduced) { gL.set(0, 0); gR.set(0, 0); PU.uLid.value.set(1, 1); return; }
    let cx = Math.sin(t * 0.31) * 0.7, cy = Math.sin(t * 0.23 + 2) * 0.35, direct = true;    // slow scan (gaze units)
    if (look.mode === "touch" && t - look.last > 2.5) look.mode = "none";   // touch: follow the finger, then go back to wandering
    if (look.mode === "mouse" || look.mode === "touch") {
      direct = false; cx = look.x; cy = look.y;
      if (look.mode === "mouse" && t - look.last > 4) {                  // idle: drift to the floating device
        tmp.copy(devPivot.position).project(camera);
        if (tmp.z < 1) { cx = tmp.x; cy = tmp.y; } else { direct = true; cx = 0; cy = 0; }
      }
    } else if (look.tilt) { cx = look.tilt[0]; cy = look.tilt[1]; }
    const amp = 1 - 0.75 * sstep(0.4, 0.62, p);                          // still alive while zooming, but subtle
    let near = 9;
    [[gL, -1, 0.12], [gR, 1, 0.085]].forEach(([g, sign, rate]) => {       // right eye lags the left a little
      let gx = cx, gy = cy;
      if (!direct) {
        tmp.set(sign * EYE_X * bandS, EYE_Y + 0.08 * bandS, ZB).project(camera);
        const dx = cx - tmp.x, dy = cy - tmp.y;
        gx = clamp(dx * 1.5, -1, 1); gy = clamp(dy * 2, -1, 1);
        near = Math.min(near, Math.hypot(dx * camera.aspect, dy));
      }
      const k = 1 - Math.pow(1 - rate, dt * 60);
      g.x += (gx * amp - g.x) * k; g.y += (gy * amp - g.y) * k;
    });
    /* lids: widen when the cursor comes close, lower when it is near the bottom, blink every 4-7 s */
    const lidT = 1 + 0.22 * sstep(0.45, 0.08, near) - (direct ? 0 : 0.28 * sstep(-0.35, -0.95, cy));
    let blink = 0;
    const bt = t - look.blinkAt;
    if (bt > 0) {
      if (p > 0.5) look.blinkAt = t + 1;                                 // never blink with the camera in the pupil
      else if (bt < 0.09) blink = bt / 0.09;
      else if (bt < 0.23) blink = 1 - (bt - 0.09) / 0.14;
      else look.blinkAt = t + 4 + Math.random() * 3;
    }
    const kl = 1 - Math.pow(0.88, dt * 60);
    look.lid[0] += (lidT - look.lid[0]) * kl; look.lid[1] += (lidT - look.lid[1]) * kl * 0.8;
    if (hLid) blink = 1 - clamp(hLid[0], 0, 1);
    PU.uLid.value.set(look.lid[0] * (1 - blink), look.lid[1] * (1 - blink));
  }
  function pose(p, t, dt) {
    const a = clamp(p / 0.4, 0, 1), u = clamp((p - 0.4) / 0.45, 0, 1);
    eyes(p, t, dt);
    /* the LEFT pupil, wherever it is looking: the camera pushes straight into it */
    const exm = -gL.x * GAZE_X;
    const pax = EYE_X + EYE_S * exm;
    pup.set(-Math.sqrt(Math.max(0, pax * pax - NOSE)) * bandS, EYE_Y + EYE_S * (0.045 + gL.y * GAZE_Y + 0.07 * exm) * bandS, ZB + 0.02);

    const bump = Math.exp(-(((a - 0.8) / 0.26) ** 2));
    const side = portrait ? -0.3 : -0.7;
    const ae = a * a * (3 - 2 * a) * 0.5 + a * 0.5;
    let x = side * bump, y = 0.9 * bump, z = lerp(Z0, ZB + DA, ae);
    if (u > 0) {
      const k = sstep(0, 0.55, u);
      x = lerp(x, pup.x, k); y = lerp(y, pup.y, k);
      const end = portrait ? 0.2 : 0.1;                 // portrait stops further out so the LED ring stays in frame
      z = ZB + DA * Math.pow(end * bandS / DA, Math.min(1, u / 0.9));
    }
    const wl = 0.35 * Math.exp(-(((a - 0.55) / 0.2) ** 2)) * (1 - sstep(0, 0.15, u));
    tgt.set(0, portrait ? 0.3 : -0.5, ZB).lerp(pup, sstep(0.2, 0.5, p)).lerp(DEV, wl);
    const d2r = Math.PI / 180, calm = 1 - sstep(0.4, 0.7, p);
    camera.position.set(x + par.x * 0.25 * calm, y - par.y * 0.15 * calm, z);
    camera.up.set(Math.sin(0.1 * u * u), 1, 0);
    camera.lookAt(tgt);
    camera.rotateY(-par.x * 1.2 * d2r * calm); camera.rotateX(-par.y * 0.7 * d2r * calm);
    const base = portrait ? 70 : 38;
    camera.fov = base + (80 - base) * sstep(0.05, 0.8, u);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();

    /* device: a product hero shot. Upright, front edge to the viewer, a slight 3/4 turn, seen from
       just above so the screen, the dial and the red button all read. It keeps facing the camera as
       the camera moves; the only motion of its own is a gentle bob and a very slow sway. No roll. */
    const bob = Math.sin(t * 0.8) * 0.07;
    devPivot.position.set(DEV.x, DEV.y + bob, DEV.z);
    const ddx = camera.position.x - devPivot.position.x, ddy = camera.position.y - devPivot.position.y, ddz = camera.position.z - devPivot.position.z;
    const hd = Math.hypot(ddx, ddz), facing = sstep(1.5, 4, ddz);
    const face = Math.atan2(ddx, Math.max(ddz, 1.5)) * facing;            // yaw that points the front edge at the camera
    const el = Math.atan2(ddy, Math.max(hd, 0.001));                      // how far above the device the camera already is
    devPivot.rotation.set(
      clamp(DEV_TILT - el, 0, 1) * (0.35 + 0.65 * facing) + Math.sin(t * 0.23 + 1) * 0.02,
      face + DEV_YAW + Math.sin(t * 0.19) * 0.06,
      0);
    const sh = (portrait ? 2.6 : 5) * (1 + bob * 0.5);
    shadow.scale.set(sh, 1, sh * 0.85); shMat.uniforms.uA.value = 0.85 - bob * 0.6;

    PU.uLit.value = clamp((p - 0.56) / 0.22, 0, 1) * 25;
    black.style.opacity = sstep(0.8, 0.86, p).toFixed(3);
    const o1 = sstep(0.84, 0.88, p), o2 = sstep(0.9, 0.94, p);         // both lines land once the pupil is black
    l1.style.opacity = o1.toFixed(3); l1.style.transform = `translateY(calc(-104% + ${((1 - o1) * 20).toFixed(1)}px))`;
    l2.style.opacity = o2.toFixed(3); l2.style.transform = `translateY(calc(4% + ${((1 - o2) * 20).toFixed(1)}px))`;
  }

  /* ---------- loop ---------- */
  let raf = 0, inView = false, running = false, disposed = false;
  const t0 = performance.now(); let last = t0, pS = -1, acc = 0, frames = 0, forced = hP ? clamp(hP[0], 0, 1) : null;
  function target() {
    if (forced != null) return forced;
    if (reduced) return 0.2;
    const r = container.getBoundingClientRect(), span = r.height - vh;
    return span > 0 ? clamp(-r.top / span, 0, 1) : 0;
  }
  function draw(now = performance.now(), snap = false) {
    const t = reduced ? 2 : (now - t0) / 1000, dt = Math.max(0, Math.min(0.1, (now - last) / 1000)); last = now;
    const pt = target();
    pS = pS < 0 || snap || reduced ? pt : pS + (pt - pS) * Math.min(1, dt * 7);
    par.x += (par.tx - par.x) * Math.min(1, dt * 2.5); par.y += (par.ty - par.y) * Math.min(1, dt * 2.5);
    U.uTime.value = t;
    dev.tick(reduced ? 0 : t);
    pose(pS, t, dt);
    renderer.setRenderTarget(rt); renderer.render(scene, camera);
    renderer.setRenderTarget(null); renderer.render(postScene, postCam);
    if (o.debug && !snap) { acc += dt; if (++frames >= 120) { inst.frameMs = acc / frames * 1000; console.log("[room-scene] avg frame " + inst.frameMs.toFixed(2) + " ms"); acc = 0; frames = 0; } }
  }
  function loop(now) { raf = 0; if (!running) return; gov.sample(now - last); draw(now); raf = requestAnimationFrame(loop); }
  function update() {
    const should = inView && !lost && !document.hidden && !reduced && !disposed;
    if (should && !running) { running = true; last = performance.now(); gov.reset(); raf = requestAnimationFrame(loop); }
    else if (!should && running) { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }
    if (reduced && inView && !lost && !disposed) draw();
  }
  const io = new IntersectionObserver((es) => { inView = es[es.length - 1].isIntersecting; update(); });
  const ro = new ResizeObserver(() => { if (lost) return; layout(); if (!running && inView) draw(); });
  const onVis = () => update();
  const onMove = (e) => {
    const q = e.touches ? e.touches[0] : e; if (!q) return;
    par.tx = q.clientX / innerWidth * 2 - 1; par.ty = q.clientY / innerHeight * 2 - 1;
    if (hLook) return;
    look.mode = e.touches || e.pointerType === "touch" ? "touch" : "mouse";
    look.x = par.tx; look.y = -par.ty; look.last = (performance.now() - t0) / 1000;
  };
  const onTilt = (e) => { if (e.gamma == null || e.beta == null) return; look.tilt = [clamp(e.gamma / 35, -1, 1), clamp(-(e.beta - 50) / 40, -1, 1)]; };
  /* context loss (Safari, memory pressure): stop drawing, and if the context is not back within a moment show the
     static grid so the section is never a black hole. A restored context brings the scene back. */
  let lost = false, lostT = 0, lostFb = null;
  const onLost = (e) => {
    e.preventDefault(); lost = true; update();
    clearTimeout(lostT);
    lostT = setTimeout(() => {
      if (!lost || disposed || lostFb) return;
      lostFb = document.createElement("div"); lostFb.className = "room-scene__fallback"; stage.insertBefore(lostFb, canvas.nextSibling);
      canvas.style.visibility = "hidden";
    }, 1200);
  };
  const onBack = () => {
    lost = false; clearTimeout(lostT);
    if (lostFb) { lostFb.remove(); lostFb = null; }
    canvas.style.visibility = "";
    layout(); update(); if (!running && inView) draw();
  };

  const inst = {
    canvas, renderer, frameMs: 0,
    progress: () => pS,
    render(p) { forced = p == null ? null : clamp(p, 0, 1); draw(performance.now(), true); },
    dispose() {
      disposed = true; update(); clearTimeout(lostT); if (lostFb) lostFb.remove();
      io.disconnect(); ro.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pointermove", onMove); window.removeEventListener("touchmove", onMove); window.removeEventListener("touchstart", onMove); window.removeEventListener("deviceorientation", onTilt);
      canvas.removeEventListener("webglcontextlost", onLost); canvas.removeEventListener("webglcontextrestored", onBack);
      trash.forEach((d) => d.dispose()); dev.dispose();
      renderer.dispose(); restore();
    }
  };
  instances.set(container, inst);
  layout();
  io.observe(container); ro.observe(stage);
  document.addEventListener("visibilitychange", onVis);
  if (o.parallax && !reduced) { window.addEventListener("pointermove", onMove, { passive: true }); window.addEventListener("touchmove", onMove, { passive: true }); window.addEventListener("touchstart", onMove, { passive: true }); window.addEventListener("deviceorientation", onTilt); }
  canvas.addEventListener("webglcontextlost", onLost); canvas.addEventListener("webglcontextrestored", onBack);
  return inst;
}

export function unmount(container) {
  if (container) { const i = instances.get(container); if (i) i.dispose(); return; }
  Array.from(instances.values()).forEach((i) => i.dispose());
}

function auto() { document.querySelectorAll("[data-room-scene]").forEach((el) => mount(el)); }
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto, { once: true });
  else auto();
}
