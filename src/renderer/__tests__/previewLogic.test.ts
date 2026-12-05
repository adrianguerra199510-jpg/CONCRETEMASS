import { describe, expect, it } from 'vitest';
import { A4_CONTENT_HEIGHT_PX, A4_WIDTH_PX, approxPages, extractToc, injectHeadCss, zoomFactor } from '../ui/previewLogic';

describe('extractToc', () => {
  it('extrae h2/h3 con id, sin etiquetas ni entidades, en orden', () => {
    const html = `<h1>Título</h1><h2 id="sec-1" class="pagebreak">1. Datos &amp; <b>entrada</b></h2><p>x</p>
<h3 id="sec-2">1.1 Geometría</h3><h3>sin id</h3><h2 id="sec-3">2. Memoria</h2>`;
    expect(extractToc(html)).toEqual([
      { level: 2, id: 'sec-1', text: '1. Datos & entrada' },
      { level: 3, id: 'sec-2', text: '1.1 Geometría' },
      { level: 2, id: 'sec-3', text: '2. Memoria' },
    ]);
  });
  it('HTML vacío -> índice vacío', () => expect(extractToc('')).toEqual([]));
});

describe('zoomFactor', () => {
  it('valores fijos', () => {
    expect(zoomFactor(0.75, 1000)).toBe(0.75);
    expect(zoomFactor(1.25, 1000)).toBe(1.25);
  });
  it('ajustar al ancho: (disponible − 40)/794 acotado', () => {
    expect(zoomFactor('fit', 800)).toBeCloseTo((800 - 40) / A4_WIDTH_PX, 2);
    expect(zoomFactor('fit', 100)).toBe(0.25);
    expect(zoomFactor('fit', 5000)).toBe(1.25);
    expect(zoomFactor('fit', 0)).toBe(1);
  });
  it('A4 = 793.7 px de ancho', () => expect(A4_WIDTH_PX).toBeCloseTo(793.7, 1));
});

describe('approxPages', () => {
  it('cuenta hojas por altura útil', () => {
    expect(approxPages(0)).toBe(1);
    expect(approxPages(A4_CONTENT_HEIGHT_PX)).toBe(1);
    expect(approxPages(A4_CONTENT_HEIGHT_PX + 1)).toBe(2);
    expect(approxPages(A4_CONTENT_HEIGHT_PX * 10)).toBe(10);
  });
});

describe('injectHeadCss', () => {
  it('inserta antes de </head>', () => {
    expect(injectHeadCss('<head><title>a</title></head><body></body>', 'b{}')).toBe('<head><title>a</title><style id="pv-extra">b{}</style></head><body></body>');
  });
});
