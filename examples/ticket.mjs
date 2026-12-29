// Demo scene 3: an app screen bound to colour tokens, Light and Dark side by side.
// node ticket.mjs /abs/night-train-picture.png > ticket.json, then create_from_spec {file}.
// The picture is the "picture" layer of scene 1, written by the export tool.
const picture = process.argv[2];
if (!picture?.startsWith("/")) throw new Error("usage: node ticket.mjs /absolute/path/of/picture.png");
const FONT = "Avenir Next";
const tokens = {
  "color/surface": { Light: "#F4EFE6", Dark: "#0D1230" },
  "color/card": { Light: "#FFFFFF", Dark: "#1B2250" },
  "color/text": { Light: "#1A2150", Dark: "#FFF1DC" },
  "color/muted": { Light: "#7A7C99", Dark: "#9BA1CF" },
  "color/line": { Light: "#D9D6E3", Dark: "#3A4280" },
  "color/accent": { Light: "#A8323E", Dark: "#FFC76B" },
  "color/on-accent": { Light: "#FFFFFF", Dark: "#1A2150" },
};
function phone(mode, X, Y) {
  const text = (x, y, value, size, fill, more = {}) => ({ type: "text", name: value, x: X + x, y: Y + y, text: value, font: FONT, size, weight: 600, fill, ...more });
  const rect = (name, x, y, width, height, fill, more = {}) => ({ type: "rect", name, x: X + x, y: Y + y, width, height, fill, ...more });
  const dot = (name, x, y, r, fill, more = {}) => ({ type: "ellipse", name, x: X + x - r, y: Y + y - r, width: 2 * r, height: 2 * r, fill, ...more });
  const right = (x, w) => ({ width: w, align: "right", x: X + x });
  const fact = (x, label, value) => [text(x, 476, label, 12, "$color/muted"), text(x, 494, value, 19, "$color/text")];
  const bars = [];
  for (let x = 44, i = 7; x < 340; ) {
    i = (i * 37 + 11) % 101;
    const w = 1.5 + (i % 4) * 1.5;
    if (x + w < 346) bars.push(rect("bar", x, 550, w, 66, "$color/text"));
    x += w + 2 + (i % 3) * 1.5;
  }
  return { type: "group", name: `Ticket, ${mode}`, theme_mode: mode, children: [
    rect("Screen", 0, 0, 390, 844, "$color/surface", { radius: 46, shadows: [{ color: "#1A215040", y: 18, blur: 40 }], children: [
      rect("Header", 0, 0, 390, 350, "#0A1233", { children: [{ type: "image", name: "The Night Train", src: picture, x: X, y: Y - 44, width: 390, height: 448, fit: "cover" }] }),
      text(34, 18, "21:04", 16, "#FFFFFF"),
      rect("Card", 20, 312, 350, 332, "$color/card", { radius: 24, shadows: [{ color: "#0A123330", y: 8, blur: 24 }] }),
      text(44, 334, "NIGHT TRAIN 41", 12, "$color/accent", { weight: 700, letter_spacing: 1.2 }),
      text(44, 356, "21:12", 34, "$color/text", { weight: 700 }), text(0, 356, "07:48", 34, "$color/text", { weight: 700, ...right(226, 120) }),
      text(44, 402, "Paris", 16, "$color/muted"), text(0, 402, "Chamonix", 16, "$color/muted", right(226, 120)),
      rect("Route", 158, 379, 74, 2, "$color/line"), dot("From", 158, 380, 5, "$color/accent"), dot("To", 232, 380, 5, "$color/accent"),
      text(0, 392, "10 h 36 min", 12, "$color/muted", { width: 100, align: "center", x: X + 145 }),
      { type: "path", name: "Perforation", d: `M${X + 44} ${Y + 448}L${X + 346} ${Y + 448}`, stroke: { color: "$color/line", width: 2, dash: [3, 3] } },
      dot("Notch", 20, 448, 11, "$color/surface"), dot("Notch", 370, 448, 11, "$color/surface"),
      ...fact(44, "Date", "14 Feb"), ...fact(154, "Coach", "3"), ...fact(254, "Berth", "21, lower"),
      { type: "group", name: "Barcode", children: bars },
      rect("Button", 20, 692, 350, 58, "$color/accent", { radius: 29 }),
      text(0, 711, "Show to the conductor", 17, "$color/on-accent", { width: 350, align: "center", x: X + 20 }),
      rect("Home indicator", 128, 826, 134, 5, "$color/text", { radius: 2.5 })] })] };
}
process.stdout.write(JSON.stringify({ width: 960, height: 964, background: "#D8CBE0", tokens, mode: "Light", nodes: [phone("Light", 60, 60), phone("Dark", 510, 60)] }));
