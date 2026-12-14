import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Redirect, Route, Switch, useLocation, Router as WouterRouter } from 'wouter';
import { StatusPage } from "./pages/status";
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, Blocks, Check, ChevronRight, CircleAlert, CircleHelp, Clipboard, Code2, Compass, ExternalLink, Gauge, GitBranch, Gift, Layers3, Menu, RefreshCw, ShieldCheck, Wallet, X } from 'lucide-react';
import { useAppKit, useAppKitAccount, useAppKitProvider, useDisconnect } from '@reown/appkit/react';
import DistributionProgram from './pages/distribution-program';
import Bridge from './pages/bridge';
import { OpenInWalletModal, WalletAccountPanel, WalletConnectIntro } from './components/wallet-connect-modals';
import { connectInjectedWallet, isAlreadyConnectedError, isPhoneOutsideWallet, isPhoneWalletBrowser, openWalletApp, reownAppKit, subscribeWalletPrompts, syncWalletConnection, walletAppLink, walletPromptPending, withWalletPrompts } from './lib/reown-wallet';

const RPC_URL = import.meta.env.VITE_ARITHMOS_RPC_URL ?? 'https://rpc.arithmos.fun';
const EXPECTED_DECIMAL = 7777002;
const EXPECTED_HEX = '0x76aaea';
const HEALTH_URL = `${RPC_URL.replace(/\/$/, '')}/healthz`;
const EXPLORER_PREVIEW_URL = `${import.meta.env.BASE_URL.replace(/\/$/, '')}/explorer-preview/`;

type Health = { status: string; network: string; chainId: number | string; blockNumber: number | string };
type HealthState = { phase: 'loading' | 'ready' | 'offline' | 'mismatch' | 'invalid'; data?: Health; error?: string; checkedAt?: Date };
type EthereumProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (value: unknown) => void) => void;
  removeListener?: (event: string, listener: (value: unknown) => void) => void;
};

function normalizeChain(value: number | string) {
  if (typeof value === 'number') return value;
  return value.toLowerCase().startsWith('0x') ? Number.parseInt(value, 16) : Number(value);
}

function useNetworkHealth() {
  const [state, setState] = useState<HealthState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 9000);
    fetch(HEALTH_URL, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error(`Health endpoint returned HTTP ${response.status}.`);
        return response.json();
      })
      .then(payload => {
        if (!active) return;
        if (!payload || typeof payload.status !== 'string' || typeof payload.network !== 'string' ||
          (typeof payload.chainId !== 'number' && typeof payload.chainId !== 'string') ||
          (typeof payload.blockNumber !== 'number' && typeof payload.blockNumber !== 'string')) {
          setState({ phase: 'invalid', error: 'The health endpoint returned an unexpected response.' });
          return;
        }
        const health = payload as Health;
        if (normalizeChain(health.chainId) !== EXPECTED_DECIMAL) {
          setState({ phase: 'mismatch', data: health, error: 'The RPC responded, but its chain ID does not match the expected Arithmos network.' });
          return;
        }
        if (!['ok', 'healthy', 'ready'].includes(health.status.toLowerCase())) {
          setState({ phase: 'offline', data: health, error: `RPC reports status “${health.status}”.` });
          return;
        }
        setState({ phase: 'ready', data: health, checkedAt: new Date() });
      })
      .catch(error => {
        if (active) setState({ phase: 'offline', error: error?.name === 'AbortError' ? 'The health check timed out after 9 seconds.' : error?.message || 'Unable to reach the RPC health endpoint.' });
      })
      .finally(() => window.clearTimeout(timer));
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [attempt]);
  useEffect(() => {
    const interval = window.setInterval(() => setAttempt(value => value + 1), 15000);
    return () => window.clearInterval(interval);
  }, []);
  return { state, refresh: () => { setState({ phase: 'loading' }); setAttempt(value => value + 1); } };
}

