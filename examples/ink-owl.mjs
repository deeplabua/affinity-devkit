// Demo scene 2: an owl in ink. node ink-owl.mjs > ink-owl.json, then create_from_spec {file}.
let seed = 5;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const between = (a, b) => a + (b - a) * rnd();
const r1 = (v) => Math.round(v * 10) / 10;
const CX = 600;
// A closed shape symmetric about x = 600, from the curves of its right half, top to bottom.
function sym(start, curves) {
  const m = ([x, y]) => [2 * CX - x, y], out = [`M${start}`], pts = [start, ...curves.map((c) => c[2])];
  for (const c of curves) out.push(`C${c.join(" ")}`);
  for (let i = curves.length - 1; i >= 0; i--) out.push(`C${m(curves[i][1])} ${m(curves[i][0])} ${m(pts[i])}`);
  return `${out.join("")}Z`;
}
const both = (make) => [make(1), make(-1)];
const X = (side, dx) => r1(CX + side * dx);
const circle = (name, x, y, r, fill, more = {}) => ({ type: "ellipse", name, x: r1(x - r), y: r1(y - r), width: 2 * r, height: 2 * r, fill, ...more });
// A feather hanging from (x, y): straight sides, round tip.
const feather = (x, y, w, h, fill, outline, vein) => ({ type: "path", name: "feather", fill, outline,
  d: `M${r1(x - w / 2)} ${r1(y)}L${r1(x + w / 2)} ${r1(y)}L${r1(x + w / 2)} ${r1(y + h * 0.5)}C${r1(x + w / 2)} ${r1(y + h * 0.85)} ${r1(x + w * 0.2)} ${r1(y + h)} ${r1(x)} ${r1(y + h)}C${r1(x - w * 0.2)} ${r1(y + h)} ${r1(x - w / 2)} ${r1(y + h * 0.85)} ${r1(x - w / 2)} ${r1(y + h * 0.5)}Z`,
  children: vein ? [{ type: "path", name: "vein", d: `M${r1(x)} ${r1(y + h * 0.4)}L${r1(x)} ${r1(y + h * 0.86)}`, stroke: { color: vein, width: 5, pressure: [0.2, 1, 0.3] } }] : [] });

const nodes = [{ type: "rect", name: "night", x: 0, y: 0, width: 1200, height: 1200, fill: "$night" }];
for (let i = 0; i < 70; i++) {
  const x = between(20, 1180), y = between(20, 1000);
  if (Math.hypot(x - 600, y - 520) > 470) nodes.push(circle("star", x, y, r1(between(1.5, 4.5)), "$cream", { outline: 0 }));
}
nodes.push({ ...circle("moon", 600, 520, 440, "$moon", { outline: 0 }), children: [
  circle("shade", 470, 640, 540, "$moonL", { outline: 0 }),
  ...[[300, 330, 58], [900, 300, 40], [930, 640, 74], [260, 620, 36], [840, 180, 24], [350, 780, 50]].map(([x, y, r]) => circle("crater", x, y, r, "$moonD", { outline: 0 }))] });

// tail, behind the branch
for (const [dx, h] of [[-62, 150], [62, 150], [-32, 185], [32, 185], [0, 205]]) nodes.push(feather(CX + dx, 930, 58, h, dx ? "$brownD" : "$brown", 7, "$ink"));

// branch
nodes.push({ type: "path", name: "branch", fill: "$bark",
  d: "M-40 1040C140 1000 260 985 420 992C600 1000 760 985 900 960C1020 938 1120 900 1240 880L1240 940C1130 960 1040 1000 930 1022C780 1052 600 1062 430 1054C270 1048 120 1070 -40 1110Z",
  children: [
    { type: "path", name: "shade", fill: "$barkD", d: "M-40 1085C140 1040 300 1024 430 1028C600 1034 780 1024 930 996C1040 972 1130 934 1240 915L1240 1200L-40 1200Z" },
    ...Array.from({ length: 16 }, () => { const x = between(0, 1100), y = 1012 - Math.max(0, x - 700) * 0.2 + between(-8, 34), w = between(60, 150);
      return { type: "path", name: "bark", d: `M${r1(x)} ${r1(y)}C${r1(x + w / 3)} ${r1(y - 7)} ${r1(x + w / 1.5)} ${r1(y + 5)} ${r1(x + w)} ${r1(y - 6)}`, stroke: { color: "$ink", width: 5, pressure: [0.1, 1, 0.1] } }; })] });
const leaf = (x, y, len, deg, fill) => ({ type: "path", name: "leaf", fill, rotation: deg, outline: 6,
  d: `M${x - len / 2} ${y}C${x - len / 4} ${y - len * 0.3} ${x + len / 4} ${y - len * 0.26} ${x + len / 2} ${y}C${x + len / 4} ${y + len * 0.26} ${x - len / 4} ${y + len * 0.3} ${x - len / 2} ${y}Z`,
  children: [{ type: "path", name: "rib", d: `M${x - len / 2} ${y}L${x + len / 2} ${y}`, stroke: { color: "$ink", width: 5, pressure: [1, 0.5, 0.1] } }] });
nodes.push(leaf(120, 960, 150, -62, "$leaf"), leaf(205, 940, 130, -98, "$leafD"), leaf(60, 1130, 140, 75, "$leafD"), leaf(1040, 860, 150, -110, "$leaf"), leaf(1125, 835, 130, -70, "$leafD"), leaf(1080, 1020, 150, 70, "$leaf"), leaf(990, 1050, 110, 105, "$leafD"));

