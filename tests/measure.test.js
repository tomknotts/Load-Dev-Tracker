'use strict';
// node --test   (Node's built-in runner, nothing to install). All data here is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../measure.js');

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (allowed ${tol})`);
const W = 4, H = 4, SQ = { w: 1, h: 1 };
const RECT = [[0, 0], [4, 0], [4, -4], [0, -4]];
// a camera well off square: where each grid point lands in the "photo"
const camera = M.homography(RECT, [[420, 310], [2250, 520], [2480, 2700], [180, 2380]]);
const HOLES = [[0.6, -1.1], [2.9, -1.4], [1.8, -2.2], [2.2, -3.1], [1.2, -2.7]]; // grid units
const AIM = [2.02, -2.02]; // printed a little off the grid crossing

const measure = (model, cam, holes = HOLES, sq = SQ, aim = AIM) =>
  holes.map((h) => M.inches(model, cam(h), aim && cam(aim), sq, W, H));
const expectShots = (got, holes, sq, tol) => got.forEach((p, i) => {
  close(p.x, (holes[i][0] - AIM[0]) * sq.w, tol, `shot ${i + 1} x`);
  close(p.y, (holes[i][1] - AIM[1]) * sq.h, tol, `shot ${i + 1} y`);
});
const es = (pts) => M.farthest(pts).d;
const trueEs = (holes, sq = SQ) => es(holes.map((h) => ({ x: h[0] * sq.w, y: h[1] * sq.h })));
const orders = (a) => (a.length < 2 ? [a] : a.flatMap((x, i) => orders([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));

test('tilted photo: X/Y and ES come back exactly', () => {
  const model = M.model(RECT.map(camera), W, H);
  const got = measure(model, camera);
  expectShots(got, HOLES, SQ, 1e-6);
  close(es(got), trueEs(HOLES), 1e-6);
  assert.ok(got.every((p) => !p.outside));
});

test('corners can be marked in any order (all 24)', () => {
  for (const order of orders(RECT)) {
    const model = M.model(order.map(camera), W, H);
    assert.ok(model);
    expectShots(measure(model, camera), HOLES, SQ, 1e-6);
  }
});

test('a rectangle that is wider than it is high keeps across and down apart', () => {
  const rect = [[0, 0], [6, 0], [6, -2], [0, -2]];
  const cam = M.homography(rect, [[100, 120], [1900, 180], [1880, 760], [90, 700]]);
  const model = M.model(rect.map(cam), 6, 2);
  const p = M.inches(model, cam([5, -1.5]), cam([1, -0.5]), SQ, 6, 2);
  close(p.x, 4, 1e-6);
  close(p.y, -1, 1e-6);
});

// curled paper plus a little lens distortion: smooth, and zero at the four marked corners
const curl = (u) => {
  const p = camera(u), s = Math.sin(Math.PI * u[0] / W), t = Math.sin(Math.PI * -u[1] / H);
  return [p[0] + 22 * s + 10 * s * t, p[1] + 30 * t - 12 * s * t];
};
const allPins = (cam) => {
  const pins = {};
  for (let j = 0; j <= H; j++) for (let i = 0; i <= W; i++) if ((i % W) || (j % H)) pins[i + ',' + j] = cam([i, -j]);
  return pins;
};

test('curled target: bending the grid removes most of the error', () => {
  const flat = measure(M.model(RECT.map(curl), W, H), curl);
  const bent = measure(M.model(RECT.map(curl), W, H, allPins(curl)), curl);
  const worst = (got) => Math.max(...got.map((p, i) => Math.hypot(p.x - (HOLES[i][0] - AIM[0]), p.y - (HOLES[i][1] - AIM[1]))));
  assert.ok(worst(flat) > 0.03, `flat grid should be visibly wrong here, got ${worst(flat)}`);
  assert.ok(worst(bent) < 0.008, `bent grid error ${worst(bent)}`);
  close(es(bent), trueEs(HOLES), 0.01);
});

test('curled target: the bent grid passes through every dragged crossing, and grid() inverts px()', () => {
  const pins = allPins(curl);
  const model = M.model(RECT.map(curl), W, H, pins);
  for (const [k, p] of Object.entries(pins)) {
    const [i, j] = k.split(',').map(Number), q = model.px([i, -j]);
    close(q[0], p[0], 1e-6); close(q[1], p[1], 1e-6);
  }
  for (const h of HOLES) {
    const g = model.grid(model.px(h));
    close(g[0], h[0], 1e-6); close(g[1], h[1], 1e-6);
  }
});

test('one dragged crossing bends only toward it and leaves the corners in place', () => {
  const flat = M.model(RECT.map(camera), W, H);
  const moved = flat.px([2, -2]).map((v, i) => v + (i ? 0 : 25));
  const bent = M.model(RECT.map(camera), W, H, { '2,2': moved });
  close(bent.px([2, -2])[0], moved[0], 1e-6);
  for (const c of RECT) { close(bent.px(c)[0], flat.px(c)[0], 1e-6); close(bent.px(c)[1], flat.px(c)[1], 1e-6); }
});

test('bad corners are refused', () => {
  assert.equal(M.model([[0, 0], [500, 0], [1000, 0], [1500, 0]], W, H), null, 'all in a line');
  assert.equal(M.model([[0, 0], [1000, 0], [500, 2], [500, 900]], W, H), null, 'three in a line');
  assert.equal(M.model([[0, 0], [1000, 0], [1000, 0], [0, 900]], W, H), null, 'two on the same spot');
  assert.equal(M.model([[0, 0], [1000, 0], [500, 300], [500, 900]], W, H), null, 'one inside the other three');
  assert.equal(M.model([[0, 0], [1000, 0], [1000, 900]], W, H), null, 'only three');
});

test('a dot outside the marked rectangle is reported', () => {
  const model = M.model(RECT.map(camera), W, H);
  assert.equal(M.inches(model, camera([4.3, -2]), null, SQ, W, H).outside, true);
  assert.equal(M.inches(model, camera([2, 0.2]), null, SQ, W, H).outside, true);
  assert.equal(M.inches(model, camera([3.9, -3.9]), null, SQ, W, H).outside, false);
});

test('square size: averages across and down separately', () => {
  const r = M.squareSize(['5.88', '5.94', '5.90', '5.96', '5.88', '5.94', '5.90', '5.96']);
  close(r.w.size, 5.89 / 6, 1e-12);
  close(r.h.size, 5.95 / 6, 1e-12);
  close(r.w.spread, 0.02, 1e-9);
  assert.equal(r.ignored, 0);
});

test('square size: blanks are skipped and all blank is exactly 1.00', () => {
  const blank = M.squareSize(['', '', '', '', '', '', '', '']);
  assert.equal(blank.w.size, 1);
  assert.equal(blank.h.size, 1);
  const one = M.squareSize(['', '', '5.94', '', '', '', '', '']);
  close(one.w.size, 0.99, 1e-12);
  assert.equal(one.h.size, 1);
});

test('square size: numbers outside 5.5 to 6.5 are ignored, the limits count, commas work', () => {
  const r = M.squareSize(['59.4', '5.49', '5,94', '6.51', 'abc', '5.5', '', '6.5']);
  assert.equal(r.w.n, 1);
  assert.equal(r.h.n, 2);
  close(r.w.size, 0.99, 1e-12);
  close(r.h.size, 1, 1e-12);
  assert.equal(r.ignored, 4);
  close(r.h.spread, 1, 1e-12);
});

test('square size corrects X/Y and ES', () => {
  const sq = { w: 0.982, h: 0.991 };
  const got = measure(M.model(RECT.map(camera), W, H), camera, HOLES, sq);
  expectShots(got, HOLES, sq, 1e-6);
  close(es(got), trueEs(HOLES, sq), 1e-6);
});

test('ES: farthest pair, with overlapping shots', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0.3, y: 0.4 }, { x: 0.3, y: 0.4 }, { x: 0.1, y: 0.1 }];
  const f = M.farthest(pts);
  close(f.d, 0.5, 1e-12);
  assert.deepEqual([f.i, f.j], [0, 2]);
  assert.equal(M.farthest([{ x: 1, y: 1 }, { x: 1, y: 1 }]).d, 0);
  assert.equal(M.farthest([{ x: 1, y: 1 }]), null);
  assert.equal(M.farthest([]), null);
});

test('pistol: no aim point needed for the ES', () => {
  const got = measure(M.model(RECT.map(camera), W, H), camera, HOLES, SQ, null);
  close(es(got), trueEs(HOLES), 1e-6);
});

test('ES check: yellow over one limit, red over the other, exactly on a limit is fine', () => {
  const gap = (a, b) => M.esGap(a, b, 0.075, 0.25);
  assert.equal(gap(1, 1), null);
  assert.equal(gap(1.075, 1), null); // exactly on the yellow limit
  for (const g of [gap(1.08, 1), gap(1, 1.08)]) { close(g.d, 0.08, 1e-12); assert.equal(g.red, false); } // either way round
  assert.equal(gap(1.25, 1).red, false); // exactly on the red limit
  assert.equal(gap(1.26, 1).red, true);
  assert.equal(gap(10.5, 1.05).red, true); // a slipped decimal point
  assert.equal(M.esGap(1.3, 1, 0.5, 0.2).red, true); // a red limit below the yellow one still counts
  for (const blank of [null, undefined, NaN]) {
    assert.equal(gap(1.1, blank), null);
    assert.equal(gap(blank, 1.1), null);
  }
});
