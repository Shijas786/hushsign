import { useEffect, useMemo, useState } from 'react';
import { formatEther, isAddress, isAddressEqual, zeroAddress, type Hex } from 'viem';
import { ArrowUpRight, Check, LockKeyhole, RefreshCw } from 'lucide-react';
import { me, saveWithdrawal, type Withdrawal } from './core/local';
import type { Received } from './core/private';
import { unit } from './core/safe';
import { PLANS, STEPS, type Stage } from './core/steps';
import wax from './art/wax.webp';
import { relayFee, relayGasPrice, tooSmall, USDT_PER_BNB } from './core/pool';
import { client } from './core/chain';
import { Backup } from './Backup';
import { Act, Chain, Copy, Modal, Problem, scan, Transit } from './ui';
import './records.css';
import './room.css';

const pool = () => import('./core/private');

type Quote = {gas: bigint} | {problem: string};
const feeFor = (note: Received, price?: Quote) =>
  price && 'gas' in price ? relayFee(note.value, price.gas, note.token) : undefined;

function Balances({notes, price}: {notes: Received[]; price?: Quote}) {
  return <section className="note-balances" aria-label="Available balances before fees">
    {['BNB','USDT'].map(coin => {
      const totals = {available:0n, pending:0n, unknown:0n, unavailable:0n, checking:0n};
      for (const n of notes.filter(n => unit(n) === coin)) {
        const fee = feeFor(n, price);
        if (n.approvalUnavailable) totals.unknown += n.value;
        else if (!n.approved) totals.pending += n.value;
        else if (!price) totals.checking += n.value;
        else if (fee === undefined || tooSmall(n.value, fee)) totals.unavailable += n.value;
        else totals.available += n.value;
      }
      const amount = formatEther(totals.available);
      return <div key={coin}>
        <span className="eyebrow">{coin} · Before fees</span>
        <h3 data-long={amount.length > 8 || undefined}>{amount}</h3>
        {!!totals.pending && <small>Pending approval · {formatEther(totals.pending)} {coin}</small>}
        {!!totals.unknown && <small>Approval unknown · {formatEther(totals.unknown)} {coin}</small>}
        {!!totals.checking && <small>Checking fees · {formatEther(totals.checking)} {coin}</small>}
        {!!totals.unavailable && <small>Check fees below · {formatEther(totals.unavailable)} {coin}</small>}
      </div>;
    })}
  </section>;
}

type MoneyProps = {
  note: Received; save: (entry: Withdrawal) => Promise<void>; remove: () => void; busy: boolean; setBusy: (busy: boolean) => void;
  price?: Quote; refresh: () => void;
};

function Money({note, save, remove, busy, setBusy, price, refresh}: MoneyProps) {
  const [to, setTo] = useState('');
  const [review, setReview] = useState<'private' | 'exit'>();
  const fee = feeFor(note, price);
  const problem = price && 'problem' in price ? price.problem : '';
  const [failure, setFailure] = useState('');
  const account = useMemo(me, []);
  const approved = note.approved && !note.approvalUnavailable;
  const small = fee !== undefined && tooSmall(note.value, fee);
  return <article className="paper form" data-note>
    <h3>{formatEther(note.value)} {unit(note)}</h3>
    {approved ? <>
      <label>Send to<input className="to" disabled={busy} placeholder="0x…" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} /></label>
      <p className="hint"><LockKeyhole />Use a new address that has never been linked to you. BNB Chain sees this address and the amount.</p>
      {fee === undefined ? <p className="hint">{problem || 'Checking the relayer’s fee…'}</p> : <dl className="fee">
        <dt>Relayer fee <small>· 0.1% plus estimated gas</small></dt><dd>{formatEther(fee)} {unit(note)}</dd>
        {!small && <><dt>You receive</dt><dd><b>{formatEther(note.value - fee)} {unit(note)}</b></dd></>}
      </dl>}
      {note.token && <p className="hint">Gas uses a fixed testnet rate of {USDT_PER_BNB.toString()} USDT per BNB.</p>}
      {small && <Problem message="The fee would take over 90% of this payment. Wait for lower gas or use the public exit." />}
      {(problem || small) && <button type="button" className="secondary" disabled={busy} onClick={refresh}>Check the fee again</button>}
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
      <div className="form review-payout">
        {review === 'exit' ? <>
          <p>This sends the full note to your current wallet and publicly links it to this deposit. You pay gas in test BNB.</p>
          <code>{account.address}</code>
          <Act id="exit" onBusy={setBusy} disabled={busy} steps={PLANS.exit}
            run={async stage => save({tx: await (await pool()).exit(account, note, stage), kind:'Public exit'})}
            after={remove}>
            Exit publicly · {formatEther(note.value)} {unit(note)}
          </Act>
        </> : fee !== undefined && isAddress(to) && <>
          <p>Check every character. The destination and amount will be public. This transfer can’t be reversed.</p>
          <code>{to}</code>
          <dl className="fee">
            <dt>Payment</dt><dd>{formatEther(note.value)} {unit(note)}</dd>
            <dt>Relayer fee <small>· 0.1% plus estimated gas</small></dt><dd>{formatEther(fee)} {unit(note)}</dd>
            <dt>You receive</dt><dd><b>{formatEther(note.value - fee)} {unit(note)}</b></dd>
          </dl>
          <Act id="withdraw" onBusy={setBusy} disabled={busy} steps={PLANS.withdraw}
            run={async stage => {
              try { await save({tx: await (await pool()).withdraw(account, note, to, fee, stage), kind:'Private withdrawal'}); }
              catch (e) {
                setFailure((e as Error).message);
                setReview(undefined);
                refresh();
                throw e;
              }
            }}
            after={remove}>Confirm private withdrawal</Act>
        </>}
      </div>
    </Modal>}
  </article>;
}

