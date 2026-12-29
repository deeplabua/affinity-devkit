// Demo scene 1: a travel poster. node night-train.mjs > night-train.json, then create_from_spec {file}.
let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const between = (a, b) => a + (b - a) * rnd();
const r1 = (v) => Math.round(v * 10) / 10;
const poly = (pts) => `M${pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join("L")}Z`;
const linear = (angle, ...stops) => ({
  type: "linear", angle, stops: stops.map(([position, color]) => ({ position, color })),
});
const radial = (...stops) => ({ type: "radial", stops: stops.map(([position, color]) => ({ position, color })) });

const P = { x: 60, y: 60, w: 1080, h: 1240 }; // the picture inside the paper margin
const L = P.x, R = P.x + P.w, B = P.y + P.h;
const WATER = 1046;
const nodes = [];

// ---- sky
const sky = [
  { type: "rect", name: "sky", x: L, y: P.y, width: P.w, height: 1000,
    fill: linear(180, [0, "#0A1233"], [0.38, "#1D2F66"], [0.66, "#5B4B8A"], [0.84, "#D9738A"], [1, "#FFC58A"]) },
];
const stars = [];
for (let i = 0; i < 150; i++) {
  const y = P.y + 10 + 560 * rnd() ** 1.5, s = between(1.4, 4.2);
  stars.push({ type: "ellipse", name: "star", x: r1(between(L, R)), y: r1(y), width: r1(s), height: r1(s),
    fill: "#FFF6DC", opacity: r1(between(0.35, 1)) });
}
sky.push({ type: "group", name: "stars", children: stars });

// ---- moon
const M = { x: 790, y: 365, r: 128 };
const disc = (name, r, fill) => ({ type: "ellipse", name, x: M.x - r, y: M.y - r, width: 2 * r, height: 2 * r, fill });
sky.push(disc("moon glow", 380, radial([0, "#FFE9B866"], [0.35, "#FFD9A03A"], [1, "#FFD9A000"])));
sky.push({ ...disc("moon", M.r, linear(150, [0, "#FFF9E6"], [1, "#FFDFA3"])),
  children: [[-46, -34, 34], [34, 18, 46], [-20, 60, 24], [54, -62, 18], [-82, 26, 16], [8, -78, 13]].map(([dx, dy, r]) => ({
    type: "ellipse", name: "crater", x: M.x + dx - r, y: M.y + dy - r, width: 2 * r, height: 2 * r, fill: "#F2C987", opacity: 0.55,
  })) });

// ---- mountains: peaks joined by jagged ridges, a shaded side and snow for each
function jag(a, b, n, amount) {
  const out = [];
  for (let i = 1; i < n; i++) {
    const t = i / n;
    out.push([a[0] + (b[0] - a[0]) * t + between(-amount, amount) * 0.5, a[1] + (b[1] - a[1]) * t + between(-amount, amount)]);
  }
  return out;
}
function range(name, points, base, colors, snow) {
  const ridge = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    ridge.push(...jag(a, b, Math.max(3, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 34)), 7), b);
  }
  const children = [];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    if (!(p[1] < points[i - 1][1] && p[1] < points[i + 1][1])) continue;
    const foot = [p[0] + between(-50, -10), base];
    const spine = jag(p, foot, 9, 26);
    // the moon stands right: the left side is in shade
    const left = points[i - 1];
    children.push({ type: "path", name: "shade", fill: colors.shade,
      d: poly([[p[0], p[1] - 20], ...spine, foot, ...jag(foot, [left[0], left[1] + 6], 7, 12), [left[0] - 4, left[1] - 6], [left[0], left[1] - 60]]) });
    if (snow) {
      const depth = snow * (base - p[1]);
      const teeth = [];
      const [x0, x1] = [p[0] - depth * 1.0, p[0] + depth * 1.05];
      for (let k = 0; k <= 12; k++) {
        const x = x0 + ((x1 - x0) * k) / 12;
        const near = 1 - Math.abs(x - p[0]) / depth;
        teeth.push([x, p[1] + depth * (0.72 + 0.35 * near) + (k % 2 ? -1 : 1) * depth * between(0.1, 0.26)]);
      }
      const cut = Math.round(spine.length * snow * 1.15);
      const lit = [[p[0], p[1] - 20], [x1, p[1] - 20], ...teeth.filter(([x]) => x > spine[cut][0]).reverse(), ...spine.slice(0, cut + 1).reverse()];
      const dim = [[p[0], p[1] - 20], [x0, p[1] - 20], ...teeth.filter(([x]) => x < spine[cut][0]), ...spine.slice(0, cut + 1).reverse()];
      children.push({ type: "path", name: "snow in shade", d: poly(dim), fill: colors.snowShade });
      children.push({ type: "path", name: "snow", d: poly(lit), fill: colors.snow });
    }
  }
  return { type: "path", name, d: poly([...ridge, [points.at(-1)[0], base], [points[0][0], base]]), fill: colors.fill, children };
}
const mist = (name, y, h, color) => ({ type: "rect", name, x: L, y, width: P.w, height: h, fill: linear(180, [0, `${color}00`], [1, color]) });
sky.push(range("far range", [[20, 800], [170, 640], [265, 730], [400, 560], [520, 700], [610, 640], [720, 742], [880, 610], [985, 712], [1080, 640], [1180, 760]], 1050,
  { fill: linear(180, [0, "#8D79B8"], [1, "#E79AA0"]), shade: "#6E63A766", snow: "#FFE3D6", snowShade: "#B9A5D3" }, 0.24));
