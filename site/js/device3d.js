/* ==========================================================================
   KILLJOY 3D device. Procedural Three.js model, no asset files.
   Built from hardware/DESIGN.md (section 4): a raked wedge, 190 x 150 mm,
   22 mm at the front and 43 mm at the rear.
     rear left:  2.8" screen        rear right: kill switch under a smoked cover
     front centre: the 50 mm knurled dial with its ring of light (the hero)

   ONE MODEL, USED EVERYWHERE
     import { createDevice, drawDeviceScreen } from "./device3d.js";
     const d = createDevice(THREE, { colourway: "phosphor", screenCanvas, number: 17 });
     scene.add(d.group);
   Returns { group, dial, ring, cover, screenTexture } plus a few helpers
   (button, setNumber, setColourway, setRing, setCover, screenCanvas, RAKE).
   The group is in the "plate frame" of DESIGN.md, scaled to 1 unit = 50 mm:
   origin at the centre of the top plate, X to the user's right, Y away from
   the user, Z up and square to the plate. The desk plane is the wedge's
   underside, so to stand it on a Y up floor use
     group.rotation.x = -Math.PI / 2 + d.RAKE   and lift it by its rear height.

   The hero (below) drives it from js/main.js through window.KJDevice:
     setStory(t)        t = 0..4.6 scroll story position
     setColourway(id)   "phosphor" (lead) | "pink" | "green" | "lilac" | "white"
     setUnit(n)         engraves the chosen number on the badge
   If this module fails to load or WebGL is missing, the SVG fallback in
   index.html simply stays on screen.
   ========================================================================== */
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { tier, governor } from "./perf.js";

/* One green for the whole site: --green in css/style.css. */
export const GREEN = 0x33ff66;
const RED = 0xff2b2b;
const HEX = { green: "#33ff66", greenDim: "#1f9e45", greenDeep: "#0a3d18", ink: "#f2f2ee", red: "#ff3b3b", black: "#000" };
const MONO_FONT = '"Geist Mono", ui-monospace, Consolas, monospace';
const SANS_FONT = '"Geist", "Inter", system-ui, sans-serif';

/* DESIGN.md section 2. body / top plate / dial body / dial cap / cover / hazard inlay */
export const COLOURWAYS = {
  phosphor: { body: 0x1a1b1e, plate: 0x0b0b0c, dial: 0x3b3e44, cap: GREEN,    cover: 0x2a2a2e, coverOpacity: 0.26, hazard: "#33ff66", plateRough: 0.07 },
  pink:     { body: 0xff4fa3, plate: 0xfff4e0, dial: 0xc9ccd1, cap: 0xc8f02c, cover: RED,      coverOpacity: 0.42, hazard: "#ffd93b", plateRough: 0.22 },
  green:    { body: 0xc8f02c, plate: 0x141414, dial: 0xc9ccd1, cap: 0xb49cff, cover: RED,      coverOpacity: 0.42, hazard: "#ffd93b", plateRough: 0.12 },
  lilac:    { body: 0xb49cff, plate: 0xfff4e0, dial: 0xd9b56a, cap: 0xff4fa3, cover: RED,      coverOpacity: 0.42, hazard: "#ffd93b", plateRough: 0.22 },
  white:    { body: 0xfff4e0, plate: 0xa8f0d4, dial: 0xd9b56a, cap: 0xff4fa3, cover: RED,      coverOpacity: 0.42, hazard: "#ffd93b", plateRough: 0.22 }
};

const MM = 1 / 50;                       // 1 unit = 50 mm
const RAKE = 8 * Math.PI / 180;          // top face, towards the user
const DRAFT = Math.tan(3 * Math.PI / 180);
const depthAt = (y) => 31.5 + Math.tan(RAKE) * y;      // plate to desk: 21 at the front edge, 42 at the rear

/* ---------- small geometry helpers (millimetres) ------------------------------- */
function rrShape(T, w, h, r, cx = 0, cy = 0) {
  const s = new T.Shape(), x = cx - w / 2, y = cy - h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}
