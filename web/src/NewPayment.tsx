import { useEffect, useState, type ClipboardEvent } from 'react';
import { formatEther, isAddress, parseEther, zeroAddress } from 'viem';
import { Feather, LockKeyhole, Plus, X } from 'lucide-react';
import { freePayees, MAX_PAYEES, MAX_PRIVATE, unit, USDT, type Payee } from './core/safe';
import { funds } from './core/room';
import { readList, type Row } from './core/list';
import type { RoomModel } from './RoomPage';
import { PLANS } from './core/steps';
import { Act } from './ui';

const blank = (): Row => ({ name: '', to: '', amount: '' });
const wei = (amount: string) =>
  /^(?:\d+\.?\d{0,18}|\.\d{1,18})$/.test(amount) ? parseEther(amount) : 0n;

function toPayees(rows: Row[]): Payee[] {
  const seen = new Set<string>();
  return rows.map(({ name, to, amount }, i) => {
    const who = rows.length > 1 ? `Person ${i + 1}: ` : '';
    if (!isAddress(to) || to === zeroAddress) throw new Error(`${who}enter a valid, non-zero address.`);
    if (wei(amount) <= 0n) throw new Error(`${who}enter a positive amount with up to 18 decimal places.`);
    if (seen.has(to.toLowerCase())) throw new Error(`${who}this address is already on the list.`);
    seen.add(to.toLowerCase());
    return { to, value: wei(amount).toString(), ...(name.trim() && { name: name.trim() }) };
  });
}

export function NewPayment({r, done, onBusy}: {r: RoomModel; done: () => void; onBusy?: (busy: boolean) => void}) {
  const [busy, setBusy] = useState(false);
  const [team, setTeam] = useState(true);
  const [one, setOne] = useState(blank);
  const [rows, setRows] = useState([blank(), blank()]);
  const [note, setNote] = useState('');
  const [usdt, setUsdt] = useState(!r.safe!.balance && !!r.safe!.usdt);
  const [hidden, setHidden] = useState(true);
  useEffect(() => { if (hidden) import('./core/private').then((m) => m.warm(), () => {}); }, [hidden]);
  const most = hidden ? MAX_PRIVATE : MAX_PAYEES;
  const token = usdt ? USDT : undefined;
  const coin = unit({ token });
  const total = rows.reduce((n, x) => n + wei(x.amount), 0n);
  const edit = (i: number, change: Partial<Row>) => setRows(rows.map((x, n) => (n === i ? { ...x, ...change } : x)));
  const paste = (e: ClipboardEvent) => {
    const list = readList(e.clipboardData.getData('text'));
    if (!list) return;
    e.preventDefault();
    const kept = rows.filter((x) => x.name || x.to || x.amount);
    setRows([...kept, ...list]);
  };
  return <div className="form">
    <div className="tabs">
      <button type="button" disabled={busy} aria-pressed={!team} onClick={() => setTeam(false)}>One person</button>
      <button type="button" id="payroll" disabled={busy} aria-pressed={team} onClick={() => setTeam(true)}>Payroll</button>
    </div>
    <div className="row coins" role="group" aria-label="Currency">
      <button type="button" className="secondary" id="bnb" disabled={busy} aria-pressed={!usdt} onClick={() => setUsdt(false)}>BNB</button>
      <button type="button" className="secondary" id="usdt" disabled={busy} aria-pressed={usdt} onClick={() => setUsdt(true)}>USDT</button>
      <small>{formatEther(funds(r.safe!, { token }))} {coin} in the Safe</small>
    </div>
    <div className="row coins" role="group" aria-label="Privacy">
      <button type="button" className="secondary" id="private" disabled={busy} aria-pressed={hidden} onClick={() => setHidden(true)}><LockKeyhole />Private</button>
      <button type="button" className="secondary" id="public" disabled={busy} aria-pressed={!hidden} onClick={() => setHidden(false)}>Public</button>
      <small>{hidden ? `Up to ${MAX_PRIVATE} people` : `Up to ${MAX_PAYEES} people`}</small>
    </div>
    {hidden && <p className="hint"><span>Each person must enable <a href="#/pay" target="_blank" rel="noreferrer">Private pay</a> first. They withdraw their own note later, less 0.1% and estimated gas. The signer sending the deposit may need test BNB.</span></p>}
    {team ? <>
      <p className="hint">{hidden ? 'The Safe deposits one note per payee in a single transaction.' : 'Everyone is paid in one transaction.'} Paste rows from a spreadsheet: name, address, amount.</p>
      <div className="payroll" onPaste={paste}>
        {rows.map((x, i) => <fieldset key={i} disabled={busy}>
          <legend className="sr">Person {i + 1}</legend>
          <input aria-label="Name (optional)" placeholder="Name" maxLength={24} value={x.name} onChange={(e) => edit(i, { name: e.target.value })} />
          <input aria-label={`Amount in test ${coin}`} inputMode="decimal" placeholder="0.00" value={x.amount} onChange={(e) => edit(i, { amount: e.target.value.trim() })} />
          <input aria-label="Address" placeholder="0x…" spellCheck={false} value={x.to} onChange={(e) => edit(i, { to: e.target.value.trim() })} />
          <button type="button" className="icon" aria-label={`Remove person ${i + 1}`} disabled={rows.length < 3} onClick={() => setRows(rows.filter((_, n) => n !== i))}><X /></button>
        </fieldset>)}
      </div>
      <div className="row spread">
        <button type="button" id="add-person" className="secondary" disabled={busy || rows.length >= most} onClick={() => setRows([...rows, blank()])}><Plus />Add person</button>
        <b role="status">{rows.length} people · {formatEther(total)} {coin}</b>
      </div>
      {!hidden && rows.length > freePayees(token) && <p className="hint">Free gas covers up to {freePayees(token)} people in USDT. For a longer list, whoever sends it may need a little test BNB.</p>}
    </> : <>
      <label>Recipient address<input disabled={busy} id="to" placeholder="0x…" spellCheck={false} value={one.to} onChange={(e) => setOne({ ...one, to: e.target.value.trim() })} /></label>
      <label>Amount in test {coin}<input disabled={busy} id="amount" inputMode="decimal" placeholder="0.00" value={one.amount} onChange={(e) => setOne({ ...one, amount: e.target.value.trim() })} /></label>
    </>}
    <label>Room memo <small>· Optional</small><textarea disabled={busy} id="note" maxLength={280} value={note} placeholder="What’s this payment for?" onChange={(e) => setNote(e.target.value)} /></label>
    <p className="hint"><LockKeyhole />{team ? 'Names and memos' : 'Memos'} are encrypted for the room. {hidden ? 'BNB Chain sees the Safe and each amount, not who is paid.' : 'Wallets and amounts are public.'}</p>
    <Act id="propose" onBusy={(b) => { setBusy(b); onBusy?.(b); }} steps={hidden ? PLANS.proposePrivate : PLANS.propose} run={async (stage) => {
      if (team && rows.length > most) throw new Error(`One ${hidden ? 'private ' : ''}payroll can pay up to ${most} people. Split the list in two.`);
      await r.propose(toPayees(team ? rows : [one]), note.trim(), stage, token, hidden);
      done();
    }}>{team ? 'Create payroll slip' : 'Create payment slip'} <Feather /></Act>
  </div>;
}