sky.push(mist("mist", 800, 170, "#F2A79B"));
sky.push(range("main range", [[20, 900], [120, 800], [190, 850], [345, 610], [470, 800], [560, 742], [660, 880], [800, 800], [890, 850], [1040, 690], [1180, 860]], 1060,
  { fill: linear(180, [0, "#5A5596"], [1, "#8C6AA0"]), shade: "#2F357399", snow: "#FFF1E2", snowShade: "#8F8CC4" }, 0.36));
sky.push(mist("mist", 880, 160, "#C77F9E"));

// ---- hills with firs
const fir = (x, y, h, fill, name = "fir") => {
  const w = h * 0.2, tiers = 6, left = [], right = [];
  for (let i = 1; i <= tiers; i++) {
    const ty = y - h + (h * 0.94 * i) / tiers, tw = w * (0.2 + (0.8 * i) / tiers) * between(0.88, 1.12);
    left.push([x - tw, ty + h * 0.03], [x - tw * 0.45, ty]);
    right.push([x + tw, ty + h * 0.03], [x + tw * 0.45, ty]);
  }
  return { type: "path", name, fill, d: poly([[x, y - h], ...right, [x + h * 0.02, y], [x - h * 0.02, y], ...left.reverse()]) };
};
const firs = (name, count, yAt, h, fill, x0 = L - 10, x1 = R + 10) => ({ type: "group", name,
  children: Array.from({ length: count }, (_, i) => {
    const x = x0 + ((x1 - x0) * (i + between(0.1, 0.9))) / count;
    const tall = h * between(0.6, 1.25);
    return fir(x, yAt(x) + 10 + tall * 0.14, tall, fill); // the lowest boughs go into the ground
  }) });
const hill = (x) => 985 + 26 * Math.sin(x / 150) + 12 * Math.sin(x / 47);
const hillPts = Array.from({ length: 58 }, (_, i) => [40 + i * 20, hill(40 + i * 20)]);
sky.push(firs("far wood", 95, hill, 66, "#3B3A74"));
sky.push({ type: "path", name: "far shore", fill: linear(180, [0, "#3B3A74"], [1, "#2A2C60"]), d: poly([...hillPts, [1200, 1070], [40, 1070]]) });

