import { readFileSync, writeFileSync } from 'node:fs';

const summaryPath = 'coverage/coverage-summary.json';
const outputPath = 'docs/assets/coverage.svg';

let summary;
try {
  summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
} catch {
  console.error(`Missing coverage summary at ${summaryPath}. Run pnpm test:coverage first.`);
  process.exit(1);
}

const pct = Number(summary.total?.lines?.pct ?? summary.total?.statements?.pct ?? 0);
const value = `${pct.toFixed(1).replace(/\.0$/, '')}%`;
const color =
  pct >= 90
    ? '#4c1'
    : pct >= 80
      ? '#97ca00'
      : pct >= 70
        ? '#a4a61d'
        : pct >= 60
          ? '#dfb317'
          : pct >= 50
            ? '#fe7d37'
            : '#e05d44';

const label = 'coverage';
const labelWidth = 63;
const valueWidth = Math.max(38, 10 + value.length * 7);
const width = labelWidth + valueWidth;
const labelX = labelWidth / 2;
const valueX = labelWidth + valueWidth / 2;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${label}: ${value}">
  <title>${label}: ${value}</title>
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r"><rect width="${width}" height="20" rx="3"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="#555"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${color}"/>
    <rect width="${width}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelX}" y="15" fill="#010101" fill-opacity=".3">${label}</text>
    <text x="${labelX}" y="14">${label}</text>
    <text x="${valueX}" y="15" fill="#010101" fill-opacity=".3">${value}</text>
    <text x="${valueX}" y="14">${value}</text>
  </g>
</svg>
`;

writeFileSync(outputPath, svg);
console.log(`Wrote ${outputPath} (${value})`);
