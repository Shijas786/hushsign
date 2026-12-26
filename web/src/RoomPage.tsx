import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatEther, isAddress, isAddressEqual, parseEther, zeroAddress } from 'viem';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowRight, Feather, LockKeyhole, Mail, Plus, RefreshCw, Users, Wallet, X } from 'lucide-react';
import { saveRoom, savedRooms } from './core/local';
import { slipStatus } from './core/room';
import { useRoom } from './useRoom';
import { Act, Chain, Copy, Problem, scan, short, Transit } from './ui';
import { PaymentSlip } from './PaymentSlip';
import { TryRoom } from './TryRoom';
import wax from './art/wax.webp';
import './room.css';

export type RoomModel = ReturnType<typeof useRoom>;

function Modal({title, children, close}: {title: string; children: ReactNode; close: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} onCancel={close} aria-labelledby="modal-title">
    <div className="row spread"><h2 id="modal-title">{title}</h2><button className="icon" aria-label="Close" onClick={close}><X /></button></div>
    {children}
  </dialog>;
}

function Invite() {
  return <div className="invite">
    <p>Open this private link on another device, or share it directly with a signer.</p>
    <QRCodeSVG value={location.href} size={200} marginSize={3} title="Private room invite" />
    <Copy value={location.href} label="Copy private link" />
    <details><summary>Show link</summary><code>{location.href}</code></details>
    <p className="hint"><LockKeyhole />The link contains the room key. Anyone with it can read requests, but only Safe owners can sign.</p>
  </div>;
}

function Identity({r}: {r: RoomModel}) {
  const [balance, setBalance] = useState<bigint>();
  return <section className="wallet">
    <h3><Wallet />Your browser wallet</h3>
    <div className="row"><code id="me">{r.account.address}</code><Copy value={r.account.address} /></div>
    <p>MegaFuel pays your gas, so this wallet can stay empty. It needs test BNB only when free gas is unavailable. Your key stays in this browser. Clearing site data removes it.</p>
    <Act secondary busy="Reading balance through Nym…" run={async () => setBalance(await r.myBalance())}>
      {balance !== undefined ? <><RefreshCw />{formatEther(balance)} test BNB</> : 'Check gas balance'}
    </Act>
  </section>;
}

function Signers({r}: {r: RoomModel}) {
  const owners = r.safe?.owners ?? r.room.members.map((m) => m.address);
  return <section className="people">
    <div className="row spread"><h3><Users />Signers</h3>
      {r.safe && <span id="rule">{r.safe.threshold} of {owners.length} required</span>}</div>
    <ul id="members">{owners.map((address) => {
      const member = r.room.members.find((m) => isAddressEqual(m.address, address));
      return <li key={address}>
        <span className="avatar">{member?.name.slice(0,1).toUpperCase() || '?'}</span>
        <div><b>{member?.name || 'Safe owner'} {isAddressEqual(address,r.account.address) && <small>· You</small>}</b>
          <code title={address}>{r.safe ? short(address) : address}</code></div>
        <Copy value={address} />
      </li>;
    })}</ul>
  </section>;
}

function Setup({r}: {r: RoomModel}) {
  const [name, setName] = useState('');
  const [need, setNeed] = useState(2);
  const [existing, setExisting] = useState('');
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const { members } = r.room;
  const mine = members.some((m) => m.address === r.account.address);
  if (!mine) return <section className="paper form">
    <Mail className="accent" /><h2>Join the room</h2>
    <p>Use a name your team will recognize. You’ll sign with the wallet in this browser.</p>
    <label>Your name<input disabled={busy} id="name" autoComplete="off" placeholder="Name or alias" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} /></label>
    <Act id="join" onBusy={setBusy} run={(stage) => r.join(name.trim() || 'Signer', stage)}>Join room <ArrowRight /></Act>
  </section>;
  const opener = members.find((m) => m.address === r.room.opener);
  if (r.room.opener !== r.account.address) return <section className="paper form">
    <Mail className="accent" /><h2>You’re in.</h2>
    <p>{opener?.name ?? 'The room creator'} will set up the Safe. Leave this page open for updates.</p>
  </section>;
  return <section className="paper form">
    <h2>Set up your Safe</h2>
    <div className="tabs">
      <button disabled={busy} aria-pressed={!opening} onClick={() => setOpening(false)}>Create a Safe</button>
      <button disabled={busy} aria-pressed={opening} onClick={() => setOpening(true)}>Open existing</button>
    </div>
    {opening ? <>
      <p>Use a Safe 1.4.1 wallet on BSC testnet. Only existing owners with their keys in this browser can approve payments.</p>
      <label>Safe address<input disabled={busy} id="existing" placeholder="0x…" value={existing} onChange={(e) => setExisting(e.target.value.trim())} /></label>
      <Act id="open" onBusy={setBusy} busy="Reading Safe through Nym…" run={(stage) => {
        if (!isAddress(existing)) throw new Error('Enter a complete Safe address.');
        return r.openSafe(existing, stage);
      }}>Open Safe <ArrowRight /></Act>
    </> : <>
      <p>Invite everyone first. Check each address before creating the Safe. Everyone listed will become an owner.</p>
      <label>Approvals needed
        <span className="row"><input disabled={busy} id="need" type="number" min={1} max={members.length} value={need || ''} onChange={(e) => setNeed(+e.target.value)} /> of {members.length} {members.length === 1 ? 'signer' : 'signers'}</span>
      </label>
      {need > members.length && <p>Waiting for {need - members.length} more to join. To sign alone, set approvals to 1.</p>}
      <p className="hint">Allow about 20 seconds. MegaFuel pays the gas.</p>
      <Act id="create" onBusy={setBusy} busy="Checking signers…" disabled={!Number.isInteger(need) || need < 1 || need > members.length} run={(stage) => r.createSafe(need, stage)}>Create Safe <ArrowRight /></Act>
    </>}
  </section>;
}

