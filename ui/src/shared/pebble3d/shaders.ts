// The 3D Pebble's shader text. The face is not a texture: the eyes, mouth and cheeks are drawn inside the body's own
// material from a handful of numbers, so every expression is a blend and nothing is swapped. The body itself is three's
// physical material (0.186.1) with these pieces put in at named places; scene.ts does the putting in and refuses to
// carry on if a place it expects is not there.

export const BODY_H = 1.8; // height of the body, in the scene's own units

/** The studio: a made-up room of soft lights, only ever seen as reflections in the glaze. Values are light, not paint. */
export const STUDIO_VERT = `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
export const STUDIO_FRAG = `
varying vec3 vDir;
uniform vec3 uKey; uniform vec3 uRim; uniform vec3 uBounce; uniform vec3 uRoom;
float rbox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
// a soft-edged rectangular light seen in direction c
float softbox(vec3 d, vec3 c, vec2 halfSize, float soft) {
  c = normalize(c);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), c));
  vec3 up = cross(c, right);
  float z = dot(d, c);
  if (z <= 0.02) return 0.0;
  vec2 uv = vec2(dot(d, right), dot(d, up)) / z;
  float e = rbox(uv, halfSize, min(halfSize.x, halfSize.y) * 0.7);
  return 1.0 - smoothstep(-soft, soft, e);
}
void main() {
  vec3 d = normalize(vDir);
  vec3 col = uRoom * (0.55 + 0.45 * smoothstep(-0.4, 0.9, d.y));
  col += uBounce * 0.5 * smoothstep(-0.1, -0.95, d.y);                                  // warm floor
  col += uKey * 13.0 * softbox(d, vec3(-0.58, 0.66, 0.48), vec2(0.31, 0.215), 0.07);   // key softbox, high left
  col += uKey * 1.1 * softbox(d, vec3(-0.58, 0.66, 0.48), vec2(0.8, 0.62), 0.5);       // and its soft halo
  col += uKey * 0.7 * softbox(d, vec3(0.05, 1.0, 0.12), vec2(0.75, 0.55), 0.35);       // broad overhead
  col += uRim * 7.0 * softbox(d, vec3(0.80, 0.22, -0.56), vec2(0.07, 0.6), 0.06);      // thin rim strip, behind right
  gl_FragColor = vec4(col, 1.0);
}`;

/** How the soft body bends: squash and stretch that keeps its volume, a twist, a lean from a planted base, the top
 *  lagging behind like jelly, breathing, and a dent where it is touched. */
export const DEFORM_GLSL = `
uniform vec4 uBodyA; uniform vec4 uBodyB; uniform vec4 uDentA; uniform vec4 uDentB;
varying vec3 vRest; varying vec3 vRestN;
const float PEB_H = ${BODY_H.toFixed(3)};
vec3 pebDeform(vec3 p) {
  float hn = clamp(p.y / PEB_H, 0.0, 1.0);
  vec3 dd = p - uDentA.xyz;
  p += uDentB.xyz * (uDentA.w * exp(-dot(dd, dd) / (uDentB.w * uDentB.w)));   // a soft dent where it is touched
  float sy = uBodyA.x;
  float sxz = inversesqrt(max(sy, 0.2));                                        // keep the volume
  float bulge = 1.0 + (sxz - 1.0) * (1.3 - 0.6 * hn);                          // the belly takes most of it
  float b2 = 2.0 * hn - 0.8;
  bulge *= 1.0 + uBodyA.z * (1.0 - b2 * b2);                                   // breathing
  p.xz *= bulge; p.y *= sy;
  float a = uBodyA.y * hn; float c = cos(a); float s = sin(a);                 // twist
  p.xz = vec2(c * p.x + s * p.z, -s * p.x + c * p.z);
  float w = smoothstep(0.0, 0.75, hn);                                          // bend from a planted base
  float py = 0.35 * PEB_H * sy;
  a = uBodyB.x * w; c = cos(a); s = sin(a);
  vec2 q = vec2(p.x, p.y - py);
  p.x = c * q.x - s * q.y; p.y = s * q.x + c * q.y + py;
  a = uBodyB.y * w; c = cos(a); s = sin(a);
  q = vec2(p.y - py, p.z);
  p.y = c * q.x - s * q.y + py; p.z = s * q.x + c * q.y;
  p.xz += uBodyB.zw * (hn * hn);                                                // jelly lag of the top
  return p;
}
vec3 pebNormal(vec3 p, vec3 n) {
  vec3 t = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(n, t);
  vec3 p0 = pebDeform(p);
  vec3 p1 = pebDeform(p + t * 0.02);
  vec3 p2 = pebDeform(p + b * 0.02);
  return normalize(cross(p1 - p0, p2 - p0));
}`;

export const FACE_PARS_GLSL = `
uniform vec4 uEye[6]; uniform vec4 uMouth; uniform vec4 uMouth2; uniform vec4 uCheek; uniform vec4 uFaceFx; uniform vec4 uBump; uniform vec4 uGlow;
uniform vec3 uKeyDirV; uniform vec3 uCream; uniform vec3 uCreamShade; uniform vec3 uMouthCol; uniform vec3 uTongueCol; uniform vec3 uBlushCol;
uniform vec3 uUnderCol; uniform vec3 uTopCol; uniform vec3 uGlowCol; uniform vec3 uScatterCol; uniform float uExposure; uniform vec3 uRimDirV; uniform vec3 uRimCol; uniform vec4 uLook; uniform vec4 uCoat;
// a gentle shoulder that leaves the midtones exactly as mixed, so the body colour stays the body colour
vec3 pbTone(vec3 c) { c = max(c * uExposure, 0.0); vec3 hi = 0.6 + 0.4 * (1.0 - exp(-(c - 0.6) / 0.4)); return mix(c, hi, step(0.6, c)); }
varying vec3 vRest; varying vec3 vRestN;
const float PEB_H = ${BODY_H.toFixed(3)};
float pbRoundBox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float pbArc(vec2 p, vec2 sc, float ra, float rb) { p.x = abs(p.x); return ((sc.y * p.x > sc.x * p.y) ? length(p - sc * ra) : abs(length(p) - ra)) - rb; }
float pbSmax(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return max(a, b) + h * h * k * 0.25; }
float pbHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float pbSpeck(vec3 p, float freq, float chance) {
  vec3 g = p * freq; vec3 c = floor(g); vec3 f = fract(g);
  float h = pbHash(c);
  vec3 o = 0.5 + 0.4 * (vec3(pbHash(c + 7.3), pbHash(c + 13.7), pbHash(c + 21.1)) - 0.5);
  float r = mix(0.10, 0.24, fract(h * 13.0));
  return step(1.0 - chance, h) * smoothstep(r, r * 0.45, length(f - o));
}
// One eye: a pill with lids, which can melt into a happy arc or a closed line. Negative inside.
float pbEye(vec2 q, vec4 e0, vec4 e1, vec4 e2, float side) {
  vec2 hw = e0.zw;
  float d = pbRoundBox(q, hw, min(hw.x, hw.y));
  float sh = e2.x;
  float lift = smoothstep(0.0, 0.7, e1.w);
  float yMeet = -0.26 * hw.y;
  float yTop = mix(mix(hw.y + 0.05, -hw.y * 0.9, e1.x), yMeet + 0.004, sh);
  d = pbSmax(d, q.y - yTop + e1.z * side * q.x + e1.x * 0.3 * q.x * q.x / hw.x, 0.026);
  float yBot = mix(mix(-hw.y - 0.05, hw.y * 0.9, e1.y), yMeet - 0.004, sh);
  yBot = mix(yBot, 0.3 * hw.y, lift);
  d = pbSmax(d, yBot - q.y - (e1.y * 0.5 + lift * 0.5) * q.x * q.x / hw.x, 0.026);
  float ra = hw.x * 1.22;
  float dArc = pbArc(q - vec2(0.0, 0.035 - 0.66 * ra), vec2(0.949, 0.315), ra, hw.x * 0.31);
  d = mix(d, dArc, smoothstep(0.4, 1.0, e1.w));
  float rb = hw.x * 2.6;
  float dLine = pbArc(vec2(q.x, -(q.y + 0.26 * hw.y) + rb), vec2(0.404, 0.915), rb, 0.0165);
  return mix(d, dLine, smoothstep(0.6, 1.0, sh));
}
vec3 pbPerturb(vec3 pos, vec3 nrm, vec2 dH) {
  vec3 sx = dFdx(pos); vec3 sy = dFdy(pos);
  vec3 r1 = cross(sy, nrm); vec3 r2 = cross(nrm, sx);
  float det = dot(sx, r1);
  if (abs(det) < 1e-12) return nrm;
  vec3 grad = sign(det) * (dH.x * r1 + dH.y * r2);
  return normalize(abs(det) * nrm - grad);
}`;

export const FACE_COLOR_GLSL = `
float pbHn = clamp(vRest.y / PEB_H, 0.0, 1.0);
vec3 pbAlb = diffuseColor.rgb;
pbAlb = mix(uUnderCol, pbAlb, smoothstep(0.0, 0.46, pbHn));
pbAlb = mix(pbAlb, uTopCol, smoothstep(0.5, 1.0, pbHn) * 0.12);
vec2 pbFz = (vRest.xy - vec2(0.0, 0.72)) / vec2(0.85, 0.45);
float pbOffFace = mix(1.0, smoothstep(0.7, 1.3, dot(pbFz, pbFz)), step(0.0, vRestN.z));
pbAlb *= 1.0 - pbOffFace * (0.2 * pbSpeck(vRest, 8.0, 0.22) + 0.13 * pbSpeck(vRest + 3.7, 15.0, 0.25));
// the glaze is never quite even: a slow drift of tone, as on fired clay
float pbMottle = sin(vRest.x * 3.1 + 1.3) * sin(vRest.y * 2.7 + 0.5) * sin(vRest.z * 3.3 + 2.1) + 0.5 * sin(vRest.x * 6.7 + vRest.y * 5.3 + 4.0) * sin(vRest.z * 6.1 - vRest.y * 4.1);
pbAlb = mix(pbAlb, pbAlb * mix(uUnderCol, vec3(1.0), 0.72), clamp(pbMottle * 0.5 + 0.2, 0.0, 1.0) * 0.5);
float pbFace = smoothstep(0.05, 0.3, vRestN.z);
vec2 pbP = vRest.xy;
vec2 pbQL = pbP - uEye[0].xy; vec2 pbQR = pbP - uEye[3].xy;
float pbDL = 1.0; float pbDR = 1.0;
if (pbFace > 0.0 && abs(pbP.x) < 0.85 && pbP.y > 0.4 && pbP.y < 1.3) {     // only the face pays for the face
  pbDL = pbEye(pbQL, uEye[0], uEye[1], uEye[2], -1.0);
  pbDR = pbEye(pbQR, uEye[3], uEye[4], uEye[5], 1.0);
}
bool pbLeft = pbDL < pbDR;
float pbDE = pbLeft ? pbDL : pbDR;
vec2 pbQ = pbLeft ? pbQL : pbQR;
vec4 pbE0 = pbLeft ? uEye[0] : uEye[3];
vec4 pbE1 = pbLeft ? uEye[1] : uEye[4];
vec4 pbE2 = pbLeft ? uEye[2] : uEye[5];
float pbAA = clamp(fwidth(pbDE), 0.0004, 0.02) * 0.8;
float pbEyeMask = (1.0 - smoothstep(-pbAA, pbAA, pbDE)) * pbFace;
float pbOpen = (1.0 - pbE1.w) * (1.0 - pbE2.x);
vec2 pbG1 = (pbQ - vec2(-0.26 * pbE0.z, 0.42 * pbE0.w) - uFaceFx.zw) / (vec2(0.40 * pbE0.z, 0.22 * pbE0.w) * pbE2.y);
pbG1 = vec2(pbG1.x * 0.94 - pbG1.y * 0.34, pbG1.x * 0.34 + pbG1.y * 0.94);
vec2 pbG2 = (pbQ - vec2(0.30 * pbE0.z, -0.50 * pbE0.w) - uFaceFx.zw * 0.5) / (0.16 * pbE0.z * pbE2.y);
float pbGlint = max(1.0 - smoothstep(0.72, 1.0, length(pbG1)), 0.7 * (1.0 - smoothstep(0.6, 1.0, length(pbG2))));
pbGlint *= smoothstep(-0.006, -0.026, pbDE) * pbOpen * pbFace;
float pbDepth = clamp(-pbDE / 0.075, 0.0, 1.0);
vec3 pbEyeCol = mix(uCreamShade, uCream, smoothstep(0.0, 1.0, pbDepth));
pbEyeCol = mix(pbEyeCol, uCreamShade, 0.55 * smoothstep(0.25, 1.05, pbQ.y / pbE0.w) * pbOpen);
float pbSocket = exp(-max(pbDE, 0.0) / 0.03) * (1.0 - pbEyeMask) * pbFace;
vec2 pbM = pbP - uMouth.xy;
pbM.y -= uMouth2.x * pbM.x * pbM.x / max(uMouth.z, 0.01);
vec2 pbMB = vec2(uMouth.z, uMouth.w + 0.013 * uMouth2.y);
float pbDM = pbRoundBox(pbM, pbMB, min(pbMB.x, pbMB.y));
float pbMAA = clamp(fwidth(pbDM), 0.0004, 0.02) * 0.8;
float pbMouthMask = (1.0 - smoothstep(-pbMAA, pbMAA, pbDM)) * pbFace * step(0.01, uMouth2.y);
float pbTongue = (1.0 - smoothstep(-0.004, 0.008, length(pbM - vec2(0.0, -uMouth.w - 0.45 * uMouth.z)) - uMouth.z * 0.85)) * uMouth2.z * smoothstep(0.014, 0.04, uMouth.w);
vec3 pbMouthCol = mix(uMouthCol, uTongueCol, pbTongue);
pbMouthCol *= mix(0.72, 1.0, smoothstep(pbMB.y, -pbMB.y * 0.2, pbM.y));
float pbLip = exp(-max(pbDM, 0.0) / 0.018) * (1.0 - pbMouthMask) * pbFace * step(0.01, uMouth2.y);
vec2 pbC = vec2(abs(pbP.x - uCheek.x) - uCheek.z, pbP.y - uCheek.y) / vec2(0.16, 0.10);
float pbBlush = exp(-dot(pbC, pbC)) * uCheek.w * pbFace;
pbAlb = mix(pbAlb, uBlushCol, pbBlush * 0.78);
pbAlb *= 1.0 - 0.34 * pbSocket - 0.2 * pbLip;
pbAlb = mix(pbAlb, pbMouthCol, pbMouthMask);
pbAlb = mix(pbAlb, pbEyeCol * uLook.z, pbEyeMask);
pbAlb = mix(pbAlb, vec3(1.0), pbGlint);
diffuseColor.rgb = pbAlb;
float pbHeight = (uBump.x * smoothstep(0.012, -0.08, pbDE) - uBump.y * smoothstep(0.012, -0.02, pbDM) * step(0.01, uMouth2.y)) * pbFace;`;

/** The light the body gives off by itself: a warm glow at its edges, light scattered under the skin on the side away
 *  from the lamp, the floor's light coming back up, a cool rim, and the eyes' own brightness. */
export const FACE_GLOW_GLSL = `
float pbBody = 1.0 - max(pbEyeMask, pbMouthMask);
float pbNV = saturate(dot(nonPerturbedNormal, normalize(vViewPosition)));
float pbKey = dot(nonPerturbedNormal, uKeyDirV);
totalEmissiveRadiance += uGlowCol * pow(1.0 - pbNV, 2.6) * uGlow.x * pbBody * (0.45 + 0.55 * smoothstep(-0.6, 0.5, pbKey));
totalEmissiveRadiance += uScatterCol * saturate((pbKey + 0.55) / 1.55) * (1.0 - saturate(pbKey)) * uGlow.y * pbBody;
totalEmissiveRadiance += uGlowCol * pow(1.0 - pbNV, 2.0) * smoothstep(-0.15, -0.85, nonPerturbedNormal.y) * 0.5 * pbBody;   // warm light back up from the floor
totalEmissiveRadiance += uRimCol * pow(1.0 - pbNV, 3.2) * smoothstep(0.05, 0.75, dot(nonPerturbedNormal, uRimDirV)) * uLook.y * pbBody;
totalEmissiveRadiance += pbEyeCol * pbEyeMask * uLook.w * uFaceFx.x + vec3(pbGlint) * uGlow.w;`;

/** The floor under it, on a clear background: only what the character itself puts there. A contact shadow that
 *  tightens as it lands, a little of its own colour bounced onto the floor, and the rings that spread while it listens. */
export const FLOOR_VERT = `
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
export const FLOOR_FRAG = `
varying vec3 vW;
uniform vec4 uBody; uniform vec4 uRing; uniform vec4 uFloor; uniform vec2 uRes; uniform vec3 uBounce; uniform vec3 uRingCol;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float ringAt(float r, float phase) {
  float rr = mix(1.15, uRing.w, phase);
  float w = mix(0.07, 0.2, phase);
  float x = (r - rr) / w;
  return exp(-x * x) * sin(3.14159 * phase) * (1.0 - phase * 0.5);
}
void main() {
  float lift = uBody.z;
  vec2 q = vW.xz - uBody.xy - vec2(0.1 + 0.3 * lift, 0.2 + 0.1 * lift);       // the shadow slides away from the key light
  vec2 e = q / (vec2(1.06, 0.98) * uBody.w);
  float r = length(e);
  float s0 = 0.60 + 0.5 * lift;
  float contact = 0.7 / (1.0 + 4.0 * lift) * exp(-pow(r / s0, 4.0));            // tight and dark where it sits
  float s1 = 0.88 + 0.55 * lift;
  float core = 0.6 / (1.0 + 1.5 * lift) * exp(-(r * r) / (s1 * s1));
  float s2 = 1.22 + 0.5 * lift;
  float soft = 0.34 / (1.0 + 0.8 * lift) * exp(-(r * r) / (s2 * s2));
  float shade = 1.0 - (1.0 - contact) * (1.0 - core) * (1.0 - soft);
  float rb = length((vW.xz - uBody.xy) / vec2(1.0, 0.85));
  vec3 light = uBounce * uFloor.y / (1.0 + 2.5 * lift) * exp(-rb * rb / 2.6);
  float rc = length(vW.xz - uBody.xy);
  light *= 1.0 - shade * 0.92;
  float ring = uRing.z * (ringAt(rc, uRing.x) + ringAt(rc, uRing.y));
  // nothing may end in a straight line: it all fades out before the edge of the floor and of the picture
  vec2 uv = gl_FragCoord.xy / uRes;
  float fade = (1.0 - smoothstep(3.1, 4.3, length(vW.xz))) * smoothstep(0.0, 0.07, min(uv.x, 1.0 - uv.x)) * smoothstep(0.0, 0.06, uv.y);
  light *= fade;
  float alpha = shade * uFloor.x * fade;
  // on a dark stage the rings are light added to it; on a light stage they are laid over it in the ring colour
  float over = ring * uFloor.z * fade;
  light += uRingCol * ring * 0.34 * (1.0 - uFloor.w) * fade;
  light = light * (1.0 - over) + uRingCol * over;
  alpha = alpha * (1.0 - over) + over;
  light += (hash(gl_FragCoord.xy) - 0.5) / 255.0 * step(0.004, alpha + light.r + light.g + light.b);
  gl_FragColor = vec4(max(light, 0.0), alpha);
}`;

