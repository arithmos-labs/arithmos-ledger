import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ExternalLink, LoaderCircle, Search, X } from "lucide-react";
import {
  NATIVE_TOKEN,
  activateChain,
  fetchActivationJobs,
  fetchActivationQuote,
  formatNative,
  clearSavedActivation,
  savedActivation,
  type ActivationJob,
  type ActivationQuote,
  type ChainsOverview,
  type SystemBChain,
  type WalletRequester,
} from "../lib/system-b";
import { chainColorFor, chainIconFor, shortChainName } from "../lib/chain-icons";

export function chainTxUrl(chain: Pick<SystemBChain, "explorer"> | undefined, hash: string) {
  return chain ? `${chain.explorer}/tx/${hash}` : "#";
}

/** Chain logo for lists; falls back to the chain's initial when no logo loads. */
function ChainLogo({ chain }: { chain: SystemBChain }) {
  const icon = chainIconFor(chain.chainId, chain.name);
  const [failed, setFailed] = useState(false);
  return (
    <span className="chains-row-logo" aria-hidden="true" style={{ "--chain-color": chainColorFor(chain.chainId, chain.name) } as CSSProperties}>
      {icon && !failed ? <img src={icon} alt="" onError={() => setFailed(true)} /> : <span>{chain.name.charAt(0)}</span>}
    </span>
  );
}

export function ChainBadge({ name, chainId, small }: { name: string; chainId?: number | null; small?: boolean }) {
  const icon = chainIconFor(chainId, name);
  return (
    <span className={`chain-badge${small ? " chain-badge-small" : ""}`} title={`Source chain: ${name}`} style={{ "--chain-color": chainColorFor(chainId, name) } as CSSProperties}>
      {icon && <img src={icon} alt="" aria-hidden="true" onError={(event) => { event.currentTarget.style.display = "none"; }} />}
      {shortChainName(name)}
    </span>
  );
}

export function TokenLabelBadge({ label }: { label: { label: string; text: string } | null | undefined }) {
  if (!label) return null;
  return <span className={`token-label token-label-${label.label}`} title={label.label === "launchpad" ? `${label.text} (verified on-chain)` : label.text}>{label.text}</span>;
}

/** Header badge: "N EVM chains live · more available". */
export function ChainsBadge({ overview, onOpen }: { overview: ChainsOverview | null; onOpen: () => void }) {
  const live = overview?.active.length ?? 0;
  return (
    <button type="button" className="chains-badge" onClick={onOpen} aria-haspopup="dialog" data-testid="button-chains-badge">
      <span className="chains-badge-dot" aria-hidden="true" />
      <span className="chains-badge-long">{overview ? <>{live} EVM {live === 1 ? "chain" : "chains"} live · more available</> : <>EVM chains · more available</>}</span>
      <span className="chains-badge-short">{overview ? `${live} ${live === 1 ? "chain" : "chains"}` : "Chains"}</span>
    </button>
  );
}

type Stage = "idle" | "quoting" | "quoted" | "paying" | "confirming" | "deploying" | "attesting" | "active" | "refunded" | "superseded" | "error";

const STEPS: Array<{ key: Stage; label: string }> = [
  { key: "confirming", label: "Paid" },
  { key: "deploying", label: "Deploying vault" },
  { key: "attesting", label: "Verifying" },
  { key: "active", label: "Active" },
];

function stageFromJob(job: ActivationJob): Stage {
  if (job.status === "paid") return "confirming";
  if (["deploying", "attesting", "active", "refunded", "superseded"].includes(job.status)) return job.status as Stage;
  return "deploying";
}

