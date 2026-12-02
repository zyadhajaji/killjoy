/* ==========================================================================
   KILLJOY performance helpers, shared by the three WebGL scenes
   (js/device3d.js, js/room-scene.js, js/pyramid-scene.js). No dependencies.

   tier(gl)      "low" | "mid" | "high". A cheap guess at how strong the machine is,
                 from core count, memory, the pointer type, data saver, and (when a
                 WebGL context is passed) the GPU name.
   governor(o)   watches real frame times. If frames stay slower than 33 ms it lowers
                 a render scale step by step (1 -> .8 -> .64 -> .5) and calls
                 o.onScale(scale). After a long run of fast frames it climbs back,
                 a limited number of times, so it can't flip back and forth forever.

   Testing only: ?kjtier=low|mid|high forces the tier, ?kjscale=0.5 pins the scale.
   ========================================================================== */
const Q = typeof location !== "undefined" ? location.search : "";
const FORCED_TIER = (/[?&]kjtier=(low|mid|high)/.exec(Q) || [])[1] || null;
const FORCED_SCALE = parseFloat((/[?&]kjscale=([\d.]+)/.exec(Q) || [])[1]) || null;

/* integrated and software GPUs that can't hold 60 fps at full quality */
const WEAK_GPU = /swiftshader|llvmpipe|software|basic render|microsoft basic|mali-(4|t6|t7|g5)|adreno \(tm\) [1-5]\d\d|adreno [1-5]\d\d|powervr (sgx|rogue g6)|intel(\(r\))? (hd|uhd)? ?graphics( [2-6]\d{2,3})?\b|gma|apple a([7-9]|10)\b/i;

let cached = null;
export function gpuName(gl) {
  try {
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) || "");
  } catch (e) { return ""; }
}
export function tier(gl) {
  if (FORCED_TIER) return FORCED_TIER;
  if (cached && !gl) return cached;
  const nav = typeof navigator !== "undefined" ? navigator : {};
  const cores = nav.hardwareConcurrency || 4, mem = nav.deviceMemory || 4;
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const saver = !!(nav.connection && nav.connection.saveData);
  const name = gpuName(gl);
  let t = "high";
  if (saver || cores <= 2 || mem <= 2 || (cores <= 4 && mem <= 4 && !coarse) || /swiftshader|llvmpipe|software|basic render/i.test(name)) t = "low";
  else if (coarse || cores <= 4 || mem <= 4 || (name && WEAK_GPU.test(name))) t = "mid";
  /* never report better than an earlier, better informed answer */
  if (cached === "low" || (cached === "mid" && t === "high")) t = cached;
  cached = t;
  return t;
}

export function governor(o = {}) {
  const min = o.min || 0.5, slowMs = o.slowMs || 33, fastMs = o.fastMs || 19;
  const needSlow = o.slowFrames || 18;         // about 0.6 s of bad frames in a row
  const needFast = o.fastFrames || 600;        // about 10 s of good frames before climbing back
  const g = { scale: FORCED_SCALE || 1, drops: 0, climbs: 0 };
  let slow = 0, fast = 0, skip = 30;
  const set = (s) => { s = Math.max(min, Math.min(1, s)); if (s === g.scale) return; g.scale = s; skip = 45; slow = fast = 0; if (o.onScale) o.onScale(s); };
  /* call when the loop starts or resumes: the first frames after a pause prove nothing */
  g.reset = () => { slow = fast = 0; skip = 30; };
  /* call once per frame with the real time since the previous frame, in ms */
  g.sample = (ms) => {
    if (FORCED_SCALE) return;
    if (!(ms > 0) || ms > 250) { slow = 0; return; }           // a hitch or a resume, not a trend
    if (skip > 0) { skip--; return; }
    if (ms > slowMs) { fast = 0; if (++slow >= needSlow && g.scale > min) { g.drops++; set(g.scale * 0.8 < min + 0.04 ? min : g.scale * 0.8); } }
    else {
      slow = 0;
      if (ms < fastMs && g.scale < 1 && g.climbs < 2) { if (++fast >= needFast) { g.climbs++; set(g.scale / 0.8 > 0.97 ? 1 : g.scale / 0.8); } }
      else fast = 0;
    }
  };
  return g;
}