// ---- water
const water = [];
water.push({ type: "ellipse", name: "moon in water", x: M.x - 190, y: WATER - 40, width: 380, height: 330, fill: radial([0, "#FFDFA388"], [1, "#FFDFA300"]) });
for (let i = 0; i < 46; i++) {
  const t = i / 46, w = between(30, 150) * (1 - t * 0.35), x = M.x + between(-70, 70) * (0.5 + t) - w / 2;
  water.push({ type: "rect", name: "glint", x: r1(x), y: r1(WATER + 8 + t * 240), width: r1(w), height: r1(between(2, 5)), radius: 2, fill: "#FFE9BD", opacity: r1(between(0.35, 0.95) * (1 - t * 0.5)) });
}
for (let i = 0; i < 60; i++) {
  const w = between(40, 200);
  water.push({ type: "rect", name: "ripple", x: r1(between(L - 60, R)), y: r1(WATER + 6 + rnd() * 240), width: r1(w), height: r1(between(1.5, 3.5)), radius: 1.5, fill: i % 2 ? "#141B47" : "#9C7DB4", opacity: r1(between(0.15, 0.5)) });
}

// ---- viaduct
const DECK = 846, SPAN = 135, PIER = 26, TOP = 878;
let d = `M${L - 20} ${DECK}L${R + 20} ${DECK}L${R + 20} ${WATER + 10}`;
const arches = [];
for (let i = 8; i >= 0; i--) {
  const xr = L - 40 + SPAN * (i + 1) - PIER / 2, xl = xr - (SPAN - PIER), rr = (xr - xl) / 2, k = rr * 0.5523, spring = TOP + rr;
  arches.push([xl, xr]);
  d += `L${xr} ${WATER + 10}L${xr} ${spring}C${xr} ${r1(spring - k)} ${r1(xr - rr + k)} ${TOP} ${xr - rr} ${TOP}C${r1(xl + rr - k)} ${TOP} ${xl} ${r1(spring - k)} ${xl} ${spring}L${xl} ${WATER + 10}`;
}
d += `L${L - 20} ${WATER + 10}Z`;
const joints = [];
for (let y = DECK + 22; y < WATER; y += 15) joints.push({ type: "rect", name: "course", x: L, y, width: P.w, height: 1.5, fill: "#0E143A", opacity: 0.35 });
const viaduct = { type: "path", name: "viaduct", d, fill: linear(180, [0, "#4A3F78"], [1, "#1C2150"]),
  children: [...joints, ...arches.map(([, xr]) => ({ type: "rect", name: "lit side", x: xr + PIER - 7, y: TOP + 20, width: 7, height: 200, fill: "#F5A58C", opacity: 0.55 })),
    { type: "rect", name: "parapet light", x: L, y: DECK, width: P.w, height: 4, fill: "#F9B99A" }] };
for (const [, xr] of arches) water.push({ type: "rect", name: "pier in water", x: xr, y: WATER, width: PIER, height: 120, fill: linear(180, [0, "#141A45CC"], [1, "#141A4500"]) });