function App() {
  const { open: openReown } = useAppKit();
  const { address, isConnected } = useAppKitAccount({ namespace: 'eip155' });
  const { walletProvider: reownProvider } = useAppKitProvider<EthereumProvider | undefined>('eip155');
  const { disconnect } = useDisconnect();

  useEffect(() => {
    // Returning to the tab after approving in a wallet app: show the connection right away.
    const onVisible = () => { if (document.visibilityState === 'visible') void syncWalletConnection(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onVisible);
    // If the picker itself reports a stale "already connected" session, settle it instead of leaving the error.
    const unsubscribe = reownAppKit.subscribeEvents(event => {
      const data = event.data as { event?: string; properties?: { message?: string } };
      if (data?.event !== 'CONNECT_ERROR' || !/already connected/i.test(data.properties?.message ?? '')) return;
      void syncWalletConnection().then(async connected => {
        if (connected) {
          await reownAppKit.close();
          setNotice('Wallet connected.');
        } else {
          await syncWalletConnection({ clearStale: true });
          setNotice('The previous wallet session was reset. Choose your wallet again.');
        }
        window.setTimeout(() => setNotice(''), 4200);
      });
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onVisible);
      unsubscribe();
    };
  }, []);
  const { state, refresh } = useNetworkHealth();
  const [path] = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [walletIntroOpen, setWalletIntroOpen] = useState(false);
  const [walletAccountOpen, setWalletAccountOpen] = useState(false);
  const walletAddress = isConnected && address ? address : '';
  const trackedProvider = useMemo(() => (reownProvider ? withWalletPrompts(reownProvider) : undefined), [reownProvider]);
  const walletProvider = isConnected && trackedProvider ? trackedProvider : null;
  const [walletPrompt, setWalletPrompt] = useState(false);
  useEffect(() => subscribeWalletPrompts(() => setWalletPrompt(walletPromptPending())), []);
  const walletApp = walletPrompt ? walletAppLink() : null;
  const bridgeOnlyMode = import.meta.env.VITE_MARKETS_BRIDGE_ONLY === 'true';
  const statusLabel = state.phase === 'ready' ? 'RPC responding' : state.phase === 'loading' ? 'Checking RPC' : state.phase === 'mismatch' ? 'Chain mismatch' : 'RPC unavailable';
  const statusClass = state.phase === 'ready' ? 'good' : state.phase === 'loading' ? 'pending' : 'bad';
  const isBridgePreview = import.meta.env.DEV && path === '/';
  const bridgeRoute = bridgeOnlyMode || path === '/bridge' || path.startsWith('/bridge/token/') || path === '/status' || path.startsWith('/status/') || isBridgePreview;
  const overviewHref = import.meta.env.DEV ? '/network-overview' : '/';

  async function copy(text: string, name: string) {
    try { await navigator.clipboard.writeText(text); setNotice(`${name} copied to clipboard.`); }
    catch { setNotice('Clipboard access is unavailable in this browser.'); }
    window.setTimeout(() => setNotice(''), 3200);
  }

  const [openInWalletOpen, setOpenInWalletOpen] = useState(false);
  async function connectWallet() {
    setWalletAccountOpen(false);
    // Phones: Arithmos runs inside the wallet app's browser, not over WalletConnect from Chrome.
    if (isPhoneOutsideWallet()) {
      setOpenInWalletOpen(true);
      return;
    }
    // Inside a wallet app's browser: connect its built-in wallet in one tap.
    if (isPhoneWalletBrowser()) {
      try {
        await connectInjectedWallet();
        return;
      } catch (error) {
        if ((error as { code?: unknown })?.code === 4001) {
          setNotice('Connection cancelled in your wallet.');
          window.setTimeout(() => setNotice(''), 3200);
          return;
        }
        // Fall back to the normal wallet picker.
      }
    }
    setWalletIntroOpen(true);
  }

  async function browseWallets() {
    setWalletIntroOpen(false);
    try {
      // A phone may come back from the wallet app with a session AppKit has not shown yet,
      // or with an interrupted one; settle that first so the picker does not refuse the wallet.
      if (await syncWalletConnection({ clearStale: true })) {
        setNotice('Wallet connected.');
        window.setTimeout(() => setNotice(''), 3200);
        return;
      }
      await openReown({ view: 'Connect', namespace: 'eip155' });
    } catch (error) {
      if (isAlreadyConnectedError(error)) {
        const connected = await syncWalletConnection({ clearStale: true });
        setNotice(connected ? 'Wallet connected.' : 'The previous wallet session was reset. Choose your wallet again.');
        window.setTimeout(() => setNotice(''), 4200);
        return;
      }
      setNotice(error instanceof Error ? error.message : 'The wallet picker could not be opened.');
      window.setTimeout(() => setNotice(''), 4200);
    }
  }

  async function manageWallets() {
    setWalletAccountOpen(false);
    try {
      await openReown({ view: 'ProfileWallets', namespace: 'eip155' });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Wallet options could not be opened.');
      window.setTimeout(() => setNotice(''), 4200);
    }
  }

  async function disconnectWallet() {
    try {
      await disconnect({ namespace: 'eip155' });
      setWalletAccountOpen(false);
      setNotice('Wallet disconnected.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'The wallet could not be disconnected.');
    }
    window.setTimeout(() => setNotice(''), 4200);
  }

  async function addNetwork() {
    if (state.phase !== 'ready' || !state.data || normalizeChain(state.data.chainId) !== EXPECTED_DECIMAL) {
      setNotice('Network details cannot be offered until the live RPC verifies the expected chain.');
      return;
    }
    if (!walletProvider) { setNotice('Connect a compatible wallet before adding Arithmos.'); return; }
    try {
      await walletProvider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: EXPECTED_HEX,
          chainName: state.data.network,
          nativeCurrency: { name: 'ARITHMOS', symbol: 'ARITHM', decimals: 18 },
          rpcUrls: [RPC_URL],
        }],
      });
      setNotice('Arithmos network details were sent to your wallet.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'The wallet did not add this network.'); }
    window.setTimeout(() => setNotice(''), 4200);
  }

  const nav = [
    { href: overviewHref, label: 'Network overview', icon: Compass },
    { href: '/developers', label: 'Developers', icon: Code2 },
    { href: '/validators', label: 'Validators', icon: ShieldCheck },
    { href: '/bridge', label: 'Bridge', icon: GitBranch },
    { href: '/distribution-program', label: 'Distribution program', icon: Gift },
  ];

  return (
    <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
    <div className={`portal ${bridgeRoute ? 'bridge-route' : ''}`}>
      <aside className="sidebar">
        <Link href="/" className="brand" data-testid="link-home-brand">
          <span className="brand-logo-frame"><img src="/arithmos-logo.png" alt="Arithmos Network logo" /></span>
          <span className="brand-word">arithmos<span>network portal</span></span>
        </Link>
        <div className="side-caption">OPERATOR CONSOLE</div>
        <nav className="side-nav" aria-label="Main navigation">
          {nav.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} onClick={() => setMenuOpen(false)} className={`nav-link ${path === href || (isBridgePreview && href === '/bridge') ? 'selected' : ''}`} data-testid={`link-nav-${label.toLowerCase().replaceAll(' ', '-')}`}>
              <Icon size={17} strokeWidth={1.8} /><span>{label}</span>{(path === href || (isBridgePreview && href === '/bridge')) && <span className="nav-indicator" />}
            </Link>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className={`side-status ${statusClass}`}><span className="status-dot" /><span>{statusLabel}</span></div>
          <div className="side-endpoint"><span>ACTIVE ENDPOINT</span><code>{RPC_URL.replace(/^https?:\/\//, '')}</code></div>
          <div className="side-foot">ARITHMOS NETWORK <span>·</span> PORTAL 01</div>
        </div>
      </aside>

      {menuOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMenuOpen(false)} />}
      <main className="main-shell">
        <header className="topbar">
          <button className="mobile-menu icon-button" aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} onClick={() => setMenuOpen(!menuOpen)} data-testid="button-mobile-menu">{menuOpen ? <X size={20} /> : <Menu size={20} />}</button>
          <div className="breadcrumb"><img className="breadcrumb-logo" src="/arithmos-logo.png" alt="Arithmos Network logo" /><span>ARITHMOS</span><ChevronRight size={13} /><strong>{isBridgePreview ? 'Bridge' : nav.find(item => item.href === path)?.label || 'Network overview'}</strong></div>
          <div className="topbar-right">
            <div className={`top-status ${statusClass}`}><span className="status-dot" />{statusLabel}</div>
            <button
              className="wallet-button"
              onClick={walletAddress ? () => setWalletAccountOpen(true) : connectWallet}
              aria-label={walletAddress ? 'Open wallet options' : 'Connect wallet'}
              data-testid="button-connect-wallet"
            >
              <Wallet size={15} />{walletAddress ? `${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)}` : 'Connect wallet'}
            </button>
          </div>
        </header>
        <div className="page-body">
          <Switch>
            {!bridgeOnlyMode && <Route path="/" component={() => import.meta.env.DEV ? <Bridge walletAddress={walletAddress} walletProvider={walletProvider} connectWallet={connectWallet} manageWallet={manageWallets} /> : <Home state={state} refresh={refresh} copy={copy} />} />}
            {!bridgeOnlyMode && <Route path="/network-overview" component={() => import.meta.env.DEV ? <ExplorerPreview /> : <Home state={state} refresh={refresh} copy={copy} />} />}
            {!bridgeOnlyMode && <Route path="/developers" component={() => <Developers state={state} refresh={refresh} copy={copy} addNetwork={addNetwork} />} />}
            {!bridgeOnlyMode && <Route path="/validators" component={Validators} />}
            <Route path="/bridge/token/:slug">
              <Bridge walletAddress={walletAddress} walletProvider={walletProvider} connectWallet={connectWallet} manageWallet={manageWallets} />
            </Route>
            <Route path="/bridge">
              <Bridge walletAddress={walletAddress} walletProvider={walletProvider} connectWallet={connectWallet} manageWallet={manageWallets} />
            </Route>
            {!bridgeOnlyMode && <Route path="/distribution-program" component={DistributionProgram} />}
            <Route path="/status" component={StatusPage} />
            {bridgeOnlyMode && <Route path="/">
              <Bridge walletAddress={walletAddress} walletProvider={walletProvider} connectWallet={connectWallet} manageWallet={manageWallets} />
            </Route>}
            <Route component={() => bridgeOnlyMode ? <Redirect to="/" /> : <NotFound />} />
          </Switch>
          <footer className="page-footer"><span className="footer-brand"><span className="footer-logo-frame"><img src="/arithmos-logo.png" alt="Arithmos Network logo" /></span>Arithmos Network Portal</span><span>Network data is read directly from the configured RPC endpoint.</span><button onClick={() => copy(HEALTH_URL, 'Health endpoint')} data-testid="button-copy-health-url">Health endpoint <ExternalLink size={12} /></button></footer>
        </div>
      </main>
      {walletApp && (
        <div className="wallet-prompt-banner" role="status" data-testid="wallet-prompt-banner">
          <span><Wallet size={15} />Waiting for your wallet</span>
          <button type="button" onClick={() => openWalletApp()} data-testid="button-open-wallet-app">Open {walletApp.name}</button>
        </div>
      )}
      {notice && <div className="notice" role="status" data-testid="status-notice"><Check size={16} />{notice}<button aria-label="Dismiss notification" onClick={() => setNotice('')}><X size={15} /></button></div>}
      <OpenInWalletModal open={openInWalletOpen} onClose={() => setOpenInWalletOpen(false)} />
      <WalletConnectIntro open={walletIntroOpen} onClose={() => setWalletIntroOpen(false)} onBrowse={() => void browseWallets()} />
      <WalletAccountPanel
        open={walletAccountOpen}
        address={walletAddress}
        onClose={() => setWalletAccountOpen(false)}
        onSwitch={() => void manageWallets()}
        onDisconnect={() => void disconnectWallet()}
      />
    </div>
    </WouterRouter>
  );
}

