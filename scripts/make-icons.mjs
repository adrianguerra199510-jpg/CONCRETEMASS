// Genera el logo (SVG), los PNG multi-tamaño y build/icon.ico a partir de la definición vectorial de este archivo.
// Uso: node scripts/make-icons.mjs   (requiere playwright con chromium)
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const BLUE = '#1f4e79';

const defs = (id) => `
  <linearGradient id="${id}top" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eef1f4"/><stop offset="1" stop-color="#c9d0d7"/></linearGradient>
  <linearGradient id="${id}left" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a9b2bb"/><stop offset="1" stop-color="#7d8892"/></linearGradient>
  <radialGradient id="${id}heat" cx="0.5" cy="0.5" r="0.62">
    <stop offset="0" stop-color="#d62828"/><stop offset="0.28" stop-color="#f77f00"/>
    <stop offset="0.5" stop-color="#fcd34d"/><stop offset="0.75" stop-color="#4fa3d1"/><stop offset="1" stop-color="#1f4e79"/>
  </radialGradient>
  <clipPath id="${id}cl"><rect width="86" height="100"/></clipPath>`;

/** Símbolo detallado (viewBox 0 0 256 256): bloque isométrico, cara izquierda con serpentín, cara derecha con isotermas. */
function symbolFull(id = 'f') {
  return `<defs>${defs(id)}</defs>
  <g stroke-linejoin="round">
    <polygon points="128,28 214,78 128,128 42,78" fill="url(#${id}top)" stroke="#6b7680" stroke-width="2"/>
    <polygon points="42,78 128,128 128,228 42,178" fill="url(#${id}left)" stroke="#5b6670" stroke-width="2"/>
    <polygon points="128,128 214,78 214,178 128,228" fill="url(#${id}heat)" stroke="#5b6670" stroke-width="2" opacity="0"/>
    <g transform="matrix(1 -0.5814 0 1 128 128)"><g clip-path="url(#${id}cl)">
      <rect width="86" height="100" fill="url(#${id}heat)"/>
      <g fill="none" stroke="#fff" stroke-opacity="0.75" stroke-width="1.6">
        <ellipse cx="43" cy="50" rx="13" ry="15"/><ellipse cx="43" cy="50" rx="26" ry="30"/><ellipse cx="43" cy="50" rx="39" ry="45"/>
      </g>
    </g></g>
    <polygon points="128,128 214,78 214,178 128,228" fill="none" stroke="#5b6670" stroke-width="2"/>
    <!-- serpentín de enfriamiento en la cara izquierda -->
    <g transform="matrix(1 0.5814 0 1 42 78)" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M0 16 H58 a11 11 0 0 1 0 22 H24 a11 11 0 0 0 0 22 H58 a11 11 0 0 1 0 22 H0" stroke="#0e2f4d" stroke-width="10" transform="translate(8 4)"/>
      <path d="M0 16 H58 a11 11 0 0 1 0 22 H24 a11 11 0 0 0 0 22 H58 a11 11 0 0 1 0 22 H0" stroke="#2f7fc1" stroke-width="7" transform="translate(8 4)"/>
      <path d="M0 14.5 H58 a11 11 0 0 1 3 .5" stroke="#9fd0f0" stroke-width="2" transform="translate(8 4)"/>
    </g>
  </g>`;
}

/** Símbolo simplificado para 16-32 px: sin isolíneas finas, trazos gruesos. */
function symbolSmall(id = 's') {
  return `<defs>
  <radialGradient id="${id}heat" cx="0.5" cy="0.5" r="0.62">
    <stop offset="0" stop-color="#d62828"/><stop offset="0.35" stop-color="#f77f00"/><stop offset="0.6" stop-color="#fcd34d"/><stop offset="1" stop-color="#3b8fd0"/>
  </radialGradient><clipPath id="${id}cl"><rect width="86" height="100"/></clipPath></defs>
  <g stroke-linejoin="round" stroke="#0e2f4d" stroke-width="6">
    <polygon points="128,22 220,75 128,128 36,75" fill="#eef1f4"/>
    <polygon points="36,75 128,128 128,234 36,181" fill="#98a3ad"/>
    <g transform="matrix(1 -0.5814 0 1 128 128)"><rect width="92" height="106" fill="url(#${id}heat)" stroke="none" transform="scale(1)"/></g>
    <polygon points="128,128 220,75 220,181 128,234" fill="none"/>
    <g transform="matrix(1.07 0.62 0 1.06 36 75)" fill="none" stroke-linecap="round">
      <path d="M0 22 H56 a12 12 0 0 1 0 26 H20 a12 12 0 0 0 0 26" stroke="#0e2f4d" stroke-width="17"/>
      <path d="M0 22 H56 a12 12 0 0 1 0 26 H20 a12 12 0 0 0 0 26" stroke="#4aa3e6" stroke-width="9"/>
    </g>
  </g>`;
}

