// Minimal inline SVG bar chart. Negative values hang below the baseline.

import { esc, money } from "./util.js";

export function barChart(points, { height = 180 } = {}) {
  const max = Math.max(0, ...points.map((p) => p.value));
  const min = Math.min(0, ...points.map((p) => p.value));
  const span = max - min || 1;
  const barW = 36;
  const gap = 14;
  const top = 18;
  const bottom = 28;
  const plotH = height - top - bottom;
  const width = Math.max(points.length * (barW + gap) + gap, 280);
  const y = (v) => top + ((max - v) / span) * plotH;
  const zero = y(0);

  const bars = points
    .map((p, i) => {
      const x = gap + i * (barW + gap);
      const y1 = Math.min(y(p.value), zero);
      const h = Math.max(Math.abs(y(p.value) - zero), 1);
      const tone = p.value < 0 ? "neg" : "pos";
      return `
        <g>
          <title>${esc(p.label)}: ${money(p.value)}${p.note ? ` (${esc(p.note)})` : ""}</title>
          <rect class="bar ${tone}" x="${x}" y="${y1}" width="${barW}" height="${h}" rx="4"></rect>
          <text class="bar-value" x="${x + barW / 2}" y="${p.value < 0 ? y1 + h + 12 : y1 - 5}" text-anchor="middle">${esc(money(p.value).replace(/\.\d\d$/, ""))}</text>
          <text class="bar-label" x="${x + barW / 2}" y="${height - 8}" text-anchor="middle">${esc(shortMonth(p.label))}</text>
        </g>`;
    })
    .join("");

  return `<div class="chart-scroll"><svg class="chart" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Bar chart">
    <line class="axis" x1="0" x2="${width}" y1="${zero}" y2="${zero}"></line>${bars}</svg></div>`;
}

function shortMonth(label) {
  const m = /^(\d{4})-(\d{2})$/.exec(label);
  if (!m) return label;
  const name = new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString("en-GB", { month: "short" });
  return `${name} ${m[1].slice(2)}`;
}
