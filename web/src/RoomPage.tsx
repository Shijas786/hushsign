import { useEffect, useRef, useState } from 'react';
import { formatEther, isAddress, isAddressEqual } from 'viem';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowRight, ArrowUpRight, Bell, Download, LockKeyhole, Mail, Plus, RefreshCw, Users, Wallet } from 'lucide-react';
import { saveRoom, savedRooms } from './core/local';
import { canNotify, notify } from './core/alerts';
import { funds, nextNonce, slipStatus, todo } from './core/room';
import { unit } from './core/safe';
import { Backup } from './Backup';
import { useRoom } from './useRoom';
import { PLANS } from './core/steps';
import { Act, Chain, Copy, Modal, Problem, scan, short, Transit } from './ui';
import { NewPayment } from './NewPayment';
import { PaymentSlip } from './PaymentSlip';
import { TryRoom } from './TryRoom';
import wax from './art/wax.webp';
import './room.css';

export type RoomModel = ReturnType<typeof useRoom>;

function Invite({secret}: {secret: string}) {
  const link = `${location.origin}${location.pathname}#/room/${secret}`;
  return <div className="invite">
    <p>Share only with signers. Anyone with this link can read payroll details. Payees need the separate Private pay link instead.</p>
    <QRCodeSVG value={link} size={200} marginSize={3} title="Private room invite" />
    <Copy value={link} label="Copy private link" />
    <details><summary>Show link</summary><code>{link}</code></details>
    <p className="hint"><LockKeyhole />Only Safe owners can sign.</p>
  </div>;
}

function Identity({r, backup}: {r: RoomModel; backup: () => void}) {
  const [balance, setBalance] = useState<bigint>();
  return <section className="wallet">
    <h3><Wallet />Your signing wallet</h3>
    <div className="row"><code id="me">{r.account.address}</code><Copy value={r.account.address} /></div>
    <p>Keep test BNB here for private deposits or when MegaFuel is unavailable. Back up your key before clearing browser data.</p>
    <button id="open-backup" className="secondary" onClick={backup}><Download />Back up wallet</button>
    <Act secondary busy="Reading balance through Nym…" run={async () => setBalance(await r.myBalance())}>
      {balance !== undefined ? <><RefreshCw />{formatEther(balance)} test BNB</> : 'Check gas balance'}
    </Act>
    {balance === 0n && <p>For gas, ask <a href="https://t.me/bnbchain_official_bot" target="_blank" rel="noreferrer">@bnbchain_official_bot</a> for test BNB at this wallet, not the Safe. Telegram sees your request.
      <Copy value={`I would like to get tBNB to my wallet ${r.account.address}`} label="Copy gas request" /></p>}
  </section>;
}

function Fund({safe, refresh}: {safe: string; refresh: () => Promise<void>}) {
  return <section id="fund">
    <h3>Add test funds</h3>
    <p>This Safe is empty. Test BNB and test USDT are free and have no value.</p>
    <ol>
      <li>Copy the message for BNB Chain’s bot.<Copy value={`I would like to get tBNB to my wallet ${safe}`} label="Copy message" /></li>
      <li>Send it to <a href="https://t.me/bnbchain_official_bot" target="_blank" rel="noreferrer">@bnbchain_official_bot <ArrowUpRight size={14} /></a> on Telegram.</li>
      <li>For USDT, use the <a href="https://www.bnbchain.org/en/testnet-faucet" target="_blank" rel="noreferrer">BNB Chain faucet <ArrowUpRight size={14} /></a>. It gives 10 USDT a day, but only to a wallet that holds 0.002 BNB on BNB Chain mainnet. Claim to your own wallet, then send the USDT to this Safe.</li>
      <li>Check the balance here.<Act secondary busy="Reading balance through Nym…" run={refresh}>Check balance</Act></li>
    </ol>
    <p className="hint">Those sites see your IP address and the Safe’s address.</p>
  </section>;
}