// ---- train, going right
const train = [];
const rail = DECK - 2;
const wheel = (x, r, name = "wheel") => ({ type: "ellipse", name, x: x - r, y: rail - 2 * r, width: 2 * r, height: 2 * r, fill: "#0B1030", stroke: { color: "#C98A6B", width: r > 8 ? 2 : 1.2, align: "inside" } });
const CAR = 134, H = 40;
for (let c = 0; c < 4; c++) {
  const x = 72 + c * (CAR + 7), y = rail - 9 - H;
  const kids = [{ type: "rect", name: "waistline", x, y: y + 27, width: CAR, height: 2.5, fill: "#F3C27A" }];
  for (let w = 0; w < 7; w++) kids.push({ type: "rect", name: "window", x: x + 9 + w * 17, y: y + 10, width: 12, height: 13, radius: 2, fill: linear(180, [0, "#FFF3C4"], [1, "#FFBF57"]) });
  train.push({ type: "group", name: `coach ${c + 1}`, children: [
    { type: "rect", name: "coupling", x: x + CAR - 2, y: rail - 17, width: 12, height: 4, fill: "#0B1030" },
    ...[16, 32, CAR - 32, CAR - 16].map((dx) => wheel(x + dx, 6)),
    { type: "rect", name: "body", x, y, width: CAR, height: H, radius: [7, 7, 3, 3], fill: linear(180, [0, "#A8323E"], [1, "#6E1B35"]), children: kids },
    { type: "rect", name: "roof", x: x - 2, y: y - 4, width: CAR + 4, height: 7, radius: 3.5, fill: "#20204F" }] });
}
const T = 72 + 4 * (CAR + 7); // tender, then engine
train.push({ type: "group", name: "tender", children: [
  { type: "rect", name: "coupling", x: T + 60, y: rail - 17, width: 14, height: 4, fill: "#0B1030" },
  ...[12, 30, 48].map((dx) => wheel(T + dx, 7)),
  { type: "path", name: "coal", d: `M${T + 6} ${rail - 42}C${T + 14} ${rail - 56} ${T + 24} ${rail - 50} ${T + 30} ${rail - 55}C${T + 40} ${rail - 58} ${T + 52} ${rail - 52} ${T + 56} ${rail - 42}Z`, fill: "#0B1030" },
  { type: "rect", name: "box", x: T, y: rail - 44, width: 62, height: 33, radius: 3, fill: linear(180, [0, "#2C3570"], [1, "#171C48"]), children: [{ type: "rect", name: "line", x: T, y: rail - 38, width: 62, height: 2, fill: "#F3C27A" }] }] });
const E0 = T + 70;
train.push({ type: "group", name: "engine", children: [
  { type: "path", name: "chimney", d: `M${E0 + 126} ${rail - 48}L${E0 + 124} ${rail - 74}L${E0 + 120} ${rail - 80}L${E0 + 146} ${rail - 80}L${E0 + 142} ${rail - 74}L${E0 + 140} ${rail - 48}Z`, fill: "#11163D" },
  { type: "path", name: "dome", d: `M${E0 + 76} ${rail - 48}C${E0 + 76} ${rail - 68} ${E0 + 102} ${rail - 68} ${E0 + 102} ${rail - 48}Z`, fill: "#E8A958" },
  { type: "rect", name: "boiler", x: E0 + 34, y: rail - 52, width: 122, height: 34, radius: [4, 15, 15, 4], fill: linear(180, [0, "#4A57A0"], [0.35, "#27306B"], [1, "#11163D"]),
    children: [58, 88, 120].map((dx) => ({ type: "rect", name: "band", x: E0 + dx, y: rail - 54, width: 3, height: 40, fill: "#E8A958" })) },
  { type: "path", name: "cab", d: `M${E0} ${rail - 14}L${E0} ${rail - 66}L${E0 + 40} ${rail - 66}L${E0 + 40} ${rail - 14}Z`, fill: linear(180, [0, "#A8323E"], [1, "#6E1B35"]) },
  { type: "rect", name: "cab window", x: E0 + 9, y: rail - 56, width: 22, height: 17, radius: 3, fill: linear(180, [0, "#FFF3C4"], [1, "#FFBF57"]) },
  { type: "rect", name: "cab roof", x: E0 - 5, y: rail - 71, width: 50, height: 7, radius: 3.5, fill: "#11163D" },
  { type: "rect", name: "frame", x: E0, y: rail - 20, width: 160, height: 7, fill: "#A8323E" },
  ...[24, 53, 82].map((dx) => wheel(E0 + dx, 13, "driving wheel")), ...[112, 134].map((dx) => wheel(E0 + dx, 7)),
  { type: "rect", name: "rod", x: E0 + 22, y: rail - 14, width: 92, height: 3.5, radius: 1.7, fill: "#F3C27A" },
  { type: "path", name: "cowcatcher", d: `M${E0 + 152} ${rail - 16}L${E0 + 164} ${rail - 16}L${E0 + 180} ${rail}L${E0 + 150} ${rail}Z`, fill: "#A8323E" },
  { type: "ellipse", name: "lamp", x: E0 + 150, y: rail - 46, width: 12, height: 14, fill: "#FFF7D6" }] });
