import { useEffect } from 'react';
import { ArrowUpRight, CircleAlert, Clock3, ExternalLink, Gift, ShieldCheck, WalletCards } from 'lucide-react';

const pageTitle = 'Arithmos Distribution Program | ARITHM Rewards & Rules';
const pageDescription = 'The Arithmos community escrow is active and the distribution worker has started submitting payouts. Review the program limits and on-chain activity.';
const pageUrl = 'https://network.arithmos.fun/distribution-program';

function updateMeta(selector: string, attribute: string, value: string) {
  const element = document.querySelector(selector);
  if (!element) return () => {};
  const previous = element.getAttribute(attribute);
  element.setAttribute(attribute, value);
  return () => {
    if (previous === null) element.removeAttribute(attribute);
    else element.setAttribute(attribute, previous);
  };
}

export default function DistributionProgram() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = pageTitle;
    const restoreDescription = updateMeta('meta[name="description"]', 'content', pageDescription);
    const restoreOgTitle = updateMeta('meta[property="og:title"]', 'content', pageTitle);
    const restoreOgDescription = updateMeta('meta[property="og:description"]', 'content', pageDescription);
    const restoreOgUrl = updateMeta('meta[property="og:url"]', 'content', pageUrl);
    const restoreTwitterTitle = updateMeta('meta[name="twitter:title"]', 'content', pageTitle);
    const restoreTwitterDescription = updateMeta('meta[name="twitter:description"]', 'content', pageDescription);
    const restoreCanonical = updateMeta('link[rel="canonical"]', 'href', pageUrl);

    return () => {
      document.title = previousTitle;
      restoreDescription();
      restoreOgTitle();
      restoreOgDescription();
      restoreOgUrl();
      restoreTwitterTitle();
      restoreTwitterDescription();
      restoreCanonical();
    };
  }, []);

  return (
    <>
      <div className="page-heading">
        <div className="eyebrow">COMMUNITY PROGRAM / 05</div>
        <h1>Community distribution.</h1>
        <p>Review the funded program limits and payout cadence. The escrow is active and the worker has begun submitting transfers; check the explorer for current on-chain activity.</p>
      </div>

      <section className="distribution-status" aria-labelledby="distribution-status-title" data-testid="status-distribution-program">
        <div className="distribution-status-icon"><CircleAlert size={20} /></div>
        <div className="distribution-status-copy">
          <span className="eyebrow">PROGRAM STATUS</span>
          <h2 id="distribution-status-title">Payouts live</h2>
          <p>The 5,000,000 ARITHM escrow is active and the worker has submitted payouts on-chain. Follow the explorer for the latest transfers and program total.</p>
        </div>
        <span className="distribution-status-tag">LIVE</span>
      </section>

      <section className="distribution-metrics" aria-label="Program limits">
        <article className="distribution-metric" data-testid="metric-distribution-pool">
          <span>Total payout pool</span>
          <strong>5,000,000</strong>
          <small>ARITHM maximum</small>
        </article>
        <article className="distribution-metric" data-testid="metric-wallet-cap">
          <span>Per-wallet cap</span>
          <strong>50,000</strong>
          <small>ARITHM maximum</small>
        </article>
        <article className="distribution-metric" data-testid="metric-transfer-range">
          <span>Each payout</span>
          <strong>1–10</strong>
          <small>ARITHM per transfer</small>
        </article>
        <article className="distribution-metric" data-testid="metric-total-spend-cap">
          <span>Total spending cap</span>
          <strong>6,000,000</strong>
          <small>ARITHM, including gas</small>
        </article>
      </section>

      <div className="distribution-layout">
        <section className="distribution-card" aria-labelledby="distribution-rules-title">
          <div className="distribution-card-heading">
            <span className="distribution-card-icon"><Gift size={17} /></span>
            <div>
              <div className="eyebrow">APPROVED PAYOUT RULES</div>
              <h2 id="distribution-rules-title">How the distribution works</h2>
            </div>
          </div>
          <ol className="distribution-rules">
            <li><span>01</span><div><strong>Eligible recipients</strong><p>The deployed contract has 100 public, immutable participant wallet addresses. The program owner confirmed opt-in; that confirmation has not been independently verified. No one should share a private key.</p></div></li>
            <li><span>02</span><div><strong>Rotating payouts</strong><p>When the worker is running, it sends no more than one 1–10 ARITHM payout per block, rotating through eligible wallets and skipping any wallet that has reached its cap. Amounts are selected by the worker; this is not independently verifiable randomness.</p></div></li>
            <li><span>03</span><div><strong>Hard limits</strong><p>A wallet stops receiving payouts at 50,000 ARITHM. The program stops at 5,000,000 ARITHM in payouts or 6,000,000 ARITHM in total spending, including gas—whichever limit is reached first.</p></div></li>
            <li><span>04</span><div><strong>Published operating status</strong><p>The worker has started submitting payouts. Verify current totals and individual transactions on the public explorer.</p></div></li>
          </ol>
        </section>

        <aside className="distribution-aside">
          <section className="distribution-card distribution-cadence">
            <div className="distribution-card-heading">
              <span className="distribution-card-icon"><Clock3 size={17} /></span>
              <div>
                <div className="eyebrow">ESTIMATED CADENCE</div>
                <h2>One payout per block</h2>
              </div>
            </div>
            <p>At a roughly two-second block target, one payout per block could mean about 43,200 program transactions per day. With 100 eligible wallets, the rotation would revisit each wallet about every 200 seconds on average. Actual timing depends on block production.</p>
          </section>

          <section className="distribution-transparency" aria-labelledby="distribution-transparency-title">
            <div className="distribution-transparency-icon"><ShieldCheck size={18} /></div>
            <div>
              <h2 id="distribution-transparency-title">Treasury rewards, clearly labeled</h2>
              <p>These are program-funded transfers, not independent user activity or validator rewards. Explorer transaction counts should not be presented as proof of organic adoption.</p>
            </div>
          </section>

          <section className="distribution-card distribution-safety">
            <div className="distribution-card-heading">
              <span className="distribution-card-icon"><WalletCards size={17} /></span>
              <div>
                <div className="eyebrow">PARTICIPANT SAFETY</div>
                <h2>No private keys required</h2>
              </div>
            </div>
            <p>Only a public wallet address is needed to receive a transfer. Never send ARITHM to claim a reward, and never share a seed phrase or private key.</p>
            <a className="distribution-explorer-link" href="https://explorer.arithmos.fun" target="_blank" rel="noopener noreferrer" data-testid="link-distribution-explorer">
              View the Arithmos Explorer <ArrowUpRight size={14} />
            </a>
          </section>
        </aside>
      </div>

      <section className="distribution-footnote" data-testid="text-distribution-disclaimer">
        <ExternalLink size={15} />
        <p>The escrow is funded and active, and payouts have started. Program limits do not guarantee that any participant will receive a payment or a particular schedule.</p>
      </section>
    </>
  );
}