// ear tufts, body
nodes.push(...both((s) => ({ type: "path", name: "tuft", fill: "$brownD",
  d: `M${X(s, 70)} 290C${X(s, 130)} 262 ${X(s, 190)} 205 ${X(s, 222)} 138C${X(s, 246)} 230 ${X(s, 236)} 330 ${X(s, 186)} 410Z`,
  children: [{ type: "path", name: "inner", fill: "$rust", d: `M${X(s, 110)} 300C${X(s, 160)} 270 ${X(s, 195)} 230 ${X(s, 214)} 180C${X(s, 222)} 250 ${X(s, 200)} 330 ${X(s, 160)} 380Z` }] })));
const belly = [];
for (let row = 8; row >= 0; row--) for (let k = -4; k <= 4; k++)
  belly.push(feather(CX + (k + (row % 2) / 2) * 58, 540 + row * 48, 58, 78, (row + k) % 3 ? "$cream" : "$creamD", 4, "$rust"));
nodes.push({ type: "path", name: "body", fill: "$brown",
  d: sym([600, 262], [[[700, 262], [790, 300], [806, 400]], [[812, 460], [812, 500], [826, 570]], [[862, 720], [810, 890], [700, 965]], [[665, 985], [630, 990], [600, 990]]]),
  children: [
    { type: "path", name: "crown", fill: "$brownD", d: sym([600, 240], [[[720, 240], [820, 290], [830, 420]], [[760, 330], [660, 330], [600, 400]]]) },
    { type: "ellipse", name: "belly", x: 415, y: 500, width: 370, height: 520, fill: "$cream", outline: 0, grain: 0, children: belly }] });

// wings
const wing = (s) => {
  const kids = [];
  for (let row = 5; row >= 0; row--) for (let k = 0; k < 4; k++)
    kids.push(feather(CX + s * (150 + k * 42 + (row % 2) * 20), 520 + row * 74, 44, 112, ["$brownD", "$brown", "$rust"][(row + k) % 3], 4, "$ink"));
  return { type: "path", name: "wing", fill: "$brownD", outline: 11,
    d: `M${X(s, 178)} 500C${X(s, 262)} 545 ${X(s, 306)} 710 ${X(s, 262)} 850C${X(s, 238)} 925 ${X(s, 196)} 985 ${X(s, 146)} 1022C${X(s, 128)} 930 ${X(s, 118)} 820 ${X(s, 136)} 700C${X(s, 144)} 620 ${X(s, 150)} 555 ${X(s, 178)} 500Z`, children: kids };
};
nodes.push(...both(wing));

// face
nodes.push(...both((s) => ({ ...circle("face disc", CX + s * 92, 432, 112, "$creamD", { outline: 8 }), children: Array.from({ length: 26 }, (_, i) => {
  const a = (i / 26) * 2 * Math.PI, x = CX + s * 92, c = Math.cos(a), n = Math.sin(a), far = between(100, 112);
  return { type: "path", name: "ray", d: `M${r1(x + 76 * c)} ${r1(432 + 76 * n)}L${r1(x + far * c)} ${r1(432 + far * n)}`, stroke: { color: "$rust", width: 7, pressure: [1, 0.2] } };
}) })));
nodes.push(...both((s) => ({ ...circle("eye", CX + s * 88, 432, 70, "$amber", { outline: 11 }), children: [
  circle("iris light", CX + s * 88, 452, 54, "$amberL", { outline: 0 }), circle("pupil", CX + s * 84, 430, 38, "$ink", { outline: 0, grain: 0 }),
  circle("glint", CX + s * 84 + 15, 413, 13, "$white", { outline: 0, grain: 0 }), circle("glint", CX + s * 84 - 14, 446, 6, "$white", { outline: 0, grain: 0 })] })));
nodes.push(...both((s) => ({ type: "path", name: "brow", fill: "$brownD", outline: 8,
  d: `M${X(s, 4)} 408C${X(s, 22)} 350 ${X(s, 90)} 318 ${X(s, 216)} 268C${X(s, 200)} 340 ${X(s, 130)} 366 ${X(s, 74)} 372C${X(s, 44)} 378 ${X(s, 22)} 390 ${X(s, 4)} 408Z` })));
nodes.push({ type: "path", name: "beak", fill: "$beak", outline: 8, d: sym([600, 440], [[[622, 446], [640, 474], [634, 496]], [[628, 522], [610, 545], [600, 562]]]),
  children: [{ type: "path", name: "shade", fill: "$beakD", d: "M606 440C612 480 610 520 600 570L660 570L660 440Z" }] });

// feet
nodes.push(...both((s) => ({ type: "group", name: "foot", children: [-34, 34, 0].map((dx) => ({ type: "path", name: "toe", fill: "$beak", outline: 7,
  d: `M${X(s, 88 + dx - 17)} 975C${X(s, 88 + dx - 20)} 955 ${X(s, 88 + dx + 20)} 955 ${X(s, 88 + dx + 17)} 975L${X(s, 88 + dx + 14)} 1015C${X(s, 88 + dx + 8)} 1036 ${X(s, 88 + dx + 2)} 1044 ${X(s, 88 + dx)} 1050C${X(s, 88 + dx - 4)} 1042 ${X(s, 88 + dx - 10)} 1034 ${X(s, 88 + dx - 14)} 1015Z` })) })));

process.stdout.write(JSON.stringify({ width: 1200, height: 1200, style: { name: "ink", palette: {
  night: "#0F3A47", moon: "#F2B84B", moonL: "#F9CF72", moonD: "#E09B35", cream: "#FBEBCB", creamD: "#EFCF9B", brown: "#A8582E", brownD: "#6B3224", rust: "#CF7A3A",
  amber: "#F08A1C", amberL: "#FFC43D", beak: "#F6B73C", beakD: "#CF7F22", bark: "#5B3A3A", barkD: "#3C2430", leaf: "#3E8E6B", leafD: "#256A5A", ink: "#150F1C", white: "#FFFFFF" } }, nodes }));
