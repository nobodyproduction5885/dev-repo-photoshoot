import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Check,
  CircleAlert,
  Copy,
  Cpu,
  Database,
  KeyRound,
  MonitorCog,
  RefreshCw,
  TerminalSquare
} from "lucide-react";
import { api, type DoctorReport } from "../api";

export function SettingsView({
  workspaceFile,
  runsDirectory,
  version,
  apiTokenEnabled
}: {
  workspaceFile: string;
  runsDirectory: string;
  version: string;
  apiTokenEnabled: boolean;
}) {
  const [doctor, setDoctor] = useState<DoctorReport>();
  const [loading, setLoading] = useState(false);
  const [token, setToken] = useState(() => localStorage.getItem("photoshoot.apiToken") ?? "");

  const refresh = async (): Promise<void> => {
    setLoading(true);
    try {
      setDoctor(await api.doctor());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  const saveToken = (): void => {
    if (token.trim()) localStorage.setItem("photoshoot.apiToken", token.trim());
    else localStorage.removeItem("photoshoot.apiToken");
    window.location.reload();
  };

  return (
    <section className="settings-view">
      <header className="view-header">
        <div>
          <span className="section-kicker">Runtime</span>
          <h2>Local capture environment</h2>
          <p>Repo Photoshoot operates on loopback by default and launches isolated Chromium sessions for web targets.</p>
        </div>
        <button type="button" className="secondary-button" onClick={refresh} disabled={loading}>
          <RefreshCw size={15} className={loading ? "spin" : ""} />
          Recheck
        </button>
      </header>

      <div className="settings-grid">
        <section className="settings-section settings-section--runtime">
          <header><MonitorCog size={17} /><span>Runtime health</span></header>
          <div className="health-list">
            <HealthRow
              icon={Cpu}
              label="Node runtime"
              value={doctor?.node ?? "Checking…"}
              passed={Boolean(doctor?.node)}
            />
            <HealthRow
              icon={TerminalSquare}
              label="Capture browser"
              value={doctor?.chromiumInstalled ? "Chromium installed" : doctor ? "Chromium missing" : "Checking…"}
              passed={Boolean(doctor?.chromiumInstalled)}
            />
            <HealthRow
              icon={Database}
              label="Registered projects"
              value={doctor ? String(doctor.projectCount) : "—"}
              passed={Boolean(doctor && doctor.projectCount > 0)}
            />
            <HealthRow
              icon={MonitorCog}
              label="Host platform"
              value={doctor ? `${doctor.platform} / ${doctor.architecture}` : "Checking…"}
              passed={Boolean(doctor)}
            />
          </div>
          {!doctor?.chromiumInstalled && doctor ? (
            <div className="settings-warning">
              <CircleAlert size={16} />
              <div>
                <strong>Chromium is not installed</strong>
                <p>Run <code>npm run setup:browsers</code> before taking screenshots.</p>
              </div>
            </div>
          ) : null}
        </section>

        <section className="settings-section">
          <header><Database size={17} /><span>Storage</span></header>
          <PathRow label="Workspace registry" value={workspaceFile} />
          <PathRow label="Run artifacts" value={runsDirectory} />
          <PathRow label="Studio version" value={version} />
        </section>

        <section className="settings-section">
          <header><KeyRound size={17} /><span>Local API token</span></header>
          <p className="settings-copy">
            Token enforcement is {apiTokenEnabled ? "enabled by the server" : "currently disabled"}.
            Store the same token here when the server was launched with <code>PHOTOSHOOT_API_TOKEN</code>.
          </p>
          <label className="token-field">
            <input
              type="password"
              value={token}
              placeholder="Optional bearer token"
              onChange={(event) => setToken(event.target.value)}
            />
            <button type="button" onClick={saveToken}>Save</button>
          </label>
        </section>

        <section className="settings-section">
          <header><TerminalSquare size={17} /><span>Agent entry points</span></header>
          <div className="command-row">
            <code>npm run photoshoot -- run -p demo-dashboard -s dashboard-hero</code>
            <button type="button" onClick={() => navigator.clipboard.writeText("npm run photoshoot -- run -p demo-dashboard -s dashboard-hero")}><Copy size={14} /></button>
          </div>
          <div className="command-row">
            <code>npm run mcp</code>
            <button type="button" onClick={() => navigator.clipboard.writeText("npm run mcp")}><Copy size={14} /></button>
          </div>
        </section>
      </div>
    </section>
  );
}

function HealthRow({
  icon: Icon,
  label,
  value,
  passed
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  passed: boolean;
}) {
  return (
    <div className="health-row">
      <span className="health-row__icon"><Icon size={15} /></span>
      <span><strong>{label}</strong><small>{value}</small></span>
      <i className={passed ? "is-passed" : "is-pending"}>{passed ? <Check size={12} /> : "…"}</i>
    </div>
  );
}

function PathRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="path-row">
      <span>{label}</span>
      <code title={value}>{value}</code>
      <button type="button" onClick={() => navigator.clipboard.writeText(value)}><Copy size={13} /></button>
    </div>
  );
}