function ExplorerPreview() {
  return (
    <iframe
      title="Arithmos Explorer preview"
      src={EXPLORER_PREVIEW_URL}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        border: 0,
        zIndex: 9999,
        background: '#f3f0e9',
      }}
    />
  );
}

function PageHeading({ eyebrow, title, description }: { eyebrow: string; title: string; description: string }) {
  return <div className="page-heading"><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>;
}

function StatusPanel({ state, refresh }: { state: HealthState; refresh: () => void }) {
  const label = state.phase === 'ready' ? 'Live RPC check passed' : state.phase === 'loading' ? 'Contacting network endpoint' : state.phase === 'mismatch' ? 'Unexpected chain response' : 'RPC check could not be verified';
  return (
    <section className={`status-panel ${state.phase}`} data-testid="status-network-health">
      <div className="status-symbol">{state.phase === 'ready' ? <Activity size={20} /> : state.phase === 'loading' ? <RefreshCw className="spin" size={19} /> : <CircleAlert size={20} />}</div>
      <div className="status-copy"><strong>{label}</strong><span>{state.phase === 'ready' ? `Connected to ${state.data?.network}. The endpoint reports the expected chain ID.` : state.phase === 'loading' ? 'Reading /healthz. No network values are assumed.' : state.error}</span></div>
      <button className="refresh-button" onClick={refresh} aria-label="Refresh network status" data-testid="button-refresh-status"><RefreshCw size={15} /><span>Refresh</span></button>
    </section>
  );
}

