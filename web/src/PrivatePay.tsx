import { useEffect, useMemo, useRef, useState } from 'react';
import { formatEther, isAddress, isAddressEqual, zeroAddress, type Hex } from 'viem';
import { ArrowUpRight, Check, LockKeyhole, RefreshCw } from 'lucide-react';
import { me, saveWithdrawal, type Withdrawal } from './core/local';
import type { Received } from './core/private';
import { unit } from './core/safe';
import { tooSmall, USDT_PER_BNB } from './core/pool';
import { Backup } from './Backup';
import { Act, Chain, Copy, Modal, Problem, scan, Transit } from './ui';
import './records.css';
import './room.css';

const pool = () => import('./core/private');

function Money({note, done, busy, setBusy}: {note: Received; done: (entry: Withdrawal) => Promise<void>; busy: boolean; setBusy: (busy: boolean) => void}) {
  const [to, setTo] = useState('');
  const [review, setReview] = useState<'private' | 'exit'>();
  const request = useRef(0);
  const [fee, setFee] = useState<bigint>();
  const [problem, setProblem] = useState('');
  const [failure, setFailure] = useState('');
  const account = useMemo(me, []);
  const quote = async () => {
    const id = ++request.current;
    setReview(undefined);
    setFee(undefined);
    setProblem('');
    try {
      const result = await (await pool()).withdrawalFee(note);
      if (id === request.current) setFee(result);
    } catch (e) { if (id === request.current) setProblem((e as Error).message); }
  };
  useEffect(() => { if (note.approved) void quote(); }, [note]);
  const small = fee !== undefined && tooSmall(note.value, fee);
  return <article className="paper form" data-note>
    <h3>{formatEther(note.value)} {unit(note)}</h3>
    {note.approved ? <>
      <label>Send to<input className="to" disabled={busy} placeholder="0x…" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} /></label>
      <p className="hint"><LockKeyhole />Use a new address that has never been linked to you. BNB Chain sees this address and the amount.</p>
      {fee === undefined ? <p className="hint">{problem || 'Checking the relayer’s fee…'}</p> : <dl className="fee">
        <dt>Relayer fee <small>· 0.1% plus estimated gas</small></dt><dd>{formatEther(fee)} {unit(note)}</dd>
        {!small && <><dt>You receive</dt><dd><b>{formatEther(note.value - fee)} {unit(note)}</b></dd></>}
      </dl>}
      {note.token && <p className="hint">Gas uses a fixed testnet rate of {USDT_PER_BNB.toString()} USDT per BNB.</p>}
      {small && <Problem message="The fee would take over 90% of this payment. Wait for lower gas or use the public exit." />}
      {(problem || small) && <button type="button" className="secondary" onClick={quote}>Check the fee again</button>}
      {failure && <Problem message={failure} />}
      <Act local disabled={busy || fee === undefined || small} busy="Checking address…" run={async () => {
        setFailure('');
        if (!isAddress(to) || isAddressEqual(to, zeroAddress)) throw new Error('Enter a complete, non-zero address.');
        if (isAddressEqual(to, account.address)) throw new Error('This is the wallet you were paid at. Use a different address to stay private.');
        setReview('private');
      }}>Review withdrawal</Act>
    </> : <p className="hint">{note.approvalUnavailable ? 'Could not verify the approval list. Check again before withdrawing.' : 'Waiting for the pool to approve this deposit. Check again in a minute.'}</p>}
    <details><summary>Emergency exit</summary>
      <p>This skips approval and the relayer. It pays this wallet and reveals its address on chain. You pay gas in test BNB. This page still needs Nym and the pool index.</p>
      <button className="secondary" disabled={busy} onClick={() => setReview('exit')}>Review public exit</button>
    </details>
    {review && <Modal title={review === 'exit' ? 'Review public exit' : 'Review withdrawal'} close={() => { if (!busy) setReview(undefined); }} busy={busy}>
      <div className="form">
        {review === 'exit' ? <>
          <p>This sends the full note to your current wallet and publicly links it to this deposit. You pay gas in test BNB.</p>
          <code>{account.address}</code>
          <Act id="exit" onBusy={setBusy} disabled={busy} busy="Preparing the exit…" run={async stage =>
            done({tx:await (await pool()).exit(account, note, stage), kind:'Public exit'})}>
            Exit publicly · {formatEther(note.value)} {unit(note)}
          </Act>
        </> : fee !== undefined && isAddress(to) && <>
          <p>Check every character. The destination and amount will be public. This transfer can’t be reversed.</p>
          <code>{to}</code>
          <dl className="fee">
            <dt>Relayer fee</dt><dd>{formatEther(fee)} {unit(note)}</dd>
            <dt>You receive</dt><dd><b>{formatEther(note.value - fee)} {unit(note)}</b></dd>
          </dl>
          <Act id="withdraw" onBusy={setBusy} disabled={busy} busy="Preparing the withdrawal…" run={async stage => {
            try { await done({tx:await (await pool()).withdraw(account, note, to, fee, stage), kind:'Private withdrawal'}); }
            catch (e) {
              setFailure((e as Error).message);
              void quote();
            }
          }}>Confirm private withdrawal</Act>
        </>}
      </div>
    </Modal>}
  </article>;
}

