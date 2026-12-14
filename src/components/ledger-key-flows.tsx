import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ClipboardPaste, Copy, Download, KeyRound, LockKeyhole, ShieldCheck, Upload } from "lucide-react";
import {
  buildUserLedgerBackup,
  confirmUserLedgerBackup,
  discardUserLedgerRestore,
  finishUserLedgerRestore,
  generateUserLedgerKey,
  isUserLedgerBackupConfirmed,
  pendingUserLedgerRestore,
  stageUserLedgerRestore,
  storedUserLedgerCredential,
} from "../lib/user-ledger-client";

function PasswordInput({ id, label, value, onChange, placeholder, autoFocus }: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoFocus?: boolean;
}) {
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={id}
        type="text"
        className="masked-passphrase"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        data-1p-ignore="true"
        data-lpignore="true"
        data-bwignore="true"
        data-form-type="other"
        minLength={8}
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        autoFocus={autoFocus}
        required
      />
    </>
  );
}

function downloadText(fileName: string, text: string) {
  const blob = new Blob([text], { type: "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/// Download the .arithm file or copy the backup text, then confirm it is saved.
export function BackupStep({ account, onDone, doneLabel }: { account: string; onDone: () => void; doneLabel: string }) {
  const [downloaded, setDownloaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showText, setShowText] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const backup = (() => {
    try {
      return buildUserLedgerBackup(account);
    } catch (reason) {
      return reason instanceof Error ? reason : new Error("The backup could not be created.");
    }
  })();
  if (backup instanceof Error) return <p className="ledger-flow-error" role="alert">{backup.message}</p>;

  async function copyText() {
    if (backup instanceof Error) return;
    setError("");
    try {
      await navigator.clipboard.writeText(backup.text);
      setCopied(true);
    } catch {
      setShowText(true);
      setError("Copying is blocked here. Select the text below and copy it yourself.");
    }
  }

  const saved = downloaded || copied || showText;
  return (
    <div className="ledger-backup-step">
      <p className="ledger-flow-lead">Save a backup of your key. You need it to use this Ledger on another browser or device. It stays encrypted with your password.</p>
      <div className="ledger-backup-actions">
        <button type="button" className="ledger-backup-button" onClick={() => { downloadText(backup.fileName, backup.fileText); setDownloaded(true); }} data-testid="button-download-backup">
          {downloaded ? <Check size={15} /> : <Download size={15} />}
          <span><strong>{downloaded ? "Backup file saved" : "Download backup file"}</strong><small>{backup.fileName}</small></span>
        </button>
        <button type="button" className="ledger-backup-button" onClick={() => void copyText()} data-testid="button-copy-backup">
          {copied ? <Check size={15} /> : <Copy size={15} />}
          <span><strong>{copied ? "Backup text copied" : "Copy backup text"}</strong><small>Paste it into a notes app or password manager</small></span>
        </button>
      </div>
      {showText && <textarea className="ledger-backup-text" readOnly value={backup.text} onFocus={event => event.currentTarget.select()} aria-label="Backup text" />}
      {!showText && <button type="button" className="ledger-link-button" onClick={() => setShowText(true)}>Show backup text</button>}
      {error && <small className="setup-feedback">{error}</small>}
      <label className="ledger-confirm">
        <input type="checkbox" checked={confirmed} disabled={!saved} onChange={event => setConfirmed(event.target.checked)} data-testid="checkbox-backup-saved" />
        <span>I saved my backup somewhere safe. I know I also need my password to use it.</span>
      </label>
      <button
        type="button"
        className="onboarding-create"
        disabled={!saved || !confirmed}
        onClick={() => {
          confirmUserLedgerBackup(account);
          onDone();
        }}
        data-testid="button-backup-continue"
      >
        <ShieldCheck size={15} />{doneLabel}
      </button>
    </div>
  );
}

type CreatePhase = "password" | "backup" | "finish";

function initialCreatePhase(account: string): CreatePhase {
  if (!storedUserLedgerCredential(account)) return "password";
  return isUserLedgerBackupConfirmed(account) ? "finish" : "backup";
}

/// Step 1 of onboarding: create the key in this browser, save its backup, then
/// register the Ledger on Arithmos.
export function LedgerKeyCreateFlow({
  account,
  networkPanel,
  setupBlocked,
  submitting,
  canSubmit,
  message,
  transactions,
  onCreateLedger,
}: {
  account: string;
  networkPanel: ReactNode;
  setupBlocked: ReactNode;
  submitting: boolean;
  canSubmit: boolean;
  message: string;
  transactions: ReactNode;
  onCreateLedger: (password: string) => Promise<void>;
}) {
  const [phase, setPhase] = useState<CreatePhase>(() => initialCreatePhase(account));
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [finishPassword, setFinishPassword] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const steps: Array<[CreatePhase, string]> = [
    ["password", "Create key"],
    ["backup", "Save backup"],
    ["finish", "Confirm on Arithmos"],
  ];
  const activeIndex = steps.findIndex(([item]) => item === phase);

  async function createKey() {
    setError("");
    setWorking(true);
    try {
      await generateUserLedgerKey(account, password, confirmation);
      setFinishPassword(password);
      setPassword("");
      setConfirmation("");
      setPhase("backup");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The key could not be created.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <div className="ledger-flow" data-testid="ledger-create-flow">
      <ol className="ledger-flow-steps" aria-label="Ledger setup progress">
        {steps.map(([, label], index) => (
          <li key={label} className={index < activeIndex ? "done" : index === activeIndex ? "active" : ""}>
            <span>{index < activeIndex ? <Check size={10} /> : index + 1}</span>{label}
          </li>
        ))}
      </ol>
      {phase === "password" && (
        <form className="onboarding-ledger-form" autoComplete="off" onSubmit={event => { event.preventDefault(); void createKey(); }}>
          <p className="ledger-flow-lead">Your Ledger key is created in this browser and never sent anywhere. A password encrypts it here.</p>
          <PasswordInput id="ledger-passphrase-primary" label="Create a password" value={password} onChange={setPassword} placeholder="At least 8 characters" autoFocus />
          <PasswordInput id="ledger-passphrase-confirm" label="Confirm password" value={confirmation} onChange={setConfirmation} placeholder="Enter it again" />
          <small className="setup-feedback">There is no password reset. Your backup and this password together restore your key.</small>
          {error && <p className="ledger-flow-error" role="alert">{error}</p>}
          <button type="submit" className="onboarding-create" disabled={working || password.length < 8 || password !== confirmation} data-testid="button-create-key">
            <KeyRound size={15} />{working ? "Creating your key…" : "Create key"}
          </button>
        </form>
      )}
      {phase === "backup" && <BackupStep account={account} doneLabel="Continue" onDone={() => setPhase("finish")} />}
      {phase === "finish" && (
        <form className="onboarding-ledger-form" autoComplete="off" onSubmit={event => { event.preventDefault(); void onCreateLedger(finishPassword); }}>
          <div className="onboarding-ready" role="status"><Check size={17} /><span>Key created and backup saved.</span></div>
          {networkPanel}
          {!finishPassword && <PasswordInput id="ledger-passphrase-finish" label="Enter your Ledger password" value={finishPassword} onChange={setFinishPassword} placeholder="The password you created" />}
          {setupBlocked}
          <button type="submit" className="onboarding-create" disabled={!canSubmit || submitting || finishPassword.length < 8} data-testid="button-create-ledger">
            <LockKeyhole size={15} />{submitting ? "Waiting for Arithmos confirmations…" : "Create Ledger"}
          </button>
          <small className="setup-feedback">Your wallet asks for two signatures. The relayer pays the Arithmos gas.</small>
          {message && <p className="ledger-transaction-message" role="status">{message}</p>}
          {transactions}
        </form>
      )}
    </div>
  );
}

type RestorePhase = "input" | "verify" | "done";

/// Restores a Ledger key on a new browser: the backup is opened here, then
/// checked against the key registered on Arithmos.
export function LedgerKeyRestoreFlow({
  account,
  fetchRegisteredKeyHash,
  onRestored,
}: {
  account: string;
  fetchRegisteredKeyHash: () => Promise<string | null>;
  onRestored: () => void;
}) {
  const [phase, setPhase] = useState<RestorePhase>(() => pendingUserLedgerRestore(account) ? "verify" : "input");
  const [backupText, setBackupText] = useState("");
  const [fileName, setFileName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  async function readFile(file: File | undefined) {
    if (!file) return;
    setError("");
    if (file.size > 64 * 1024) {
      setError("This file is too large to be an Arithmos Ledger backup.");
      return;
    }
    setBackupText(await file.text());
    setFileName(file.name);
  }

  async function verify() {
    setPhase("verify");
    setError("");
    try {
      const registered = await fetchRegisteredKeyHash();
      finishUserLedgerRestore(account, registered);
      setPhase("done");
      onRestored();
    } catch (reason) {
      // A backup that does not match is discarded; any other failure keeps it for a retry.
      if (pendingUserLedgerRestore(account)) discardUserLedgerRestore(account);
      setError(reason instanceof Error ? reason.message : "The key could not be checked. Try again.");
      setPhase("input");
    }
  }

  async function openBackup() {
    setError("");
    setWorking(true);
    try {
      await stageUserLedgerRestore(account, backupText, password);
      setPassword("");
      setBackupText("");
      await verify();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The backup could not be opened.");
    } finally {
      setWorking(false);
    }
  }

  // A restore staged by an earlier version (opened, not yet checked) is checked right away.
  useEffect(() => {
    if (phase === "verify" && pendingUserLedgerRestore(account)) void verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="ledger-flow" data-testid="ledger-restore-flow">
      {phase === "input" && (
        <form className="onboarding-ledger-form" autoComplete="off" onSubmit={event => { event.preventDefault(); void openBackup(); }}>
          <p className="ledger-flow-lead">Your backup is opened in this browser, then checked against the key registered for this wallet.</p>
          <input ref={fileInput} type="file" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void readFile(file); }} data-testid="input-backup-file" />
          <div className="ledger-backup-actions">
            <button type="button" className="ledger-backup-button" onClick={() => fileInput.current?.click()} data-testid="button-choose-backup">
              {fileName ? <Check size={15} /> : <Upload size={15} />}
              <span><strong>{fileName ? "Backup file chosen" : "Choose backup file"}</strong><small>{fileName || "Your .arithm file"}</small></span>
            </button>
          </div>
          <label htmlFor="ledger-backup-paste"><ClipboardPaste size={12} /> Or paste your backup text</label>
          <textarea
            id="ledger-backup-paste"
            className="ledger-backup-text"
            value={fileName ? "" : backupText}
            onChange={event => { setFileName(""); setBackupText(event.target.value); }}
            placeholder="arithm1:…"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            data-testid="textarea-backup-paste"
          />
          <PasswordInput id="ledger-passphrase-restore" label="Ledger password" value={password} onChange={setPassword} placeholder="The password you created" />
          {error && <p className="ledger-flow-error" role="alert">{error}</p>}
          <button type="submit" className="onboarding-create" disabled={working || !backupText.trim() || password.length < 8} data-testid="button-open-backup">
            <KeyRound size={15} />{working ? "Opening backup…" : "Restore key"}
          </button>
        </form>
      )}
      {phase === "verify" && <div className="ledger-gate" role="status"><div className="ledger-gate-icon"><ShieldCheck size={22} /></div><strong>Checking your key…</strong><p>Comparing it with the key registered on Arithmos.</p></div>}
      {phase === "done" && <div className="onboarding-ready" role="status" data-testid="ledger-restore-done"><Check size={17} /><span>Your Ledger key is restored in this browser.</span></div>}
    </div>
  );
}

/// Backup for a key that already exists in this browser.
export function LedgerKeyBackupFlow({ account, onDone }: { account: string; onDone: () => void }) {
  const [done, setDone] = useState(false);
  return (
    <div className="ledger-flow" data-testid="ledger-backup-flow">
      {!done && <BackupStep account={account} doneLabel="Done" onDone={() => { setDone(true); onDone(); }} />}
      {done && <div className="onboarding-ready" role="status"><Check size={17} /><span>Backup saved.</span></div>}
    </div>
  );
}
