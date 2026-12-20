#!/usr/bin/env node
/**
 * Generates Braid's parametric concentric spirograph SVG brand suite:
 * - packages/web/public/favicon.svg                     (bold micro-optimized tab/navbar icon)
 * - packages/web/public/brand/braid-mark.svg            (512x512 6-ring spirograph, transparent)
 * - packages/web/public/brand/braid-mark-badge.svg      (512x512 light macOS squircle app icon)
 * - packages/web/public/brand/braid-mark-badge-dark.svg (512x512 dark obsidian squircle app icon)
 * - packages/web/public/brand/braid-logo-light.svg      (430x120 horizontal lockup, light surface)
 * - packages/web/public/brand/braid-logo-dark.svg       (430x120 horizontal lockup, dark surface)
 * - packages/web/public/brand/braid-banner-light.svg    (1280x360 editorial hero banner, light)
 * - packages/web/public/brand/braid-banner-dark.svg     (1280x360 editorial hero banner, dark)
 * - docs/brand/*                                        (mirrors for GitHub README & open-source reuse)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const webPublicDir = path.join(repoRoot, 'packages', 'web', 'public');
const webBrandDir = path.join(webPublicDir, 'brand');
const docsBrandDir = path.join(repoRoot, 'docs', 'brand');

fs.mkdirSync(webBrandDir, { recursive: true });
fs.mkdirSync(docsBrandDir, { recursive: true });

function fmt(n) {
  return Number(n.toFixed(1));
}

/**
 * Generates a smooth closed SVG path for a continuous hypotrochoid rosette:
 * x = cx + (R - r) cos(t) + d cos(((R - r) / r) * t + phase)
 * y = cy + (R - r) sin(t) - d sin(((R - r) / r) * t + phase)
 */
function hypotrochoidPath({ cx, cy, R, r, d, revolutions = 1, steps = 540, phase = 0 }) {
  const k = (R - r) / r;
  const maxT = Math.PI * 2 * revolutions;
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * maxT;
    const x = cx + (R - r) * Math.cos(t) + d * Math.cos(k * t + phase);
    const y = cy + (R - r) * Math.sin(t) - d * Math.sin(k * t + phase);
    pts.push(`${i === 0 ? 'M' : 'L'}${fmt(x)},${fmt(y)}`);
  }
  return `${pts.join(' ')} Z`;
}

/**
 * Generates a pure, silky phase-shifted sinusoidal braided ribbon band
 * (smooth crossings at pinches, graceful open swells at crests).
 */
function braidedWavePaths({
  cx,
  cy,
  baseRadius,
  amplitude,
  lobes,
  strands,
  phaseSpan,
  radialSpread = 0,
  steps = 260,
}) {
  const paths = [];
  for (let s = 0; s < strands; s += 1) {
    const frac = strands === 1 ? 0 : s / (strands - 1) - 0.5;
    const phase = (s / strands) * phaseSpan;
    const rOffset = frac * radialSpread;
    const pts = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = (i / steps) * Math.PI * 2;
      const r = baseRadius + rOffset + amplitude * Math.sin(lobes * t + phase);
      const x = cx + r * Math.cos(t);
      const y = cy + r * Math.sin(t);
      pts.push(`${i === 0 ? 'M' : 'L'}${fmt(x)},${fmt(y)}`);
    }
    paths.push(`${pts.join(' ')} Z`);
  }
  return paths;
}

/**
 * Generates a dense diamond-lattice cross-woven spirograph ring.
 */
function wovenRingPaths({ cx, cy, rInner, rOuter, lobes, strands, steps = 320 }) {
  const rMid = (rInner + rOuter) / 2;
  const amp = (rOuter - rInner) / 2;
  const paths = [];
  for (let s = 0; s < strands; s += 1) {
    const phase = (s / strands) * Math.PI * 2;
    const pts = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = (i / steps) * Math.PI * 2;
      const r = rMid + amp * Math.sin(lobes * t + phase);
      const x = cx + r * Math.cos(t);
      const y = cy + r * Math.sin(t);
      pts.push(`${i === 0 ? 'M' : 'L'}${fmt(x)},${fmt(y)}`);
    }
    paths.push(`${pts.join(' ')} Z`);
  }
  return paths;
}

