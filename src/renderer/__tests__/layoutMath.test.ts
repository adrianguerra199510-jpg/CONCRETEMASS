import { describe, expect, it } from 'vitest';
import { axisTickSpace, chartHeight, clampPanelWidth, clampRect, initialWindowRect, moveRect, resizeRect } from '../ui/layoutMath';

describe('clampPanelWidth', () => {
  it('respeta el mínimo de 320 px y el máximo de 65 % de la ventana', () => {
    expect(clampPanelWidth(100, 1920)).toBe(320);
    expect(clampPanelWidth(5000, 1920)).toBe(Math.round(1920 * 0.65));
    expect(clampPanelWidth(800, 1920)).toBe(800);
  });
  it('reserva espacio al visor descontando el otro panel', () => {
    // 1366 - 360 - 320 = 686 < 0.65*1366 = 888
    expect(clampPanelWidth(5000, 1366, 360)).toBe(686);
  });
  it('el mínimo manda en ventanas muy pequeñas y se tolera NaN', () => {
    expect(clampPanelWidth(500, 500, 360)).toBe(320);
    expect(clampPanelWidth(NaN, 1920)).toBe(320);
  });
});

describe('chartHeight', () => {
  it('aspecto 16:10 acotado a [180, 420]', () => {
    expect(chartHeight(800)).toBe(420); // 800/1.6 = 500 -> 420
    expect(chartHeight(411)).toBe(257);
    expect(chartHeight(200)).toBe(180);
    expect(chartHeight(0)).toBe(180);
    expect(chartHeight(1000, 1.6)).toBe(420);
  });
});

describe('axisTickSpace', () => {
  it('más separación (menos ticks) en ancho pequeño', () => {
    expect(axisTickSpace(300, 'x')).toBeGreaterThan(axisTickSpace(800, 'x'));
    expect(axisTickSpace(500, 'x')).toBe(70);
  });
});

describe('ventanas flotantes', () => {
  it('clampRect mantiene la ventana dentro de la pantalla', () => {
    expect(clampRect({ x: -50, y: -10, w: 400, h: 300 }, 1000, 800)).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    expect(clampRect({ x: 900, y: 790, w: 400, h: 300 }, 1000, 800)).toEqual({ x: 600, y: 500, w: 400, h: 300 });
    expect(clampRect({ x: 0, y: 0, w: 5000, h: 5000 }, 1000, 800)).toEqual({ x: 0, y: 0, w: 1000, h: 800 });
  });
  it('tamaño inicial ~70 % y centrado; cascada con la cuenta de abiertas', () => {
    const r = initialWindowRect(1000, 800);
    expect(r).toEqual({ x: 150, y: 120, w: 700, h: 560 });
    expect(initialWindowRect(1000, 800, 0.7, 1).x).toBe(174);
    const c = initialWindowRect(1000, 800, 0.7, 7);
    expect(c.x + c.w).toBeLessThanOrEqual(1000);
  });
  it('moveRect no sale de la pantalla', () => {
    expect(moveRect({ x: 100, y: 100, w: 300, h: 200 }, -500, 900, 1000, 800)).toEqual({ x: 0, y: 600, w: 300, h: 200 });
  });
  it('resizeRect respeta mínimo y bordes del viewport', () => {
    const s = { x: 100, y: 100, w: 400, h: 300 };
    expect(resizeRect(s, 'se', 50, 40, 1000, 800)).toEqual({ x: 100, y: 100, w: 450, h: 340 });
    expect(resizeRect(s, 'se', 5000, 5000, 1000, 800)).toEqual({ x: 100, y: 100, w: 900, h: 700 });
    expect(resizeRect(s, 'se', -5000, -5000, 1000, 800)).toEqual({ x: 100, y: 100, w: 300, h: 200 });
    expect(resizeRect(s, 'nw', -5000, -5000, 1000, 800)).toEqual({ x: 0, y: 0, w: 500, h: 400 });
    expect(resizeRect(s, 'w', 5000, 0, 1000, 800)).toEqual({ x: 200, y: 100, w: 300, h: 300 });
  });
});
