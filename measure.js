'use strict';
/* Math for "Measure from photo": tilt correction, grid bending, square-size correction and extreme spread.
   No screen or storage code, so it runs the same in the app and in `node --test tests/`.
   Photo points are [x, y] in photo pixels (y down). Grid points are [u, v] in squares from the top-left corner of the
   marked rectangle: u to the right, v UP (so everything inside the rectangle has v <= 0). */
const Measure = (() => {
  // Gauss-Jordan with partial pivoting. Each row is n coefficients followed by one or more right-hand sides. null = no unique answer.
  function linsolve(A) {
    const n = A.length, w = A[0].length;
    for (let c = 0; c < n; c++) {
      let m = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[m][c])) m = r;
      if (!(Math.abs(A[m][c]) > 1e-10)) return null;
      [A[c], A[m]] = [A[m], A[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = A[r][c] / A[c][c];
        if (f) for (let k = c; k < w; k++) A[r][k] -= f * A[c][k];
      }
    }
    return A.map((row, i) => row.slice(n).map((v) => v / row[i]));
  }

  // The perspective transform (homography) that takes the 4 points p to the 4 points q.
  function homography(p, q) {
    const A = [];
    p.forEach(([x, y], i) => {
      const [u, v] = q[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    });
    const s = linsolve(A);
    if (!s) return null;
    const h = s.map((r) => r[0]);
    return ([x, y]) => {
      const w = h[6] * x + h[7] * y + 1;
      return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
    };
  }

  // Corners may be marked in any order. Returns them as top-left, top-right, bottom-right, bottom-left,
  // where "top" is the side of the shape that runs closest to left-to-right on the screen.
  function sortCorners(c) {
    const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, my = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
    const o = c.slice().sort((a, b) => Math.atan2(a[1] - my, a[0] - mx) - Math.atan2(b[1] - my, b[0] - mx)); // clockwise on screen
    const lean = (k) => { const a = o[k], b = o[(k + 1) % 4]; return Math.abs(Math.atan2(b[1] - a[1], b[0] - a[0])); };
    let k = 0;
    for (let i = 1; i < 4; i++) if (lean(i) < lean(k)) k = i;
    return [...o.slice(k), ...o.slice(0, k)];
  }

  // The ordered corners make a usable four-sided shape: convex, no (nearly) straight corner, no two corners on top of each other.
  function usable(q) {
    return q.every((a, i) => {
      const b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
      return ab > 10 && bc > 10 && cross > 0.15 * ab * bc;
    });
  }

  /* The grid seen in the photo. Four corners give a flat, tilted grid. Each crossing the user has dragged ("pins",
     'col,row' -> photo point, row counted downward) then bends it with a thin-plate spline, which covers curled paper
     and lens distortion. The corners stay where they were marked. Returns null for unusable corners.
     px(grid point) -> photo point; grid(photo point) -> grid point. */
  function model(corners, w, h, pins = {}) {
    if (!corners || corners.length !== 4 || !(w >= 1) || !(h >= 1)) return null;
    const q = sortCorners(corners);
    if (!usable(q)) return null;
    const rect = [[0, 0], [w, 0], [w, -h], [0, -h]];
    const flat = homography(rect, q), unflat = homography(q, rect);
    if (!flat || !unflat) return null;
    const keys = Object.keys(pins);
    if (!keys.length) return { px: flat, grid: unflat };

    const at = rect.slice(), off = [[0, 0], [0, 0], [0, 0], [0, 0]];
    for (const k of keys) {
      const [i, j] = k.split(',').map(Number), u = [i, -j], f = flat(u);
      at.push(u);
      off.push([pins[k][0] - f[0], pins[k][1] - f[1]]);
    }
    const n = at.length;
    const phi = (a, b) => { const d = (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2; return d ? d * Math.log(d) : 0; };
    const A = Array.from({ length: n + 3 }, () => Array(n + 5).fill(0));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) A[i][j] = phi(at[i], at[j]);
      [1, at[i][0], at[i][1]].forEach((v, k) => { A[i][n + k] = v; A[n + k][i] = v; });
      A[i][n + 3] = off[i][0];
      A[i][n + 4] = off[i][1];
    }
    const s = linsolve(A);
    if (!s) return { px: flat, grid: unflat };
    const px = (u) => {
      const p = flat(u);
      for (let axis = 0; axis < 2; axis++) {
        let d = s[n][axis] + s[n + 1][axis] * u[0] + s[n + 2][axis] * u[1];
        for (let i = 0; i < n; i++) d += s[i][axis] * phi(u, at[i]);
        p[axis] += d;
      }
      return p;
    };
    // the bent grid has no closed-form inverse: start from the flat one and close in (Newton's method)
    const grid = (p) => {
      let u = unflat(p);
      for (let i = 0; i < 25; i++) {
        const a = px(u), ex = a[0] - p[0], ey = a[1] - p[1];
        if (Math.hypot(ex, ey) < 1e-7) break;
        const e = 1e-4, b = px([u[0] + e, u[1]]), c = px([u[0], u[1] + e]);
        const j11 = (b[0] - a[0]) / e, j12 = (c[0] - a[0]) / e, j21 = (b[1] - a[1]) / e, j22 = (c[1] - a[1]) / e;
        const det = j11 * j22 - j12 * j21;
        if (!det) break;
        u = [u[0] - (j22 * ex - j12 * ey) / det, u[1] - (j11 * ey - j21 * ex) / det];
      }
      return u;
    };
    return { px, grid };
  }

  // The two points farthest apart, center to center: { d, i, j } (indexes into pts), or null with fewer than 2.
  function farthest(pts) {
    let r = null;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
        if (!r || d > r.d) r = { d, i, j };
      }
    }
    return r;
  }

  // How far the measured ES is from the hand-measured one, when that is more than warn or red (exactly on a limit is fine).
  // { d, red }: red = way out, otherwise a warning. null = close enough, or nothing to compare.
  function esGap(es, manual, warn, red) {
    if (!Number.isFinite(es) || !Number.isFinite(manual)) return null;
    const d = Math.abs(es - manual);
    if (d > red + 1e-9) return { d, red: true };
    return d > warn + 1e-9 ? { d, red: false } : null;
  }

  /* Real size of one printed square, from the target check: 8 entries, "across, down" for each corner in turn, each the
     length of 6 squares in inches. Blanks are skipped, values outside 5.5 to 6.5 are ignored, across and down are averaged
     separately, and a direction with nothing usable is exactly 1.00". spread = largest difference between corners. */
  function squareSize(entries) {
    let ignored = 0;
    const side = (k) => {
      const ok = [];
      for (let i = k; i < 8; i += 2) {
        const text = String(entries[i] ?? '').trim();
        if (!text) continue;
        const v = Number(text.replace(',', '.'));
        if (v >= 5.5 && v <= 6.5) ok.push(v); else ignored++;
      }
      return { n: ok.length, size: ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length / 6 : 1, spread: ok.length ? Math.max(...ok) - Math.min(...ok) : 0 };
    };
    const w = side(0), h = side(1);
    return { w, h, ignored };
  }

  // Inches from the point of aim (x right +, y up +) of a photo point. aim may be null (pistol: only distances matter).
  // sq = { w, h }, the real size of a square in inches. outside = beyond the marked rectangle, so less accurate.
  function inches(m, p, aim, sq, w, h) {
    const g = m.grid(p), a = aim ? m.grid(aim) : [0, 0];
    return { x: (g[0] - a[0]) * sq.w, y: (g[1] - a[1]) * sq.h, outside: g[0] < -1e-6 || g[0] > w + 1e-6 || g[1] > 1e-6 || g[1] < -h - 1e-6 };
  }

  return { homography, sortCorners, usable, model, farthest, esGap, squareSize, inches };
})();
if (typeof module !== 'undefined') module.exports = Measure;