/** Shows waiting payments in the tab title, and as a notification when the tab is in the background. */
function useAlerts(r: RoomModel) {
  const known = useRef<Set<string>>(undefined);
  const waiting = !r.safe ? undefined : r.room.slips.flatMap((s) => {
    const next = todo(s, r.safe!, r.room.slips, r.account.address);
    return next ? [`${next} ${s.hash}`] : [];
  });
  const key = waiting?.join();
  useEffect(() => {
    if (!waiting) return;
    document.title = waiting.length ? `(${waiting.length}) Hushsign` : 'Hushsign';
    const fresh = known.current && waiting.find((w) => !known.current!.has(w));
    known.current = new Set([...(known.current ?? []), ...waiting]);
    if (fresh && document.hidden) notify(fresh.startsWith('sign') ? 'sign' : 'send');
  }, [key]);
  useEffect(() => () => { document.title = 'Hushsign'; }, []);
}

function Alerts() {
  const [ask, setAsk] = useState(canNotify);
  return ask ? <button id="alerts" className="secondary" onClick={() => Notification.requestPermission().then(() => setAsk(false))}>
    <Bell />Alert me</button> : null;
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

function nextStep(r: RoomModel, joined: boolean, selected?: string): [number,string] {
  const {safe, room, account} = r;
  if (!r.address && !joined) return [0, 'Join with the wallet you’ll use to sign.'];
  if (!r.address) return [1, room.opener === account.address
    ? 'Invite signers before creating a Safe, or open one you already own.'
    : 'Wait for the room creator to set up the Safe.'];
  if (!safe) return [1, 'Checking the Safe and its owners…'];
  const pending = room.slips.filter(s => isAddressEqual(s.payment.safe, r.address!) &&
    ['waiting','ready','queued'].includes(slipStatus(s, safe, room.slips).state));
  const slip = pending.find(s => s.hash === selected) ?? pending.find(s => s.payment.nonce === safe.nonce) ?? pending[0];
  if (!slip) return safe.balance || safe.usdt
    ? [3, 'Choose New payment to prepare a slip. Check past receipts in History.']
    : [2, 'Add test funds to the Safe, then refresh its balance.'];
  const {payment} = slip;
  const number = `Slip Nº ${String(payment.nonce).padStart(4,'0')}`;
  const action = todo(slip, safe, room.slips, account.address);
  const underfunded = funds(safe, payment) < BigInt(payment.value);
  if (action === 'sign') return [4, `${number} · Review the recipients and amounts before signing.${
    underfunded ? ` You can sign now, but the Safe needs more test ${unit(payment)} before sending.` : ''}`];
  if (payment.nonce > safe.nonce) {
    const missing = nextNonce(safe, room.slips);
    if (missing < payment.nonce) return [3, `${number} is queued. Choose New payment to fill missing Nº ${String(missing).padStart(4,'0')} before sending this slip.`];
  }
  if (underfunded) return [2, `${number} needs more test ${unit(payment)} in this Safe.`];
  if (action === 'send') return [5, `${number} has enough signatures. Send it and wait for confirmation.`];
  const {valid} = slipStatus(slip, safe, room.slips);
  if (valid.length >= safe.threshold) return [5, `${number} is queued behind an earlier payment number.`];
  const left = safe.threshold - valid.length;
  return [4, `${number} needs ${left} more ${left === 1 ? 'signature' : 'signatures'}.`];
}

function PayrollSteps({r, joined, selected}: {r: RoomModel; joined: boolean; selected?: string}) {
  const [current, text] = nextStep(r, joined, selected);
  return <section className="guide">
    <ol className="payroll-steps" aria-label="Payroll progress">
    {['Join room', 'Set up Safe', 'Fund Safe', 'Prepare', 'Approve', 'Send'].map((label, i) =>
      <li key={label} aria-current={current === i ? 'step' : undefined} className={i < current ? 'complete' : ''}>
        <span>0{i + 1}</span>{label}
      </li>)}
    </ol>
    <p role="status"><span className="eyebrow">Next</span>{text}</p>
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
    <p>Use a name your team will recognize. You’ll sign with this browser’s wallet. Back it up before funding the Safe.</p>
    {r.room.opener === r.account.address && <p className="hint"><LockKeyhole />Next, invite signers and choose how many must approve payroll. Payees don’t need to join this room.</p>}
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
      <p className="hint">Allow about 20 seconds. If MegaFuel is unavailable, your browser wallet pays gas in test BNB.</p>
      <Act id="create" onBusy={setBusy} steps={PLANS.createSafe} disabled={!Number.isInteger(need) || need < 1 || need > members.length} run={(stage) => r.createSafe(need, stage)}>Create Safe <ArrowRight /></Act>
    </>}
  </section>;
}

