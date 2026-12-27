import { lazy, Suspense, useState } from "react";
import CoreStudio from "./App-core";
import "./assets-workspace.css";
const AssetsWorkspace = lazy(() => import("./components/AssetsWorkspace"));

export default function App() {
  const [assets, setAssets] = useState(false);
  return <>
    <CoreStudio />
    <button className="photoshoot-assets-launcher" onClick={() => setAssets(true)}>Visual assets</button>
    {assets ? <div className="photoshoot-assets-overlay" role="dialog" aria-modal="true" aria-label="Repository visual assets">
      <Suspense fallback={<p>Loading visual asset workspace…</p>}>
        <AssetsWorkspace onClose={() => setAssets(false)} />
      </Suspense>
    </div> : null}
  </>;
}