function Home({ state, refresh, copy }: { state: HealthState; refresh: () => void; copy: (text: string, name: string) => void }) {
  const live = state.phase === 'ready' ? state.data : undefined;
  return (
    <>
      <div className="overview-hero">
        <div className="hero-copy">
          <div className="eyebrow"><span className="eyebrow-rule" />NETWORK OPERATIONS / 01</div>
          <h1>Know what’s<br /><em>actually live.</em></h1>
          <p>A clear view of Arithmos network readiness, straight from the configured RPC. Planned capabilities stay clearly marked as planned.</p>
          <div className="hero-actions"><Link href="/developers" className="button-primary" data-testid="link-explore-developer-docs">Developer connection guide <ArrowRight size={16} /></Link><span className="hero-note"><ShieldCheck size={15} />Read-only status checks</span></div>
        </div>
        <div className="hero-art" aria-label="Abstract network topology illustration">
          <div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" />
          <div className="network-line line-a" /><div className="network-line line-b" /><div className="network-line line-c" /><div className="network-line line-d" />
          <span className="node node-center"><Blocks size={24} /></span><span className="node node-a" /><span className="node node-b" /><span className="node node-c" /><span className="node node-d" />
          <div className="art-caption"><span>NETWORK STATE</span><strong>{state.phase === 'ready' ? 'OBSERVED' : state.phase === 'loading' ? 'VERIFYING' : 'UNVERIFIED'}</strong></div>
          <div className="art-coordinate">37° 46′ N&nbsp; / &nbsp;122° 25′ W</div>
        </div>
      </div>
      <StatusPanel state={state} refresh={refresh} />
      <div className="section-header"><div><div className="eyebrow">LIVE OBSERVATION</div><h2>Network at a glance</h2></div><span className="live-tag"><span className="status-dot" />{state.phase === 'ready' ? 'LIVE DATA' : 'NO LIVE DATA'}</span></div>
      <div className="metric-grid">
        <Metric label="RPC status" value={live?.status || '—'} detail={live ? 'Reported by /healthz' : state.phase === 'loading' ? 'Awaiting endpoint response' : 'No verified response'} icon={<Activity size={18} />} testId="metric-rpc-status" />
        <Metric label="Network" value={live?.network || '—'} detail={live ? 'Reported by /healthz' : 'Not inferred from configuration'} icon={<Layers3 size={18} />} testId="metric-network-name" />
        <Metric label="Chain ID" value={live ? String(live.chainId) : '—'} detail={live ? `Expected ${EXPECTED_DECIMAL} · ${EXPECTED_HEX}` : `Expected ${EXPECTED_DECIMAL}`} icon={<Code2 size={18} />} testId="metric-chain-id" />
        <Metric label="Latest block" value={live ? String(live.blockNumber) : '—'} detail={live ? `Reported by /healthz` : 'No block data available'} icon={<Gauge size={18} />} testId="metric-block-number" />
      </div>
      <div className="lower-grid">
        <section className="info-card endpoint-card">
          <div className="card-topline"><span className="eyebrow">PRIMARY ACCESS</span><span className="card-index">01 / 03</span></div>
          <h3>One endpoint.<br />No assumptions.</h3>
          <p>The portal reads the health endpoint configured for this deployment. An unverified response is never presented as live network data.</p>
          <div className="endpoint-chip"><code>{RPC_URL}</code><button onClick={() => copy(RPC_URL, 'RPC URL')} aria-label="Copy RPC URL" data-testid="button-copy-rpc"><Clipboard size={15} /></button></div>
          <Link href="/developers" className="text-link">RPC connection details <ArrowUpRight size={14} /></Link>
        </section>
        <section className="info-card status-ledger">
          <div className="card-topline"><span className="eyebrow">CAPABILITY REGISTER</span><span className="card-index">LIVE / PLANNED</span></div>
          <Capability name="RPC endpoint" state={state.phase === 'ready' ? 'Responding' : state.phase === 'loading' ? 'Checking' : 'Unverified'} tone={state.phase === 'ready' ? 'green' : 'amber'} description="Direct /healthz response" />
          <Capability name="EVM compatibility" state="Expected" tone="neutral" description="Chain ID 7777002 · verify before use" />
          <Capability name="Block explorer" state="Not listed" tone="muted" description="No verified explorer URL published here" />
          <Capability name="Bridge" state="Unavailable" tone="muted" description="No live bridge is offered by this portal" />
        </section>
      </div>
      <section className="honesty-strip"><div className="honesty-icon"><CircleHelp size={19} /></div><div><strong>Configuration is not confirmation.</strong><p>Expected chain values describe the network configuration. Current status and block height appear only after a valid, matching live response.</p></div><Link href="/bridge" className="text-link">Bridge availability <ArrowRight size={14} /></Link></section>
    </>
  );
}