function Ledger({r, selected}: {r: RoomModel; selected?: string}) {
  const [history, setHistory] = useState<boolean>();
  const slips = r.room.slips.map((slip) => ({ slip, ...slipStatus(slip, r.safe!, r.room.slips) }));
  const pending = slips.filter(({state}) => ['waiting','queued','ready'].includes(state));
  const previous = slips.filter((s) => !pending.includes(s)).reverse();
  useEffect(() => { if (!pending.length) setHistory(undefined); }, [pending.length]);
  const archived = history ?? (previous.some(s => s.slip.hash === selected) || !pending.length && !!previous.length);
  const visible = archived ? previous : pending;
  if (selected) visible.sort((a,b) => Number(b.slip.hash === selected) - Number(a.slip.hash === selected));
  return <section className="ledger">
    {selected && !slips.some(s => s.slip.hash === selected) && <Problem message="This request is no longer in the room. Check the slip number before signing."/>}
    <div className="tabs">
      <button onClick={() => setHistory(false)} aria-pressed={!archived}>Pending <span>{pending.length}</span></button>
      <button onClick={() => setHistory(true)} aria-pressed={archived}>History <span>{previous.length}</span></button>
    </div>
    {!visible.length && <div className="empty">
      <img src={wax} width="76" alt="" />
      <h2>{archived ? 'No history yet' : 'No pending payments'}</h2>
      <p>{archived ? 'Settled and closed slips will appear here.' : 'Use New payment to prepare a private payroll or pay one person.'}</p>
    </div>}
    {visible.map((s,i) => <PaymentSlip first={i === 0} key={s.slip.hash} r={r} {...s} />)}
  </section>;
}

