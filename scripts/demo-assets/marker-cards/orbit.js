// An original orbit drawing for the marker-cards demo: a planet on an ellipse around a star. `focus: "centre"` draws the
// star at the ellipse's centre (the made-up bug the demo's agent finds); `focus: "focus"` draws it at a focus (the fix).
// Shared by the stand-in lesson page and the generator of the finding's image and video.
export function drawOrbit(canvas, { t = 0, focus = "focus", ghost = false, label = null, palette = {} } = {}) {
  const c = canvas.getContext("2d");
  const { width: w, height: h } = canvas;
  const p = { sky: "#0b1020", ring: "#5a6b9a", star: "#ffd36b", planet: "#7fc8ff", ghost: "#ff8a3d", text: "#dfe6ff", ...palette };
  c.fillStyle = p.sky; c.fillRect(0, 0, w, h);
  // A few fixed stars, the same each frame.
  c.fillStyle = "rgba(223,230,255,.55)";
  for (let i = 0; i < 70; i++) { const x = (i * 997) % w, y = (i * 613) % h; c.fillRect(x, y, i % 7 ? 1 : 2, i % 7 ? 1 : 2); }
  const cx = w / 2, cy = h / 2, a = w * 0.36, b = h * 0.3, f = Math.sqrt(a * a - b * b);
  const sx = focus === "focus" ? cx - f : cx, sy = cy;
  c.strokeStyle = p.ring; c.lineWidth = 2; c.setLineDash([6, 6]);
  c.beginPath(); c.ellipse(cx, cy, a, b, 0, 0, Math.PI * 2); c.stroke(); c.setLineDash([]);
  if (ghost) {
    c.strokeStyle = p.ghost; c.lineWidth = 2;
    c.beginPath(); c.arc(cx - f, cy, 16, 0, Math.PI * 2); c.stroke();
    c.fillStyle = p.ghost; c.font = "600 14px system-ui, sans-serif"; c.fillText("focus", cx - f - 18, cy + 34);
  }
  const glow = c.createRadialGradient(sx, sy, 2, sx, sy, 26);
  glow.addColorStop(0, p.star); glow.addColorStop(1, "rgba(255,211,107,0)");
  c.fillStyle = glow; c.beginPath(); c.arc(sx, sy, 26, 0, Math.PI * 2); c.fill();
  c.fillStyle = p.star; c.beginPath(); c.arc(sx, sy, 9, 0, Math.PI * 2); c.fill();
  // Kepler's second law, roughly: faster near the star (solve E - e sin E = M a few times).
  const e = f / a, M = (t % 1) * Math.PI * 2;
  let E = M; for (let i = 0; i < 6; i++) E = M + e * Math.sin(E);
  const px = cx - a * Math.cos(E), py = cy + b * Math.sin(E);
  c.strokeStyle = "rgba(127,200,255,.35)"; c.lineWidth = 1; c.beginPath(); c.moveTo(sx, sy); c.lineTo(px, py); c.stroke();
  c.fillStyle = p.planet; c.beginPath(); c.arc(px, py, 7, 0, Math.PI * 2); c.fill();
  if (label) { c.fillStyle = p.text; c.font = "600 15px system-ui, sans-serif"; c.fillText(label, 16, h - 16); }
}
