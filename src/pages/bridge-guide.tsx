import type { ReactNode } from "react";

type GuideTarget = "portfolio" | "factory" | "market" | "backing" | "ledger" | "pools" | "settings";

type GuideChapter = {
  id: string;
  title: string;
  summary: string;
  body: ReactNode;
};

function GoTo({ target, label, onNavigate }: { target: GuideTarget; label: string; onNavigate: (target: GuideTarget) => void }) {
  return (
    <button type="button" className="guide-goto" onClick={() => onNavigate(target)}>
      {label} →
    </button>
  );
}

/// In-app user guide for Arithmos Markets (multi-chain). Content only: it reads no chain data and sends no transactions.
export function BridgeGuide({ onNavigate }: { onNavigate: (target: GuideTarget) => void }) {
  const chapters: GuideChapter[] = [
    {
      id: "guide-concepts",
      title: "How Arithmos Markets works",
      summary: "Source chains, your Ledger, and the core actions.",
      body: (
        <>
          <p>
            Your original tokens stay on their <strong>source chain</strong>: <strong>Robinhood Chain</strong>,
            {" "}<strong>Ethereum</strong>, or any other EVM chain that is active on Arithmos. Your shielded balances live in your personal
            {" "}<strong>Arithmos Ledger</strong> on the <strong>Arithmos Network</strong> (Chain ID 7777002), where every action
            is authorized with a post-quantum ML-DSA signature. One Ledger holds tokens from every chain.
          </p>
          <p>
            The badge at the top right shows how many EVM chains are live. Click it to see the active chains and the
            chains anyone can activate.
          </p>
          <dl className="guide-terms">
            <div><dt>Shield</dt><dd>Moves tokens from your wallet on a source chain into your Arithmos Ledger. You receive the matching Arithmos market token 1:1, minus the bridge fee.</dd></div>
            <div><dt>Unshield</dt><dd>Returns tokens from your Ledger to your wallet on the token's source chain. It starts on Arithmos and finishes when you claim the release on the source chain.</dd></div>
            <div><dt>Add backing</dt><dd>Deposits tokens as backing for a market. Backing is locked for 7 days and earns a share of that market's fees.</dd></div>
            <div><dt>Register market</dt><dd>Creates the Arithmos market for a token that does not have one yet. The registering wallet becomes the market creator and earns creator fees.</dd></div>
            <div><dt>Activate a chain</dt><dd>Switches on a supported EVM chain that is not live yet by creating its first market there. Once activated, the chain is live for everyone.</dd></div>
          </dl>
        </>
      ),
    },
    {
      id: "guide-before",
      title: "Before you start",
      summary: "A wallet, a little gas on your source chain, and a few minutes for setup.",
      body: (
        <ul className="guide-list">
          <li>An EVM wallet such as MetaMask. The same wallet address is used on every chain and on Arithmos.</li>
          <li>
            A small amount of the <strong>native coin on each source chain you use</strong> (ETH on Robinhood Chain or
            Ethereum, BNB on BNB Smart Chain, and so on). It pays gas for approvals, Shield, Add backing, claims, and the small relay fee.
          </li>
          <li>A password for your Ledger, at least 8 characters long. It encrypts your ML-DSA key in this browser and is never sent to the relayer or the authorization service, so store it safely: Arithmos cannot recover it for you.</li>
          <li>A safe place for your <strong>.arithm backup file</strong>, such as a password manager, a notes app, or a USB drive.</li>
          <li>On a phone, a wallet app with a built-in browser (MetaMask, OKX Wallet, Trust Wallet, Coinbase Wallet, or similar). Arithmos opens inside that browser.</li>
          <li>The tokens you want to use, held in your wallet on their source chain.</li>
        </ul>
      ),
    },
    {
      id: "guide-setup",
      title: "Step 1 — Set up your Ledger",
      summary: "Create your Ledger, add the Arithmos network, and claim ARITHM for fees.",
      body: (
        <>
          <p>
            Open <strong>Portfolio</strong> and click <strong>Connect wallet</strong> in the top bar. On a phone, pick your wallet app
            first: Arithmos opens inside its built-in browser, where you connect with one tap. The <em>Getting started</em> panel
            then walks you through three steps:
          </p>
          <ol className="guide-steps">
            <li>
              <strong>Create your Ledger.</strong> Choose a password and click <strong>Create key</strong>, then save your backup:
              download the <strong>.arithm</strong> file or copy the backup text. Switch your wallet to Arithmos, allow the wallet
              connection, and approve two wallet signatures. The relayer pays the Arithmos gas, and your password and ML-DSA key
              never leave this device.
              When the panel shows <em>Your ledger is ready</em>, your Ledger address appears and can be copied.
            </li>
            <li>
              <strong>Add Arithmos to your wallet.</strong> Click the button to add or switch to the Arithmos network
              (Chain ID 7777002). This only changes your wallet's network; it does not send a transaction.
            </li>
            <li>
              <strong>Claim 10 ARITHM for fees.</strong> Each wallet can claim once, and the relayer pays the claim gas.
              If the faucet shows <em>Coming soon</em>, it is not funded yet and you can skip this step for now.
            </li>
          </ol>
          <GoTo target="portfolio" label="Open Portfolio" onNavigate={onNavigate} />
        </>
      ),
    },
    {
      id: "guide-factory",
      title: "Step 2 — Find or register a market",
      summary: "Paste a token address; Arithmos checks every supported chain for it.",
      body: (
        <>
          <p>
            Every token needs an Arithmos market before it can be shielded. Open <strong>Markets</strong> and use the chain
            buttons or the search box (symbol, name, or contract address) to look for it. If it is listed, skip to Step 3.
            Otherwise:
          </p>
          <ol className="guide-steps">
            <li>Open <strong>Factory</strong>, paste the token's contract address, and click <strong>Check address</strong>.</li>
            <li>
              Arithmos lists every supported chain that has a token at that address, with a chain badge and any label
              (see below). Active chains come first.
            </li>
            <li>
              On an active chain, click <strong>Register on [chain]</strong>. Your wallet switches to that chain, two
              independent attestors check the token, and you confirm one transaction. The Arithmos market appears a minute
              or two later.
            </li>
            <li>If a chain shows <strong>Activate [chain]</strong>, it is not live yet. See <em>Activate a new chain</em> below.</li>
            <li>If the market already exists, the result offers <strong>Open Shield</strong>.</li>
          </ol>
          <div className="guide-callout">
            <strong>Which tokens can be listed</strong>
            <ul className="guide-list">
              <li><strong>Robinhood Chain:</strong> tokenized stocks and assets on the reviewed Robinhood allowlist, and PonsFamily launches.</li>
              <li><strong>Every other chain:</strong> any standard ERC-20 token. Rebasing tokens (whose balances change on their own) are not supported.</li>
              <li><strong>Native coins</strong> (ETH, BNB, and so on) have no contract. Their markets are created when a chain goes live; they appear in Markets as <em>Native ETH</em>.</li>
            </ul>
          </div>
          <div className="guide-callout">
            <strong>Labels</strong>
            <ul className="guide-list">
              <li><strong>Official</strong>: the chain's native coin, the issuer's own stablecoins (such as USDC, USDT, and USDG), and a short list of reviewed tokens.</li>
              <li><strong>Robinhood stock</strong>: a tokenized stock on the Robinhood allowlist.</li>
              <li><strong>PonsFamily</strong>: a token launched on PonsFamily, checked on-chain.</li>
              <li><strong>Ondo official token</strong>: an Ondo Global Markets tokenized stock or ETF on Ethereum.</li>
              <li>No label does not mean unsafe, but always check the exact contract address yourself.</li>
            </ul>
          </div>
          <GoTo target="factory" label="Open Factory" onNavigate={onNavigate} />
        </>
      ),
    },
    {
      id: "guide-activate",
      title: "Activate a new chain",
      summary: "Switch on a supported EVM chain for everyone by creating its first market there.",
      body: (
        <>
          <ol className="guide-steps">
            <li>Click the <strong>EVM chains live</strong> badge at the top right, or <strong>Activate [chain]</strong> in a Factory result.</li>
            <li>Under <strong>Available to activate</strong>, click <strong>Activate</strong> on the chain. The one-time activation cost is shown in that chain's native coin before you confirm.</li>
            <li>Click <strong>Pay and activate</strong> and confirm the payment in your wallet. Your wallet switches to that chain first.</li>
            <li>Follow the progress: <em>Paid → Deploying vault → Verifying → Active</em>. You can close the window; the activation keeps running and resumes when you come back.</li>
            <li>Once the chain is active, the window offers to register its native coin and official stablecoins right away.</li>
          </ol>
          <p>
            If the vault cannot be deployed, or another wallet activated the same chain first, your payment is refunded
            on that chain automatically. More chains are added over time.
          </p>
        </>
      ),
    },
    {
      id: "guide-shield",
      title: "Step 3 — Shield tokens into your Ledger",
      summary: "Move tokens from their source chain into your Arithmos Ledger.",
      body: (
        <>
          <ol className="guide-steps">
            <li>Open <strong>Markets</strong> (or the wallet view in <strong>Portfolio</strong>) and click <strong>Shield</strong> on the market you want. The chain badge on each card shows where the token lives.</li>
            <li>Enter an amount or use a quick pick. Your balance on that chain is shown above the field.</li>
            <li>Check the <strong>relay fee</strong>. It is a small amount of the chain's native coin, paid with the deposit, that covers the relayer's gas for crediting Arithmos (live gas plus 20%).</li>
            <li>Click <strong>Approve and Shield</strong> (or <strong>Shield</strong> for a native coin, which needs no approval). Your wallet switches to the right chain automatically; confirm each prompt.</li>
            <li>After the source chain confirms the deposit (12 blocks), the relayer credits it on Arithmos and the tokens appear under <strong>Portfolio → Arithmos Ledger</strong>. You can close the window while it settles.</li>
          </ol>
          <GoTo target="market" label="Open Markets" onNavigate={onNavigate} />
        </>
      ),
    },
    {
      id: "guide-portfolio",
      title: "Step 4 — Track your balances",
      summary: "Your wallet on every active chain, and your Arithmos Ledger.",
      body: (
        <>
          <p><strong>Portfolio</strong> has two views. Select a card at the top to switch between them. Use the chain buttons and the search box above the list to narrow it down.</p>
          <ul className="guide-list">
            <li>
              <strong>Wallet (all chains):</strong> every market with your balance on its source chain, the live price,
              {" "}<strong>Shield</strong> and <strong>Add backing</strong>, plus your <strong>creator fees</strong> and
              {" "}<strong>backer fees</strong> with their claim buttons. Releases that are waiting for you appear at the top under <strong>Ready to claim</strong>.
            </li>
            <li>
              <strong>Arithmos Ledger (Balances):</strong> only the tokens you hold in your Ledger, with <strong>Unshield</strong> and
              {" "}<strong>Send to Ledger</strong>. Markets with a zero Ledger balance are hidden.
            </li>
          </ul>
          <p>Lists are ordered by chain: Robinhood first, then Ethereum, then other chains in the order they were activated.</p>
          <GoTo target="portfolio" label="Open Portfolio" onNavigate={onNavigate} />
        </>
      ),
    },
    {
      id: "guide-unshield",
      title: "Step 5 — Unshield and claim on the source chain",
      summary: "Withdraw from your Ledger, then claim the original tokens on their chain.",
      body: (
        <>
          <ol className="guide-steps">
            <li>In <strong>Portfolio → Arithmos Ledger</strong>, click <strong>Unshield</strong> on the token.</li>
            <li>Enter the amount and your <strong>Ledger password</strong>. The password unlocks your ML-DSA key only in this browser.</li>
            <li>Click <strong>Authorize Unshield</strong> and confirm in your wallet. Unshield starts on Arithmos, so switch to Arithmos if prompted.</li>
            <li>
              Once Arithmos confirms, the attestors prepare your release. When it is ready, the window shows
              {" "}<em>Ready to claim on [chain]</em>.
            </li>
            <li>
              Click <strong>Claim on [chain]</strong>. Your wallet switches to the source chain and you confirm one
              transaction, paying that chain's gas. The tokens arrive in your wallet and the window shows
              {" "}<em>Completed</em>.
            </li>
          </ol>
          <div className="guide-callout">
            <strong>You can claim later</strong>
            <p>
              You can close the window once the release is ready. It stays under <strong>Portfolio → Ready to claim</strong>
              {" "}until you claim it, even after you leave the page. Keep a little native coin on that chain for the claim's gas.
            </p>
          </div>
        </>
      ),
    },
    {
      id: "guide-backing",
      title: "Step 6 — Back a market and earn fees",
      summary: "Provide backing, earn a share of fees, and exit after the lock period.",
      body: (
        <>
          <ol className="guide-steps">
            <li>Click <strong>Add backing</strong> on a market in <strong>Markets</strong> or <strong>Portfolio</strong>.</li>
            <li>Enter an amount and confirm. The flow matches Shield, including the relay fee and the automatic chain switch.</li>
            <li>Your position appears under <strong>Add backing</strong> once the deposit is verified on-chain, with its unlock time.</li>
            <li>
              Backing is <strong>locked for 7 days</strong>. After that, click <strong>Exit backing</strong> and
              {" "}<strong>Authorize backing exit</strong> with your Ledger password. Like Unshield, it starts on Arithmos and
              finishes when you <strong>Claim on [chain]</strong>.
            </li>
          </ol>
          <GoTo target="backing" label="Open Add backing" onNavigate={onNavigate} />
        </>
      ),
    },
    {
      id: "guide-fees",
      title: "Fees and rewards",
      summary: "Where the 1% bridge fee goes, the relay fee, and how to claim your share.",
      body: (
        <>
          <p>A <strong>1% bridge fee</strong> applies to Shield and Unshield. It is split as follows:</p>
          <table className="guide-table">
            <thead><tr><th>Recipient</th><th>Share</th></tr></thead>
            <tbody>
              <tr><td>Backers of the market (proportional to their backing)</td><td>0.50%</td></tr>
              <tr><td>The market creator</td><td>0.20%</td></tr>
              <tr><td>The Arithmos Foundation</td><td>0.30%</td></tr>
            </tbody>
          </table>
          <p>
            The remaining 99% is credited to you. Creator and backer fees accumulate per market, in that market's token,
            on its source chain. Claim them from <strong>Portfolio → Wallet</strong>; your wallet switches to the right
            chain, and the claim is then settled on Arithmos.
          </p>
          <p>
            Separately, Shield and Add backing include a small <strong>relay fee</strong> in the source chain's native coin,
            shown before you confirm. It pays the relayer's gas and is not part of the 1%.
          </p>
        </>
      ),
    },
    {
      id: "guide-other",
      title: "Ledger transfer and Pools",
      summary: "Features that are being rolled out.",
      body: (
        <ul className="guide-list">
          <li><strong>Ledger transfer:</strong> sends tokens from your Ledger to another Arithmos Ledger with your password and ML-DSA authorization. It stays disabled until that authorization is deployed.</li>
          <li><strong>Pools:</strong> coming soon. Pools will let you swap shielded tokens directly inside your Ledger without unshielding.</li>
        </ul>
      ),
    },
    {
      id: "guide-settings",
      title: "Settings and your Ledger key",
      summary: "Back up and restore your key.",
      body: (
        <>
          <p>
            Your ML-DSA key lives only in the browser where you created your Ledger. Open <strong>Settings</strong> (in the sidebar,
            just above Guide, or under More in the bottom bar on a phone) to see whether this browser holds the key, whether its backup is
            saved, and whether it matches the key registered on Arithmos.
          </p>
          <ol className="guide-steps">
            <li>
              <strong>Back up key.</strong> Download the <strong>.arithm</strong> file or copy the backup text.
              The backup stays encrypted with your password.
            </li>
            <li>
              <strong>Restore key to this browser.</strong> On a new phone, computer, or browser, connect the same wallet and choose
              Restore. Choose your .arithm file or paste the backup text, and enter your password. The key is checked against
              the one registered for your wallet before it is kept. No transaction is sent.
            </li>
          </ol>
          <p>If a backup is lost and the password forgotten, the key cannot be recovered. Keep both safe.</p>
          <GoTo target="settings" label="Open Settings" onNavigate={onNavigate} />
        </>
      ),
    },
    {
      id: "guide-security",
      title: "Security tips",
      summary: "Keep your Ledger and wallet safe.",
      body: (
        <ul className="guide-list">
          <li>Never share your Ledger password, wallet seed phrase, or private key. Arithmos will never ask for them.</li>
          <li>Your Ledger password cannot be recovered. Use a password manager.</li>
          <li>Keep your <strong>.arithm backup</strong> and your password in separate safe places. Each is useless without the other.</li>
          <li>
            If your Ledger ever says its key was replaced recently and you did not do it, your wallet may be compromised.
            Transfers and Unshields pause for 7 days after a key is replaced, so your Ledger balance stays put while you act.
          </li>
          <li>The same address can hold different tokens on different chains. Check the chain badge and the exact contract address before registering or shielding.</li>
          <li>Review every wallet prompt: the network, the contract, and the amount.</li>
          <li>Use the explorer links next to each transaction to verify it on the source chain or on Arithmos.</li>
        </ul>
      ),
    },
    {
      id: "guide-troubleshooting",
      title: "Troubleshooting",
      summary: "Common messages and what to do.",
      body: (
        <dl className="guide-terms">
          <div><dt>"Switch to [chain]" / "Switch to Arithmos"</dt><dd>Your wallet is on the wrong network for this action. Click the button and approve the switch. If your wallet does not know the chain yet, it asks to add it first.</dd></div>
          <div><dt>"You rejected the request in your wallet"</dt><dd>The transaction was cancelled in your wallet and nothing was sent. You can try again.</dd></div>
          <div><dt>"Create Ledger first"</dt><dd>Your wallet has no Arithmos Ledger yet. Complete Step 1 in Portfolio.</dd></div>
          <div><dt>A Shield has not shown up in my Ledger</dt><dd>The source chain needs 12 confirmations before the relayer credits Arithmos, so the wait depends on that chain&apos;s block time. The <a href="/status">status page</a> shows a live estimate for every active chain. Balances refresh automatically.</dd></div>
          <div><dt>My Unshield is waiting</dt><dd>Once the release is ready, it appears under Portfolio → Ready to claim. Click Claim on [chain] and confirm in your wallet.</dd></div>
          <div><dt>A token is rejected in Factory</dt><dd>On Robinhood Chain it must be on the allowlist or a PonsFamily launch. On other chains it must be a standard ERC-20; rebasing tokens are refused.</dd></div>
          <div><dt>The chain I need is not listed</dt><dd>Open the chains badge. If the chain is under Available to activate, you can activate it. Other chains are added over time.</dd></div>
        </dl>
      ),
    },
  ];

  return (
    <section className="guide-section" aria-label="Arithmos Markets guide">
      <div className="portfolio-welcome guide-banner">
        <div className="portfolio-welcome-copy">
          <span className="portfolio-eyebrow">USER GUIDE · ARITHMOS MARKETS</span>
          <h3>Everything you need to shield, back, and unshield on every chain.</h3>
          <p>Follow the steps in order the first time. Each step links to the page where you complete it.</p>
        </div>
      </div>
      <figure className="bridge-panel guide-video" id="guide-video">
        <span className="portfolio-eyebrow">VIDEO WALKTHROUGH · 1:46</span>
        <video
          controls
          playsInline
          preload="metadata"
          poster="/guide/arithmos-markets-tutorial-poster.jpg?v=2026-12-14-146"
        >
          <source src="/guide/arithmos-markets-tutorial.mp4?v=2026-12-14-146" type="video/mp4" />
          <track kind="captions" src="/guide/arithmos-markets-tutorial.en.vtt?v=2026-12-14-146" srcLang="en" label="English" />
          Your browser cannot play this video.
        </video>
        <figcaption>
          A short tour: connect (on a phone, inside your wallet app), create your Ledger key and save its backup, find a market on any chain, shield with the relay fee,
          unshield and claim on the source chain, activate a new chain, and restore your key from Settings on a new device.
          Balances and transactions shown in the video are demo data.
        </figcaption>
      </figure>
      <nav className="bridge-panel guide-toc" aria-label="Guide contents">
        <span className="portfolio-eyebrow">CONTENTS</span>
        <ol>
          {chapters.map(chapter => (
            <li key={chapter.id}><a href={`#${chapter.id}`}>{chapter.title}</a></li>
          ))}
        </ol>
      </nav>
      {chapters.map((chapter, index) => (
        <article className="bridge-panel guide-chapter" id={chapter.id} key={chapter.id}>
          <span className="portfolio-eyebrow">{String(index + 1).padStart(2, "0")}</span>
          <h4>{chapter.title}</h4>
          <p className="guide-summary">{chapter.summary}</p>
          <div className="guide-body">{chapter.body}</div>
        </article>
      ))}
    </section>
  );
}
