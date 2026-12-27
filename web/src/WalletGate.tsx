import { useEffect, useRef, useState } from 'react';
import { Fingerprint, KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react';
import { protectWallet, unlockWallet, walletState } from './core/local';
import { supportsPasskeys } from './core/passkey';
import { Restore } from './Backup';
import { Act, Chain } from './ui';

export function WalletGate({payee, done}: {payee: boolean; done: () => void}) {
  const [mode] = useState(walletState);
  const [fallback, setFallback] = useState(() => !supportsPasskeys());
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const prompt = useRef<AbortController | null>(null);
  useEffect(() => () => prompt.current?.abort(), []);
  const setup = mode === 'new' || mode === 'legacy';
  const usePassword = setup ? fallback : mode === 'password';
  const action = mode === 'new' ? 'Create wallet' : mode === 'legacy' ? 'Protect wallet' : 'Unlock wallet';

  async function enter() {
    if (setup && usePassword && password !== repeat) throw new Error('The passwords do not match.');
    const secret = usePassword ? password : undefined;
    const controller = prompt.current = new AbortController();
    try {
      if (setup) await protectWallet(secret, undefined, controller.signal);
      else await unlockWallet(secret, controller.signal);
    } catch (error) {
      if (!usePassword && error instanceof DOMException) {
        if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
          throw new Error('Passkey confirmation didn’t finish. Try again when you’re ready.');
        }
        throw new Error(setup ? 'Passkey setup failed. Try again or use a password.' : 'This passkey didn’t work. Retry on the original device or restore a backup.');
      }
      throw error;
    }
    done();
  }

  return <main className="records private-pay wallet-gate">
    <div className="page-title"><div><Chain />
      <h1>{payee ? 'Get paid privately' : 'Your signing wallet'}</h1>
      <p>{payee ? 'Receive BNB or USDT without putting your address on the team’s payment slip.' : 'Use a personal wallet to sign with your team. This is separate from the shared Safe.'}</p>
    </div></div>
    <section className="paper form">
      <div className="row"><span className="key-seal">{usePassword || restore ? <KeyRound /> : <Fingerprint />}</span>
        <div><span className="eyebrow">Hushsign wallet</span>
          <h2>{restore ? 'Restore a wallet' : mode === 'damaged' ? 'Wallet unavailable' : mode === 'legacy' ? 'Protect your wallet' : setup ? 'Create your wallet' : 'Welcome back'}</h2>
        </div>
      </div>
      {restore ? <Restore /> : mode === 'damaged' ? <p role="alert">Can’t read the wallet. Check that browser storage is available or restore a backup.</p> : <>
        {mode === 'legacy' && <p>This browser already has a Hushsign wallet. Add a lock to keep the same address and room links.</p>}
        {mode === 'new' && <p>No extension needed. {payee ? 'Create a wallet, then turn on Private pay to get your payroll address.' : 'Create a wallet here or restore one you use to sign.'}</p>}
        {usePassword ? <>
          {setup && !supportsPasskeys() && <p className="hint">Passkeys aren’t available here. Use a password to encrypt this wallet.</p>}
          <label>Wallet password<input id="wallet-password" type="password" autoComplete={setup ? 'new-password' : 'current-password'}
            disabled={busy} placeholder={setup ? 'At least 10 characters' : ''} value={password} onChange={e => setPassword(e.target.value)} /></label>
          {setup && <label>Repeat password<input id="wallet-repeat" type="password" autoComplete="new-password" disabled={busy}
            value={repeat} onChange={e => setRepeat(e.target.value)} /></label>}
        </> : <p className="hint"><ShieldCheck />{setup ? 'Save a passkey, then confirm with Face ID, fingerprint or device PIN to encrypt your wallet.' : 'Confirm with your saved passkey to unlock this wallet.'}</p>}
        <Act key={String(usePassword)} id="open-wallet" local onBusy={setBusy} disabled={usePassword && (!password || (setup && !repeat))}
          busy={usePassword ? 'Opening wallet…' : 'Follow your device prompts…'} run={enter}>
          {usePassword ? <LockKeyhole /> : <Fingerprint />}{action}{!usePassword && ' with passkey'}
        </Act>
        {setup && supportsPasskeys() && <button className="secondary" disabled={busy} onClick={() => {
          setFallback(!fallback); setPassword(''); setRepeat('');
        }}>{fallback ? 'Use a passkey instead' : 'Use a password instead'}</button>}
        <p className="hint"><LockKeyhole />Your wallet is stored in this browser. Save a backup before clearing site data or changing devices.</p>
      </>}
      <button id="wallet-restore" className="secondary" disabled={busy} onClick={() => setRestore(!restore)}>
        {restore ? 'Back' : 'Restore from backup'}
      </button>
    </section>
  </main>;
}
