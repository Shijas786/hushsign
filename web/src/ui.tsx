import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AlertCircle, Check, Copy as CopyIcon, Mail, Radio, X } from 'lucide-react';
import { formatEther, zeroAddress } from 'viem';
import { unit, type Payment } from './core/safe';
import { Journey, type Outcome } from './Journey';
import { advance, finish, type Mark, type Stage, type Step } from './core/steps';
import { netState, outdated, watchNet } from './core/net';

export const useNet = () => useSyncExternalStore(watchNet, netState);
export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
export const scan = (kind: 'tx' | 'address', v: string) => `https://testnet.bscscan.com/${kind}/${v}`;

export function Chain() {
  return <span className="chain eyebrow">
    <svg width="17" height="17" viewBox="0 0 24 24" fill="#dd9900" aria-hidden>
      <path d="M12 0l7 7-2.7 2.7L12 5.4 7.7 9.7 5 7ZM0 12l3-3 3 3-3 3ZM9 12l3-3 3 3-3 3ZM18 12l3-3 3 3-3 3Zm-6 12-7-7 2.7-2.7 4.3 4.3 4.3-4.3L19 17Z"/>
    </svg>BNB Chain <i /> Testnet
  </span>;
}

export function Copy({value, label}: {value: string; label?: string}) {
  const [state, setState] = useState('');
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(''), 2400);
    return () => clearTimeout(timer);
  }, [state]);
  return <button className={label ? 'secondary' : 'icon'} aria-label={state || label || 'Copy address'} title={state || label || 'Copy address'}
    type="button" onClick={async () => {
      try { await navigator.clipboard.writeText(value); setState('Copied'); }
      catch { setState('Copy unavailable'); }
    }}>
    {state === 'Copied' ? <Check /> : <CopyIcon />}<span role="status" className={label ? '' : 'sr'}>{state || label}</span>
  </button>;
}

export function Problem({message}: {message: string}) {
  if (outdated(message)) return <p role="alert"><AlertCircle size={18}/>
    <span>This page couldn’t load a file it needs. Hushsign may have been updated since you opened it. Copy anything you typed but haven’t sent, refresh, then unlock your wallet again.<br/>
    <button type="button" className="secondary" onClick={() => location.reload()}>Refresh</button></span></p>;
  const reason = /insufficient funds|exceeds the balance|not enough funds/i.test(message)
    ? 'Your wallet needs more test BNB for gas. Fund the signing wallet, not the Safe.'
    : /room is full/i.test(message)
    ? 'This room has reached 500 messages. Start a new room, open the existing Safe and invite its owners.'
    : /did not answer|mailbox/i.test(message)
    ? 'The mailbox isn’t answering through Nym. Nothing went direct. Check the room before trying again.'
    : /did not connect|gateway/i.test(message)
    ? 'Nym couldn’t connect. Sending is paused. Check your connection and retry.'
    : message.split('\n')[0];
  return <p role="alert"><AlertCircle size={18}/>{reason}</p>;
}

export function Transit({stage}: {stage: string}) {
  const { link, retrying } = useNet();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 15000);
    return () => clearTimeout(timer);
  }, []);
  return <span className="transit" role="status">
    <span className="track"><i/><i/><i/><Mail size={15}/></span>
    {link === 'connecting' ? 'Connecting to Nym…' : link === 'failed' ? 'Nym disconnected' : stage}
    {link === 'connecting' && retrying ? <small>That gateway didn’t answer. Trying another.</small>
      : slow && <small>{link === 'ready' ? 'Taking longer than usual. Still trying through Nym.' : 'Joining Nym can take up to 40 seconds.'}</small>}
  </span>;
}

type Action = { children: ReactNode; run: (stage: Stage) => Promise<unknown>; after?: (result: unknown) => unknown;
  onBusy?: (busy: boolean) => void; id?: string; busy?: string; disabled?: boolean; secondary?: boolean;
  /** Runs in this browser only, so it does not show the Nym journey. */
  local?: boolean;
  /** What the action goes through, shown as a checklist instead of one line. */
  steps?: Step[] };

/** Long enough to see the last step sealed. */
const SEALED = 1500;

export function Act({ children, run, after, onBusy, id, busy = 'Travelling through Nym…', disabled, secondary, local, steps }: Action) {
  const [plan, setPlan] = useState<Step[]>();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [outcome, setOutcome] = useState<Outcome>('running');
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  return <div className="action">
    <button id={id} type="button" className={secondary ? 'secondary' : ''} disabled={!!stage || disabled} onClick={async () => {
      onBusy?.(true);
      setStage(busy);
      setError('');
      setPlan(steps);
      setMarks([]);
      setOutcome('running');
      let reported = false;
      const report: Stage = (text, tx) => {
        setStage(text);
        if (steps) {
          reported = true;
          setMarks((m) => advance(m, steps, text, tx, Date.now()));
        }
      };
      try {
        const result = await run(report);
        if (steps && reported) {
          setMarks((m) => finish(m, Date.now()));
          setOutcome('done');
          await new Promise((r) => setTimeout(r));
          if (alive.current) await new Promise((r) => setTimeout(r, SEALED));
          setPlan(undefined);
        }
        if (alive.current) await after?.(result);
      } catch (e) {
        setMarks((m) => finish(m, Date.now()));
        setOutcome('failed');
        setError((e as Error).message);
      } finally { setStage(''); onBusy?.(false); }
    }}>{stage ? <Radio className="pulse" /> : null}{children}</button>
    {plan && marks.length > 0 && <Journey plan={plan} marks={marks} outcome={outcome} />}
    {stage && !plan && (local ? <p role="status">{stage}</p> : <Transit stage={stage} />)}
    {error && <Problem message={error} />}
  </div>;
}

export function Payees({payment}: {payment: Pick<Payment, 'pays' | 'token' | 'notes'>}) {
  const list = payment.pays ?? [];
  return <ol className="payees" aria-label={`${list.length} people paid`}>{list.map((p, i) => <li key={i}>
    <span>{p.name && <b>{p.name.slice(0, 24)}</b>}{payment.notes && p.to === zeroAddress ? <b>Private note {i + 1}</b> : <code>{p.to}</code>}</span>
    <span>{formatEther(BigInt(p.value))} {unit(payment)}</span>
  </li>)}</ol>;
}

export function Modal({title, children, close, busy}: {title: string; children: ReactNode; close: () => void; busy?: boolean}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} onCancel={e => { e.preventDefault(); if (!busy) close(); }} aria-labelledby="modal-title">
    <div className="row spread"><h2 id="modal-title">{title}</h2><button className="icon" aria-label="Close" disabled={busy} onClick={close}><X /></button></div>
    {children}
  </dialog>;
}