/** Small flat shapes that always face you: the sparkles of a finished job, and far specks of light drifting behind. */
export const SPRITE_VERT = `
attribute vec2 aCorner; attribute vec4 aParam;
varying vec2 vC; varying vec4 vPr; varying float vEdge;
void main() {
  vC = aCorner; vPr = aParam;
  float c = cos(aParam.z); float s = sin(aParam.z);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 mid = projectionMatrix * mv;
  vec2 n = abs(mid.xy / max(mid.w, 0.0001));
  vEdge = (1.0 - smoothstep(0.8, 0.96, n.x)) * (1.0 - smoothstep(0.8, 0.96, n.y));   // fade before the edge of the picture
  mv.xy += vec2(c * aCorner.x - s * aCorner.y, s * aCorner.x + c * aCorner.y) * aParam.x;
  gl_Position = projectionMatrix * mv;
}`;
export const SPECK_FRAG = `
varying vec2 vC; varying vec4 vPr; varying float vEdge; uniform vec3 uA; uniform vec3 uB; uniform float uGain;
void main() {
  float r = length(vC);
  float disc = 1.0 - smoothstep(0.25, 1.0, r);
  float edge = smoothstep(0.5, 0.82, r) * disc;
  gl_FragColor = vec4(mix(uA, uB, vPr.w), (disc * 0.8 + edge * 0.12) * vPr.y * vEdge * uGain);
}`;
export const SPARK_FRAG = `
varying vec2 vC; varying vec4 vPr; varying float vEdge; uniform vec3 uA; uniform vec3 uB; uniform float uGain;
void main() {
  float a = pow(abs(vC.x), 0.56) + pow(abs(vC.y), 0.56);
  float star = 1.0 - smoothstep(0.7, 1.0, a);
  float core = exp(-dot(vC, vC) * 10.0);
  float halo = exp(-dot(vC, vC) * 3.0) * 0.18;
  gl_FragColor = vec4(mix(uA, uB, vPr.w), min(1.0, (star + core * 0.5 + halo) * vPr.y * uGain) * vEdge);
}`;

