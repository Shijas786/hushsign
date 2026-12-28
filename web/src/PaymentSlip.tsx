import { useEffect, useState } from 'react';
import { formatEther, isAddressEqual, type Address, type Hex } from 'viem';
import { ArrowUpRight, Check, Feather, LockKeyhole, Send } from 'lucide-react';
import { todo, type Slip, type SlipState } from './core/room';
import { freePayees, unit } from './core/safe';
import { confirmsSlip } from './core/verify';
import type { RoomModel } from './RoomPage';
import { PLANS } from './core/steps';
import { Act, Copy, Payees, Problem, scan, short, Transit } from './ui';
import mark from './art/mark.svg';

const explanation = {
  closed: 'This payment number was already used. No matching receipt was posted.',
  replaced: 'Another request holds this payment number, or the proposer is not a signer.',
  refused: 'Not enough owners can approve this request after the refusals.',
  queued: 'You can sign now. Earlier payment numbers must clear before sending.',
};

function useReceipt(slip: Slip, paid: boolean) {
  const [tx, setTx] = useState<Hex>();
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  const { hash, payment: {safe} } = slip;
  const ids = paid ? slip.sent.join(',') : '';
  useEffect(() => {
    if (!ids) return;
    let live = true;
    setProblem('');
    async function check() {
      let error = 'No matching Safe receipt. This slip may have changed after signing.';
      for (const id of ids.split(',') as Hex[]) {
        if (!live) return;
        try {
          if (await confirmsSlip(id, safe, hash)) {
            if (live) setTx(id);
            return;
          }
        } catch { error = 'Could not confirm the receipt through Nym.'; }
      }
      if (live) setProblem(error);
    }
    void check();
    return () => { live = false; };
  }, [hash, safe, ids, retry]);
  return {tx: paid ? tx : undefined, problem, retry: () => setRetry(retry + 1)};
}

/** Rebuilds each private note from the slip. Signing checks it again. */
function NoteCheck({slip}: {slip: Slip}) {
  const [ok, setOk] = useState<boolean>();
  const [problem, setProblem] = useState(false);
  useEffect(() => {
    let live = true;
    import('./core/private').then((m) => m.notesMatch(slip.payment)).then((v) => { if (live) setOk(v); }, () => { if (live) setProblem(true); });
    return () => { live = false; };
  }, [slip.hash]);
  if (ok === false) return <Problem message="A private note doesn’t match the person or amount on this slip. Refuse it." />;
  return <p className="hint" data-notes={ok ? 'match' : 'checking'}><LockKeyhole />{ok ? 'Checked here: each private note matches the person and amount above. BNB Chain sees the amounts, not the people.'
    : problem ? 'The private notes could not be checked. Reload before signing.' : 'Checking the private notes…'}</p>;
}

type Props = { r: RoomModel; slip: Slip; state: SlipState; refused: Address[]; valid: Slip['sigs']; first: boolean };

export function PaymentSlip({r, slip, state, refused, valid, first}: Props) {
  const { payment, note } = slip;
  const { owners, threshold } = r.safe!;
  const { tx, problem, retry } = useReceipt(slip, state === 'paid');
  const [busy, setBusy] = useState(false);
  const mine = r.account.address;
  const signed = valid.some((s) => s.by === mine);
  const canSign = todo(slip, r.safe!, r.room.slips, mine) === 'sign';
  const free = (payment.pays?.length ?? 1) <= freePayees(payment.token);
  const matches = isAddressEqual(payment.safe, r.address!);
  const act = (action: RoomModel['sign']) => async (stage: (text: string) => void) => {
    setBusy(true);
    try { await action(slip, stage); } finally { setBusy(false); }
  };
  return <article className="paper slip" data-slip data-state={state === 'paid' && !tx ? 'checking' : state}>
    <div className="row slip-heading">
      <img src={mark} alt="" width="26" height="26" />{payment.notes ? 'Private slip' : payment.pays ? 'Payroll slip' : 'Payment slip'}
      <span className="eyebrow">Nº {String(payment.nonce).padStart(4,'0')}</span>
    </div>
    <div className="amount">
      <span className="eyebrow">Pay from Safe{payment.pays && ` · ${payment.pays.length} ${payment.pays.length === 1 ? 'person' : 'people'}`}</span>
      <h3>{formatEther(BigInt(payment.value))} <small>{unit(payment)}</small></h3>
      {tx && <span className="stamp">Paid</span>}
    </div>
    {payment.pays ? <Payees payment={payment} />
      : <div className="particulars"><span>Recipient</span><div className="row"><code>{payment.to}</code><Copy value={payment.to}/></div></div>}
    {payment.notes && <NoteCheck slip={slip} />}
    {note && <div className="particulars"><span>Room memo</span><b><LockKeyhole size={14}/> {note}</b></div>}
    <div className="tear" />
    <div className="row spread">
      <span className="eyebrow">Approvals</span>
      <span className="count" role="status">{valid.length} of {threshold} signed</span>
    </div>
    <div className="lines">{owners.map((a) => {
      const name = r.room.members.find((m) => isAddressEqual(a,m.address))?.name || short(a);
      const approved = valid.some((s) => isAddressEqual(a,s.by));
      return <div key={a}>
        <div className="ink">{approved ? <strong>{name}</strong> : refused.includes(a) ? 'Refused' : '×'}</div>
        <span className="caption-name">{approved && <Check size={15}/>} {name} {a === mine && '· You'}</span>
      </div>;
    })}</div>
    {slip.invalid && <Problem message="A signature didn’t match this payment. The slip may have changed. That approval hasn’t been counted." />}
    {state in explanation && <p className="hint">{explanation[state as keyof typeof explanation]}</p>}
    {!matches ? <Problem message="This payment belongs to a different Safe. Don’t sign it." /> :
      <div className="controls">
        {canSign && <>
          <Act id={first ? "sign" : undefined} disabled={busy} busy="Signing in this browser…" run={act(r.sign)}><Feather />Sign</Act>
          <Act id={first ? "refuse" : undefined} disabled={busy} secondary run={act(r.refuse)}>Refuse</Act>
        </>}
        {state === 'waiting' && signed && <p className="hint"><Check />You signed. Waiting for the other signers.</p>}
        {state === 'ready' && owners.some(a => isAddressEqual(a, mine)) && <>
          <Act id="pay" steps={PLANS.pay} run={(stage) => r.pay(slip, stage)}><Send />Send payment</Act>
          <p className="hint">{payment.notes ? 'Keep test BNB in your browser wallet. It pays for deposits too large for MegaFuel.' : free ? 'MegaFuel normally covers gas. Otherwise your browser wallet pays test BNB.' : 'This list may be too long for free gas. If so, the browser wallet that sends it pays, and needs a little test BNB.'}</p>
        </>}
        {state === 'paid' && (tx ? <>
          <a data-tx target="_blank" rel="noreferrer" href={scan('tx', tx)}>View on BscScan <ArrowUpRight size={16}/></a>
          <a href={`#/verify/${tx}`}>Verify payment <ArrowUpRight size={16}/></a>
        </> : problem ? <><Problem message={problem}/><button className="secondary" onClick={retry}>Retry check</button></> :
          <Transit stage="Matching the Safe receipt…" />)}
      </div>}
  </article>;
}
