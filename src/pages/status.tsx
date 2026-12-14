import { useCallback, useEffect, useState, type FormEvent } from "react";
import { LogOut, RefreshCw } from "lucide-react";
import { chainIconFor } from "../lib/chain-icons";

type Level = "operational" | "degraded" | "outage";
type Component = { key: string; name: string; status: Level; detail: string };
type ChainStatus = {
  chainId: number; name: string; native: string; status: Level; rpc: Level; blocksBehind: number | null; queuedEvents: number | null;
  confirmations: number; shieldEstimate: string | null; shield: "active" | "paused"; registration: "active" | "paused";
  latestBlock?: number | null; nextBlock?: number | null; blockTimeSeconds?: number | null; error?: string | null; failingSince?: string | null;
};
type IncidentUpdate = { state: string; message: string; createdAt: string };
type Incident = { id: number; title: string; impact: "minor" | "major" | "critical"; state: string; createdAt: string; updatedAt: string; resolvedAt: string | null; updates: IncidentUpdate[] };
type PublicStatus = { overall: Level; components: Component[]; chains: ChainStatus[]; checkedAt: string; incidents: Incident[]; incidentsAvailable?: boolean; error?: string };
const LEVEL_TEXT: Record<Level, string> = { operational: "Operational", degraded: "Degraded", outage: "Outage" };
const OVERALL_TEXT: Record<Level, string> = { operational: "All systems operational", degraded: "Some systems are degraded", outage: "Service disruption" };
const STATE_TEXT: Record<string, string> = { investigating: "Investigating", identified: "Identified", monitoring: "Monitoring", resolved: "Resolved" };

const when = (iso: string) => `${new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" })} UTC`;
const short = (value: string | null | undefined) => (value ? `${value.slice(0, 6)}…${value.slice(-4)}` : "—");

function useTheme() {
  const [theme] = useState<"light" | "dark">(() => {
    try {
      return window.localStorage.getItem("arithmos.bridge.theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  return theme;
}

function Shell({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  const theme = useTheme();
  return (
    <div className={`bridge-page bridge-demo bridge-readonly status-page${theme === "light" ? " light-theme" : ""}`}>
      <header className="bridge-app-header">
        <a className="bridge-brand-link" href="/">
          <img src="/arithmos-logo.png" alt="Arithmos logo" />
          <div className="bridge-app-wordmark"><strong>{title}</strong></div>
        </a>
        <div className="bridge-header-right">{right}<a className="status-back" href="/">Open Arithmos Markets</a></div>
      </header>
      <main className="status-main">{children}</main>
    </div>
  );
}

function Dot({ level }: { level: Level }) {
  return <span className={`status-dot-${level}`} aria-hidden="true" />;
}

function ChainLogo({ chainId, name }: { chainId: number; name: string }) {
  const icon = chainIconFor(chainId, name);
  const [failed, setFailed] = useState(false);
  return <span className="chains-row-logo" aria-hidden="true">{icon && !failed ? <img src={icon} alt="" onError={() => setFailed(true)} /> : <span>{name.charAt(0)}</span>}</span>;
}

function Overview({ status }: { status: PublicStatus }) {
  return (
    <>
      <section className={`bridge-panel status-banner status-banner-${status.overall}`} role="status">
        <Dot level={status.overall} />
        <div>
          <strong>{OVERALL_TEXT[status.overall]}</strong>
          <span>Checked {when(status.checkedAt)} · refreshes every 30 seconds</span>
        </div>
      </section>

      <Incidents incidents={status.incidents} />

      <section className="bridge-panel status-section">
        <h2>Services</h2>
        <ul className="status-list">
          {status.components.map((item) => (
            <li key={item.key}>
              <div><strong>{item.name}</strong><span>{item.detail}</span></div>
              <span className={`status-pill status-pill-${item.status}`}><Dot level={item.status} />{LEVEL_TEXT[item.status]}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="bridge-panel status-section">
        <h2>Source chains</h2>
        <p className="status-note">Shield times include the confirmations each chain needs before Arithmos credits a deposit.</p>
        <ul className="status-list">
          {status.chains.map((chain) => (
            <li key={chain.chainId} className="status-chain">
              <div className="status-chain-name"><ChainLogo chainId={chain.chainId} name={chain.name} /><div><strong>{chain.name}</strong>
                <span>
                  {chain.shield === "active" ? `Shield ${chain.shieldEstimate ?? ""}`.trim() : "Shield paused"}
                  {" · "}{chain.confirmations} confirmations
                  {" · "}{chain.registration === "active" ? "Market registration open" : "Market registration paused"}
                  {chain.blocksBehind !== null ? ` · ${chain.blocksBehind === 0 ? "In sync" : `${chain.blocksBehind.toLocaleString("en-US")} blocks behind`}` : ""}
                  {chain.queuedEvents ? ` · ${chain.queuedEvents} queued` : ""}
                </span>
              </div></div>
              <span className={`status-pill status-pill-${chain.status}`}><Dot level={chain.status} />{LEVEL_TEXT[chain.status]}</span>
            </li>
          ))}
          {!status.chains.length && <li><span>No source chain data is available right now.</span></li>}
        </ul>
      </section>
    </>
  );
}

function Incidents({ incidents }: { incidents: Incident[] }) {
  const open = incidents.filter((item) => !item.resolvedAt);
  const past = incidents.filter((item) => item.resolvedAt);
  return (
    <section className="bridge-panel status-section">
      <h2>Incidents</h2>
      {!incidents.length && <p className="status-note">No incidents in the last 14 days.</p>}
      {[...open, ...past].map((incident) => (
        <article key={incident.id} className={`status-incident status-incident-${incident.resolvedAt ? "resolved" : incident.impact}`}>
          <header>
            <strong>{incident.title}</strong>
            <span>{incident.resolvedAt ? `Resolved ${when(incident.resolvedAt)}` : `${incident.impact.charAt(0).toUpperCase()}${incident.impact.slice(1)} impact · ${STATE_TEXT[incident.state] ?? incident.state}`}</span>
          </header>
          <ol>
            {incident.updates.map((update, index) => (
              <li key={index}><b>{STATE_TEXT[update.state] ?? update.state}</b> — {update.message}<time>{when(update.createdAt)}</time></li>
            ))}
          </ol>
        </article>
      ))}
    </section>
  );
}

export function StatusPage() {
  const [status, setStatus] = useState<PublicStatus | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const response = await fetch("/market-api/status", { cache: "no-store" });
      const payload = await response.json() as PublicStatus;
      setStatus(payload);
      setError(response.ok ? "" : payload.error || "Status is unavailable right now.");
    } catch {
      setError("Status is unavailable right now.");
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);
  return (
    <Shell title="Arithmos Status">
      <div className="status-heading"><h1>System status</h1><p>Live health of Arithmos Markets, the Arithmos Network and every active source chain.</p></div>
      {error && <p role="alert" className="readonly-error">{error}</p>}
      {!status && !error && <p className="status-note">Checking services…</p>}
      {status && status.components.length > 0 && <Overview status={status} />}
    </Shell>
  );
}