function NewPayment({r, done}: {r: RoomModel; done: () => void}) {
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  return <div className="form">
    <label>Recipient address<input disabled={busy} id="to" placeholder="0x…" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value.trim())} /></label>
    <label>Amount in test BNB<input disabled={busy} id="amount" inputMode="decimal" placeholder="0.00" value={amount} onChange={(e) => setAmount(e.target.value.trim())} /></label>
    <label>Private note <small>· Optional</small><textarea disabled={busy} id="note" maxLength={280} value={note} placeholder="What’s this payment for?" onChange={(e) => setNote(e.target.value)} /></label>
    <p className="hint"><LockKeyhole />Notes are encrypted for the room. Wallets and the final amount are public.</p>
    <Act id="propose" onBusy={setBusy} busy="Checking the payment number…" run={async (stage) => {
      if (!isAddress(to) || to === zeroAddress) throw new Error('Enter a valid, non-zero recipient address.');
      if (!/^(?:\d+\.?\d{0,18}|\.\d{1,18})$/.test(amount) || parseEther(amount) <= 0n) throw new Error('Enter a positive amount with up to 18 decimal places.');
      await r.propose(to, parseEther(amount), note.trim(), stage);
      done();
    }}>Create payment slip <Feather /></Act>
  </div>;
}

function Ledger({r}: {r: RoomModel}) {
  const [history, setHistory] = useState<boolean>();
  const slips = r.room.slips.map((slip) => ({ slip, ...slipStatus(slip, r.safe!, r.room.slips) }));
  const pending = slips.filter(({state}) => ['waiting','queued','ready'].includes(state));
  const previous = slips.filter((s) => !pending.includes(s)).reverse();
  useEffect(() => { if (!pending.length) setHistory(undefined); }, [pending.length]);
  const archived = history ?? (!pending.length && !!previous.length);
  const visible = archived ? previous : pending;
  return <section className="ledger">
    <div className="tabs">
      <button onClick={() => setHistory(false)} aria-pressed={!archived}>Pending <span>{pending.length}</span></button>
      <button onClick={() => setHistory(true)} aria-pressed={archived}>History <span>{previous.length}</span></button>
    </div>
    {!visible.length && <div className="empty">
      <img src={wax} width="76" alt="" />
      <h2>{archived ? 'No history yet' : 'No pending payments'}</h2>
      <p>{archived ? 'Settled and closed slips will appear here.' : 'Fund your Safe and create a payment slip for the team to sign.'}</p>
    </div>}
    {visible.map((s,i) => <PaymentSlip first={i === 0} key={s.slip.hash} r={r} {...s} />)}
  </section>;
}

export function RoomPage({secret}: {secret: string}) {
  const r = useRoom(secret);
  const [modal, setModal] = useState<'invite' | 'payment'>();
  const [ledger, setLedger] = useState(0);
  const trial = savedRooms().find((item) => item.secret === secret)?.trial;
  const close = () => setModal(undefined);
  const mine = r.room.members.some((m) => m.address === r.account.address);
  const owner = r.safe?.owners.some((a) => isAddressEqual(a, r.account.address));
  useEffect(() => {
    if (r.loaded) saveRoom({...savedRooms().find((item) => item.secret === secret), secret, name: r.address ? 'Safe ' + short(r.address) : 'Signing room'});
  }, [r.loaded, r.address, secret]);

  if (!r.loaded) return <main className="loader">
    <img src={wax} alt="" width="100"/><h1>Opening the room</h1>
    <Transit stage="Collecting sealed messages…"/>
    {r.problem && <><Problem message={r.problem}/><p>Retrying automatically through Nym.</p></>}
  </main>;

  return <main>
    <div className="page-title">
      <div><Chain /><h1>Signing room</h1></div>
      <div className="row">
        {!trial && (mine || r.address) && <button className="secondary" onClick={() => setModal('invite')}><Mail />Invite signers</button>}
        {!trial && owner && <button id="new-payment" onClick={() => setModal('payment')}><Plus />New payment</button>}
      </div>
    </div>
    {r.problem && <Problem message={r.problem} />}
    {r.chainProblem && <Problem message={r.chainProblem} />}
    <div className="desk">
      <aside>
        {r.address && <section className="balance">
          <div className="row spread"><span className="eyebrow">Safe balance</span>
            <Act secondary busy="Refreshing…" run={r.refresh}><RefreshCw /><span className="sr">Refresh Safe</span></Act></div>
          <h2>{r.safe ? formatEther(r.safe.balance) : '…'} <small>test BNB</small></h2>
          <div className="row"><a id="safe" rel="noreferrer" target="_blank" href={scan('address',r.address)}>{r.address}</a><Copy value={r.address}/></div>
        </section>}
        {!!r.room.members.length && <Signers r={r} />}
        <Identity r={r}/>
      </aside>
      {trial ? <div><TryRoom r={r} secret={secret} />{r.safe && !!r.room.slips.length && <Ledger r={r} />}</div>
        : r.address ? (r.safe ? <Ledger key={ledger} r={r}/> : <Transit stage="Reading Safe through Nym…" />) : <Setup r={r} />}
    </div>
    {r.safe && !owner && <p className="hint">This browser isn’t a Safe owner. You can read requests but can’t sign.</p>}
    {modal && <Modal title={modal === 'invite' ? 'Invite signers' : 'New payment'} close={close}>
      {modal === 'invite' ? <Invite /> : <NewPayment r={r} done={() => { setLedger(ledger + 1); close(); }} />}
    </Modal>}
  </main>;
}
