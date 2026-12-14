import { useEffect, useState } from "react";
import { ArrowUpRight, Check, Copy, LockKeyhole, LogOut, X } from "lucide-react";

type WalletConnectIntroProps = {
  open: boolean;
  onClose: () => void;
  onBrowse: () => void;
};

type WalletAccountPanelProps = {
  open: boolean;
  address: string;
  onClose: () => void;
  onSwitch: () => void;
  onDisconnect: () => void;
};

function useModalLock(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);
}

const CONNECT_CONSENT_KEY = "arithmos:connect-consent:v1";
const CONSENT_ITEMS = [
  "My ML-DSA Ledger key is created and kept only in this browser. It is never sent to Arithmos or the relayer.",
  "I will save my .arithm backup and remember my password. Neither can be recovered for me.",
  "Connecting shares my wallet address only. Nothing is signed until I approve it in my wallet.",
];

function readConsent() {
  try {
    return window.localStorage.getItem(CONNECT_CONSENT_KEY) === "1";
  } catch {
    return false;
  }
}

export function WalletConnectIntro({ open, onClose, onBrowse }: WalletConnectIntroProps) {
  useModalLock(open, onClose);
  const [checked, setChecked] = useState<boolean[]>(() => CONSENT_ITEMS.map(() => readConsent()));
  useEffect(() => {
    if (open) setChecked(CONSENT_ITEMS.map(() => readConsent()));
  }, [open]);
  if (!open) return null;
  const allChecked = checked.every(Boolean);
  const browse = () => {
    if (!allChecked) return;
    try {
      window.localStorage.setItem(CONNECT_CONSENT_KEY, "1");
    } catch {
      // Not saved; the checklist simply shows again next time.
    }
    onBrowse();
  };
  const base = import.meta.env.BASE_URL;

  return (
    <div
      className="wallet-intro-scrim"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="wallet-intro-modal open-in-wallet-modal connect-wallet-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-intro-title"
        aria-describedby="wallet-intro-description"
        data-testid="connect-wallet-modal"
      >
        <div className="wallet-intro-copy">
          <button
            type="button"
            className="wallet-intro-close"
            aria-label="Close wallet connection"
            autoFocus
            onClick={onClose}
            data-testid="button-close-wallet-intro"
          >
            <X size={19} />
          </button>
          <div className="wallet-intro-brand">
            <img src={`${base}arithmos-logo.png`} alt="" />
            <span>ARITHMOS</span>
          </div>
          <div className="connect-wallet-hero" aria-hidden="true">
            <video
              className="connect-wallet-video"
              src={`${base}media/wallet-desktop.mp4?v=1`}
              poster={`${base}media/wallet-desktop-poster.jpg?v=1`}
              autoPlay
              muted
              loop
              playsInline
            />
          </div>
          <h2 id="wallet-intro-title">Connect your wallet</h2>
          <p id="wallet-intro-description">Your wallet is your identity on Arithmos. Your Ledger key stays with you.</p>
          <ul className="connect-wallet-consent" aria-label="Before you connect">
            {CONSENT_ITEMS.map((item, index) => (
              <li key={item}>
                <label>
                  <input
                    type="checkbox"
                    checked={checked[index]}
                    onChange={event => setChecked(previous => previous.map((value, i) => (i === index ? event.target.checked : value)))}
                    data-testid={`checkbox-connect-consent-${index}`}
                  />
                  <span>{item}</span>
                </label>
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="wallet-intro-browse"
            onClick={browse}
            disabled={!allChecked}
            data-testid="button-browse-wallets"
          >
            <span>Browse wallets</span>
            <ArrowUpRight size={19} />
          </button>
          {!allChecked && <small className="connect-wallet-hint">Tick all three to continue.</small>}
          <div className="wallet-intro-safety">
            <LockKeyhole size={17} />
            <span>Arithmos never asks for your seed phrase, private key, or Ledger password.</span>
          </div>
        </div>
      </section>
    </div>
  );
}

export function WalletAccountPanel({
  open,
  address,
  onClose,
  onSwitch,
  onDisconnect,
}: WalletAccountPanelProps) {
  useModalLock(open, onClose);
  if (!open) return null;

  return (
    <div
      className="wallet-account-scrim"
      role="presentation"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="wallet-account-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-account-title"
      >
        <button
          type="button"
          className="wallet-intro-close"
          aria-label="Close wallet options"
          autoFocus
          onClick={onClose}
          data-testid="button-close-wallet-options"
        >
          <X size={19} />
        </button>
        <span className="wallet-account-eyebrow">WALLET CONNECTED</span>
        <h2 id="wallet-account-title">Your wallet</h2>
        <code className="wallet-account-address" title={address}>{address}</code>
        <button
          type="button"
          className="wallet-account-switch"
          onClick={onSwitch}
          data-testid="button-switch-wallet"
        >
          Choose another wallet or account
        </button>
        <button
          type="button"
          className="wallet-account-disconnect"
          onClick={onDisconnect}
          data-testid="button-disconnect-wallet"
        >
          <LogOut size={16} />Disconnect wallet
        </button>
        <p>Reopen Browse wallets to reconnect a recent wallet or choose another one.</p>
      </section>
    </div>
  );
}

/** Links that open this page inside a wallet app's built-in browser (from each wallet's own docs). */
export function walletBrowserLinks(href: string) {
  const url = new URL(href);
  const encoded = encodeURIComponent(href);
  return [
    { id: "metamask", name: "MetaMask", icon: "metamask", href: `https://link.metamask.io/dapp/${url.host}${url.pathname}${url.search}${url.hash}` },
    { id: "okx", name: "OKX Wallet", icon: "okx", href: `https://web3.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encoded}`)}` },
    { id: "trust", name: "Trust Wallet", icon: "trust", href: `https://link.trustwallet.com/open_url?coin_id=60&url=${encoded}` },
    { id: "coinbase", name: "Coinbase Wallet", icon: "coinbase", href: `https://go.cb-w.com/dapp?cb_url=${encoded}` },
  ];
}

type OpenInWalletProps = { open: boolean; onClose: () => void };

/** Phones outside a wallet browser: open Arithmos inside the wallet app instead of connecting from here. */
export function OpenInWalletModal({ open, onClose }: OpenInWalletProps) {
  useModalLock(open, onClose);
  const [copied, setCopied] = useState(false);
  if (!open) return null;
  const href = window.location.href;
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="wallet-intro-scrim" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="wallet-intro-modal open-in-wallet-modal" role="dialog" aria-modal="true" aria-labelledby="open-in-wallet-title" data-testid="open-in-wallet-modal">
        <div className="wallet-intro-copy">
          <button type="button" className="wallet-intro-close" aria-label="Close" autoFocus onClick={onClose} data-testid="button-close-open-in-wallet">
            <X size={19} />
          </button>
          <div className="wallet-intro-brand">
            <img src={`${import.meta.env.BASE_URL}arithmos-logo.png`} alt="" />
            <span>ARITHMOS</span>
          </div>
          <h2 id="open-in-wallet-title">Open Arithmos in your wallet app</h2>
          <p>On a phone, Arithmos works inside your wallet&rsquo;s browser. Pick your wallet:</p>
          <div className="open-in-wallet-list">
            {walletBrowserLinks(href).map(wallet => (
              <a key={wallet.id} className="open-in-wallet-option" href={wallet.href} rel="noopener noreferrer" data-testid={`link-open-in-${wallet.id}`}>
                <img className="open-in-wallet-mark" src={`${import.meta.env.BASE_URL}icons/wallets/${wallet.icon}.svg`} alt="" width={34} height={34} />
                <span>{wallet.name}</span>
                <ArrowUpRight size={17} />
              </a>
            ))}
          </div>
          <div className="open-in-wallet-copy">
            <div className="open-in-wallet-copy-text">
              <span>Using another wallet? Open its browser and paste this link.</span>
              <button type="button" onClick={() => void copyLink()} data-testid="button-copy-wallet-link">
                {copied ? <><Check size={15} />Copied</> : <><Copy size={15} />Copy link</>}
              </button>
            </div>
            <PasteInWalletAnimation />
          </div>
          <div className="wallet-intro-safety">
            <LockKeyhole size={17} />
            <span>Your wallet app opens this same page. Nothing is signed until you approve it there.</span>
          </div>
        </div>
      </section>
    </div>
  );
}

/** Looping clip of the guide's character pasting the link into a wallet app on a phone. */
function PasteInWalletAnimation() {
  const base = import.meta.env.BASE_URL;
  return (
    <video
      className="paste-anim-video"
      src={`${base}media/wallet-phone.mp4?v=1`}
      poster={`${base}media/wallet-phone-poster.jpg?v=1`}
      autoPlay
      muted
      loop
      playsInline
      aria-hidden="true"
      data-testid="wallet-phone-animation"
    />
  );
}
