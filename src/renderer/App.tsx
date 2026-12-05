export default function App() {
  return (
    <div className="app">
      <header className="topbar">CONCRETEMASS — Análisis térmico de concreto masivo</header>
      <div className="body">
        <aside className="panel panel-left">
          <h2>Datos de entrada</h2>
        </aside>
        <main id="viewer-root" />
        <aside className="panel panel-right">
          <h2>Resultados</h2>
        </aside>
      </div>
    </div>
  );
}