function buildIntricateSpirographGroups(cx = 256, cy = 256, scale = 1, variant = 'light') {
  const S = (v) => v * scale;
  const isDark = variant === 'dark';

  // Colors slightly lifted in luminance on dark surfaces so every ring glows cleanly
  const palette = isDark
    ? {
        crimson: '#ef4444',
        orange: '#f97316',
        gold: '#facc15',
        goldInner: '#fbbf24',
        emerald: '#10b981',
        emeraldDeep: '#34d399',
        sky: '#38bdf8',
        indigo: '#6366f1',
        indigoDeep: '#818cf8',
      }
    : {
        crimson: '#dc2626',
        orange: '#ea580c',
        gold: '#eab308',
        goldInner: '#f59e0b',
        emerald: '#059669',
        emeraldDeep: '#047857',
        sky: '#0284c7',
        indigo: '#1d4ed8',
        indigoDeep: '#312e81',
      };

  // Ring 1: Cobalt Indigo dense 31-petal rosette around clean open eye
  const indigoRosette1 = hypotrochoidPath({
    cx,
    cy,
    R: S(61),
    r: S(61 * (8 / 31)),
    d: S(22.5),
    revolutions: 8,
    steps: 680,
    phase: 0,
  });
  const indigoRosette2 = hypotrochoidPath({
    cx,
    cy,
    R: S(61),
    r: S(61 * (8 / 31)),
    d: S(19.2),
    revolutions: 8,
    steps: 680,
    phase: 0.19,
  });

  // Ring 2: Cerulean Sky Blue diamond cross-weave band
  const skyBand = wovenRingPaths({
    cx,
    cy,
    rInner: S(79),
    rOuter: S(114),
    lobes: 24,
    strands: 10,
    steps: 300,
  });

  // Ring 3: Lush Emerald Green pure silky 7-wave braided ribbon (hero band)
  const emeraldWavesOuter = braidedWavePaths({
    cx,
    cy,
    baseRadius: S(141),
    amplitude: S(17.5),
    lobes: 7,
    strands: 9,
    phaseSpan: Math.PI * 0.92,
    radialSpread: S(6.5),
    steps: 260,
  });
  const emeraldWavesInner = braidedWavePaths({
    cx,
    cy,
    baseRadius: S(136),
    amplitude: S(14.5),
    lobes: 7,
    strands: 4,
    phaseSpan: Math.PI * 0.65,
    radialSpread: S(3.5),
    steps: 220,
  });

  // Ring 4: Luminous Warm Gold dense woven band
  const goldBand = wovenRingPaths({
    cx,
    cy,
    rInner: S(166),
    rOuter: S(195),
    lobes: 30,
    strands: 11,
    steps: 340,
  });

  // Ring 5: Vibrant Coral Orange silky 11-wave scalloped braid
  const orangeWaves = braidedWavePaths({
    cx,
    cy,
    baseRadius: S(211),
    amplitude: S(11.5),
    lobes: 11,
    strands: 9,
    phaseSpan: Math.PI * 0.95,
    radialSpread: S(3.2),
    steps: 260,
  });

  // Ring 6: Deep Crimson Red crisp outer halo weave
  const crimsonBand = wovenRingPaths({
    cx,
    cy,
    rInner: S(227),
    rOuter: S(247),
    lobes: 38,
    strands: 11,
    steps: 380,
  });

  const renderPaths = (list, stroke, width, opacity) =>
    list
      .map(
        (d) =>
          `    <path d="${d}" stroke="${stroke}" stroke-width="${fmt(S(width))}" stroke-opacity="${opacity}"/>`,
      )
      .join('\n');

  return `  <g fill="none" stroke-linecap="round" stroke-linejoin="round">
    <!-- Ring 6: Crimson Outer Halo -->
${renderPaths(crimsonBand, palette.crimson, 1.15, isDark ? 0.8 : 0.74)}
    <!-- Ring 5: Coral Orange 11-Wave Ribbon -->
${renderPaths(orangeWaves, palette.orange, 1.2, isDark ? 0.82 : 0.76)}
    <!-- Ring 4: Warm Gold Dense Weave -->
${renderPaths(goldBand, palette.gold, 1.25, isDark ? 0.86 : 0.82)}
    <!-- Ring 3: Emerald 7-Wave Braided Ribbon -->
${renderPaths(emeraldWavesOuter, palette.emerald, 1.25, isDark ? 0.84 : 0.78)}
${renderPaths(emeraldWavesInner, palette.emeraldDeep, 1.1, isDark ? 0.56 : 0.52)}
    <!-- Ring 2: Cerulean Sky Cross-Weave -->
${renderPaths(skyBand, palette.sky, 1.15, isDark ? 0.84 : 0.78)}
    <!-- Ring 1: Cobalt Indigo Inner Rosette -->
    <path d="${indigoRosette1}" stroke="${palette.indigo}" stroke-width="${fmt(S(1.45))}" stroke-opacity="${isDark ? 0.94 : 0.9}"/>
    <path d="${indigoRosette2}" stroke="${palette.indigoDeep}" stroke-width="${fmt(S(1.2))}" stroke-opacity="${isDark ? 0.78 : 0.74}"/>
  </g>`;
}