function rrPath(T, w, h, r, cx, cy) { const p = new T.Path(); p.setFromPoints(rrShape(T, w, h, r, cx, cy).getPoints(8)); return p; }
/* outline of a rounded rectangle as points with outward normals */
function rrOutline(w, h, r, perCorner) {
  const pts = [], cs = [[w / 2 - r, h / 2 - r, 0], [-w / 2 + r, h / 2 - r, 1], [-w / 2 + r, -h / 2 + r, 2], [w / 2 - r, -h / 2 + r, 3]];
  cs.forEach(([cx, cy, q]) => {
    for (let i = 0; i <= perCorner; i++) {
      const a = (q + i / perCorner) * Math.PI / 2;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r, nx: Math.cos(a), ny: Math.sin(a) });
    }
  });
  return pts;
}
/* loft a list of rings (each: function of an outline point giving [offset, z]) into one smooth mesh */
function loft(T, outline, rings, capBottom) {
  const n = outline.length, pos = [], idx = [];
  rings.forEach((ring) => outline.forEach((p) => { const [o, z] = ring(p); pos.push(p.x + p.nx * o, p.y + p.ny * o, z); }));
  for (let r = 0; r < rings.length - 1; r++) for (let i = 0; i < n; i++) {
    const a = r * n + i, b = r * n + (i + 1) % n, c = a + n, d = b + n;
    idx.push(a, c, b, b, c, d);
  }
  if (capBottom) {
    const base = (rings.length - 1) * n, ci = pos.length / 3;
    let cz = 0; for (let i = 0; i < n; i++) cz += pos[(base + i) * 3 + 2]; pos.push(0, 0, cz / n);
    for (let i = 0; i < n; i++) idx.push(base + i, ci, base + (i + 1) % n);
  }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
const zCyl = (T, rTop, rBot, h, seg) => { const g = new T.CylinderGeometry(rTop, rBot, h, seg || 64); g.rotateX(Math.PI / 2); return g; };
function canvasTex(T, c) { const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 16; return t; }
function makeCanvas(w, h) { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; }

/* ==========================================================================
   The screen. 320 x 240, Geist Mono, phosphor green on black glass.
   key: "idle" | "set:200" | "armed" | "left:2" | "locked" | "write"
   t:   seconds, for the ticker scroll
   ========================================================================== */
const TICKER = "SIM  EURUSD 1.0842  GBPUSD 1.2710  XAUUSD 2412.6  USDJPY 151.20  BTCUSD 67250   ";
export function drawDeviceScreen(canvas, key, t) {
  const g = canvas.getContext("2d"), W = canvas.width, H = canvas.height, k = W / 320;
  const parts = String(key || "idle").split(":"), mode = parts[0];
  g.setTransform(k, 0, 0, k * (H / 240) / (W / 320), 0, 0);
  g.fillStyle = HEX.black; g.fillRect(0, 0, 320, 240);
  g.textBaseline = "middle";
  const T = (txt, x, y, size, color, align, weight) => {
    g.font = (weight || 500) + " " + size + "px " + MONO_FONT; g.textAlign = align || "center"; g.fillStyle = color;
    g.shadowColor = color; g.shadowBlur = size > 24 ? 14 : 5; g.fillText(txt, x, y); g.shadowBlur = 0;
  };
  const rule = (y) => { g.fillStyle = HEX.greenDeep; g.fillRect(14, y, 292, 1); };
  const ticker = (y) => {
    g.save(); g.beginPath(); g.rect(14, y - 11, 292, 22); g.clip();
    g.font = "500 13px " + MONO_FONT; g.textAlign = "left"; g.fillStyle = HEX.greenDim;
    const w = g.measureText(TICKER).width || 500; let x = 14 - ((t || 0) * 34 % w);
    for (; x < 310; x += w) g.fillText(TICKER, x, y);
    g.restore();
  };
  const head = (right) => { T("KILLJOY.", 14, 18, 11, HEX.greenDim, "left"); T(right, 306, 18, 11, HEX.greenDim, "right"); rule(32); };
  if (mode === "idle") {
    head("NO RULES YET");
    T("DISCIPLINE", 14, 58, 11, HEX.greenDim, "left");
    T("87", 14, 108, 76, HEX.green, "left");
    T("/ 100", 116, 126, 15, HEX.greenDim, "left");
    T("STREAK", 306, 58, 11, HEX.greenDim, "right");
    T("4", 306, 100, 44, HEX.green, "right");
    T("CLEAN DAYS", 306, 132, 11, HEX.greenDim, "right");
    rule(160); ticker(182); rule(204);
    T("WRITE YOUR RULES WHILE CALM", 160, 222, 10, HEX.greenDim);
  } else if (mode === "set") {
    head("RULEBOOK");
    T("MAX DAILY LOSS", 160, 66, 13, HEX.greenDim);
    T("$" + parts[1], 160, 124, 78, HEX.green);
    rule(176);
    T("SEAL MY RULES", 160, 204, 12, HEX.greenDim);
  } else if (mode === "armed" || mode === "left") {
    head("EVERY 500 MS");
    if (mode === "armed") { T("ARMED.", 160, 100, 62, HEX.green); T("TRADE YOUR PLAN", 160, 146, 12, HEX.greenDim); }
    else { T(parts[1], 76, 100, 92, HEX.green); T(parts[1] === "1" ? "TRADE" : "TRADES", 136, 84, 22, HEX.green, "left"); T("LEFT TODAY", 136, 112, 13, HEX.greenDim, "left"); }
    rule(168); ticker(190); rule(212);
  } else {
    // the green phosphor lock screen: a crashing chart, the boxed line, the timer
    head("LOCKED");
    g.strokeStyle = HEX.greenDim; g.lineWidth = 1.5; g.beginPath();
    const ys = [52, 48, 56, 50, 58, 54, 66, 62, 76, 84, 80, 98, 110];
    ys.forEach((y, i) => { const x = 20 + i * 23; if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
    g.strokeStyle = HEX.green; g.lineWidth = 2; g.shadowColor = HEX.green; g.shadowBlur = 8; g.strokeRect(22, 122, 276, 62); g.shadowBlur = 0;
    if (mode === "locked") { T("YOU HAVE DIED OF", 160, 142, 15, HEX.green); T("ONE MORE TRADE.", 160, 165, 19, HEX.green); T("UNTIL THE DAY RESET", 160, 212, 14, HEX.green); }
    else { T("WRITE IT DOWN", 160, 142, 19, HEX.green); T("TO GET BACK IN.", 160, 165, 15, HEX.green); T("THEN WAIT IT OUT", 160, 212, 14, HEX.green); }
  }
  g.fillStyle = "rgba(0,0,0,.3)";
  for (let y = 0; y < 240; y += 3) g.fillRect(0, y, 320, 1);
  g.setTransform(1, 0, 0, 1, 0, 0);
}

/* ==========================================================================
   createDevice: the model. No lights, no camera, no animation loop.
   ========================================================================== */
export function createDevice(T, opts = {}) {
  let cw = COLOURWAYS[opts.colourway] || COLOURWAYS.phosphor;
  let number = opts.number || null;
  const group = new T.Group();
  const mm = new T.Group(); mm.scale.setScalar(MM); group.add(mm);
  const add = (mesh, parent) => { (parent || mm).add(mesh); return mesh; };

  /* ---- materials ---- */
  const bodyMat = new T.MeshPhysicalMaterial({ color: cw.body, roughness: 0.82, metalness: 0.04, envMapIntensity: 0.55 });
  const plateMat = new T.MeshPhysicalMaterial({ color: cw.plate, roughness: cw.plateRough, metalness: 0.15, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 0.6 });
  const dialMat = new T.MeshPhysicalMaterial({ color: cw.dial, roughness: 0.3, metalness: 0.95, clearcoat: 0.3, clearcoatRoughness: 0.25, envMapIntensity: 1.3 });
  const capMat = new T.MeshPhysicalMaterial({ color: cw.cap, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.3, emissive: cw.cap, emissiveIntensity: 0.04, envMapIntensity: 0.25 });
  const inkMat = new T.MeshPhysicalMaterial({ color: 0x141414, roughness: 0.7, metalness: 0.05, envMapIntensity: 0.5 });
  const rubberMat = new T.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.95 });
  const redMat = new T.MeshPhysicalMaterial({ color: RED, roughness: 0.22, clearcoat: 1, clearcoatRoughness: 0.08, emissive: RED, emissiveIntensity: 0.3 });
  const coverMat = new T.MeshPhysicalMaterial({ color: cw.cover, transparent: true, opacity: cw.coverOpacity, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.4, side: T.DoubleSide, depthWrite: false });

  /* ---- body tub: rim with a 2 mm quarter round, drafted walls, cut flat at the desk ---- */
  const outline = rrOutline(190, 150, 20, 14);
  const wall = (p, up) => { const d = depthAt(p.y) - up; return [d * DRAFT, -d]; };
  const body = add(new T.Mesh(loft(T, outline, [
    () => [-2.6, 0], () => [-2.6, 1.2], () => [-2.0, 1.2],
    () => [-1.0, 0.93], () => [-0.27, 0.2], () => [0, -0.8],
    (p) => wall(p, 1.4), (p) => { const d = depthAt(p.y); return [d * DRAFT - 1.4, -d]; }
  ], true), bodyMat));
  body.castShadow = true; body.receiveShadow = true;

  /* ---- top plate with the screen window and the dial opening ---- */
  const plateShape = rrShape(T, 184.3 - 1.2, 144.3 - 1.2, 16.6);
  plateShape.holes.push(rrPath(T, 58.4 + 1.2, 44 + 1.2, 3, -30, 40));
  const dialHole = new T.Path(); dialHole.absarc(0, -28, 36.6, 0, Math.PI * 2, true); plateShape.holes.push(dialHole);
  const plateGeo = new T.ExtrudeGeometry(plateShape, { depth: 2.4, bevelEnabled: true, bevelThickness: 0.6, bevelSize: 0.6, bevelSegments: 2, curveSegments: 28 });
  plateGeo.translate(0, 0, -3);
  const plate = add(new T.Mesh(plateGeo, plateMat)); plate.receiveShadow = true;
  // the floor of the pocket, seen through the hairline gap and the openings
  const pocket = add(new T.Mesh(new T.ShapeGeometry(rrShape(T, 184.8, 144.8, 17.4), 20), inkMat)); pocket.position.z = -3.2;

  /* ---- screen: black glass set 3 below the plate ---- */
  const screenCanvas = opts.screenCanvas || makeCanvas(960, 720);
  if (!opts.screenCanvas) drawDeviceScreen(screenCanvas, "idle", 0);
  const screenTexture = canvasTex(T, screenCanvas);
  const screenMat = new T.MeshPhysicalMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: screenTexture, emissiveIntensity: 1.6, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.04 });
  const screen = add(new T.Mesh(new T.PlaneGeometry(57.6, 43.2), screenMat)); screen.position.set(-30, 40, -2.6);

  /* ---- status LED ---- */
  const ledMat = new T.MeshBasicMaterial({ color: GREEN, toneMapped: false });
  const led = add(new T.Mesh(new T.SphereGeometry(2.6, 16, 10), ledMat)); led.position.set(-68, -58, 0.2); led.scale.z = 0.8;

  /* ---- dial: diffuser ring of light, then the knob ---- */
  const dialAt = new T.Group(); dialAt.position.set(0, -28, 0); mm.add(dialAt);
  const diffuser = add(new T.Mesh(new T.CircleGeometry(35.75, 96), new T.MeshPhysicalMaterial({ color: 0x1c1d1c, roughness: 0.35, clearcoat: 0.6 })), dialAt);
  diffuser.position.z = -0.02;
  // 48 segments, so the ring can be a gauge. Lit colour is set by setRing().
  const SEGS = 48, segs = [], OFF = new T.Color(0x0c1a10);
  for (let i = 0; i < SEGS; i++) {
    // start at 12 o'clock and run clockwise, like a gauge emptying
    const a1 = Math.PI / 2 - (i + 1) / SEGS * Math.PI * 2;
    const m = new T.Mesh(new T.RingGeometry(27.2, 35.4, 6, 1, a1 + 0.012, Math.PI * 2 / SEGS - 0.024), new T.MeshBasicMaterial({ color: OFF.clone(), toneMapped: false }));
    m.position.z = 0.04; dialAt.add(m); segs.push(m);
  }
  const groove = add(new T.Mesh(new T.RingGeometry(26.6, 27.2, 96), inkMat), dialAt); groove.position.z = 0.05;
  // soft bloom over the ring (additive)
  const glowC = makeCanvas(256, 256);
  { const g = glowC.getContext("2d"), gr = g.createRadialGradient(128, 128, 30, 128, 128, 128);
    gr.addColorStop(0, "rgba(255,255,255,0)"); gr.addColorStop(0.36, "rgba(255,255,255,0)"); gr.addColorStop(0.5, "rgba(255,255,255,.85)");
    gr.addColorStop(0.66, "rgba(255,255,255,.22)"); gr.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = gr; g.fillRect(0, 0, 256, 256); }
  const glowMat = new T.MeshBasicMaterial({ map: new T.CanvasTexture(glowC), transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, toneMapped: false, color: GREEN });
  const glow = add(new T.Mesh(new T.PlaneGeometry(124, 124), glowMat), dialAt); glow.position.z = 0.3;
  const ringLight = new T.PointLight(GREEN, 0, 260 * MM * 50, 1.6); ringLight.position.set(0, 0, 7);          // low, so it washes the plate and the knob's skirt, not the cap dialAt.add(ringLight);
  const ring = new T.Group(); ring.userData = { segments: segs, glow, light: ringLight }; dialAt.add(ring);
  const colA = new T.Color(), colB = new T.Color();
  /* setRing(colour, fraction 0..1 lit clockwise from 12, brightness 0..1, k = easing 0..1) */
  function setRing(color, frac, bright, k) {
    colA.set(color);
    const lit = Math.round((frac == null ? 1 : frac) * SEGS), b = bright == null ? 1 : bright, e = k == null ? 1 : k;
    for (let i = 0; i < SEGS; i++) { colB.copy(OFF); if (i < lit) colB.lerp(colA, b); segs[i].material.color.lerp(colB, e); }
    glowMat.color.lerp(colA, e);
    glowMat.opacity += ((lit / SEGS) * b * 0.8 - glowMat.opacity) * e;
    ringLight.color.copy(glowMat.color); ringLight.intensity = glowMat.opacity * 1.4;
  }

  const dial = new T.Group(); dial.position.z = 1; dialAt.add(dial);           // the knob floats 1 above the plate
  const collar = add(new T.Mesh(zCyl(T, 26.1, 26.5, 2.4, 96), dialMat), dial); collar.position.z = 1.2; collar.castShadow = true;
  // tapered body, 50 down to 48, with forty V ribs
  const RIBS = 40, RSEG = RIBS * 4, kh = 20.1;
  const kg = new T.CylinderGeometry(24, 25, kh, RSEG, 1, true); kg.rotateX(Math.PI / 2);
  { const p = kg.attributes.position, cut = [0, -0.45, -0.9, -0.45];
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), r = Math.hypot(x, y), a = Math.atan2(y, x);
      const j = Math.round(((a + Math.PI * 2) % (Math.PI * 2)) / (Math.PI * 2) * RSEG) % 4, nr = r + cut[j];
      p.setXY(i, Math.cos(a) * nr, Math.sin(a) * nr);
    }
    kg.computeVertexNormals(); }
  const knob = add(new T.Mesh(kg, dialMat), dial); knob.position.z = 2.4 + kh / 2; knob.castShadow = true;
  const chamfer = add(new T.Mesh(zCyl(T, 22.5, 24, 1.5, 96), dialMat), dial); chamfer.position.z = 2.4 + kh + 0.75;
  const top = add(new T.Mesh(new T.CircleGeometry(22.5, 96), dialMat), dial); top.position.z = 24;
  const cap = add(new T.Mesh(zCyl(T, 16.7, 17, 0.4, 96), capMat), dial); cap.position.z = 24.2;
  const capTop = add(new T.Mesh(new T.CircleGeometry(16.7, 96), capMat), dial); capTop.position.z = 24.41;

  /* ---- kill switch: bezel with the slotted hazard inlay, red dome, smoked flip cover ---- */
  const kill = new T.Group(); kill.position.set(52, 37, 0); mm.add(kill);
  const bezelGeo = new T.ExtrudeGeometry(rrShape(T, 59, 63, 5.5), { depth: 2.9, bevelEnabled: true, bevelThickness: 0.5, bevelSize: 0.5, bevelSegments: 2, curveSegments: 12 });
  const bezel = add(new T.Mesh(bezelGeo, inkMat), kill); bezel.castShadow = true; bezel.receiveShadow = true;
  const hazC = makeCanvas(480, 512), hazTex = canvasTex(T, hazC);
  function drawHazard() {
    const g = hazC.getContext("2d"), s = 8;                                     // 8 px per mm
    g.clearRect(0, 0, 480, 512);
    g.save(); g.beginPath();
    g.rect(2 * s, 2 * s, 6 * s, 60 * s); g.rect(52 * s, 2 * s, 6 * s, 60 * s); g.rect(2 * s, 56 * s, 56 * s, 6 * s);   // a U: both sides and the front
    g.clip();
    g.fillStyle = cw.hazard; g.globalAlpha = cw === COLOURWAYS.phosphor ? 0.8 : 1;
    for (let x = -520; x < 520; x += 6.4 * s) { g.beginPath(); g.moveTo(x, 512); g.lineTo(x + 3.2 * s, 512); g.lineTo(x + 3.2 * s + 512, 0); g.lineTo(x + 512, 0); g.closePath(); g.fill(); }
    g.restore(); g.globalAlpha = 1;
    g.strokeStyle = cw.hazard; g.lineWidth = 3;
    g.strokeRect(2 * s, 2 * s, 56 * s, 60 * s); g.strokeRect(8 * s, 2 * s, 44 * s, 54 * s);
    hazTex.needsUpdate = true;
  }
  drawHazard();
  const hazard = add(new T.Mesh(new T.PlaneGeometry(60, 64), new T.MeshStandardMaterial({ map: hazTex, transparent: true, roughness: 0.6, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })), kill);
  hazard.position.z = 3.42;
  const button = new T.Group(); button.position.set(0, -1, 3.4); kill.add(button);
  const bStem = add(new T.Mesh(zCyl(T, 16.5, 16.5, 4, 48), redMat), button); bStem.position.z = 2;
  const bDome = add(new T.Mesh(new T.SphereGeometry(16.5, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2), redMat), button); bDome.rotation.x = Math.PI / 2; bDome.scale.y = 0.36; bDome.position.z = 4;
  [-14.4, 14.4].forEach((x) => { const k = add(new T.Mesh(new T.CylinderGeometry(4, 4, 8, 20), inkMat), kill); k.rotation.z = Math.PI / 2; k.position.set(x, 25.5, 7.9); });
  // the cover pivots about the hinge axis and opens backwards to about 135 degrees
  const cover = new T.Group(); cover.position.set(0, 25.5, 7.9); kill.add(cover);
  const cGeo = new T.ExtrudeGeometry(rrShape(T, 41, 41, 4.5), { depth: 13, bevelEnabled: true, bevelThickness: 1.5, bevelSize: 1.5, bevelSegments: 3, curveSegments: 12 });
  const shell = add(new T.Mesh(cGeo, coverMat), cover); shell.position.set(0, -26.5, -4.5 + 1.5); shell.renderOrder = 3;
  const knuckle = add(new T.Mesh(new T.CylinderGeometry(3.8, 3.8, 20, 20), coverMat), cover); knuckle.rotation.z = Math.PI / 2;
  const tabGeo = new T.ExtrudeGeometry(rrShape(T, 18, 12, 2.5), { depth: 3.2, bevelEnabled: false, curveSegments: 8 });
  const tab = add(new T.Mesh(tabGeo, coverMat), cover); tab.position.set(0, -26.5 - 22 - 5, -4.5); tab.renderOrder = 3;
  function setCover(open) { cover.rotation.x = -open * 135 * Math.PI / 180; }

  /* ---- badge: engraved plate in the recess, front right ---- */
  const badgeC = makeCanvas(576, 192), badgeTex = canvasTex(T, badgeC);
  function drawBadge() {
    const g = badgeC.getContext("2d");
    g.fillStyle = "#141414"; g.fillRect(0, 0, 576, 192);
    g.strokeStyle = "rgba(242,242,238,.35)"; g.lineWidth = 3; g.strokeRect(6, 6, 564, 180);
    g.fillStyle = HEX.ink; g.textAlign = "center"; g.textBaseline = "middle";
    g.font = "700 40px " + SANS_FONT; g.fillText("KILLJOY", 288, 42);
    g.font = "500 22px " + MONO_FONT; g.fillText("RULE ENFORCEMENT", 288, 92);
    g.font = "500 40px " + MONO_FONT;
    g.fillText("FOLLOW YOUR PLAN", 288, 146);
    badgeTex.needsUpdate = true;
  }
  drawBadge();
  const badge = add(new T.Mesh(new T.ShapeGeometry(rrShape(T, 36, 12, 2), 8), new T.MeshPhysicalMaterial({ map: badgeTex, roughness: 0.4, metalness: 0.6, clearcoat: 0.4 })));
  { const uv = badge.geometry.attributes.uv, p = badge.geometry.attributes.position; for (let i = 0; i < uv.count; i++) uv.setXY(i, (p.getX(i) + 18) / 36, (p.getY(i) + 6) / 12); }
  badge.position.set(60, -54, 0.03);

  /* ---- front wall: KILLJOY debossed. Rear wall: USB-C. Underside: four feet. ---- */
  const wmC = makeCanvas(768, 128), wmTex = canvasTex(T, wmC);
  function drawWordmark() {
    const g = wmC.getContext("2d"); g.clearRect(0, 0, 768, 128);
    g.textAlign = "center"; g.textBaseline = "middle"; g.font = "700 104px " + SANS_FONT;
    g.fillStyle = "rgba(255,255,255,.22)"; g.fillText("KILLJOY", 384, 68);      // lower lip catches light
    g.fillStyle = "rgba(0,0,0,.6)"; g.fillText("KILLJOY", 384, 64);             // the recess is in shadow
    wmTex.needsUpdate = true;
  }
  drawWordmark();
  const dFront = depthAt(-75);
  const wordmark = add(new T.Mesh(new T.PlaneGeometry(56, 9.4), new T.MeshStandardMaterial({ map: wmTex, transparent: true, roughness: 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 })));
  wordmark.rotation.x = Math.PI / 2 - 3 * Math.PI / 180;
  wordmark.position.set(0, -75 - (dFront / 2) * DRAFT - 0.12, -dFront / 2);
  const dRear = depthAt(75);
  const usb = add(new T.Mesh(new T.BoxGeometry(13, 1, 7.6), new T.MeshBasicMaterial({ color: 0x000000 })));
  usb.position.set(23.5, 75 + (dRear - 12) * DRAFT, -(dRear - 12));
  [[-78, -58], [78, -58], [-78, 58], [78, 58]].forEach(([x, y]) => {
    const f = add(new T.Mesh(new T.CylinderGeometry(5, 5, 1.6, 20), rubberMat)); f.rotation.x = Math.PI / 2; f.position.set(x, y, -depthAt(y) - 0.6);
  });

  function setNumber(n) { number = n || null; drawBadge(); }
  const targets = { body: new T.Color(cw.body), plate: new T.Color(cw.plate), dial: new T.Color(cw.dial), cap: new T.Color(cw.cap), cover: new T.Color(cw.cover), coverOpacity: cw.coverOpacity, plateRough: cw.plateRough };
  /* setColourway(id): sets the targets. Call tween(k) each frame to ease to them, or setColourway(id, true) to snap. */
  function setColourway(id, snap) {
    cw = COLOURWAYS[id] || COLOURWAYS.phosphor;
    targets.body.set(cw.body); targets.plate.set(cw.plate); targets.dial.set(cw.dial); targets.cap.set(cw.cap); targets.cover.set(cw.cover);
    targets.coverOpacity = cw.coverOpacity; targets.plateRough = cw.plateRough;
    drawHazard();
    if (snap) tween(1);
  }
  function tween(k) {
    bodyMat.color.lerp(targets.body, k); plateMat.color.lerp(targets.plate, k); dialMat.color.lerp(targets.dial, k);
    capMat.color.lerp(targets.cap, k); capMat.emissive.copy(capMat.color); coverMat.color.lerp(targets.cover, k);
    coverMat.opacity += (targets.coverOpacity - coverMat.opacity) * k; plateMat.roughness += (targets.plateRough - plateMat.roughness) * k;
  }
  function redrawText() { drawBadge(); drawWordmark(); }

  setRing(GREEN, 1, 0.25, 1);
  return { group, dial, ring, cover, screenTexture, screenCanvas, button, led,
    materials: { body: bodyMat, plate: plateMat, dial: dialMat, cap: capMat, cover: coverMat, button: redMat, screen: screenMat, led: ledMat },
    setRing, setCover, setNumber, setColourway, tween, redrawText, RAKE, GREEN };
}