const iconSvg = (small) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect width="256" height="256" rx="48" fill="${small ? '#1f4e79' : 'url(#bg)'}"/>
  ${small ? '' : `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a6aa5"/><stop offset="1" stop-color="#14385a"/></linearGradient></defs>`}
  <g transform="translate(24 24) scale(0.8125)">${small ? symbolSmall() : symbolFull()}</g>
</svg>
`;

const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 940 260" width="940" height="260">
  <rect width="940" height="260" fill="#ffffff"/>
  <g transform="translate(10 2) scale(0.98)">${symbolFull('l')}</g>
  <g font-family="'Segoe UI','Helvetica Neue',Arial,sans-serif">
    <text x="275" y="140" font-size="70" font-weight="800" letter-spacing="2"><tspan fill="${BLUE}">CONCRETE</tspan><tspan fill="#e8590c">MASS</tspan></text>
    <rect x="278" y="160" width="600" height="4" rx="2" fill="#c9d0d7"/>
    <text x="278" y="200" font-size="30" fill="#52606d" letter-spacing="1">Análisis térmico de concreto masivo</text>
  </g>
</svg>
`;

const faviconSvg = iconSvg(true);

mkdirSync('build/icons', { recursive: true });
mkdirSync('public', { recursive: true });
writeFileSync('build/icon.svg', iconSvg(false));
writeFileSync('build/icon-small.svg', iconSvg(true));
writeFileSync('build/logo.svg', logoSvg);
writeFileSync('public/favicon.svg', faviconSvg);
// Símbolo sin fondo para la barra superior de la app.
writeFileSync('src/renderer/icons/logo-mark.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">${symbolFull('m')}</svg>\n`);

const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const { chromium } = require('playwright');
const browser = await chromium.launch();
const page = await browser.newPage();
const pngs = {};
for (const s of SIZES) {
  const file = s <= 32 ? 'build/icon-small.svg' : 'build/icon.svg';
  const svg = (await import('node:fs')).readFileSync(file, 'utf8');
  await page.setViewportSize({ width: s, height: s });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('width="256" height="256"', `width="${s}" height="${s}"`)}</body></html>`);
  const buf = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: s, height: s } });
  writeFileSync(`build/icons/${s}x${s}.png`, buf);
  pngs[s] = buf;
}
// Logo completo
await page.setViewportSize({ width: 940, height: 260 });
await page.setContent(`<html><body style="margin:0">${logoSvg}</body></html>`);
writeFileSync('build/logo.png', await page.screenshot());
await browser.close();

// Contenedor ICO con PNG embebidos (16-256).
const ico = [16, 24, 32, 48, 64, 128, 256];
const head = Buffer.alloc(6);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(ico.length, 4);
let offset = 6 + 16 * ico.length;
const dirs = [], datas = [];
for (const s of ico) {
  const d = Buffer.alloc(16);
  d.writeUInt8(s === 256 ? 0 : s, 0); d.writeUInt8(s === 256 ? 0 : s, 1);
  d.writeUInt16LE(1, 4); d.writeUInt16LE(32, 6);
  d.writeUInt32LE(pngs[s].length, 8); d.writeUInt32LE(offset, 12);
  offset += pngs[s].length; dirs.push(d); datas.push(pngs[s]);
}
writeFileSync('build/icon.ico', Buffer.concat([head, ...dirs, ...datas]));
console.log('icons ok');
