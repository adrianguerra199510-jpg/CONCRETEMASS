import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileDown, ListTree, Printer, RefreshCw } from 'lucide-react';
import { FloatingWindow } from '../ui/FloatingWindow';
import { A4_VIEW_CSS, approxPages, extractToc, injectHeadCss, zoomFactor, type ZoomMode } from '../ui/previewLogic';

interface Props {
  /** Genera el HTML del reporte (asíncrono; puede lanzar). */
  makeHtml: () => Promise<string>;
  /** Exporta el HTML dado a PDF (misma ruta que el botón «Generar reporte PDF»). */
  exportPdf: (html: string) => Promise<void>;
  /** Cambia cuando cambian proyecto/resultados: avisa que la vista previa está desactualizada. */
  sourceKey: unknown;
  onClose: () => void;
}

type View = 'a4' | 'flow';

/** Vista previa del reporte en una ventana flotante grande: iframe aislado (blob URL), índice, zoom, hojas A4, exportar e imprimir. */
export function ReportPreview({ makeHtml, exportPdf, sourceKey, onClose }: Props) {
  const [html, setHtml] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [genKey, setGenKey] = useState<unknown>(sourceKey);
  const [tocOpen, setTocOpen] = useState(true);
  const [zoom, setZoom] = useState<ZoomMode>(1);
  const [view, setView] = useState<View>('a4');
  const [pages, setPages] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const urlRef = useRef<string | null>(null);
  const makeRef = useRef(makeHtml);
  makeRef.current = makeHtml;
  const keyRef = useRef(sourceKey);
  keyRef.current = sourceKey;
  const alive = useRef(true);

  const generate = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await new Promise((r) => setTimeout(r, 40)); // deja pintar el indicador antes del trabajo síncrono pesado
      const h = await makeRef.current();
      if (!alive.current) return;
      const next = URL.createObjectURL(new Blob([h], { type: 'text/html' }));
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = next;
      setHtml(h);
      setUrl(next);
      setGenKey(keyRef.current);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void generate();
    return () => {
      alive.current = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current); // libera el blob al cerrar
      urlRef.current = null;
    };
  }, [generate]);

  const toc = useMemo(() => (html ? extractToc(html) : []), [html]);

  /** Aplica vista (A4 / continua) y zoom al documento del iframe. */
  const apply = useCallback(() => {
    const f = frame.current;
    const doc = f?.contentDocument;
    if (!f || !doc || !doc.body) return;
    let st = doc.getElementById('pv-view');
    if (!st) {
      st = doc.createElement('style');
      st.id = 'pv-view';
      doc.head.appendChild(st);
    }
    st.textContent = view === 'a4' ? A4_VIEW_CSS : 'body{margin:0 auto;padding:12px 16px;max-width:900px}';
    const z = view === 'a4' ? zoomFactor(zoom, wrap.current?.clientWidth ?? 800) : zoom === 'fit' ? 1 : zoom;
    (doc.documentElement.style as CSSStyleDeclaration & { zoom: string }).zoom = String(z);
    setPages(approxPages(doc.body.scrollHeight));
  }, [view, zoom]);

  useEffect(() => {
    apply();
  }, [apply]);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(apply);
    });
    ro.observe(el);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [apply]);

  const go = (id: string) => frame.current?.contentDocument?.getElementById(id)?.scrollIntoView({ block: 'start' });
  const stale = !loading && html !== null && genKey !== sourceKey;

  /** Imprime el reporte tal cual (sin la maqueta de hojas ni el zoom de la vista previa) y la restaura después. */
  const doPrint = () => {
    const w = frame.current?.contentWindow;
    const doc = frame.current?.contentDocument;
    if (!w || !doc) return;
    const st = doc.getElementById('pv-view');
    if (st) st.textContent = '';
    doc.documentElement.style.removeProperty('zoom');
    try { w.focus(); w.print(); } finally { apply(); }
  };

  const doExport = async () => {
    if (!html) return;
    setMsg(null);
    try { await exportPdf(html); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
  };

  const actions = (
    <>
      <button className="fw-tool" onClick={() => setTocOpen((o) => !o)} title="Mostrar u ocultar el índice" data-testid="pv-toc-toggle">
        <ListTree size={14} /> Índice
      </button>
      <select className="fw-tool" value={String(zoom)} onChange={(e) => setZoom(e.target.value === 'fit' ? 'fit' : (Number(e.target.value) as ZoomMode))} title="Zoom" data-testid="pv-zoom">
        <option value="0.75">75 %</option>
        <option value="1">100 %</option>
        <option value="1.25">125 %</option>
        <option value="fit">Ajustar al ancho</option>
      </select>
      <select className="fw-tool" value={view} onChange={(e) => setView(e.target.value as View)} title="Vista" data-testid="pv-view">
        <option value="a4">Páginas A4</option>
        <option value="flow">Continua</option>
      </select>
      <button className={`fw-tool${stale ? ' attn' : ''}`} onClick={() => void generate()} disabled={loading} title={stale ? 'Los datos cambiaron: regenerar la vista previa' : 'Regenerar la vista previa'} data-testid="pv-refresh">
        <RefreshCw size={14} /> Actualizar
      </button>
      <button className="fw-tool" onClick={doPrint} disabled={!html || loading} data-testid="pv-print">
        <Printer size={14} /> Imprimir
      </button>
      <button className="fw-tool" onClick={() => void doExport()} disabled={!html || loading} data-testid="pv-export">
        <FileDown size={14} /> Exportar PDF
      </button>
    </>
  );

  return (
    <FloatingWindow title="Vista previa del reporte" onClose={onClose} initialFraction={0.9} maximizable actions={actions}>
      <div className="pv" data-testid="report-preview">
        <div className="pv-main">
          {tocOpen && (
            <nav className="pv-toc" aria-label="Índice del reporte">
              {toc.length === 0 && <p className="hint" style={{ padding: '0 10px' }}>Sin secciones.</p>}
              {toc.map((t) => (
                <button key={t.id} className={`l${t.level}`} onClick={() => go(t.id)} title={t.text}>
                  {t.text}
                </button>
              ))}
            </nav>
          )}
          <div className="pv-frame-wrap" ref={wrap}>
            {url && (
              <iframe
                ref={frame}
                className="pv-frame"
                title="Vista previa del reporte"
                src={url}
                // allow-scripts: solo para el escalado de fórmulas del propio reporte; allow-same-origin: para el índice y el zoom desde la app.
                sandbox="allow-same-origin allow-scripts allow-modals"
                onLoad={() => {
                  setLoading(false);
                  apply();
                  // Con el foco dentro del iframe, Esc no llegaría a la ventana: se reenvía.
                  frame.current?.contentDocument?.addEventListener('keydown', (e) => {
                    if (e.key === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
                  });
                }}
              />
            )}
            {loading && !error && (
              <div className="pv-status" data-testid="pv-loading">
                <div className="pv-spinner" />
                <b>Generando vista previa…</b>
              </div>
            )}
            {error && (
              <div className="pv-status msg-error" role="alert" data-testid="pv-error">
                <b>No se pudo generar la vista previa</b>
                <span>{error}</span>
                <button className="btn" onClick={() => void generate()}>Reintentar</button>
              </div>
            )}
          </div>
        </div>
        <div className="pv-foot">
          <span>{pages > 0 ? `≈ ${pages} páginas A4 (aprox.)` : ''}</span>
          {stale && <span style={{ color: '#8a4b00' }}>Los datos cambiaron desde que se generó: pulse «Actualizar».</span>}
          {msg && <span className="msg-error">{msg}</span>}
        </div>
      </div>
    </FloatingWindow>
  );
}