function ActivationPanel({
  chain, walletAddress, walletProvider, connectWallet, onActivated, onRegisterLaunchMarkets,
}: {
  chain: SystemBChain;
  walletAddress: string;
  walletProvider: WalletRequester | null;
  connectWallet: () => void;
  onActivated: (chain: SystemBChain) => void;
  onRegisterLaunchMarkets: (chain: SystemBChain, token: string) => void;
}) {
  const [stage, setStage] = useState<Stage>("idle");
  const [quote, setQuote] = useState<ActivationQuote | null>(null);
  const [message, setMessage] = useState("");
  const [job, setJob] = useState<ActivationJob | null>(null);
  const [paymentHash, setPaymentHash] = useState("");

  // Live cost, refreshed while the panel is open (the activator quotes current gas +20%).
  useEffect(() => {
    let cancelled = false;
    const saved = savedActivation(chain.chainId);
    if (saved) {
      setQuote(saved.quote);
      setPaymentHash(saved.paymentTxHash);
      setStage("confirming");
      fetchActivationJobs({ paymentTxHash: saved.paymentTxHash }).then((jobs) => {
        if (!cancelled && jobs[0]) {
          setJob(jobs[0]);
          setStage(stageFromJob(jobs[0]));
          if (["active", "refunded", "superseded", "failed"].includes(jobs[0].status)) clearSavedActivation(chain.chainId);
          if (jobs[0].status === "active") onActivated(chain);
        }
      }).catch(() => undefined);
      return () => { cancelled = true; };
    }
    const load = () => {
      setStage((current) => (current === "idle" || current === "quoted" ? "quoting" : current));
      fetchActivationQuote(chain.chainId)
        .then(({ quote: next }) => {
          if (cancelled) return;
          setQuote(next);
          setStage((current) => (current === "quoting" ? "quoted" : current));
        })
        .catch((error) => {
          if (cancelled) return;
          setMessage(error instanceof Error ? error.message : "The activation cost is unavailable right now.");
          setStage((current) => (current === "quoting" ? "error" : current));
        });
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [chain.chainId]);

  async function start() {
    if (!walletAddress || !walletProvider) {
      connectWallet();
      return;
    }
    setMessage("");
    try {
      const final = await activateChain({
        provider: walletProvider,
        account: walletAddress,
        chain,
        onProgress: (progress) => {
          if (progress.stage === "quote") setQuote(progress.quote);
          if (progress.stage === "paying") setStage("paying");
          if (progress.stage === "confirming") { setPaymentHash(progress.hash); setStage("confirming"); }
          if (progress.stage === "job") { setJob(progress.job); setStage(stageFromJob(progress.job)); }
        },
      });
      setJob(final);
      setStage(stageFromJob(final));
      if (final.status === "active") onActivated(chain);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Activation did not start.");
      setStage((current) => (current === "paying" ? "quoted" : current === "confirming" ? "confirming" : "error"));
    }
  }

  const busy = ["paying", "confirming", "deploying", "attesting"].includes(stage);
  const stepIndex = STEPS.findIndex((step) => step.key === stage);

  return (
    <div className="chain-activation" data-testid={`panel-activate-${chain.key}`}>
      {stage !== "active" && stage !== "refunded" && stage !== "superseded" && (
        <>
          <p className="chain-activation-copy">
            Activating sets up {chain.name} on Arithmos so its first market can be created there. The chain goes live for everyone as soon as the attestors verify it.
          </p>
          <div className="chain-activation-cost">
            <span>ACTIVATION COST</span>
            <strong>{quote ? formatNative(quote.amount, chain.native.symbol) : stage === "error" ? "Unavailable" : "Checking live gas…"}</strong>
          </div>
        </>
      )}
      {(busy || stage === "active") && (
        <ol className="chain-activation-steps">
          {STEPS.map((step, index) => (
            <li key={step.key} className={index < stepIndex || stage === "active" ? "done" : index === stepIndex ? "current" : ""}>
              {index < stepIndex || stage === "active" ? <Check size={12} /> : <span>{index + 1}</span>}
              {step.label}
            </li>
          ))}
        </ol>
      )}
      {paymentHash && (
        <a className="tx-proof-link" href={chainTxUrl(chain, paymentHash)} target="_blank" rel="noreferrer">
          Payment <code>{paymentHash.slice(0, 10)}…</code><ExternalLink size={11} />
        </a>
      )}
      {stage === "active" && <LaunchMarkets chain={chain} onRegister={onRegisterLaunchMarkets} />}
      {stage === "refunded" && <p className="chain-activation-note">The vault could not be deployed, so your payment was refunded on {chain.name}.{job?.refundTxHash ? " " : ""}{job?.refundTxHash && <a href={chainTxUrl(chain, job.refundTxHash)} target="_blank" rel="noreferrer">View refund</a>}</p>}
      {stage === "superseded" && <p className="chain-activation-note">Another payment activated {chain.name} first. Your payment is refunded.</p>}
      {message && <p className="chain-activation-error" role="alert">{message}</p>}
      {(stage === "quoted" || stage === "error" || stage === "quoting") && (
        <button type="button" className="setup-primary" onClick={() => void start()} disabled={!quote || stage === "quoting"} data-testid={`button-confirm-activate-${chain.key}`}>
          {walletAddress ? `Pay and activate ${chain.name}` : "Connect wallet to activate"}
        </button>
      )}
      {stage === "paying" && <p className="chain-activation-note">Confirm the payment in your wallet…</p>}
      {busy && stage !== "paying" && <p className="chain-activation-note">You can close this window; activation keeps running and resumes here when you come back.</p>}
    </div>
  );
}

function LaunchMarkets({ chain, onRegister }: { chain: SystemBChain; onRegister: (chain: SystemBChain, token: string) => void }) {
  const tokens = [
    { address: NATIVE_TOKEN, symbol: chain.native.symbol },
    ...chain.officialTokens.map((token) => ({ address: token.address, symbol: token.symbol })),
  ];
  return (
    <div className="chain-activation-done">
      <div className="onboarding-ready" role="status"><Check size={17} /><span>{chain.name} is active.</span></div>
      <p>Register its first markets now:</p>
      <div className="chain-launch-markets">
        {tokens.map((token) => (
          <button key={token.address} type="button" className="setup-secondary" onClick={() => onRegister(chain, token.address)}>
            Register {token.symbol}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ChainsModal({
  overview, onClose, walletAddress, walletProvider, connectWallet, onRefresh, onRegisterLaunchMarkets, initialChainId,
}: {
  overview: ChainsOverview | null;
  onClose: () => void;
  walletAddress: string;
  walletProvider: WalletRequester | null;
  connectWallet: () => void;
  onRefresh: (fresh?: boolean) => void;
  onRegisterLaunchMarkets: (chain: SystemBChain, token: string) => void;
  initialChainId?: number | null;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<number | null>(initialChainId ?? null);
  const [justActivated, setJustActivated] = useState<SystemBChain | null>(null);
  // Chains this browser activated that the hub list has not picked up yet.
  const [goingLive, setGoingLive] = useState<number[]>([]);
  // Re-read local activation state while the window is open so a running activation shows as such.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick((value) => value + 1), 3_000);
    return () => window.clearInterval(timer);
  }, []);
  // Activations running in the background (panel closed): follow them so the row updates by itself.
  useEffect(() => {
    const check = () => {
      for (const chain of overview?.available ?? []) {
        const saved = savedActivation(chain.chainId);
        if (!saved || open === chain.chainId) continue;
        fetchActivationJobs({ paymentTxHash: saved.paymentTxHash }).then((jobs) => {
          const job = jobs[0];
          if (!job || !["active", "refunded", "superseded", "failed"].includes(job.status)) return;
          clearSavedActivation(chain.chainId);
          if (job.status === "active") {
            setGoingLive((current) => (current.includes(chain.chainId) ? current : [...current, chain.chainId]));
            onRefresh(true);
          }
          setTick((value) => value + 1);
        }).catch(() => undefined);
      }
    };
    check();
    const timer = window.setInterval(check, 5_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, open]);
  useEffect(() => {
    const activeIds = new Set((overview?.active ?? []).map((chain) => chain.chainId));
    const waiting = goingLive.filter((id) => !activeIds.has(id));
    if (waiting.length !== goingLive.length) setGoingLive(waiting);
    if (!waiting.length) return;
    const timer = window.setInterval(() => onRefresh(true), 4_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, goingLive]);
  const match = (chain: SystemBChain) => {
    const q = query.trim().toLowerCase();
    return !q || chain.name.toLowerCase().includes(q) || chain.native.symbol.toLowerCase().includes(q) || String(chain.chainId) === q;
  };
  const active = useMemo(() => (overview?.active ?? []).filter(match), [overview, query]);
  const available = useMemo(() => (overview?.available ?? []).filter(match), [overview, query]);

  return (
    <div className="onboarding-scrim" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="onboarding-modal chains-modal" role="dialog" aria-modal="true" aria-labelledby="chains-title">
        <button type="button" className="onboarding-close" aria-label="Close" onClick={onClose}><X size={18} /></button>
        <div className="onboarding-modal-kicker"><span>ARITHMOS MARKETS</span><span>SOURCE CHAINS</span></div>
        <h2 id="chains-title">EVM chains<br /><em>on Arithmos.</em></h2>
        <label className="chains-search">
          <Search size={14} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search chains" aria-label="Search chains" />
        </label>
        {!overview && <p className="onboarding-intro">Loading chains…</p>}
        {justActivated && <LaunchMarkets chain={justActivated} onRegister={onRegisterLaunchMarkets} />}
        {overview && (
          <>
            <h3 className="chains-group-title">Active <span>{overview.active.length}</span></h3>
            <ul className="chains-list">
              {active.map((chain) => (
                <li key={chain.chainId} className="chains-row">
                  <span className="chains-row-name"><ChainLogo chain={chain} />{chain.name}</span>
                  <span className="chains-live-dot" aria-label="Live" title="Live" />
                </li>
              ))}
              {active.length === 0 && <li className="chains-empty">No active chain matches.</li>}
            </ul>
            <h3 className="chains-group-title">Available to activate <span>{overview.available.length}</span></h3>
            <p className="chains-group-note">Anyone can switch on one of these chains by creating its first market there.</p>
            <ul className="chains-list">
              {available.map((chain) => (
                <li key={chain.chainId} className={`chains-row${open === chain.chainId ? " chains-row-open" : ""}`}>
                  <div className="chains-row-head">
                    <span className="chains-row-name"><ChainLogo chain={chain} />{chain.name}</span>
                    {goingLive.includes(chain.chainId) ? (
                      <span className="chains-activate chains-activate-busy" role="status"><LoaderCircle size={13} className="chains-spin" />Going live…</span>
                    ) : (
                      <button
                        type="button"
                        className={`chains-activate${savedActivation(chain.chainId) && open !== chain.chainId ? " chains-activate-busy" : ""}`}
                        onClick={() => setOpen(open === chain.chainId ? null : chain.chainId)}
                        data-testid={`button-activate-${chain.key}`}
                        title={savedActivation(chain.chainId) ? "Activation in progress. Click to see its progress." : undefined}
                      >
                        {open === chain.chainId
                          ? "Hide"
                          : savedActivation(chain.chainId)
                            ? <><LoaderCircle size={13} className="chains-spin" />Activating…</>
                            : "Activate"}
                      </button>
                    )}
                  </div>
                  {open === chain.chainId && (
                    <ActivationPanel
                      chain={chain}
                      walletAddress={walletAddress}
                      walletProvider={walletProvider}
                      connectWallet={connectWallet}
                      onActivated={(activated) => {
                        setJustActivated(activated);
                        setOpen(null);
                        setGoingLive((current) => (current.includes(activated.chainId) ? current : [...current, activated.chainId]));
                        onRefresh(true);
                      }}
                      onRegisterLaunchMarkets={onRegisterLaunchMarkets}
                    />
                  )}
                </li>
              ))}
              {available.length === 0 && <li className="chains-empty">No chain to activate matches.</li>}
            </ul>
            {overview.moreComingSoon && <p className="chains-more">More chains coming soon.</p>}
          </>
        )}
      </section>
    </div>
  );
}

/** Chain filter dropdown (All chains + each active chain, Robinhood first) and a symbol / name / CA search box. */
export function ListFilterBar({
  chains, value, onChange, placeholder = "Search symbol, name or contract address",
}: {
  chains: SystemBChain[];
  value: { chainId: number | null; q: string };
  onChange: (next: { chainId: number | null; q: string }) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape); };
  }, [open]);
  const selected = chains.find((chain) => chain.chainId === value.chainId) ?? null;
  const pick = (chainId: number | null) => { onChange({ ...value, chainId }); setOpen(false); };
  const iconOf = (chain: SystemBChain) => {
    const icon = chainIconFor(chain.chainId, chain.name);
    return icon ? <img src={icon} alt="" aria-hidden="true" onError={(event) => { event.currentTarget.style.display = "none"; }} /> : null;
  };
  return (
    <div className="list-filter-bar" role="search">
      <div className={`list-filter-chain${open ? " open" : ""}`} ref={rootRef}>
        <button type="button" className="list-filter-chain-button" aria-haspopup="listbox" aria-expanded={open} aria-label="Filter by chain" onClick={() => setOpen((current) => !current)}>
          {selected && iconOf(selected)}
          <span>{selected ? shortChainName(selected.name) : "All chains"}</span>
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        {open && (
          <ul className="list-filter-chain-menu" role="listbox" aria-label="Chains">
            <li role="option" aria-selected={value.chainId === null}>
              <button type="button" onClick={() => pick(null)}>
                <span className="list-filter-chain-all" aria-hidden="true" />
                <span>All chains</span>
                {value.chainId === null && <Check size={14} aria-hidden="true" />}
              </button>
            </li>
            {chains.map((chain) => (
              <li key={chain.chainId} role="option" aria-selected={value.chainId === chain.chainId}>
                <button type="button" onClick={() => pick(chain.chainId)}>
                  {iconOf(chain)}
                  <span>{shortChainName(chain.name)}</span>
                  {value.chainId === chain.chainId && <Check size={14} aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <label className="list-filter-search">
        <Search size={13} />
        <input value={value.q} onChange={(event) => onChange({ ...value, q: event.target.value })} placeholder={placeholder} aria-label={placeholder} spellCheck={false} autoComplete="off" />
        {value.q && <button type="button" aria-label="Clear search" onClick={() => onChange({ ...value, q: "" })}><X size={12} /></button>}
      </label>
    </div>
  );
}