/* ==========================================================================
   The hero: studio, camera, scroll story, drag to spin.
   ========================================================================== */
const canvas = typeof document !== "undefined" ? document.getElementById("deviceCanvas") : null;
if (canvas) {
  try { boot(canvas); }
  catch (err) {
    console.warn("[KILLJOY] 3D device unavailable, using the static fallback.", err);
    document.documentElement.classList.remove("has-webgl");
  }
}

function boot(canvas) {
  const REDUCED = (function(){try{return localStorage.getItem("kj-motion")==="off"}catch(e){return false}})();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, k) => a + (b - a) * k;

  /* quality: a guess before the context exists (antialias can only be chosen once), refined with the GPU name after */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: tier() !== "low", alpha: true, powerPreference: "high-performance" });
  const TIER = tier(renderer.getContext());
  const DPR_CAP = TIER === "low" ? 1.25 : 2;
  /* pixel budget, same rule as the other scenes: never more than about 1.1 megapixels, whatever the screen */
  const gov = governor({ onScale: () => resize() });
  const pixelRatio = (w, h) => Math.max(0.5, Math.min(window.devicePixelRatio || 1, DPR_CAP, Math.sqrt(1100000 / (w * h))) * gov.scale);
  renderer.setPixelRatio(pixelRatio(canvas.clientWidth || 640, canvas.clientHeight || 640));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  renderer.shadowMap.enabled = TIER !== "low";
  renderer.shadowMap.type = TIER === "high" ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  pmrem.dispose();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 100);

  /* dark studio: one soft key, a white rim and a green rim from behind */
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(-3.5, 5, 7); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -3.4; key.shadow.camera.right = 3.4; key.shadow.camera.top = 3.4; key.shadow.camera.bottom = -3.4;
  key.shadow.camera.near = 1; key.shadow.camera.far = 24; key.shadow.bias = -0.0006; key.shadow.radius = 5;
  scene.add(key);
  const rimW = new THREE.DirectionalLight(0xf2f2ee, 4.5); rimW.position.set(5, 4, -3); scene.add(rimW);
  const rimG = new THREE.DirectionalLight(GREEN, 3.4); rimG.position.set(-5, 1.5, -2.5); scene.add(rimG);

  const root = new THREE.Group();   // layout
  const tilt = new THREE.Group();   // pose + drag
  const float = new THREE.Group();  // idle bob + lock shake
  scene.add(root); root.add(tilt); tilt.add(float);

  const screenCanvas = document.createElement("canvas"); screenCanvas.width = 1280; screenCanvas.height = 960;
  const dev = createDevice(THREE, { colourway: "phosphor", screenCanvas });
  dev.screenTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  dev.group.position.set(0, 0.05, 0.2);       // centre the mass (the wedge hangs below the plate)
  float.add(dev.group);

  /* floor: a phosphor underglow and a faint reflection, on black */
  const ugCanvas = document.createElement("canvas"); ugCanvas.width = ugCanvas.height = 128;
  { const g = ugCanvas.getContext("2d"), gr = g.createRadialGradient(64, 64, 4, 64, 64, 64);
    gr.addColorStop(0, "rgba(255,255,255,.9)"); gr.addColorStop(0.45, "rgba(255,255,255,.28)"); gr.addColorStop(1, "rgba(255,255,255,0)"); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }
  const ugTex = new THREE.CanvasTexture(ugCanvas);
  const glowUnderMat = new THREE.MeshBasicMaterial({ map: ugTex, transparent: true, depthWrite: false, opacity: 0.12, blending: THREE.AdditiveBlending, color: GREEN, toneMapped: false });
  const underglow = new THREE.Mesh(new THREE.PlaneGeometry(7, 5.2), glowUnderMat); underglow.position.set(0, -0.1, -1.0); tilt.add(underglow);
  const sheenMat = new THREE.MeshBasicMaterial({ map: ugTex, transparent: true, depthWrite: false, opacity: 0.05, blending: THREE.AdditiveBlending, color: 0xf2f2ee, toneMapped: false });
  const sheen = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.6), sheenMat); sheen.position.set(0.2, -1.9, -0.9); tilt.add(sheen);

  /* ---------- state ---------- */
  const BASE = { x: -0.92, y: 0, z: 0.17 };   // upright product shot, the same pose as the room scene: front edge to the viewer, seen from above (x), a 10 deg 3/4 turn about the plate normal (z), and no sideways bank (y)
  const st = { t: 0, phase: "idle", k: 0, dial: 0, dialTarget: 0, cover: 0, coverTarget: 0, coverVel: 0, press: 0, shake: 0,
    yaw: 0, pitch: 0, yawT: 0, pitchT: 0, hoverX: 0, hoverY: 0, dragging: false, lastDrag: 0, hold: false };
  const phaseOf = (t) => t < 1.5 ? "idle" : t < 2.6 ? "set" : t < 3.6 ? "armed" : "locked";
  let screenKey = "", tick = 0, tickClock = 0;
  function drawScreen(key) { screenKey = key; drawDeviceScreen(screenCanvas, key, tick); dev.screenTexture.needsUpdate = true; }

  function setStory(t) {
    st.t = t;
    const phase = phaseOf(t);
    st.k = clamp((t - 1.45) / 1.05, 0, 1);
    st.dialTarget = -st.k * Math.PI * 1.5;                       // endless dial: it just turns
    st.coverTarget = t >= 3.35 ? 1 : 0;
    if (phase !== st.phase) {
      if (phase === "locked") { st.press = 1; if (!REDUCED) st.shake = 1; }
      st.phase = phase;
    }
    let key;
    if (phase === "idle") key = "idle";
    else if (phase === "set") key = "set:" + (50 + Math.round(st.k * 25) * 10);
    else if (phase === "armed") key = t < 2.95 ? "armed" : (t < 3.3 ? "left:2" : "left:1");
    else key = t < 4.3 ? "locked" : "write";
    if (key !== screenKey) drawScreen(key);
  }
  function setColourway(id) { dev.setColourway(id); }
  function setUnit(n) { dev.setNumber(n); }

  drawScreen("idle");
  if (document.fonts && document.fonts.load) {
    Promise.all([document.fonts.load('700 40px "Geist"'), document.fonts.load('500 20px "Geist Mono"')])
      .then(() => { dev.redrawText(); drawScreen(screenKey); }).catch(() => {});
  }

  /* review hook: ?yaw=0.6&pitch=-0.2 holds a pose (radians), ?phase=3.2 holds a story position */
  try {
    const q = new URLSearchParams(location.search);
    if (q.has("yaw") || q.has("pitch")) { st.yawT = st.yaw = parseFloat(q.get("yaw")) || 0; st.pitchT = st.pitch = parseFloat(q.get("pitch")) || 0; st.hold = true; }
    if (q.has("phase")) { st.holdPhase = parseFloat(q.get("phase")) || 0; }
  } catch (e) {}

  /* ---------- interaction: drag to spin, arrows, gentle hover parallax ---------- */
  let px0 = 0, py0 = 0;
  canvas.addEventListener("pointerdown", (e) => { st.dragging = true; px0 = e.clientX; py0 = e.clientY; try { canvas.setPointerCapture(e.pointerId); } catch (_) {} });
  canvas.addEventListener("pointermove", (e) => {
    if (st.dragging) {
      st.yawT = clamp(st.yawT + (e.clientX - px0) * 0.009, -1.25, 1.25);
      st.pitchT = clamp(st.pitchT + (e.clientY - py0) * 0.006, -0.5, 0.6);
      px0 = e.clientX; py0 = e.clientY; st.lastDrag = performance.now();
    } else if (e.pointerType === "mouse") {
      const r = canvas.getBoundingClientRect();
      st.hoverX = ((e.clientX - r.left) / r.width - 0.5) * 0.22;
      st.hoverY = ((e.clientY - r.top) / r.height - 0.5) * 0.14;
    }
  });
  const endDrag = () => { st.dragging = false; st.lastDrag = performance.now(); };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("pointerleave", () => { st.hoverX = 0; st.hoverY = 0; });
  canvas.addEventListener("keydown", (e) => {
    const m = { ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.12], ArrowDown: [0, 0.12] }[e.key];
    if (!m) return;
    e.preventDefault();
    st.yawT = clamp(st.yawT + m[0], -1.25, 1.25); st.pitchT = clamp(st.pitchT + m[1], -0.5, 0.6);
    st.lastDrag = performance.now();
  });

  /* ---------- sizing ---------- */
  function resize() {
    const host = canvas.parentElement, w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(pixelRatio(w, h));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    // narrow hosts (phones): pull back so the yawed wedge keeps a margin on both sides. Desktop (above 900px wide) is untouched.
    const narrow = window.innerWidth <= 900 ? clamp((2 - camera.aspect) / 0.9, 0.5, 1) : 0;
    const dist = Math.max(2.3 / (tan * camera.aspect), 2.05 / tan) * (narrow ? 1 + 0.22 * narrow : 1.14);   // desktop: the upright 3/4 pose is wider than the old banked one
    camera.position.set(0, 0, dist);
    camera.updateProjectionMatrix();
    root.position.y = camera.aspect > 1 ? 0.16 : 0.12;
  }
  if ("ResizeObserver" in window) new ResizeObserver(resize).observe(canvas.parentElement);
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", () => setTimeout(resize, 250));
  resize();

  /* ---------- loop ---------- */
  let visible = true, running = false, lost = false, last = performance.now(), time = 0;
  if ("IntersectionObserver" in window) new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; kick(); }).observe(canvas);
  document.addEventListener("visibilitychange", kick);
  function kick() { if (!running && visible && !lost && !document.hidden) { running = true; last = performance.now(); gov.reset(); requestAnimationFrame(frame); } }
  const cGreen = new THREE.Color(GREEN), cRed = new THREE.Color(RED), cInk = new THREE.Color(0xf2f2ee);

  function frame(now) {
    if (!visible || lost || document.hidden) { running = false; return; }
    gov.sample(now - last);                                                              // slow for a while: render fewer pixels
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)); last = now; time += dt;   // never negative: a negative step makes the easing below diverge
    const ease = REDUCED ? 1 : 1 - Math.pow(0.0015, dt);
    const easeSoft = REDUCED ? 1 : 1 - Math.pow(0.02, dt);
    if (st.holdPhase != null && st.t !== st.holdPhase) setStory(st.holdPhase);

    // drag springs home after a pause
    if (!st.hold && !st.dragging && now - st.lastDrag > 2200) { st.yawT *= 1 - easeSoft * 0.5; st.pitchT *= 1 - easeSoft * 0.5; }
    st.yaw = lerp(st.yaw, st.yawT + st.hoverX, easeSoft);
    st.pitch = lerp(st.pitch, st.pitchT + st.hoverY, easeSoft);
    tilt.rotation.set(BASE.x + st.pitch, BASE.y + st.yaw, BASE.z);

    // idle float + lock shake
    const bob = REDUCED ? 0 : 1;
    float.position.y = Math.sin(time * 1.15) * 0.045 * bob;
    float.rotation.x = Math.sin(time * 0.9) * 0.02 * bob;
    float.rotation.z = Math.sin(time * 0.7 + 1) * 0.012 * bob;
    st.shake = Math.max(0, st.shake - dt * 2.4);
    float.position.x = Math.sin(time * 78) * 0.05 * st.shake * st.shake;

    const locked = st.phase === "locked";
    glowUnderMat.opacity = 0.1 + (locked || st.phase === "armed" ? 0.08 : 0);
    glowUnderMat.color.lerp(locked ? cRed : cGreen, easeSoft);
    rimG.color.lerp(locked ? cRed : cGreen, easeSoft);
    dev.led.material.color.lerp(locked ? cRed : (st.phase === "set" ? cInk : cGreen), ease);

    // the ticker scrolls on the idle and armed screens only; prices are gone while locked
    if (!REDUCED && (st.phase === "idle" || st.phase === "armed")) {
      tickClock += dt;
      if (tickClock > 0.1) { tick += tickClock; tickClock = 0; drawScreen(screenKey); }
    }

    // dial
    st.dial = lerp(st.dial, st.dialTarget, ease);
    dev.dial.rotation.z = st.dial;

    // cover: a little spring, so it snaps open with a bounce
    if (REDUCED) st.cover = st.coverTarget;
    else { st.coverVel += ((st.coverTarget - st.cover) * 150 - st.coverVel * 13) * dt; st.cover += st.coverVel * dt; }
    dev.setCover(clamp(st.cover, -0.02, 1.08));

    // button press at the lock moment
    st.press = Math.max(0, st.press - dt * 2.2);
    dev.button.position.z = lerp(dev.button.position.z, 3.4 - (locked ? 1.4 + 2 * st.press : 0), ease);
    dev.materials.button.emissiveIntensity = lerp(dev.materials.button.emissiveIntensity, locked ? 0.7 + (REDUCED ? 0 : 0.25 * Math.sin(time * 5)) : 0.3, ease);

    // the ring of light (DESIGN.md, lighting cues)
    const breathe = REDUCED ? 1 : 0.5 + 0.5 * Math.sin(time * 1.6);
    if (st.phase === "idle") dev.setRing(GREEN, 1, 0.16 + 0.2 * breathe, ease);
    else if (st.phase === "set") dev.setRing(0xf2f2ee, 0.04 + st.k * 0.96, 0.7, ease);
    else if (st.phase === "armed") dev.setRing(GREEN, st.t < 2.95 ? 1 : (st.t < 3.3 ? 0.66 : 0.33), 1, ease);
    else dev.setRing(RED, 1, 0.55 + 0.45 * breathe, ease);

    dev.tween(easeSoft);
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }

  /* Safari drops WebGL contexts under memory pressure. While it is gone the static SVG fallback shows
     (html.has-webgl is what hides it); if the browser hands the context back, the 3D returns. */
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; document.documentElement.classList.remove("has-webgl"); });
  canvas.addEventListener("webglcontextrestored", () => { lost = false; document.documentElement.classList.add("has-webgl"); resize(); kick(); });

  window.KJDevice = { setStory, setColourway, setUnit, createDevice, drawDeviceScreen };
  document.documentElement.classList.add("has-webgl");
  resize();
  kick();
  document.dispatchEvent(new CustomEvent("kj:device-ready"));
}