function Metric({ label, value, detail, icon, testId }: { label: string; value: string; detail: string; icon: ReactNode; testId: string }) {
  return <article className="metric-card" data-testid={testId}><div className="metric-label">{label}<span>{icon}</span></div><strong>{value}</strong><small>{detail}</small></article>;
}
function Capability({ name, state, tone, description }: { name: string; state: string; tone: string; description: string }) {
  return <div className="capability-row"><div className={`capability-bullet ${tone}`} /><div className="capability-detail"><strong>{name}</strong><span>{description}</span></div><span className={`capability-state ${tone}`}>{state}</span></div>;
}

function Developers({ state, refresh, copy, addNetwork }: { state: HealthState; refresh: () => void; copy: (text: string, name: string) => void; addNetwork: () => void }) {
  const canAdd = state.phase === 'ready' && !!state.data && normalizeChain(state.data.chainId) === EXPECTED_DECIMAL;
  return (
    <>
      <PageHeading eyebrow="BUILD ON ARITHMOS / 02" title="Connection details." description="Use the verified endpoint and confirm the network before sending anything. The instructions here connect a wallet only; they never submit transactions." />
      <div className="dev-status-row"><StatusPanel state={state} refresh={refresh} /><span className={`verification-pill ${canAdd ? 'verified' : ''}`}>{canAdd ? <Check size={14} /> : <CircleAlert size={14} />}{canAdd ? 'Live chain verified' : 'Wallet setup gated until verified'}</span></div>
      <div className="dev-layout">
        <div className="dev-main-column">
          <section className="doc-card">
            <div className="doc-card-heading"><div className="number-tag">01</div><div><div className="eyebrow">JSON-RPC</div><h2>RPC endpoint</h2></div></div>
            <p>Configure your application to use this HTTP JSON-RPC endpoint. Check its health response before relying on network data.</p>
            <CodeLine label="HTTP endpoint" value={RPC_URL} copy={() => copy(RPC_URL, 'RPC URL')} />
            <CodeLine label="Health check" value={`${HEALTH_URL}`} copy={() => copy(HEALTH_URL, 'Health URL')} />
            <div className="subtle-callout"><Activity size={16} /><span>Health is polled directly from <code>/healthz</code>. Readiness requires a healthy response and the expected chain ID.</span></div>
          </section>
          <section className="doc-card">
            <div className="doc-card-heading"><div className="number-tag">02</div><div><div className="eyebrow">NETWORK PARAMETERS</div><h2>Expected identity</h2></div></div>
            <p>These are expected configuration values, not proof that an endpoint is currently available.</p>
            <div className="parameter-list">
              <Parameter name="Network name" value={state.phase === 'ready' ? state.data?.network || '—' : 'Arithmos (expected)'} />
              <Parameter name="Chain ID" value={`${EXPECTED_DECIMAL}  /  ${EXPECTED_HEX}`} copy={() => copy(String(EXPECTED_DECIMAL), 'Chain ID')} />
              <Parameter name="Native currency" value="ARITHMOS (ARITHM)" />
              <Parameter name="Decimals" value="18" />
              <Parameter name="RPC URL" value={RPC_URL} copy={() => copy(RPC_URL, 'RPC URL')} />
            </div>
          </section>
          <section className="doc-card wallet-setup">
            <div className="doc-card-heading"><div className="number-tag">03</div><div><div className="eyebrow">WALLET</div><h2>Connect safely</h2></div></div>
            <p>Only add this network after a live response confirms the expected chain. Connecting a wallet does not authorize or submit transactions.</p>
            <ol className="steps"><li><span>1</span><div><strong>Verify the endpoint</strong><small>Wait for the live health check above to confirm the expected chain.</small></div></li><li><span>2</span><div><strong>Connect your wallet</strong><small>Use the wallet button in the header to request account access.</small></div></li><li><span>3</span><div><strong>Add the network</strong><small>Your wallet will show the configured RPC and currency details for review.</small></div></li></ol>
            <button className="button-primary" disabled={!canAdd} onClick={addNetwork} data-testid="button-add-network"><Wallet size={16} />{canAdd ? 'Add Arithmos to wallet' : 'Verify RPC to enable'}<ArrowRight size={15} /></button>
            {!canAdd && <div className="disabled-note">The wallet action is disabled until the live RPC confirms chain ID {EXPECTED_DECIMAL}.</div>}
          </section>
        </div>
        <aside className="dev-aside">
          <div className="aside-card dark-card"><div className="eyebrow">INTEGRATION CHECK</div><h3>Read the response.<br />Then decide.</h3><p>Do not infer readiness from the configured URL alone.</p><div className="mini-check"><span className={state.phase === 'ready' ? 'check-on' : ''}>{state.phase === 'ready' ? <Check size={14} /> : '01'}</span><div><strong>/healthz</strong><small>{state.phase === 'ready' ? 'Response received' : 'Waiting for valid response'}</small></div></div><div className="mini-check"><span className={state.phase === 'ready' ? 'check-on' : ''}>{state.phase === 'ready' ? <Check size={14} /> : '02'}</span><div><strong>Expected chain ID</strong><small>{state.phase === 'ready' ? `Verified · ${state.data?.chainId}` : '7777002 · 0x76aaea'}</small></div></div></div>
          <div className="aside-card"><div className="eyebrow">RPC EXAMPLE</div><h3>Check chain ID</h3><pre>{`curl -s ${RPC_URL} \\\n  -H 'Content-Type: application/json' \\\n  --data '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'`}</pre><button className="copy-code" onClick={() => copy(`curl -s ${RPC_URL} -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}'`, 'Example command')} data-testid="button-copy-example"><Clipboard size={13} />Copy example</button></div>
          <div className="aside-note"><CircleHelp size={16} /><p>Explorer, validator availability, and bridge support are not inferred from chain compatibility.</p></div>
        </aside>
      </div>
    </>
  );
}