const beam = { type: "path", name: "beam", d: poly([[E0 + 158, rail - 42], [R + 20, rail - 130], [R + 20, rail + 6], [E0 + 158, rail - 36]]),
  fill: linear(90, [0, "#FFF1BFCC"], [1, "#FFF1BF00"]), blend_mode: "screen" };

// ---- steam: puffs growing back along the train
const steam = [];
const puffs = [];
for (let i = 0; i < 34; i++) {
  const t = i / 33, r = t < 0.6 ? 8 + 52 * t ** 0.9 : 41 * (1 - (t - 0.6) * 1.75); // swells, then thins out
  puffs.push([E0 + 128 - 610 * t ** 1.3 + between(-8, 8), rail - 92 - 118 * t ** 0.7 + between(-20, 20) * (0.2 + 1.3 * t), r * between(0.8, 1.15), t]);
}
for (const [dx, dy, color, name] of [[-3, 7, "#A78DC0", "shade"], [0, 0, "#F7DCD3", "steam"], [5, -7, "#FFF6EA", "light"]])
  steam.push({ type: "group", name, opacity: name === "light" ? 0.8 : 0.88, children: puffs.map(([x, y, r, t]) => {
    const s = name === "light" ? r * 0.62 : r;
    return { type: "ellipse", name: "puff", x: r1(x + dx * (0.4 + t) - s), y: r1(y + dy * (0.4 + t) - s), width: r1(2 * s), height: r1(2 * s), fill: color };
  }) });

// ---- windows shining in the water
for (let c = 0; c < 4; c++) for (let w = 0; w < 7; w++)
  water.push({ type: "rect", name: "window in water", x: 72 + c * (CAR + 7) + 10 + w * 17, y: WATER + 16 + between(0, 12), width: 9, height: between(40, 95), radius: 4, fill: linear(180, [0, "#FFC76BAA"], [1, "#FFC76B00"]) });

// ---- near shore
const bank = (x) => 1262 - 150 * Math.max(0, 1 - (x - L) / 330) ** 1.4 - 110 * Math.max(0, 1 - (R - x) / 260) ** 1.4 + 6 * Math.sin(x / 31);
const bankPts = Array.from({ length: 58 }, (_, i) => [40 + i * 20, bank(40 + i * 20)]);
const near = [
  firs("near wood left", 13, bank, 250, "#141A45", L - 20, L + 300), firs("near wood right", 9, bank, 215, "#141A45", R - 215, R + 20),
  firs("front left", 8, (x) => bank(x) + 50, 300, "#0A0F2E", L - 40, L + 190), firs("front right", 5, (x) => bank(x) + 50, 270, "#0A0F2E", R - 120, R + 30),
  { type: "path", name: "near shore", fill: "#0A0F2E", d: poly([...bankPts, [1200, 1320], [40, 1320]]) }];

nodes.push({ type: "rect", name: "picture", x: L, y: P.y, width: P.w, height: P.h, fill: "#2A2C60", children: [
  { type: "group", name: "sky and mountains", children: sky },
  { type: "rect", name: "lake", x: L, y: WATER, width: P.w, height: B - WATER, fill: linear(180, [0, "#C77F9E"], [0.35, "#5B4B8A"], [1, "#1A2150"]), children: water },
  { type: "group", name: "steam", children: steam }, viaduct, beam, { type: "group", name: "train", children: train },
  { type: "group", name: "near shore", children: near }] });
nodes.push({ type: "text", name: "title", x: 60, y: 1340, width: 1080, align: "center", text: "THE NIGHT TRAIN", font: "Futura", weight: 700, size: 104, letter_spacing: 4, fill: "#1A2150" });
nodes.push({ type: "text", name: "subtitle", x: 60, y: 1484, width: 1080, align: "center", text: "FALL ASLEEP IN THE CITY  ·  WAKE UP IN THE MOUNTAINS", font: "Futura", weight: 500, size: 25, letter_spacing: 3.5, fill: "#A8323E" });
process.stdout.write(JSON.stringify({ width: 1200, height: 1600, background: "#F8ECD6", nodes }));