// 1. Intricate transparent mark (512x512)
const braidMarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Braid Spirograph Mark">
${buildIntricateSpirographGroups(256, 256, 1, 'light')}
</svg>
`;

// 2. macOS / App Icon Squircle Badge — Light (512x512)
const braidMarkBadgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Braid App Icon">
  <defs>
    <radialGradient id="badgeBgLight" cx="50%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#f2f5fb"/>
    </radialGradient>
    <filter id="badgeShadowLight" x="-8%" y="-8%" width="116%" height="116%">
      <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#0f172a" flood-opacity="0.10"/>
    </filter>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="110" fill="url(#badgeBgLight)" stroke="#dce3f0" stroke-width="4" filter="url(#badgeShadowLight)"/>
${buildIntricateSpirographGroups(256, 256, 0.87, 'light')}
</svg>
`;

// 3. macOS / App Icon Squircle Badge — Dark Obsidian (512x512)
const braidMarkBadgeDarkSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512" role="img" aria-label="Braid App Icon Dark">
  <defs>
    <radialGradient id="badgeBgDark" cx="50%" cy="35%" r="72%">
      <stop offset="0%" stop-color="#192033"/>
      <stop offset="100%" stop-color="#0b0f19"/>
    </radialGradient>
    <filter id="badgeShadowDark" x="-8%" y="-8%" width="116%" height="116%">
      <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000000" flood-opacity="0.35"/>
    </filter>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="110" fill="url(#badgeBgDark)" stroke="#29344d" stroke-width="4" filter="url(#badgeShadowDark)"/>