export function PrivatePay() {
  const account = useMemo(me, []);
  const [on, setOn] = useState<boolean>();
  const [notes, setNotes] = useState<Received[]>();
  const [price, setPrice] = useState<Quote>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!notes?.some(n => n.approved && !n.approvalUnavailable)) return;
    let active = true;
    client.getGasPrice().then(gas => {
      if (active) setPrice({gas:relayGasPrice(gas)});
    }).catch(e => { if (active) setPrice({problem:e.message}); });
    return () => { active = false; };
  }, [notes, retry]);
  const [paid, setPaid] = useState<Hex>();
  const [unsaved, setUnsaved] = useState(false);
  const [backup, setBackup] = useState<'save' | 'restore'>();
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(true);
  const [setting, setSetting] = useState(false);
  const [needsGas, setNeedsGas] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let active = true;
    void pool().then(async p => {
      if (!active) return;
      const ready = await p.isSetUp(account.address);
      if (!active) return;
      setOn(ready);
      if (!ready) p.warm();
      if (ready) {
        const found = await p.received(account);
        if (active) setNotes(found);
      }
    }).catch(e => { if (active) setProblem(e.message); })
      .finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [account]);
  const load = async (stage: Stage) => {
    setProblem('');
    const p = await pool();
    if (on === false) {
      setSetting(true);
      setNeedsGas(false);
      try { await p.setUp(account, stage); }
      catch (error) {
        setOn(undefined);
        setNeedsGas(/insufficient funds|exceeds the balance|not enough funds/i.test((error as Error).message));
        throw error;
      }
      stage(STEPS.registered.doing);
    }
    const ready = await p.isSetUp(account.address);
    setOn(ready);
    const found = ready ? await p.received(account) : undefined;
    setPrice(undefined);
    setRetry(r => r + 1);
    setNotes(found);
  };
  return <main className="records private-pay">
    <div className="page-title"><div><Chain /><h1>Private pay</h1>
      <p>Receive BNB or USDT without your address appearing in the Safe’s deposit. Only your wallet can withdraw your notes.</p>
    </div></div>
    <section className="paper form">
      <h2>{setting ? 'Setting up private pay' : on ? 'Share with payroll' : on === false ? 'Enable private pay' : 'Your wallet is unlocked'}</h2>
      {on && !setting && <><div className="row"><code id="pay-me">{account.address}</code><Copy value={account.address} /></div>
        <p className="hint"><Check />Private pay is on. Back up this wallet, then share only the address above with your team.</p></>}
      {on === false && !setting && <>
        <p>One last step to get your payroll address. Setup publishes your public keys on BNB Chain. MegaFuel normally covers gas.</p>
      </>}
      {!on && needsGas && <details><summary>Fund gas with test BNB</summary><p>This address is for gas only. Check registration again before enabling Private pay.</p><code>{account.address}</code></details>}
      {problem && <Problem message={problem} />}
      {checking ? <Transit stage={on ? 'Finding your payments…' : 'Checking private pay through Nym…'} /> :
      <Act id={on === false || setting ? 'turn-on' : 'check-pay'} onBusy={(b) => { setBusy(b); if (!b) setSetting(false); }} disabled={busy} secondary={on && !setting}
        steps={on === false ? PLANS.setUp : undefined} busy="Reading the private pool through Nym…" run={load}>
        {on === false || setting ? 'Turn on private pay' : <><RefreshCw />{on ? 'Check again' : 'Check my private pay'}</>}
      </Act>}
      <div className="row wallet-tools">
        <button disabled={busy} className="secondary" onClick={() => setBackup('save')}>Back up wallet</button>
        <button disabled={busy} className="secondary" onClick={() => setBackup('restore')}>Restore a wallet</button>
      </div>
      {backup && <Modal title="Wallet backup" close={() => setBackup(undefined)}><Backup restore={backup === 'restore'} /></Modal>}
    </section>
    {paid && <p role="status" id="taken-out"><img src={wax} alt="" width="34" /> Confirmed. <a target="_blank" rel="noreferrer" href={scan('tx', paid)}>View on BscScan <ArrowUpRight size={15} /></a>
      {unsaved && ' This device couldn’t save your receipt. Keep the transaction link.'}</p>}
    {on && !setting && <div className="row spread payout-heading"><h2>Available to withdraw</h2><a href="#/withdrawals">Withdrawals <ArrowUpRight size={15}/></a></div>}
    {notes && !setting && <Balances notes={notes} price={price}/>}
    {notes && !setting && !notes.length && <p id="no-notes">No unspent notes for this wallet. After your team sends payroll, allow time for confirmation, then check again.</p>}
    {notes?.map((n) => <Money key={n.commitment} note={n} price={price} refresh={() => {
      setPrice(undefined);
      setRetry(r => r + 1);
    }} busy={busy} setBusy={setBusy} save={async entry => {
      setPaid(entry.tx);
      setUnsaved(false);
      await saveWithdrawal(entry).catch(() => setUnsaved(true));
    }} remove={() => {
      setPrice(undefined);
      setNotes(all => all?.filter(x => x.commitment !== n.commitment));
    }} />)}
  </main>;
}
