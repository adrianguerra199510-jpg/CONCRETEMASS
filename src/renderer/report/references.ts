/**
 * Mapeo de referencias internas ("ARQUITECTURA x.y") a la norma o fuente real, para que el reporte no cite documentos internos.
 */
const MAP: Record<string, string> = {
  '3.1': 'Incropera & DeWitt; Patankar (1980)',
  '3.2': 'Schindler & Folliard (2005)',
  '3.3': 'ACI 207.1R; ACI 207.4R',
  '3.3b': 'ACI 207.1R; ACI 207.4R',
  '3.4': 'ACI 207.4R; Incropera & DeWitt',
  '3.8': 'ACI 207.1R §4',
  '3.9': 'ACI 207.1R; ACI 301 §5.3.2.6',
  '3.11': 'Zienkiewicz & Taylor; JCI (2016)',
  '3.12': 'fib Model Code 2010 §5.1.9.4',
  '3.13': 'CIRIA C660; EN 1992-1-1 §7.3',
};
const OWN = 'Método propio (ver Anexo Metodología)';

/** Sustituye cada referencia "ARQUITECTURA x.y[...]" por la fuente real; elimina duplicados y vacíos. */
export function mapReference(ref: string): string {
  const out: string[] = [];
  const push = (t: string) => {
    for (const p of t.split(';')) {
      const x = p.trim();
      if (x && !out.includes(x)) out.push(x);
    }
  };
  for (const tok of ref.split(';')) {
    const m = /^\s*ARQUITECTURA\s+(\d+\.\d+[a-z]?)/.exec(tok);
    if (!m) push(tok);
    else push(MAP[m[1]] ?? OWN);
  }
  return out.join('; ').replace(/ARQUITECTURA[^;]*/g, OWN);
}