${buildIntricateSpirographGroups(256, 256, 0.87, 'dark')}
</svg>
`;

// 4. Micro-optimized Favicon & Small UI Mark (bold high-contrast rings readable at 16px-32px)
function buildFaviconSvg() {
  const cx = 32;
  const cy = 32;

  const outerCrimson = braidedWavePaths({
    cx,
    cy,
    baseRadius: 25.0,
    amplitude: 1.5,
    lobes: 12,
    strands: 3,
    phaseSpan: Math.PI * 1.1,
    steps: 180,
  });

  const warmGoldOrange = braidedWavePaths({
    cx,
    cy,
    baseRadius: 20.1,
    amplitude: 1.7,
    lobes: 9,
    strands: 3,
    phaseSpan: Math.PI * 1.05,
    steps: 160,
  });

  const emeraldRibbon = braidedWavePaths({
    cx,
    cy,
    baseRadius: 14.9,
    amplitude: 1.9,
    lobes: 7,
    strands: 3,
    phaseSpan: Math.PI * 1.05,
    steps: 150,
  });

  const skyRing = braidedWavePaths({
    cx,
    cy,
    baseRadius: 10.2,
    amplitude: 1.3,
    lobes: 8,
    strands: 2,
    phaseSpan: Math.PI,
    steps: 130,
  });

  const indigoCore = hypotrochoidPath({
    cx,
    cy,
    R: 6.5,
    r: 6.5 * (3 / 11),
    d: 2.35,
    revolutions: 3,
    steps: 220,
    phase: 0,
  });

  const render = (list, stroke, width, opacity) =>
    list
      .map(
        (d) =>
          `    <path d="${d}" stroke="${stroke}" stroke-width="${width}" stroke-opacity="${opacity}"/>`,
      )
      .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="512" height="512" role="img" aria-label="Braid">
  <rect x="1.5" y="1.5" width="61" height="61" rx="15" fill="#ffffff" stroke="#d8e0ee" stroke-width="2"/>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round">
${render(outerCrimson, '#dc2626', 1.55, 0.92)}
${render(warmGoldOrange, '#f59e0b', 1.65, 0.94)}
${render(emeraldRibbon, '#059669', 1.65, 0.94)}
${render(skyRing, '#0284c7', 1.5, 0.94)}
    <path d="${indigoCore}" stroke="#312e81" stroke-width="1.55" stroke-opacity="0.96"/>
  </g>
</svg>
`;
}

const faviconSvg = buildFaviconSvg();

// 5. Horizontal Brand Lockups (Light & Dark, crisp 2x viewport for sharp PNG rasterization)
function buildHorizontalLogo(theme) {
  const isDark = theme === 'dark';
  const titleColor = isDark ? '#f8fafc' : '#0f172a';
  const subColor = isDark ? '#94a3b8' : '#475569';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 430 120" width="430" height="120" role="img" aria-label="Braid — Local AI Conversation Hub">
${buildIntricateSpirographGroups(60, 60, 0.222, theme)}
  <text x="134" y="64" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif" font-size="50" font-weight="800" letter-spacing="-1.8" fill="${titleColor}">Braid</text>
  <text x="136" y="92" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif" font-size="13.5" font-weight="600" letter-spacing="1.9" fill="${subColor}">LOCAL AI CONVERSATION HUB</text>
</svg>
`;
}

const logoLightSvg = buildHorizontalLogo('light');
const logoDarkSvg = buildHorizontalLogo('dark');

// 6. Editorial README & Social Banner (1280x360, Light & Dark)
function buildBannerSvg(theme) {
  const isDark = theme === 'dark';
  const bgStart = isDark ? '#0e1320' : '#ffffff';
  const bgEnd = isDark ? '#090c14' : '#f4f7fc';
  const borderColor = isDark ? '#232c42' : '#e1e7f2';
  const titleColor = isDark ? '#f8fafc' : '#0f172a';
  const subColor = isDark ? '#94a3b8' : '#475569';
  const pillBg = isDark ? '#151c2e' : '#ffffff';
  const pillBorder = isDark ? '#2a3550' : '#dbe3f0';
  const pillText = isDark ? '#cbd5e1' : '#334155';

  const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const pills = [
    { label: 'ChatGPT & Codex', color: '#059669', x: 430, y: 218, w: 162 },
    { label: 'Claude Chat & Code', color: '#ea580c', x: 604, y: 218, w: 176 },
    { label: 'Gemini Mac & CLI', color: '#0284c7', x: 792, y: 218, w: 164 },
    { label: 'Cursor', color: '#7c3aed', x: 968, y: 218, w: 94 },
    { label: 'Antigravity', color: '#4f46e5', x: 430, y: 262, w: 120 },
    { label: 'Grok Bot', color: isDark ? '#e2e8f0' : '#0f172a', x: 562, y: 262, w: 112 },
    { label: 'Claude Duet', color: '#d97757', x: 686, y: 262, w: 132 },
  ];

  const pillMarkup = pills
    .map(
      (p) => `  <g>
    <rect x="${p.x}" y="${p.y}" width="${p.w}" height="32" rx="16" fill="${pillBg}" stroke="${pillBorder}" stroke-width="1.2"/>
    <circle cx="${p.x + 15}" cy="${p.y + 16}" r="4.2" fill="${p.color}"/>
    <text x="${p.x + 26}" y="${p.y + 20.5}" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif" font-size="13" font-weight="600" fill="${pillText}">${escapeXml(p.label)}</text>
  </g>`,
    )
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 360" width="1280" height="360" role="img" aria-label="Braid — Local-First AI Conversation Hub">
  <defs>
    <linearGradient id="bannerBg_${theme}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${bgStart}"/>
      <stop offset="100%" stop-color="${bgEnd}"/>
    </linearGradient>
    <clipPath id="bannerClip_${theme}">
      <rect x="2" y="2" width="1276" height="356" rx="24"/>
    </clipPath>
  </defs>
  <rect x="2" y="2" width="1276" height="356" rx="24" fill="url(#bannerBg_${theme})" stroke="${borderColor}" stroke-width="2"/>
  <g clip-path="url(#bannerClip_${theme})">
    <!-- Subtle watermark spirograph accent on right edge -->
    <g opacity="${isDark ? '0.13' : '0.10'}">
${buildIntricateSpirographGroups(1225, 180, 0.92, theme)}
    </g>
    <!-- Primary Hero Spirograph Emblem -->
${buildIntricateSpirographGroups(220, 180, 0.56, theme)}
    <!-- Wordmark & Tagline -->
    <text x="428" y="136" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif" font-size="82" font-weight="800" letter-spacing="-3" fill="${titleColor}">Braid</text>
    <text x="431" y="182" font-family="-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif" font-size="20" font-weight="500" fill="${subColor}">One local hub to search, hand off, and debate across every AI harness.</text>
${pillMarkup}
  </g>
</svg>
`;
}