export function PrivatePay() {
  const account = useMemo(me, []);
  const [on, setOn] = useState<boolean>();
  const [notes, setNotes] = useState<Received[]>();
  const [paid, setPaid] = useState<Hex>();
  const [unsaved, setUnsaved] = useState(false);
  const [backup, setBackup] = useState<'save' | 'restore'>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [needsGas, setNeedsGas] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    void pool().then(async p => {
      if (!active) return;
      const ready = await p.isSetUp(account.address);
      if (!active) return;
      setOn(ready);
      if (ready) {
        const found = await p.received(account);
        if (active) setNotes(found);
      }
    }).catch(e => { if (active) setProblem(e.message); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [account]);
  const load = async (stage: (message: string) => void) => {
    setProblem('');
    const p = await pool();
    if (on === false) {
      setOn(undefined);
      setNeedsGas(false);
      try { await p.setUp(account, stage); }
      catch (error) {
        setNeedsGas(/insufficient funds|exceeds the balance|not enough funds/i.test((error as Error).message));
        throw error;
      }
      stage('Checking registration through Nym…');
    }
    const ready = await p.isSetUp(account.address);
    setOn(ready);
    setNotes(ready ? await p.received(account) : undefined);
  };
  return <main className="records private-pay">
    <div className="page-title"><div><Chain /><h1>Private pay</h1>
      <p>Receive BNB or USDT without your address appearing in the Safe’s deposit. Only your wallet can withdraw your notes.</p>
    </div></div>
    <section className="paper form">
      <h2>{on ? 'Share with payroll' : on === false ? 'Enable private pay' : 'Your wallet is unlocked'}</h2>
      {on && <><div className="row"><code id="pay-me">{account.address}</code><Copy value={account.address} /></div>
        <p className="hint"><Check />Private pay is on. Back up this wallet, then share only the address above with your team.</p></>}
      {on === false && <>
        <p>One last step to get your payroll address. Setup publishes your public keys on BNB Chain. MegaFuel normally covers gas.</p>
      </>}
      {!on && needsGas && <details><summary>Fund gas with test BNB</summary><p>This address is for gas only. Check registration again before enabling Private pay.</p><code>{account.address}</code></details>}
      {problem && <Problem message={problem} />}
      {checking ? <Transit stage={on ? 'Finding your payments…' : 'Checking private pay through Nym…'} /> :
      <Act id={on === false ? 'turn-on' : 'check-pay'} onBusy={setBusy} disabled={busy} secondary={on} busy={on === false ? 'Creating your private account…' : 'Reading the private pool through Nym…'} run={load}>
        {on === false ? 'Turn on private pay' : <><RefreshCw />{on ? 'Check again' : 'Check my private pay'}</>}
      </Act>}
      <div className="row wallet-tools">
        <button disabled={busy} className="secondary" onClick={() => setBackup('save')}>Back up wallet</button>
        <button disabled={busy} className="secondary" onClick={() => setBackup('restore')}>Restore a wallet</button>
      </div>
      {backup && <Modal title="Wallet backup" close={() => setBackup(undefined)}><Backup restore={backup === 'restore'} /></Modal>}
    </section>
    {paid && <p role="status" id="taken-out"><Check size={16} /> Confirmed. <a target="_blank" rel="noreferrer" href={scan('tx', paid)}>View on BscScan <ArrowUpRight size={15} /></a>
      {unsaved && ' This device couldn’t save your receipt. Keep the transaction link.'}</p>}
    <div className="row spread"><h2>Notes</h2><a href="#/withdrawals">Withdrawals <ArrowUpRight size={15}/></a></div>
    {notes && !notes.length && <p id="no-notes">No unspent notes for this wallet. After your team sends payroll, allow time for confirmation, then check again.</p>}
    {!!notes?.length && <section className="note-balances" aria-label="Unspent notes before fees">
      {['BNB', 'USDT'].map((coin) => {
        const group = notes.filter((n) => unit(n) === coin);
        return !!group.length && <div key={coin}>
          <span className="eyebrow">Before fees · {coin}</span>
          <h3>{formatEther(group.reduce((sum, n) => sum + n.value, 0n))}</h3>
          <small>{group.some((n) => n.approvalUnavailable) ? 'Approval status unavailable' : `${group.filter((n) => n.approved).length} of ${group.length} approved`}</small>
        </div>;
      })}
    </section>}
    {notes?.map((n) => <Money key={n.commitment} note={n} busy={busy} setBusy={setBusy} done={async entry => {
      setPaid(entry.tx);
      setUnsaved(false);
      await saveWithdrawal(entry).catch(() => setUnsaved(true));
      setNotes(all => all?.filter(x => x.commitment !== n.commitment));
    }} />)}
  </main>;
}