/** The thought bubble: two small circles rising into a soft cream cloud, with a little moving picture of the work.
 *  Pictures: 0 dots, 1 magnifying glass, 2 page, 3 pencil, 4 globe, 5 screen. */
export const BUBBLE_VERT = `
varying vec2 vP;
void main() {
  vP = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
export const BUBBLE_FRAG = `
varying vec2 vP;
uniform vec3 uS; uniform vec2 uTail; uniform vec3 uIcon; uniform vec2 uT; uniform float uEdge;
uniform vec3 uCream; uniform vec3 uShade; uniform vec3 uInk; uniform vec3 uWhite;
float rbox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float seg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a; vec2 ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0)); }
float ink(float d, float w, float aa) { return 1.0 - smoothstep(w - aa, w + aa, d); }
float iconDots(vec2 p, float aa, float t) {
  float a = 0.0;
  for (int i = 0; i < 3; i++) {
    float up = max(0.0, sin(t * 3.4 - float(i) * 0.9)); up *= up;
    vec2 c = vec2((float(i) - 1.0) * 0.21, 0.05 * up - 0.01);
    a = max(a, ink(length(p - c), 0.052 + 0.02 * up, aa) * (0.5 + 0.5 * up));
  }
  return a;
}
float iconSearch(vec2 p, float aa, float t) {
  vec2 c = vec2(0.17 * sin(t * 1.7) - 0.035, 0.045 + 0.02 * sin(t * 3.4 + 1.0));
  float d = abs(length(p - c) - 0.13) - 0.027;
  d = min(d, seg(p, c + vec2(0.115, -0.115), c + vec2(0.20, -0.20)) - 0.036);
  d = min(d, max(abs(length(p - c) - 0.075) - 0.011, max(-(p.x - c.x) - 0.02, (p.y - c.y) * -1.0 + 0.02)));
  return ink(d, 0.0, aa);
}
float iconRead(vec2 p, float aa, float t) {
  float ph = fract(t / 2.4);
  float turn = smoothstep(0.76, 1.0, ph);
  float sx = max(abs(cos(turn * 3.14159)), 0.06);
  vec2 q = vec2((p.x + 0.16) / sx - 0.16, p.y - 0.005);
  float d = abs(rbox(q, vec2(0.16, 0.2), 0.04)) - 0.025;
  float rd = ph / 0.72;
  for (int i = 0; i < 3; i++) {
    float len = clamp(rd * 3.0 - float(i), 0.0, 1.0) * (i == 2 ? 0.11 : 0.17) * step(turn, 0.5);
    float y = 0.085 - float(i) * 0.085;
    d = min(d, len > 0.004 ? seg(q, vec2(-0.085, y), vec2(-0.085 + len, y)) - 0.02 : 1.0);
  }
  return ink(d, 0.0, aa * (1.0 + 0.5 / sx * step(sx, 0.9)));
}
float iconWrite(vec2 p, float aa, float t) {
  float ph = fract(t / 1.5);
  float s = clamp(ph / 0.67, 0.0, 1.0);
  float lift = smoothstep(0.67, 0.75, ph) * (1.0 - smoothstep(0.92, 1.0, ph));
  float x1 = -0.21 + 0.34 * s;
  float xx = clamp(p.x, -0.21, x1);
  float wy = -0.13 + 0.032 * sin(xx * 42.0);
  float d = length(vec2(p.x - xx, (p.y - wy) / sqrt(1.0 + 1.8 * cos(xx * 42.0) * cos(xx * 42.0)))) - 0.02;
  vec2 tip = vec2(x1, -0.13 + 0.032 * sin(x1 * 42.0)) + vec2(0.012, 0.03) + vec2(0.02, 0.06) * lift;
  vec2 dir = vec2(0.53, 0.848);
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 l = vec2(dot(p - tip, dir), dot(p - tip, nrm));
  float bodyD = rbox(l - vec2(0.2, 0.0), vec2(0.115, 0.045), 0.016);
  float tipD = max(abs(l.y) - l.x * 0.56, l.x - 0.085);
  tipD = max(tipD, -l.x);
  float band = abs(l.x - 0.27) - 0.012;
  float pen = min(max(bodyD, -band), tipD);
  d = max(d, -(min(bodyD, tipD) - 0.03));
  return ink(min(d, pen), 0.0, aa);
}
float iconOnline(vec2 p, float aa, float t) {
  float R = 0.2;
  float r = length(p);
  float d = abs(r - R) - 0.025;
  float inside = step(r, R);
  float lat = min(abs(p.y) - 0.012, min(abs(p.y - 0.105), abs(p.y + 0.105)) - 0.011);
  d = min(d, mix(1.0, lat, inside));
  float k = sqrt(max(0.0, 1.0 - (p.y / R) * (p.y / R)));
  for (int i = 0; i < 3; i++) {
    float th = mod(t * 0.85 + float(i) * 1.0472 + 1.5708, 3.14159) - 1.5708;
    float sn = sin(th);
    float slope = R * sn * (p.y / (R * R)) / max(k, 0.12);
    float md = abs(p.x - R * sn * k) / sqrt(1.0 + slope * slope) - 0.0115 * (0.55 + 0.45 * cos(th));
    d = min(d, mix(1.0, md, inside));
  }
  return ink(d, 0.0, aa);
}
// a small screen on its stand; a pointer wanders over it and clicks now and then
float iconScreen(vec2 p, float aa, float t) {
  vec2 q = p - vec2(0.0, 0.045);
  float d = abs(rbox(q, vec2(0.215, 0.15), 0.045)) - 0.025;
  d = min(d, seg(p, vec2(0.0, -0.13), vec2(0.0, -0.185)) - 0.024);
  d = min(d, seg(p, vec2(-0.095, -0.205), vec2(0.095, -0.205)) - 0.024);
  vec2 c = vec2(0.105 * sin(t * 1.3), 0.045 + 0.055 * sin(t * 2.1 + 1.0));
  float click = fract(t / 1.9);
  float press = smoothstep(0.0, 0.06, click) * (1.0 - smoothstep(0.1, 0.34, click));
  d = min(d, length(p - c) - (0.03 - 0.008 * press));
  float grow = clamp(click / 0.34, 0.0, 1.0);
  float ripple = max(abs(length(p - c) - (0.045 + 0.06 * grow)) - 0.009 * (1.0 - grow), rbox(q, vec2(0.18, 0.115), 0.03));
  d = min(d, click < 0.34 ? ripple : 1.0);
  return ink(d, 0.0, aa);
}
float icon(float id, vec2 p, float aa) {
  float a = 0.0;
  if (id < 0.5) a = iconDots(p, aa, uT.x);
  else if (id < 1.5) a = iconSearch(p, aa, uT.y);
  else if (id < 2.5) a = iconRead(p, aa, uT.y);
  else if (id < 3.5) a = iconWrite(p, aa, uT.y);
  else if (id < 4.5) a = iconOnline(p, aa, uT.y);
  else a = iconScreen(p, aa, uT.y);
  return a;
}
void main() {
  vec2 p = vP;
  float aa = fwidth(p.x) * 0.9 + 0.0005;
  float s3 = max(uS.z, 0.001);
  vec2 pm = p / s3;
  float dMain = rbox(pm, vec2(0.6, 0.44), 0.33) * s3;
  vec2 c2 = uTail * 0.60 + vec2(0.035, 0.0);
  vec2 c1 = uTail * 0.875;
  float d2 = length(p - c2) - 0.108 * uS.y;
  float d1 = length(p - c1) - 0.058 * uS.x;
  float d = min(dMain, min(uS.y > 0.01 ? d2 : 1.0, uS.x > 0.01 ? d1 : 1.0));
  if (uS.z < 0.01) d = min(uS.y > 0.01 ? d2 : 1.0, uS.x > 0.01 ? d1 : 1.0);
  float alpha = 1.0 - smoothstep(-aa, aa, d);
  // on a light stage a cream cloud needs a soft edge of shade around it to be seen
  float around = uEdge * exp(-max(d, 0.0) / 0.035) * (1.0 - alpha) * step(0.02, max(uS.x, max(uS.y, uS.z)));
  if (alpha + around < 0.002) discard;
  // a soft, pillowy cream: lit from the upper left like the pebble
  vec2 lp = d == dMain ? pm : (d == d2 ? (p - c2) / 0.2 : (p - c1) / 0.2);
  float lightSide = clamp(0.5 + (lp.y * 0.55 - lp.x * 0.3), 0.0, 1.0);
  vec3 col = mix(uShade, uCream, 0.62 + 0.38 * lightSide);
  float rim = smoothstep(-0.085, 0.0, d);
  col = mix(col, uShade, rim * (0.75 - 0.55 * lightSide));
  col = mix(col, uWhite, 0.5 * smoothstep(-0.07, -0.015, d) * smoothstep(-0.004, -0.03, d) * lightSide * lightSide);
  if (dMain < 0.0 && uS.z > 0.3) {
    float a = mix(icon(uIcon.x, pm, aa / s3), icon(uIcon.y, pm, aa / s3), uIcon.z);
    col = mix(col, uInk, a * smoothstep(0.3, 0.9, uS.z));
  }
  float total = alpha + around;
  gl_FragColor = vec4(mix(uInk * 0.7, col, alpha / max(total, 0.0001)), total);
}`;
