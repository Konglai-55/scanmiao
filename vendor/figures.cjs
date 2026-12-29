// Runs inside the offline OCR WebView. Coordinates refer to the original page.
module.exports = function findFigures({ data, width, height }, rows, faint = false) {
  // An ink stroke has strong local contrast, even on a page with a gradual shadow.
  // Use a small grid with an empty rim so touching strokes stay connected.
  const step = Math.max(2, Math.round(Math.max(width, height) / 540));
  const w = Math.ceil(width / step) + 2;
  const h = Math.ceil(height / step) + 2;
  const ink = new Uint8Array(w * h);
  for (let y = 0, j = 1; y < height; y += step, j++) {
    const bottom = Math.min(y + step + 1, height);
    for (let x = 0, i = 1; x < width; x += step, i++) {
      const right = Math.min(x + step + 1, width);
      let lo = 1020, hi = 0;
      for (let v = y; v < bottom; v++) {
        let p = (v * width + x) * 4;
        for (let u = x; u < right; u++, p += 4) {
          const l = data[p] + 2 * data[p + 1] + data[p + 2];
          lo = Math.min(lo, l);
          hi = Math.max(hi, l);
        }
      }
      if (hi - lo > (faint ? 96 : 180)) ink[j * w + i] = 1;
    }
  }

  // Follow woven texture from the outer edge towards the sheet. Unlike pen
  // strokes, cloth has many small contrasts but few sharp dark/light steps.
  const rim = [];
  if (!faint && rows.length && Math.min(w, h) > 50) {
    for (const [start, across, down, length, depth] of [
      [0, 1, w, w, h], [w - 1, w, -1, h, w],
      [(h - 1) * w, 1, -w, w, h], [0, w, 1, h, w],
    ]) {
      const sample = (a, b) => {
        const k = start + a * across + b * down;
        return data[4 * ((k % w - 1) * step + (Math.floor(k / w) - 1) * step * width) + 1];
      };
      let n = 0, texture = 0, strong = 0, dark = 0;
      for (let a = 2; a < length - 2; a++) for (let b = 2; b < depth * .05; b++) {
        const l = sample(a, b), d = Math.abs(l - sample(a + 1, b));
        if (d > 14) texture++;
        if (d > 75) strong++;
        if (l < 100) dark++;
        n++;
      }
      if (texture < n * .24 || strong > n * .01 || dark > n * .45) continue;
      const edge = new Uint16Array(length);
      for (let a = 3; a < length - 4; a += 6) {
        for (let b = 1; b < depth * .30; b += 6) {
          let busy = 0;
          for (let v = b; v < b + 6; v++) for (let u = a - 2; u <= a + 3; u++)
            if (Math.abs(sample(u, v) - sample(u + 1, v)) > 12) busy++;
          if (busy < 5) break;
          edge.fill(b + 9, a - 2, a + 4);
        }
      }
      rim.push({start, across, down, edge});
    }
  }

  // Mask OCR text for detection only. Labels inside the drawing survive in the crop.
  for (const line of rows) {
    for (const [x0, y0, x1, y1] of line) {
      const left = Math.floor(x0 * width / step) + 1;
      const right = Math.ceil(x1 * width / step) + 1;
      for (let y = Math.floor(y0 * height / step) + 1; y <= Math.ceil(y1 * height / step); y++)
        ink.fill(0, y * w + left, y * w + right);
    }
  }

  const queue = new Int32Array(ink.length);
  const neighbors = [-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1];
  const figures = [], small = [];
  for (let start = w; start < ink.length; start++) {
    if (!ink[start]) continue;
    queue[0] = start;
    ink[start] = 0;
    let count = 1, left = w, right = 0, top = Math.floor(start / w), bottom = 0;
    for (let i = 0; i < count; i++) {
      const p = queue[i];
      left = Math.min(left, p % w);
      right = Math.max(right, p % w);
      bottom = Math.max(bottom, Math.floor(p / w));
      for (const offset of neighbors) {
        const q = p + offset;
        if (!ink[q]) continue;
        ink[q] = 0;
        queue[count++] = q;
      }
    }

    const dx = right - left + 1, dy = bottom - top + 1;
    const area = dx * dy;
    if (Math.min(dx, dy) < 20 || Math.max(dx, dy) > (rows.length ? 3 : 2) * Math.min(dx, dy) ||
        area < w * h * 0.005 || area > w * h * 0.6 || count > area * 0.55) continue;

    // Straight rules and rectangular table cells produce almost only full spans.
    const xs = new Uint16Array(dx), ys = new Uint16Array(dy);
    for (let i = 0; i < count; i++) {
      xs[queue[i] % w - left]++;
      ys[Math.floor(queue[i] / w) - top]++;
    }
    const rules = (spans, length) => {
      let n = 0;
      for (let i = 0; i < spans.length; i++)
        if (spans[i] >= length * 0.7 && (!i || spans[i - 1] < length * 0.7)) n++;
      return n;
    };
    if (rules(xs, dy) >= 3 && rules(ys, dx) >= 3) continue;
    let free = 0;
    for (let i = 0; i < count; i++) {
      const x = queue[i] % w - left, y = Math.floor(queue[i] / w) - top;
      if (xs[x] < dy * 0.7 && ys[y] < dx * 0.7) free++;
    }
    if (free < count * 0.25) continue;

    // A line box can cover the top of an illustration directly under a heading.
    const underText = rows.some(line => line.some(([a, , b, y]) =>
      a * width < left * step && b * width > right * step &&
      Math.abs((top - 1) * step - y * height) <= step));
    const box = [
      Math.max(0, (left - 2) * step / width),
      Math.max(0, (top - 2) * step / height - (underText ? 0.01 : 0)),
      Math.min(1, (right + 1) * step / width),
      Math.min(1, (bottom + 1) * step / height),
    ];

    // Most of a drawing's connected strokes have to be on the page.
    if (rim.some(({start, across, down, edge}) => {
      let outside = 0;
      for (let i = 0; i < count; i++) {
        const q = queue[i], a = across === 1 ? q % w : Math.floor(q / w);
        if ((q - start - a * across) / down < edge[a]) outside++;
      }
      return outside > count * .65;
    })) continue;

    // A spine is a long dark/light transition towards the inner paper,
    // continuing well past a narrow, sparse candidate. A rule or caption
    // that stops at the drawing border does not meet this requirement.
    if (rows.length && (left < w * .1 || right > w * .9) && dy > 1.6 * dx && count < area * .08) {
      const sign = left < w * .1 ? 1 : -1;
      const end = Math.min(h - 2, bottom + Math.round(dy * .5));
      let on = 0, beyond = 0;
      for (let j = top; j <= end; j++) {
        for (let i = Math.max(3, left); i <= Math.min(w - 5, right); i++) {
          const k = 4 * ((j - 1) * step * width + (i - 1) * step) + 1, d = step * 8 * sign;
          if (data[k + d] > 145 && data[k + d] - data[k - d] > 22) {
            if (j <= bottom) on++;
            else beyond++;
            break;
          }
        }
      }
      if (on > dy * .85 && beyond > dy * .4) continue;
    }

    const figure = { box };
    if(area < w*h*.014) {
      // Keep only interior, non-text contours corroborated by a neighbour.
      if(box[0]>.06 && box[2]<.94 && box[1]>.04 && box[3]<.96 && free>count*.45 &&
          count<area*.36 && !rows.some(row=>row.some(([l,t,r,b])=>
            Math.min(r,box[2])>Math.max(l,box[0]) && Math.min(b,box[3])>Math.max(t,box[1]))))
        small.push(figure);
      continue;
    }
    // When a heading touches a sloping frame, trimming a rectangle would cut
    // off one corner. Only mask above a continuous line between two long sides.
    const side = span => span >= dy * 0.6;
    const margin = Math.ceil(dx / 10);
    const upright = xs.subarray(0, margin).some(side) && xs.subarray(-margin).some(side);
    // Slanted sides move between columns. Require both margins in the same
    // rows and a stronger top line before accepting a tilted frame.
    let paired = 0;
    if (underText && !upright) {
      const sides = new Uint8Array(dy);
      for (let i = 0; i < count; i++) {
        const x = queue[i] % w - left, y = Math.floor(queue[i] / w) - top;
        if (x < margin) sides[y] |= 1;
        if (x >= dx - margin) sides[y] |= 2;
      }
      for (const bits of sides) if (bits === 3) paired++;
    }
    if (underText && (upright || paired > dy * .85)) {
      const x0 = box[0] * width, span = (box[2] - box[0]) * width;
      const y0 = box[1] * height, limit = (top - 1) * step - y0;
      const samples = Math.min(96, dx), slope = Math.floor(span * 0.06);
      let best = 0;
      for (let a = 0; a < limit; a++) {
        for (let b = Math.max(0, a - slope); b < limit && b <= a + slope; b++) {
          let hits = 0, score = 0;
          for (let i = 0; i < samples; i++) {
            const u = 0.06 + 0.88 * i / (samples - 1);
            const x = Math.round(x0 + span * u), y = Math.round(y0 + a + (b - a) * u);
            const p = (y * width + x) * 4 + 1;
            const contrast = data[p + 2 * step * width * 4] - data[p];
            if (contrast > 24) hits++;
            score += Math.min(72, Math.max(0, contrast));
          }
          if (hits > samples * (upright ? .8 : .9) && score > best) {
            best = score;
            const cropHeight = (box[3] - box[1]) * height;
            const pad = hits > samples * .95 ? 1 : Math.round(step * .7);
            figure.topEdge = [Math.max(0, a - pad) / cropHeight, Math.max(0, b - pad) / cropHeight];
          }
        }
      }
    }
    // The flood fill visits outer contours first. Don't export a nested shape twice.
    if (!figures.some(({ box: [a, b, c, d] }) =>
      a <= box[0] && b <= box[1] && c >= box[2] && d >= box[3])) figures.push(figure);
  }
  for (const f of small) {
    const [l,t,r,b]=f.box;
    const peer=[...small,...figures].find(({box:[x,y,u,v]})=>
      Math.min(b,v)-Math.max(t,y)>.68*Math.max(b-t,v-y) &&
      Math.max(l-u,x-r)>.002 && Math.max(l-u,x-r)<.065 &&
      Math.min(r-l,u-x)>.48*Math.max(r-l,u-x));
    if(peer && !figures.some(({box:[x,y,u,v]})=>x<=l && u>=r && y<=t && v>=b)) {
      peer.cluster=f.cluster=peer.cluster || f.cluster || [Math.min(l,peer.box[0]),Math.min(t,peer.box[1])];
      figures.push(f);
    }
  }
  // Faint pencil outlines can detach from the dark centre of a labelled drawing.
  // Only grow confirmed drawings, keeping the page binding out of the second pass.
  if (!faint && figures.length && rows.length) {
    const fields = rows.flat();
    const seeds = figures.filter(({box:[l,t,r,b],topEdge}) =>
      !topEdge && (r - l) * (b - t) < .13 && l > .02 && r < .98);
    if (seeds.length && (fields.filter(([l,,r]) => r - l < .15).length >= 4 || fields.length >= 10)) {
      const margin = Math.max(0, Math.min(.06, ...fields.map(box => box[0])) - .006);
      const soft = findFigures({ data, width, height }, [...rows, [[0,0,margin,1]]], true);
      for (const f of seeds) {
        const [l,t,r,b] = f.box;
        const match = soft.find(({box:[x,y,u,v]}) =>
          x <= l + .015 && y <= t + .015 && u >= r - .015 && v >= b - .015 &&
          u - x < 2.5 * (r - l) && v - y < 1.8 * (b - t) &&
          (u - x) * (v - y) > 1.06 * (r - l) * (b - t));
        if (!match || figures.some(other=>other!==f &&
          (other.box[2]<l || other.box[0]>r || other.box[3]<t || other.box[1]>b) &&
          other.box[0]>=match.box[0] &&
          other.box[1]>=match.box[1] && other.box[2]<=match.box[2] && other.box[3]<=match.box[3])) continue;
        const [x,y,u,v] = match.box;
        const pad = 2 * step / width;
        f.box = [Math.max(0, Math.min(x,l)-pad), Math.min(y,t), Math.min(1, Math.max(u,r)+pad), Math.max(v,b)];
        f.pencil = true;
      }
    }
  }
  // A recovered contour may already contain a smaller fragment.
  return figures.filter((f,i) => !figures.some((o,j) => i!==j && o.pencil &&
    f.box.every((p,k) => k<2 ? p>=o.box[k] : p<=o.box[k]) &&
    (j<i || o.box.some((p,k)=>p!==f.box[k]))));
};
