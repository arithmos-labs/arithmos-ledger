import { useEffect, useState } from "react";
import { Check, Download, KeyRound, Moon, Sun, Wallet } from "lucide-react";
import { storedUserLedgerCredential } from "../lib/user-ledger-client";

function StatusLine({ label, value, tone }: { label: string; value: string; tone: "good" | "warn" | "muted" }) {
  return (
    <div className="settings-status-line">
      <span>{label}</span>
      <strong className={`settings-status-${tone}`}>{tone === "good" && <Check size={11} />}{value}</strong>
    </div>
  );
}

/// Settings: Ledger key, appearance and wallet.
export function BridgeSettings({
  walletAddress,
  ledgerReady,
  ledgerAddress,
  registeredKeyHash,
  keyStored,
  backupConfirmed,
  onBackup,
  onRestore,
  theme,
  onTheme,
  connectWallet,
  manageWallet,
}: {
  walletAddress: string;
  ledgerReady: boolean;
  ledgerAddress?: string;
  registeredKeyHash?: string | null;
  keyStored: boolean;
  backupConfirmed: boolean;
  onBackup: () => void;
  onRestore: () => void;
  theme: "light" | "dark";
  onTheme: (theme: "light" | "dark") => void;
  connectWallet: () => void;
  manageWallet: () => void;
}) {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    navigator.storage?.persisted?.().then(value => { if (active) setPersisted(value); }).catch(() => {});
    return () => { active = false; };
  }, [keyStored]);

  const stored = walletAddress ? storedUserLedgerCredential(walletAddress) : null;
  const keyMatches = stored && registeredKeyHash
    ? stored.publicKeyHash.toLowerCase() === registeredKeyHash.toLowerCase()
    : null;

  return (
    <div className="settings-grid" data-testid="settings-section">
      <section className="bridge-panel settings-card">
        <header><KeyRound size={16} /><div><h3>Ledger key</h3><p>Your ML-DSA key signs every transfer and Unshield. It lives only in this browser.</p></div></header>
        {!walletAddress ? (
          <p className="settings-empty">Connect a wallet to manage its Ledger key.</p>
        ) : !ledgerReady ? (
          <p className="settings-empty">This wallet has no Ledger yet. Create one from Portfolio; your key and backup are made during setup.</p>
        ) : (
          <>
            <div className="settings-status">
              <StatusLine label="Key in this browser" value={keyStored ? "Yes" : "Not here"} tone={keyStored ? "good" : "warn"} />
              {keyStored && <StatusLine label="Backup" value={backupConfirmed ? "Saved" : "Not saved yet"} tone={backupConfirmed ? "good" : "warn"} />}
              {keyStored && keyMatches !== null && <StatusLine label="Matches the key on Arithmos" value={keyMatches ? "Yes" : "No"} tone={keyMatches ? "good" : "warn"} />}
              {keyStored && <StatusLine label="Browser storage" value={persisted ? "Protected" : "Standard (keep your backup)"} tone={persisted ? "good" : "muted"} />}
              {ledgerAddress && <StatusLine label="Ledger address" value={`${ledgerAddress.slice(0, 6)}…${ledgerAddress.slice(-4)}`} tone="muted" />}
            </div>
            {keyStored && keyMatches === false && (
              <p className="settings-warning">The key in this browser is not the one registered for this wallet, so it cannot authorize actions. Restore your most recent backup.</p>
            )}
            <div className="settings-actions">
              {keyStored && <button type="button" className={backupConfirmed ? "settings-button" : "settings-button settings-button-primary"} onClick={onBackup} data-testid="settings-backup"><Download size={13} />Back up key</button>}
              <button type="button" className={keyStored ? "settings-button" : "settings-button settings-button-primary"} onClick={onRestore} data-testid="settings-restore"><KeyRound size={13} />{keyStored ? "Restore from a backup" : "Restore key to this browser"}</button>
            </div>
            <small className="settings-note">Keep the .arithm file and your password somewhere safe; each is useless without the other.</small>
          </>
        )}
      </section>

      <section className="bridge-panel settings-card">
        <header>{theme === "dark" ? <Moon size={16} /> : <Sun size={16} />}<div><h3>Appearance</h3><p>Saved in this browser.</p></div></header>
        <div className="settings-segment" role="radiogroup" aria-label="Theme">
          <button type="button" role="radio" aria-checked={theme === "light"} className={theme === "light" ? "active" : ""} onClick={() => onTheme("light")}><Sun size={13} />Light</button>
          <button type="button" role="radio" aria-checked={theme === "dark"} className={theme === "dark" ? "active" : ""} onClick={() => onTheme("dark")}><Moon size={13} />Dark</button>
        </div>
      </section>

      <section className="bridge-panel settings-card">
        <header><Wallet size={16} /><div><h3>Wallet</h3><p>The wallet that owns your Ledger.</p></div></header>
        {walletAddress ? (
          <>
            <div className="settings-status"><StatusLine label="Connected" value={`${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)}`} tone="good" /></div>
            <div className="settings-actions"><button type="button" className="settings-button" onClick={manageWallet}><Wallet size={13} />Manage wallet</button></div>
          </>
        ) : (
          <div className="settings-actions"><button type="button" className="settings-button settings-button-primary" onClick={connectWallet}><Wallet size={13} />Connect wallet</button></div>
        )}
      </section>
    </div>
  );
}
