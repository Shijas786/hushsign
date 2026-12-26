import { useEffect, useMemo, useState } from 'react';
import { formatEther, isAddress, isAddressEqual, zeroAddress, type Hex } from 'viem';
import { ArrowUpRight, Check, LockKeyhole, RefreshCw } from 'lucide-react';
import { me } from './core/local';
import type { Received } from './core/private';
import { unit } from './core/safe';
import { tooSmall, USDT_PER_BNB } from './core/pool';
import { Backup } from './Backup';
import { Act, Chain, Copy, Modal, Problem, scan } from './ui';
import './records.css';
import './room.css';

const pool = () => import('./core/private');

function Money({note, done}: {note: Received; done: (tx: Hex) => void}) {
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [fee, setFee] = useState<bigint>();
  const [problem, setProblem] = useState('');
  const account = useMemo(me, []);
  const quote = async () => {
    setFee(undefined);
    setProblem('');
    try { setFee(await (await pool()).withdrawalFee(note)); }
    catch (e) { setProblem((e as Error).message); }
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
      <Act id="withdraw" onBusy={setBusy} disabled={busy || fee === undefined || small} busy="Preparing the withdrawal…" run={async (stage) => {
        if (!isAddress(to) || isAddressEqual(to, zeroAddress)) throw new Error('Enter a complete, non-zero address.');
        if (isAddressEqual(to, account.address)) throw new Error('This is the wallet you were paid at. Use a different address to stay private.');
        try { done(await (await pool()).withdraw(account, note, to, fee!, stage)); }
        catch (e) { void quote(); throw e; }
      }}>Take it out privately</Act>
    </> : <p className="hint">{note.approvalUnavailable ? 'Could not verify the approval list. Check again before withdrawing.' : 'Waiting for the pool to approve this deposit. Check again in a minute.'}</p>}
    <details><summary>Emergency exit</summary>
      <p>This skips approval and the relayer. It pays this wallet and reveals its address on chain. You pay gas in test BNB. This page still needs Nym and the pool index.</p>
      <Act id="exit" secondary onBusy={setBusy} disabled={busy} busy="Preparing the exit…" run={async (stage) => done(await (await pool()).exit(account, note, stage))}>Exit to this wallet</Act>
    </details>
  </article>;
}

export function PrivatePay() {
  const account = useMemo(me, []);
  const [on, setOn] = useState<boolean>();
  const [notes, setNotes] = useState<Received[]>();
  const [paid, setPaid] = useState<Hex>();
  const [backup, setBackup] = useState(false);
  const load = async () => {
    const p = await pool();
    p.warm();
    const ready = await p.isSetUp(account.address);
    setOn(ready);
    if (ready) setNotes(await p.received(account));
  };
  return <main className="records private-pay">
    <div className="page-title"><div><Chain /><h1>Private pay</h1>
      <p>Get paid by a team without your address appearing in their payment. The money waits in a pool until you take it out.</p>
    </div></div>
    <section className="paper form">
      <h2>Your address for private pay</h2>
      <div className="row"><code id="pay-me">{account.address}</code><Copy value={account.address} /></div>
      {on === false && <>
        <p>Turn it on once, then give this address to your team. MegaFuel normally covers setup. BNB Chain will show that this address can be paid privately.</p>
        <Act id="turn-on" busy="Creating your private account…" run={async (stage) => { await (await pool()).setUp(account, stage); await load(); }}>Turn on private pay</Act>
      </>}
      {on && <p className="hint"><Check />Private pay is on. Back up this wallet before clearing browser data or switching devices.</p>}
      {on && <button className="secondary" onClick={() => setBackup(true)}>Back up wallet</button>}
      {backup && <Modal title="Wallet backup" close={() => setBackup(false)}><Backup /></Modal>}
      {on !== false && <Act id="check-pay" secondary={on} busy="Reading the private pool through Nym…" run={load}><RefreshCw />{on ? 'Check again' : 'Check my private pay'}</Act>}
    </section>
    {paid && <p role="status" id="taken-out"><Check size={16} /> Done. <a target="_blank" rel="noreferrer" href={scan('tx', paid)}>View on BscScan <ArrowUpRight size={15} /></a></p>}
    {notes && !notes.length && <p id="no-notes">Nothing is waiting for you.</p>}
    {notes?.map((n) => <Money key={n.commitment} note={n} done={(tx) => { setPaid(tx); setNotes((all) => all?.filter((x) => x.commitment !== n.commitment)); }} />)}
  </main>;
}