export function RoomPage({secret, selected}: {secret: string; selected?: string}) {
  const r = useRoom(secret);
  useAlerts(r);
  const [modal, setModal] = useState<'invite' | 'payment' | 'backup'>();
  const [modalBusy, setModalBusy] = useState(false);
  const [ledger, setLedger] = useState(0);
  const [saveProblem, setSaveProblem] = useState('');
  const saved = savedRooms().find((item) => item.secret === secret);
  const trial = saved?.trial;
  const close = () => { if (!modalBusy) setModal(undefined); };
  const mine = r.room.members.some((m) => m.address === r.account.address);
  const owner = r.safe?.owners.some((a) => isAddressEqual(a, r.account.address));
  useEffect(() => {
    if (r.loaded && (!saved?.safe || (r.address && isAddressEqual(r.address, saved.safe)))) void saveRoom({secret, name: r.address ? 'Safe ' + short(r.address) : 'Signing room',
      ...(r.address && {safe:r.address})})
      .catch(() => setSaveProblem('Could not save this room. Keep your private invitation link and reload.'));
  }, [r.loaded, r.address, secret]);

  if (!r.loaded && !r.pending) return <main className="loader">
    <img src={wax} alt="" width="100"/><h1>Opening the room</h1>
    <Transit stage="Collecting sealed messages…"/>
    {r.problem && <><Problem message={r.problem}/><p>Retrying automatically through Nym.</p></>}
  </main>;

  if (r.pending) return <main className="records private-pay">
    <div className="page-title"><h1>Update the room</h1></div>
    <section className="paper form">
      <h2>{r.pending.kind === 'safe' ? 'Safe created' : 'Payment confirmed'}</h2>
      {r.dismissConflict
        ? <p>This room already uses another Safe. Save the address below to open it in a new room. Dismissing this update won’t change either Safe.</p>
        : <p>BNB Chain confirmed this transaction, but the room didn’t sync. Retry the update only. No extra gas or signature for a transaction is needed.</p>}
      <div className="row"><code>{r.pending.kind === 'safe' ? r.pending.safe : r.pending.tx}</code>
        <Copy value={r.pending.kind === 'safe' ? r.pending.safe : r.pending.tx} label="Copy"/></div>
      {r.pending.kind === 'sent' && <a href={`#/verify/${r.pending.tx}`}>Verify payment <ArrowUpRight size={15}/></a>}
      {r.unsaved && <Problem message="Could not save the update here. Copy the reference before leaving."/>}
      {r.dismissConflict
        ? <Act local busy="Updating wallet…" run={r.dismissConflict}>I saved the address · Dismiss update</Act>
        : <Act run={r.sync}>Retry room update</Act>}
    </section>
  </main>;
  if (saved?.safe && (!r.address || !isAddressEqual(saved.safe, r.address))) return <main className="records private-pay">
    <div className="page-title"><h1>Room unavailable</h1></div>
    <section className="paper form"><p>The mailbox didn’t return this Safe. Rooms can expire after 30 days without new messages. Keep the Safe address and open it in a new room with your original owners.</p>
      <div className="row"><code>{saved.safe}</code><Copy value={saved.safe}/></div>
      <a href="#/dashboard">Go to dashboard</a>
    </section>
  </main>;
  return <main>
    <div className="page-title">
      <div><Chain /><h1>{trial ? 'Public payment' : 'Signing room'}</h1></div>
      <div className="row">
        {!trial && (mine || r.address) && <button className="secondary" onClick={() => setModal('invite')}><Mail />Invite signers</button>}
        {!trial && owner && <Alerts />}
        {!trial && owner && <button id="new-payment" onClick={() => setModal('payment')}><Plus />New payment</button>}
      </div>
    </div>
    {r.problem && <Problem message={r.problem} />}
    {saveProblem && <Problem message={saveProblem} />}
    {r.chainProblem && <Problem message={r.chainProblem} />}
    {!trial && (!r.safe || owner) && !r.problem && !r.chainProblem &&
      <PayrollSteps r={r} joined={mine} selected={ledger ? undefined : selected}/>}
    <div className="desk">
      <aside>
        {r.address && <section className="balance">
          <div className="row spread"><span className="eyebrow">Safe balance</span>
            <Act secondary busy="Refreshing…" run={r.refresh}><RefreshCw /><span className="sr">Refresh Safe</span></Act></div>
          <h2>{r.safe ? formatEther(r.safe.balance) : '…'} <small>test BNB</small></h2>
          {r.safe && <p id="usdt-balance"><b>{formatEther(r.safe.usdt ?? 0n)}</b> test USDT</p>}
          <div className="row"><a id="safe" rel="noreferrer" target="_blank" href={scan('address',r.address)}>{r.address}</a><Copy value={r.address}/></div>
        </section>}
        {!trial && r.safe && !r.safe.balance && !r.safe.usdt && <Fund safe={r.address!} refresh={r.refresh} />}
        {!!r.room.members.length && <Signers r={r} />}
        {!trial && (mine || owner) && <section className="payee-link">
          <h3><LockKeyhole />Private payees</h3>
          <p>Send this link, not the room invitation. Ask each payee to turn on Private pay and send back their address.</p>
          <Copy value={`${location.origin}${location.pathname}#/pay`} label="Copy payee link" />
        </section>}
        <Identity r={r} backup={() => setModal('backup')}/>
      </aside>
      {trial ? <div><TryRoom r={r} secret={secret} />{r.safe && !!r.room.slips.length && <Ledger r={r} selected={selected} />}</div>
        : r.address ? (r.safe ? <Ledger key={ledger} r={r} selected={ledger ? undefined : selected}/> : <Transit stage="Reading Safe through Nym…" />) : <Setup r={r} />}
    </div>
    {r.safe && !owner && <p className="hint">This browser isn’t a Safe owner. You can read requests but can’t sign.</p>}
    {modal && <Modal title={{ invite: 'Invite signers', payment: 'New payment', backup: 'Wallet backup' }[modal]} close={close} busy={modalBusy}>
      {modal === 'invite' ? <Invite secret={secret}/> : modal === 'backup' ? <Backup /> : <NewPayment r={r} onBusy={setModalBusy} done={() => { setModalBusy(false); setLedger(ledger + 1); setModal(undefined); }} />}
    </Modal>}
  </main>;
}
