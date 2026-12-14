import { useEffect, useRef, useState, type FormEvent } from "react";
import { Activity, ExternalLink, Search } from "lucide-react";
import { ChainBadge, TokenLabelBadge, chainTxUrl } from "./system-b-chains";
import {
  NATIVE_TOKEN,
  fetchSystemBCandidate,
  lookupTokenAcrossChains,
  registerSystemBMarket,
  type ChainsOverview,
  type SystemBCandidate,
  type SystemBChain,
  type TokenLookupMatch,
  type WalletRequester,
} from "../lib/system-b";

type Row = TokenLookupMatch & { candidate?: SystemBCandidate; status?: string; error?: string };

const ARITHMOS_EXPLORER = "https://explorer.arithmos.fun/#";
const short = (value: string) => `${value.slice(0, 8)}…${value.slice(-6)}`;

/**
 * Factory for System B: paste a contract address, see every catalog chain that has a token there,
 * register it on an active chain, or activate the chain first.
 */
export function SystemBFactory({
  overview, walletAddress, walletProvider, connectWallet, registrationEnabled, depositsEnabled, prefill, onPrefillUsed, onActivate, onOpenShield, onOpenBacking,
}: {
  overview: ChainsOverview | null;
  walletAddress: string;
  walletProvider: WalletRequester | null;
  connectWallet: () => void;
  registrationEnabled: boolean;
  depositsEnabled: boolean;
  prefill: { chainId: number; address: string } | null;
  onPrefillUsed: () => void;
  onActivate: (chainId: number) => void;
  onOpenShield: (chainId: number, token: string) => void;
  onOpenBacking: (chainId: number, token: string) => void;
}) {
  const [address, setAddress] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [registering, setRegistering] = useState<number | null>(null);
  const [registered, setRegistered] = useState<Record<number, { hash: string; status: string }>>({});
  const [message, setMessage] = useState<Record<number, string>>({});
  const lookupId = useRef(0);

  // After a source registration (or for a market registered earlier), wait for the relayer to
  // create the Arithmos market token, then offer Shield and Add backing like the original Factory.
  const waitingRows = (rows ?? []).filter((row) => row.candidate
    && (registered[row.chainId]?.status === "confirmed" || row.status === "registered")
    && row.candidate.arithmos?.status !== "created").map((row) => `${row.chainId}:${row.candidate!.address}`).join(",");
  useEffect(() => {
    if (!waitingRows) return;
    const id = lookupId.current;
    let stopped = false;
    const poll = async () => {
      for (const key of waitingRows.split(",")) {
        const [chainText, token] = key.split(":");
        try {
          const result = await fetchSystemBCandidate(Number(chainText), token);
          if (stopped || id !== lookupId.current) return;
          setRows((current) => current?.map((row) => row.chainId === Number(chainText)
            ? { ...row, candidate: result.candidate, status: result.status } : row) ?? current);
        } catch {
          // keep waiting
        }
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 5_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [waitingRows]);

  const chainOf = (chainId: number): SystemBChain | undefined =>
    overview?.active.find((chain) => chain.chainId === chainId) ?? overview?.available.find((chain) => chain.chainId === chainId);

  async function lookup(target: string, onlyChain?: number) {
    lookupId.current += 1;
    setError("");
    setRows(null);
    setRegistered({});
    setMessage({});
    if (!/^0x[0-9a-fA-F]{40}$/.test(target.trim())) {
      setError("Enter a full contract address (0x followed by 40 hex characters).");
      return;
    }
    setLoading(true);
    try {
      const found = await lookupTokenAcrossChains(target.trim());
      let matches = found.matches;
      if (onlyChain) matches = matches.filter((match) => match.chainId === onlyChain);
      if (!matches.length) {
        setRows([]);
        return;
      }
      const withCandidates = await Promise.all(matches.map(async (match): Promise<Row> => {
        if (!match.active) return match;
        try {
          const result = await fetchSystemBCandidate(match.chainId, found.address);
          return { ...match, candidate: result.candidate, status: result.status };
        } catch (candidateError) {
          return { ...match, error: candidateError instanceof Error ? candidateError.message : "This token cannot be listed." };
        }
      }));
      // Robinhood, then Ethereum, then other active chains in activation order, then chains to activate.
      const activeOrder = (overview?.active ?? []).map((chain) => chain.chainId);
      const rank = (row: Row) => (row.chainId === 4663 ? 0 : row.chainId === 1 ? 1 : row.active ? 2 + Math.max(0, activeOrder.indexOf(row.chainId)) : 1_000);
      withCandidates.sort((a, b) => rank(a) - rank(b) || a.chainName.localeCompare(b.chainName));
      setRows(withCandidates);
    } catch (lookupError) {
      setError(lookupError instanceof Error ? lookupError.message : "The token lookup is unavailable right now.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!prefill) return;
    setAddress(prefill.address);
    void lookup(prefill.address, prefill.chainId);
    onPrefillUsed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill]);

  async function register(row: Row) {
    const chain = chainOf(row.chainId);
    if (!row.candidate || !chain) return;
    if (!walletAddress || !walletProvider) {
      connectWallet();
      return;
    }
    setRegistering(row.chainId);
    setMessage((current) => ({ ...current, [row.chainId]: "Requesting two independent registration attestations…" }));
    try {
      const result = await registerSystemBMarket({ provider: walletProvider, account: walletAddress, candidate: row.candidate, chain });
      setRegistered((current) => ({ ...current, [row.chainId]: { hash: result.transactionHash, status: result.status } }));
      setMessage((current) => ({
        ...current,
        [row.chainId]: result.status === "confirmed"
          ? ""
          : `The ${chain.name} registration is pending.`,
      }));
    } catch (registerError) {
      setMessage((current) => ({ ...current, [row.chainId]: registerError instanceof Error ? registerError.message : "Registration failed." }));
    } finally {
      setRegistering(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void lookup(address);
  }

  const isNative = address.trim().toLowerCase() === NATIVE_TOKEN.toLowerCase();

  return (
    <section className="bridge-panel readonly-factory" data-testid="panel-system-b-factory">
      <h3>List a token</h3>
      <p>Paste a token contract address. Arithmos checks every supported EVM chain for a token at that address; you can register it on any active chain, or activate the chain first.</p>
      <form onSubmit={submit}>
        <label htmlFor="system-b-market-address">Token contract address</label>
        <input id="system-b-market-address" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
        <button type="submit" className="demo-submit" disabled={loading}><Search size={15} />{loading ? "Checking chains…" : "Check address"}</button>
      </form>
      {error && <p role="alert" className="readonly-error">{error}</p>}
      {rows && rows.length === 0 && (
        <p className="readonly-error" role="status">No supported chain has a token at this address.</p>
      )}
      {rows && rows.length > 0 && (
        <ul className="factory-chain-results">
          {rows.map((row) => {
            const chain = chainOf(row.chainId);
            const done = registered[row.chainId];
            return (
              <li key={row.chainId} className="factory-chain-result" data-testid={`factory-result-${row.chainId}`}>
                <div className="factory-chain-result-head">
                  <ChainBadge name={row.chainName} chainId={row.chainId} />
                  <strong>{isNative ? row.symbol : `${row.name} · ${row.symbol}`}</strong>
                  <TokenLabelBadge label={row.label} />
                </div>
                <span className="factory-chain-result-meta">{row.decimals} decimals</span>
                {!row.active && row.activatable && (
                  <div className="factory-chain-result-action">
                    <span>{row.chainName} is not active on Arithmos yet.</span>
                    <button type="button" className="setup-primary" onClick={() => onActivate(row.chainId)}>Activate {row.chainName}</button>
                  </div>
                )}
                {row.error && <span className="readonly-error">{row.error}</span>}
                {row.candidate && row.status === "eligible" && !done && (
                  <div className="factory-chain-result-action">
                    <span>Eligible · {row.candidate.listingSource === "robinhood-allowlist" ? "reviewed allowlist" : row.candidate.listingSource === "ponsfamily" ? "PonsFamily listing" : row.candidate.native ? "native coin" : "open listing"}</span>
                    <button
                      type="button"
                      className="setup-primary"
                      onClick={() => void register(row)}
                      disabled={!registrationEnabled || registering !== null}
                    >
                      {registering === row.chainId ? "Confirm in your wallet…" : walletAddress ? `Register on ${row.chainName}` : "Connect wallet to register"}
                    </button>
                  </div>
                )}
                {done && chain && (
                  <div className="onboarding-step-summary factory-tx-proof">
                    <span>{done.status === "confirmed" ? `${row.chainName.toUpperCase()} TX PROOF` : `${row.chainName.toUpperCase()} PENDING TX`}</span>
                    <a className="tx-proof-link" href={chainTxUrl(chain, done.hash)} target="_blank" rel="noreferrer" title={done.hash}>
                      <code>{short(done.hash)}</code><ExternalLink size={11} />
                    </a>
                  </div>
                )}
                {row.candidate && (row.status === "registered" || done?.status === "confirmed") && (() => {
                  const arithmos = row.candidate.arithmos;
                  if (arithmos?.status !== "created") {
                    return (
                      <div className="tx-receipt-banner" role="status">
                        <Activity size={16} />
                        <div>
                          <strong>Registered on {row.chainName} · Waiting for Arithmos token…</strong>
                          <span>No second registration is needed. The relayer is creating the Arithmos market token; this usually takes a minute or two. This page updates automatically.</span>
                        </div>
                      </div>
                    );
                  }
                  return (
                    <>
                      {arithmos.transactionHash && (
                        <div className="onboarding-step-summary factory-tx-proof">
                          <span>ARITHMOS TX PROOF</span>
                          <a className="tx-proof-link" href={`${ARITHMOS_EXPLORER}tx/${arithmos.transactionHash}`} target="_blank" rel="noreferrer" title={arithmos.transactionHash}>
                            <code>{short(arithmos.transactionHash)}</code><ExternalLink size={11} />
                          </a>
                        </div>
                      )}
                      {arithmos.marketToken && (
                        <div className="onboarding-step-summary factory-tx-proof">
                          <span>MARKET TOKEN</span>
                          <a className="tx-proof-link" href={`${ARITHMOS_EXPLORER}token/${arithmos.marketToken}`} target="_blank" rel="noreferrer" title={arithmos.marketToken}>
                            <code>{short(arithmos.marketToken)}</code><ExternalLink size={11} />
                          </a>
                        </div>
                      )}
                      <div className="factory-next-actions">
                        <button type="button" className="factory-action-primary" disabled={!depositsEnabled} onClick={() => onOpenBacking(row.chainId, row.candidate!.address)}>Add backing</button>
                        <button type="button" className="factory-action-secondary" disabled={!depositsEnabled} onClick={() => onOpenShield(row.chainId, row.candidate!.address)}>Shield</button>
                      </div>
                      <p className="bridge-action-footnote">
                        Add backing locks tokens for 7 days and earns a proportional share of 0.50% from every Shield and Unshield transaction in this market.
                      </p>
                    </>
                  );
                })()}
                {message[row.chainId] && <small className="factory-chain-result-message">{message[row.chainId]}</small>}
              </li>
            );
          })}
        </ul>
      )}
      {!registrationEnabled && <p className="chain-activation-note">Market registration is paused while the relayer and attestors are checked.</p>}
    </section>
  );
}