function CodeLine({ label, value, copy }: { label: string; value: string; copy: () => void }) {
  return <div className="code-line"><span>{label}</span><code>{value}</code><button onClick={copy} aria-label={`Copy ${label}`} data-testid={`button-copy-${label.toLowerCase().replaceAll(' ', '-')}`}><Clipboard size={14} /></button></div>;
}
function Parameter({ name, value, copy }: { name: string; value: string; copy?: () => void }) {
  return <div className="parameter"><span>{name}</span><strong>{value}</strong>{copy && <button onClick={copy} aria-label={`Copy ${name}`} data-testid={`button-copy-param-${name.toLowerCase().replaceAll(' ', '-')}`}><Clipboard size={13} /></button>}</div>;
}

function Validators() {
  return (
    <>
      <PageHeading eyebrow="NETWORK PARTICIPATION / 03" title="Validator onboarding." description="Validator participation requires verified operator instructions. This portal does not publish a live validator program or imply that registration is open." />
      <div className="notice-banner"><div className="notice-banner-icon"><CircleAlert size={20} /></div><div><strong>Onboarding is not currently verified as available.</strong><p>No official validator registration path, minimum stake, rewards schedule, or supported client requirements are published here.</p></div><span className="availability-tag">NOT OPEN / UNVERIFIED</span></div>
      <div className="validator-layout">
        <section className="validator-main">
          <div className="section-header"><div><div className="eyebrow">WHAT OPERATORS SHOULD EXPECT</div><h2>Requirements before launch</h2></div><span className="card-index">REFERENCE / 01</span></div>
          <div className="requirement-list">
            <Requirement number="01" title="Published participation terms" text="Official eligibility, registration, and any stake or delegation requirements must be documented before operator onboarding." state="Not published here" />
            <Requirement number="02" title="Supported node software" text="A versioned client, installation process, and compatibility guidance should be provided through a verified source." state="Not published here" />
            <Requirement number="03" title="Network and peer configuration" text="Operators need authoritative chain configuration, peer discovery, ports, and sync instructions." state="Not published here" />
            <Requirement number="04" title="Security and key handling" text="Validator key generation, custody, rotation, and operational security procedures must be explicit." state="Not published here" />
            <Requirement number="05" title="Rewards and slashing policy" text="Any reward model, uptime expectations, and penalties must be defined in official documentation." state="Not published here" />
          </div>
          <div className="validator-footnote"><ShieldCheck size={16} /><span>Do not run validator software or send funds based on unverified instructions. Confirm all operational requirements with an official Arithmos source.</span></div>
        </section>
        <aside className="validator-aside">
          <div className="aside-card dark-card"><div className="eyebrow">CURRENT RECORD</div><div className="record-state">No verified<br /><em>program details.</em></div><div className="record-divider" /><div className="record-line"><span>Registration</span><strong>Not confirmed</strong></div><div className="record-line"><span>Minimum stake</span><strong>Not published</strong></div><div className="record-line"><span>Client support</span><strong>Not published</strong></div></div>
          <div className="aside-card"><div className="eyebrow">SAFE OPERATIONS</div><h3>Verify before<br />you provision.</h3><p>Requirements can change. Treat third-party guides and unofficial announcements as unverified until confirmed.</p><div className="safe-marker"><ShieldCheck size={16} />Operator guidance, not a launch notice</div></div>
        </aside>
      </div>
    </>
  );
}
function Requirement({ number, title, text, state }: { number: string; title: string; text: string; state: string }) {
  return <article className="requirement"><span className="requirement-number">{number}</span><div className="requirement-copy"><h3>{title}</h3><p>{text}</p></div><span className="requirement-state"><span />{state}</span></article>;
}

function NotFound() {
  return <div className="not-found"><div className="eyebrow">404 / ROUTE NOT FOUND</div><h1>This route<br /><em>isn't on the map.</em></h1><p>The portal could not find that page.</p><Link href="/" className="button-primary">Return to overview <ArrowRight size={15} /></Link></div>;
}

export default App;