const bannerLightSvg = buildBannerSvg('light');
const bannerDarkSvg = buildBannerSvg('dark');

const outputs = [
  [path.join(webPublicDir, 'favicon.svg'), faviconSvg],
  [path.join(webBrandDir, 'braid-mark.svg'), braidMarkSvg],
  [path.join(webBrandDir, 'braid-mark-badge.svg'), braidMarkBadgeSvg],
  [path.join(webBrandDir, 'braid-mark-badge-dark.svg'), braidMarkBadgeDarkSvg],
  [path.join(webBrandDir, 'braid-logo-light.svg'), logoLightSvg],
  [path.join(webBrandDir, 'braid-logo-dark.svg'), logoDarkSvg],
  [path.join(webBrandDir, 'braid-banner-light.svg'), bannerLightSvg],
  [path.join(webBrandDir, 'braid-banner-dark.svg'), bannerDarkSvg],
  [path.join(docsBrandDir, 'favicon.svg'), faviconSvg],
  [path.join(docsBrandDir, 'braid-mark.svg'), braidMarkSvg],
  [path.join(docsBrandDir, 'braid-mark-badge.svg'), braidMarkBadgeSvg],
  [path.join(docsBrandDir, 'braid-mark-badge-dark.svg'), braidMarkBadgeDarkSvg],
  [path.join(docsBrandDir, 'braid-logo-light.svg'), logoLightSvg],
  [path.join(docsBrandDir, 'braid-logo-dark.svg'), logoDarkSvg],
  [path.join(docsBrandDir, 'braid-banner-light.svg'), bannerLightSvg],
  [path.join(docsBrandDir, 'braid-banner-dark.svg'), bannerDarkSvg],
];

for (const [filePath, content] of outputs) {
  fs.writeFileSync(filePath, content, 'utf8');
  console.log(`wrote ${path.relative(repoRoot, filePath)} (${(content.length / 1024).toFixed(1)} KB)`);
}
